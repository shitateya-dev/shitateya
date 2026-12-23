import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CustomDeliverPresetsSection } from "../features/topbar/CustomDeliverPresetsSection";
import {
  computeDeliverSpecDiff,
  createDeliverHistory,
  DELIVER_PRESET_HISTORY_MAX,
  DELIVER_PRESET_META_STORAGE_KEY,
  DELIVER_PRESET_PACK_SCHEMA,
  escapeCsvFormulaCell,
  filterExtendedDeliverPresets,
  formatDeliverPackJson,
  formatDeliverPlanCsv,
  formatDeliverPlanMarkdown,
  importDeliverPackJson,
  loadDeliverPresetMeta,
  mergeDeliverPresetsWithMeta,
  pushDeliverHistory,
  redoDeliverHistory,
  saveDeliverPresetMeta,
  undoDeliverHistory,
} from "../features/topbar/customDeliverPresetStore";
import type { CustomDeliverPreset } from "../features/topbar/deliverPresetsEngine";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const SAMPLE_CONFIG = {
  width: 1920,
  height: 1080,
  fps: 30,
  format: "mp4_h264" as const,
  qualityPreset: "sns_standard" as const,
  videoBitrateKbps: 10000,
  includeSubtitles: false,
  loudnessTarget: "lufs_14" as const,
};

describe("Issue #1118: カスタム納品プリセット欄 視認性・管理・履歴・A/B比較・3形式共有シナリオ", () => {
  it("シナリオ 1: 極小文字・薄い無効ボタン・text-muted を撤去し、閉状態で「重複時の扱い:」を露出しない", () => {
    const html = renderToStaticMarkup(
      createElement(CustomDeliverPresetsSection, {
        currentConfig: SAMPLE_CONFIG,
        onApplyPreset: () => {},
      }),
    );

    expect(html).toContain('data-testid="custom-deliver-presets-section"');
    expect(html).toContain('data-testid="custom-deliver-ops-toolbar"');
    expect(html).toContain("履歴 1/50");
    expect(html).toContain("標準フルHD");
    expect(html).toContain("SNS縦ショート");
    expect(html).toContain("高画質4K");
    expect(html).not.toContain("重複時の扱い:");

    const src = readRepoFile("src/features/topbar/CustomDeliverPresetsSection.tsx");
    const themeCss = readRepoFile("src/styles/theme.css");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);
    const usedVars = src.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
    expect(usedVars.map((m) => m.slice(4, -1)).filter((n) => !definedVars.has(n))).toEqual([]);
    expect(src).not.toContain("text-[9.5px]");
    expect(src).not.toContain("text-[9px]");
    expect(src).not.toContain("disabled:opacity-40");
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect(src).not.toContain("text-white");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).toContain("registerModalEscapeHandler");
    expect(src).toContain("isImeComposingStudioKey");
  });

  it("シナリオ 2: メモ・★先頭固定・検索・永続化・破損復旧・既定見本保護", () => {
    const storage = createMemoryStorage();
    const custom: CustomDeliverPreset[] = [
      {
        id: "c1",
        label: "顧客提出4K",
        ...SAMPLE_CONFIG,
        width: 3840,
        height: 2160,
        fps: 60,
        createdAtIso: "2026-12-23T00:00:00.000Z",
        isCustom: true,
      },
      {
        id: "c2",
        label: "社内レビュー用",
        ...SAMPLE_CONFIG,
        width: 1280,
        height: 720,
        fps: 24,
        format: "webm_vp9",
        createdAtIso: "2026-12-23T00:00:00.000Z",
        isCustom: true,
      },
    ];
    const meta = {
      顧客提出4k: { memo: "高画質最終確認用", favorite: false },
      社内レビュー用: { memo: "軽量共有向け", favorite: true },
    };
    saveDeliverPresetMeta(meta, storage);
    const loaded = loadDeliverPresetMeta(storage);
    expect(loaded.storageCorrupt).toBe(false);

    const merged = mergeDeliverPresetsWithMeta(custom, loaded.metaByLabel);
    expect(merged[0].label).toBe("社内レビュー用");
    expect(merged[0].favorite).toBe(true);
    expect(filterExtendedDeliverPresets(merged, "webm").map((p) => p.label)).toEqual([
      "社内レビュー用",
    ]);
    expect(filterExtendedDeliverPresets(merged, "3840").map((p) => p.label)).toEqual([
      "高画質4K",
      "顧客提出4K",
    ]);

    storage.setItem(
      DELIVER_PRESET_META_STORAGE_KEY,
      JSON.stringify({ ok: { memo: "有効 /Users/alice/a.mp4", favorite: true }, bad: "invalid" }),
    );
    const recovered = loadDeliverPresetMeta(storage);
    expect(recovered.recoveredCorruptCount).toBe(1);
    expect(recovered.metaByLabel.ok.memo).not.toContain("/Users/alice");

    storage.setItem(DELIVER_PRESET_META_STORAGE_KEY, "{broken");
    expect(loadDeliverPresetMeta(storage).storageCorrupt).toBe(true);
  });

  it("シナリオ 3: Undo/Redo 最大 50 手・重複抑止・A/B 7項目規格比較", () => {
    let history = createDeliverHistory({ currentConfig: SAMPLE_CONFIG, presets: [] });
    history = pushDeliverHistory(history, { currentConfig: SAMPLE_CONFIG, presets: [] });
    expect(history.entries).toHaveLength(1);

    for (let i = 1; i <= 55; i += 1) {
      history = pushDeliverHistory(history, {
        currentConfig: { ...SAMPLE_CONFIG, videoBitrateKbps: 10000 + i * 100 },
        presets: [],
      });
    }
    expect(history.entries).toHaveLength(DELIVER_PRESET_HISTORY_MAX);
    expect(history.entries[history.index].currentConfig.videoBitrateKbps).toBe(15500);
    history = undoDeliverHistory(history);
    expect(history.entries[history.index].currentConfig.videoBitrateKbps).toBe(15400);
    history = redoDeliverHistory(history);
    expect(history.entries[history.index].currentConfig.videoBitrateKbps).toBe(15500);

    const diff = computeDeliverSpecDiff(SAMPLE_CONFIG, {
      width: 3840,
      height: 2160,
      fps: 60,
      format: "webm_vp9",
      qualityPreset: "master",
      videoBitrateKbps: 40000,
      includeSubtitles: true,
      loudnessTarget: "lufs_16",
    });
    expect(diff.count).toBe(7);
    expect(computeDeliverSpecDiff(SAMPLE_CONFIG, SAMPLE_CONFIG).count).toBe(0);
  });

  it("シナリオ 4: MD/CSV(BOM+数式防御)/JSON(0件ガード・非露出) と重複 3 方針安全 JSON 取込", () => {
    expect(formatDeliverPackJson([]).ok).toBe(false);

    const customExt = mergeDeliverPresetsWithMeta(
      [
        {
          id: "secret_id_123",
          label: "=SUM(1,1)規格",
          ...SAMPLE_CONFIG,
          createdAtIso: "2026-12-23T00:00:00.000Z",
          isCustom: true,
        },
      ],
      { "=sum(1,1)規格": { memo: "参照 /home/user/video.mp4", favorite: true } },
    ).filter((p) => !p.isBuiltIn);

    const md = formatDeliverPlanMarkdown(SAMPLE_CONFIG, customExt);
    expect(md).toContain("# 動画納品規格仕様表");
    expect(md).not.toContain("secret_id_123");
    expect(md).not.toContain("/home/user/video.mp4");

    const csv = formatDeliverPlanCsv(SAMPLE_CONFIG, customExt);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,1)規格"');
    expect(escapeCsvFormulaCell("@mail")).toBe('"\'@mail"');
    expect(csv).not.toContain("secret_id_123");
    expect(csv).not.toContain("/home/user/video.mp4");

    const exported = formatDeliverPackJson(customExt, "2026-12-23T12:00:00.000Z");
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(DELIVER_PRESET_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id":');
    expect(exported.json).not.toContain("/home/user/video.mp4");

    expect(importDeliverPackJson("{bad", customExt, {}, "skip").ok).toBe(false);

    const incoming = JSON.stringify({
      schema: DELIVER_PRESET_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          ...SAMPLE_CONFIG,
          label: "=SUM(1,1)規格",
          width: 2560,
          height: 1440,
          memo: "更新 /Users/bob/v.mp4",
        },
        { ...SAMPLE_CONFIG, label: "標準フルHD" },
        { ...SAMPLE_CONFIG, label: "解像度NG", width: 999999 },
        { ...SAMPLE_CONFIG, label: "FPSNG", fps: -1 },
        { ...SAMPLE_CONFIG, label: "新規規格", memo: "新\u0000規" },
      ],
    });

    const skipRes = importDeliverPackJson(
      incoming,
      customExt,
      {},
      "skip",
      "2026-12-23T12:00:00.000Z",
    );
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 2,
    });
    expect(skipRes.nextMetaByLabel.新規規格.memo).toBe("新規");

    const overwriteRes = importDeliverPackJson(
      incoming,
      customExt,
      {},
      "overwrite",
      "2026-12-23T12:00:00.000Z",
    );
    expect(overwriteRes.summary).toEqual({
      added: 1,
      overwritten: 1,
      renamed: 0,
      skipped: 1,
      rejected: 2,
    });
    expect(overwriteRes.nextPresets.find((p) => p.label === "=SUM(1,1)規格")?.width).toBe(2560);

    const renameRes = importDeliverPackJson(
      incoming,
      customExt,
      {},
      "rename",
      "2026-12-23T12:00:00.000Z",
    );
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 2,
    });
    expect(renameRes.nextPresets.some((p) => p.label === "標準フルHD (2)")).toBe(true);
    expect(renameRes.nextPresets.some((p) => p.label === "=SUM(1,1)規格 (2)")).toBe(true);
  });
});
