import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RgbHistogram } from "../features/inspector/RgbHistogram";
import {
  BUILT_IN_HISTOGRAM_PRESETS,
  computeHistogramExposureStats,
  computeHistogramSnapshotDiff,
  createHistogramCustomPreset,
  createHistogramHistory,
  DEFAULT_HISTOGRAM_TARGET_CONFIG,
  escapeCsvFormulaCell,
  filterHistogramPresets,
  formatHistogramPackJson,
  formatHistogramReportCsv,
  formatHistogramReportMarkdown,
  HISTOGRAM_HISTORY_MAX,
  HISTOGRAM_PRESET_PACK_SCHEMA,
  HISTOGRAM_PRESETS_STORAGE_KEY,
  importHistogramPackJson,
  loadHistogramCustomPresets,
  pushHistogramHistory,
  redoHistogramHistory,
  removeHistogramCustomPreset,
  saveHistogramCustomPresets,
  toggleHistogramPresetFavorite,
  undoHistogramHistory,
} from "../features/inspector/rgbHistogramPresetStore";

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

describe("Issue #1105: RGB ヒストグラム計器 テーマ連動・露出目標基準・履歴・A/B比較・3形式共有シナリオ", () => {
  it("シナリオ 1: テーマ連動・エラー枠統一・10px以上化・ホバー統一を維持し、閉状態で「重複時の扱い:」を露出しない", () => {
    const html = renderToStaticMarkup(createElement(RgbHistogram, { histogram: null }));
    expect(html).toContain('data-testid="rgb-histogram-section"');
    expect(html).toContain('data-testid="histogram-ops-toolbar"');
    expect(html).toContain("履歴 1/50");
    expect(html).toContain("露出基準 (0)");
    expect(html).toContain("共有");
    expect(html).toContain("text-[var(--axis-y-fg)]");
    expect(html).not.toContain("重複時の扱い:");

    const src = readRepoFile("src/features/inspector/RgbHistogram.tsx");
    const themeCss = readRepoFile("src/styles/theme.css");
    const definedVars = new Set(themeCss.match(/--[a-z0-9-]+/g) ?? []);
    const usedVars = src.match(/var\((--[a-z0-9-]+)\)/g) ?? [];
    expect(usedVars.map((m) => m.slice(4, -1)).filter((n) => !definedVars.has(n))).toEqual([]);
    expect(src).not.toContain("bg-[#27191b]");
    expect(src).not.toContain("text-[#fecaca]");
    expect(src).not.toContain("text-[#4eb873]");
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect(src).toContain("enabled:hover:brightness-110");
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    expect(src).not.toContain("text-white");
    expect(src).toContain("MutationObserver");
  });

  it("シナリオ 2: 独自露出基準管理（保存・サニタイズ・検索・★先頭固定・既定保護・破損復旧）", () => {
    const storage = createMemoryStorage();

    expect(
      createHistogramCustomPreset({ label: "放送安全", ...DEFAULT_HISTOGRAM_TARGET_CONFIG }, []).ok,
    ).toBe(false);
    expect(
      createHistogramCustomPreset(
        {
          label: "逆転輝度",
          ...DEFAULT_HISTOGRAM_TARGET_CONFIG,
          targetLumaMin: 200,
          targetLumaMax: 50,
        },
        [],
      ).ok,
    ).toBe(false);
    expect(
      createHistogramCustomPreset(
        { label: "範囲外%", ...DEFAULT_HISTOGRAM_TARGET_CONFIG, shadowClipPct: 120 },
        [],
      ).ok,
    ).toBe(false);

    const r1 = createHistogramCustomPreset(
      {
        label: "人物\u0000自然光",
        memo: "参照 /Users/alice/shot.raw 用",
        viewMode: "rgb",
        scaleMode: "linear",
        shadowClipPct: 1.0,
        highlightClipPct: 2.0,
        targetLumaMin: 100,
        targetLumaMax: 195,
      },
      [],
      1000,
    );
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(r1.preset.label).toBe("人物自然光");
    expect(r1.preset.memo).not.toContain("/Users/alice");
    expect(r1.preset.memo).toContain("[path]");

    const r2 = createHistogramCustomPreset(
      {
        label: "夜景グラデ",
        memo: "暗部重視ログ確認",
        viewMode: "luma",
        scaleMode: "log",
        shadowClipPct: 5.0,
        highlightClipPct: 0.5,
        targetLumaMin: 25,
        targetLumaMax: 110,
      },
      r1.nextCustomPresets,
      2000,
    );
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;

    expect(
      filterHistogramPresets([...BUILT_IN_HISTOGRAM_PRESETS, ...r2.nextCustomPresets], "対数").map(
        (p) => p.label,
      ),
    ).toContain("夜景グラデ");

    const starred = toggleHistogramPresetFavorite(r2.nextCustomPresets, r2.preset.id);
    expect(starred[0].label).toBe("夜景グラデ");
    saveHistogramCustomPresets(starred, storage);
    const reloaded = loadHistogramCustomPresets(storage);
    expect(reloaded.storageCorrupt).toBe(false);
    expect(reloaded.presets.map((p) => p.label)).toEqual(["夜景グラデ", "人物自然光"]);

    storage.setItem(
      HISTOGRAM_PRESETS_STORAGE_KEY,
      JSON.stringify([
        {
          id: "ok_1",
          label: "復旧正常",
          viewMode: "rgb",
          scaleMode: "linear",
          shadowClipPct: 1,
          highlightClipPct: 1,
          targetLumaMin: 40,
          targetLumaMax: 200,
        },
        {
          id: "bad_pct",
          label: "範囲外",
          viewMode: "rgb",
          scaleMode: "linear",
          shadowClipPct: 150,
          highlightClipPct: 1,
          targetLumaMin: 40,
          targetLumaMax: 200,
        },
        {
          id: "builtin_broadcast_safe",
          label: "既定衝突",
          viewMode: "rgb",
          scaleMode: "linear",
          shadowClipPct: 1,
          highlightClipPct: 1,
          targetLumaMin: 40,
          targetLumaMax: 200,
        },
      ]),
    );
    const recovered = loadHistogramCustomPresets(storage);
    expect(recovered.recoveredCorruptCount).toBe(2);
    expect(recovered.presets.map((p) => p.label)).toEqual(["復旧正常"]);

    storage.setItem(HISTOGRAM_PRESETS_STORAGE_KEY, "{broken");
    expect(loadHistogramCustomPresets(storage).storageCorrupt).toBe(true);

    expect(removeHistogramCustomPreset(starred, "builtin_web_standard")).toHaveLength(2);
    expect(removeHistogramCustomPreset(starred, r1.preset.id)).toHaveLength(1);
  });

  it("シナリオ 3: Undo/Redo 最大 50 手・重複抑止・A/B 差分と平均輝度差", () => {
    let history = createHistogramHistory(DEFAULT_HISTOGRAM_TARGET_CONFIG);
    history = pushHistogramHistory(history, { ...DEFAULT_HISTOGRAM_TARGET_CONFIG });
    expect(history.entries).toHaveLength(1);

    for (let i = 1; i <= 55; i += 1) {
      history = pushHistogramHistory(history, {
        ...DEFAULT_HISTOGRAM_TARGET_CONFIG,
        targetLumaMin: i,
      });
    }
    expect(history.entries).toHaveLength(HISTOGRAM_HISTORY_MAX);
    expect(history.entries[history.index].targetLumaMin).toBe(55);
    history = undoHistogramHistory(history);
    expect(history.entries[history.index].targetLumaMin).toBe(54);
    history = redoHistogramHistory(history);
    expect(history.entries[history.index].targetLumaMin).toBe(55);

    const snapA = {
      ...DEFAULT_HISTOGRAM_TARGET_CONFIG,
      meanLuma: 100,
      meanRgb: [100, 100, 100] as const,
      shadowClipRatioPct: 0.5,
      highlightClipRatioPct: 0.2,
    };
    const snapB = {
      viewMode: "luma" as const,
      scaleMode: "log" as const,
      shadowClipPct: 3.0,
      highlightClipPct: 0.5,
      targetLumaMin: 30,
      targetLumaMax: 150,
      meanLuma: 140,
      meanRgb: [140, 140, 140] as const,
      shadowClipRatioPct: 0.5,
      highlightClipRatioPct: 0.2,
    };
    const diff = computeHistogramSnapshotDiff(snapA, snapB);
    expect(diff.count).toBe(6);
    expect(diff.lumaDelta).toBe(40);
  });

  it("シナリオ 4: MD/CSV(BOM+数式防御)/JSON(0件ガード・非露出) と安全 JSON 取込 3 方針", () => {
    expect(formatHistogramPackJson([]).ok).toBe(false);

    const created = createHistogramCustomPreset(
      {
        label: "=SUM(1,1)基準",
        memo: "参照 /home/user/raw.dng",
        viewMode: "rgb",
        scaleMode: "linear",
        shadowClipPct: 1.0,
        highlightClipPct: 1.5,
        targetLumaMin: 60,
        targetLumaMax: 200,
        favorite: true,
      },
      [],
      5000,
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const stats = computeHistogramExposureStats(null, DEFAULT_HISTOGRAM_TARGET_CONFIG);
    const md = formatHistogramReportMarkdown(
      DEFAULT_HISTOGRAM_TARGET_CONFIG,
      stats,
      created.nextCustomPresets,
    );
    expect(md).toContain("# 露出・ヒストグラム検品表");
    expect(md).not.toContain(created.preset.id);
    expect(md).not.toContain("/home/user/raw.dng");

    const csv = formatHistogramReportCsv(
      DEFAULT_HISTOGRAM_TARGET_CONFIG,
      stats,
      created.nextCustomPresets,
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"\'=SUM(1,1)基準"');
    expect(escapeCsvFormulaCell("+cmd")).toBe('"\'+cmd"');
    expect(csv).not.toContain(created.preset.id);
    expect(csv).not.toContain("/home/user/raw.dng");

    const exported = formatHistogramPackJson(created.nextCustomPresets, "2026-12-23T12:00:00.000Z");
    expect(exported.ok).toBe(true);
    expect(exported.json).toContain(HISTOGRAM_PRESET_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id":');
    expect(exported.json).not.toContain("/home/user/raw.dng");

    expect(importHistogramPackJson("{bad", created.nextCustomPresets, "skip").ok).toBe(false);
    const incoming = JSON.stringify({
      schema: HISTOGRAM_PRESET_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          label: "=SUM(1,1)基準",
          viewMode: "luma",
          scaleMode: "log",
          shadowClipPct: 2,
          highlightClipPct: 2,
          targetLumaMin: 50,
          targetLumaMax: 180,
          memo: "更新 /Users/bob/a.png",
        },
        {
          label: "放送安全",
          viewMode: "rgb",
          scaleMode: "linear",
          shadowClipPct: 1,
          highlightClipPct: 1,
          targetLumaMin: 40,
          targetLumaMax: 200,
        },
        {
          label: "不正%",
          viewMode: "rgb",
          scaleMode: "linear",
          shadowClipPct: 999,
          highlightClipPct: 1,
          targetLumaMin: 40,
          targetLumaMax: 200,
        },
        {
          label: "逆転",
          viewMode: "rgb",
          scaleMode: "linear",
          shadowClipPct: 1,
          highlightClipPct: 1,
          targetLumaMin: 220,
          targetLumaMax: 100,
        },
        {
          label: "新規基準",
          viewMode: "rgb",
          scaleMode: "linear",
          shadowClipPct: 1.5,
          highlightClipPct: 1.5,
          targetLumaMin: 60,
          targetLumaMax: 210,
          memo: "新\u0000規",
        },
      ],
    });

    const skipRes = importHistogramPackJson(incoming, created.nextCustomPresets, "skip", 6000);
    expect(skipRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 0,
      skipped: 2,
      rejected: 2,
    });
    expect(skipRes.nextCustomPresets.find((p) => p.label === "新規基準")?.memo).toBe("新規");

    const overwriteRes = importHistogramPackJson(
      incoming,
      created.nextCustomPresets,
      "overwrite",
      6000,
    );
    expect(overwriteRes.summary).toEqual({
      added: 1,
      overwritten: 1,
      renamed: 0,
      skipped: 1,
      rejected: 2,
    });
    expect(overwriteRes.nextCustomPresets.find((p) => p.label === "=SUM(1,1)基準")?.viewMode).toBe(
      "luma",
    );

    const renameRes = importHistogramPackJson(incoming, created.nextCustomPresets, "rename", 6000);
    expect(renameRes.summary).toEqual({
      added: 1,
      overwritten: 0,
      renamed: 2,
      skipped: 0,
      rejected: 2,
    });
    expect(renameRes.nextCustomPresets.some((p) => p.label === "放送安全 (2)")).toBe(true);
    expect(renameRes.nextCustomPresets.some((p) => p.label === "=SUM(1,1)基準 (2)")).toBe(true);
  });
});
