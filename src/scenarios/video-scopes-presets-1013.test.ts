import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { analyzeVideoScopes, generateGradedSampleFrame } from "../features/scopes/scopeMath";
import { VideoScopesPanel } from "../features/scopes/VideoScopesPanel";
import {
  addScopePreset,
  BUILT_IN_SCOPE_PRESETS,
  buildScopeCsvReport,
  buildScopeJsonPack,
  buildScopeMarkdownReport,
  captureScopeSnapshot,
  computeScopeAbDiff,
  createScopeHistory,
  DEFAULT_SCOPE_SETTINGS,
  deleteScopePreset,
  filterAndSortScopePresets,
  hasScopeInternalLeak,
  importScopeJsonPack,
  loadScopePresets,
  MAX_SCOPE_HISTORY,
  pushScopeHistory,
  redoScopeHistory,
  SCOPE_PACK_SCHEMA,
  SCOPE_PACK_VERSION,
  type ScopeStorageLike,
  saveScopePresets,
  toggleFavoriteScopePreset,
  undoScopeHistory,
  VIDEO_SCOPES_PRESETS_STORAGE_KEY,
} from "../features/scopes/videoScopesPresetsStore";

function makeMemoryStorage(): ScopeStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("Issue #1013: 映像計器の明暗配色統一・監視基準管理・2案比較・検品表共有", () => {
  it("シナリオ 1: 全4計器SVGが固定暗色を廃してテーマ連動トークンで描画され、既存契約と禁則ルールを守る", () => {
    const html = renderToStaticMarkup(
      createElement(VideoScopesPanel, { initialMode: "quad", compact: true }),
    );
    expect(html).toContain('data-testid="video-scopes-ops-bar"');
    expect(html).toContain('fill="var(--bg-canvas)"');
    expect(html).toContain("bg-[var(--bg-panel)]");
    expect(html).not.toContain("bg-[#0b0d10]");
    expect(html).not.toContain("#0c0e12");
    expect(html).not.toContain("#313847");
    expect(html).not.toContain('stroke="#ffffff"');
    expect(html).not.toContain("text-[var(--text-muted)]");
    expect(html).not.toContain("重複時の扱い");
    expect(hasScopeInternalLeak(html)).toBe(false);

    const src = readFileSync(
      resolve(process.cwd(), "src/features/scopes/VideoScopesPanel.tsx"),
      "utf8",
    );
    expect(src).not.toContain("bg-[#0b0d10]");
    expect(src).not.toContain('fill="#0c0e12"');
    expect(src).not.toContain('stroke="#313847"');
    expect(src).not.toContain('stroke="#ffffff"');
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])\b/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect((src.match(/gain=\{displayGain\}/g) ?? []).length).toBe(6);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);
  });

  it("シナリオ 2: 既定4種を保護し、独自監視基準の永続化・破損復旧・★先頭固定・検索・削除が機能する", () => {
    const storage = makeMemoryStorage();
    const initial = loadScopePresets(storage);
    expect(initial).toHaveLength(BUILT_IN_SCOPE_PRESETS.length);

    expect(
      addScopePreset(initial, {
        name: "放送納品検品",
        memo: "上書き試行",
        settings: DEFAULT_SCOPE_SETTINGS,
      }).ok,
    ).toBe(false);
    expect(deleteScopePreset(initial, initial[0].id).ok).toBe(false);

    const added1 = addScopePreset(initial, {
      name: "CM納品波形確認",
      memo: "白飛び厳格チェック wb_secret_1 /home/user/test.mp4",
      settings: { mode: "waveform", showSafeGuides: true, showSkinToneLine: false, gain: 2.0 },
    });
    const added2 = addScopePreset(added1.presets, {
      name: "インタビュー肌色",
      memo: "I-Line 集中確認",
      settings: { mode: "vectorscope", showSafeGuides: false, showSkinToneLine: true, gain: 1.8 },
    });
    const saved1 = added2.presets.find((p) => p.name === "CM納品波形確認");
    expect(saved1?.memo).not.toContain("wb_secret_1");
    expect(saved1?.memo).not.toContain("/home/user/");

    const pinned = toggleFavoriteScopePreset(added2.presets, added1.affectedId ?? "");
    expect(saveScopePresets(pinned.presets, storage)).toBe(true);

    const reloaded = loadScopePresets(storage);
    expect(filterAndSortScopePresets(reloaded, "")[0].name).toBe("CM納品波形確認");
    expect(filterAndSortScopePresets(reloaded, "インタビュー")).toHaveLength(1);
    expect(deleteScopePreset(reloaded, added2.affectedId ?? "").ok).toBe(true);

    storage.setItem(VIDEO_SCOPES_PRESETS_STORAGE_KEY, "{broken");
    expect(loadScopePresets(storage)).toHaveLength(BUILT_IN_SCOPE_PRESETS.length);
  });

  it("シナリオ 3: A/B 計測スナップショットの差分算出と最大50段階の専用履歴が正しく動作する", () => {
    const baseFrame = generateGradedSampleFrame({ exposure: 0, saturation: 0, temperature: 0 });
    const brightFrame = generateGradedSampleFrame({
      exposure: 0.9,
      saturation: 0.25,
      temperature: 0.1,
    });
    const snapA = captureScopeSnapshot(
      "案A",
      analyzeVideoScopes(baseFrame.data, baseFrame.width, baseFrame.height),
      DEFAULT_SCOPE_SETTINGS,
    );
    const snapB = captureScopeSnapshot(
      "案B",
      analyzeVideoScopes(brightFrame.data, brightFrame.width, brightFrame.height),
      { mode: "waveform", showSafeGuides: false, showSkinToneLine: false, gain: 2.0 },
    );

    const diff = computeScopeAbDiff(snapA, snapB);
    expect(diff).not.toBeNull();
    expect(diff?.avgIreDelta).toBeGreaterThan(0);
    expect(diff?.settingsDiffCount).toBe(4);
    expect(computeScopeAbDiff(snapA, null)).toBeNull();

    // 50 段階上限 & 同値重複抑止
    let hist = createScopeHistory(DEFAULT_SCOPE_SETTINGS);
    hist = pushScopeHistory(hist, DEFAULT_SCOPE_SETTINGS);
    expect(hist.past).toHaveLength(0);
    for (let i = 1; i <= 55; i++) {
      hist = pushScopeHistory(
        hist,
        { ...DEFAULT_SCOPE_SETTINGS, gain: Number((0.5 + (i % 20) * 0.1).toFixed(1)) },
        MAX_SCOPE_HISTORY,
      );
    }
    expect(hist.past).toHaveLength(MAX_SCOPE_HISTORY);
    const before = hist.present;
    const undone = undoScopeHistory(hist);
    expect(undone.future).toHaveLength(1);
    expect(redoScopeHistory(undone).present).toEqual(before);
  });

  it("シナリオ 4: 3形式検品表（MD/BOM付CSV数式防御/JSON 0件案内）と重複3方針・異常値補正付きJSON読込", () => {
    const frame = generateGradedSampleFrame({ exposure: 0.1, saturation: 0.1, temperature: 0 });
    const analysis = analyzeVideoScopes(frame.data, frame.width, frame.height);
    const basePresets = loadScopePresets(null);

    const emptyPack = buildScopeJsonPack({
      analysis,
      settings: DEFAULT_SCOPE_SETTINGS,
      presets: basePresets,
    });
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(hasScopeInternalLeak(emptyPack.json)).toBe(false);

    const withCustom = addScopePreset(basePresets, {
      name: "=SUM(1,2)検品",
      memo: "@cmd clip_abc C:\\secret\\file.mov",
      settings: { mode: "parade", showSafeGuides: true, showSkinToneLine: false, gain: 1.7 },
    });

    const md = buildScopeMarkdownReport({
      analysis,
      settings: DEFAULT_SCOPE_SETTINGS,
      presets: withCustom.presets,
    });
    expect(md).toContain("# 映像計器 検品レポート");
    expect(hasScopeInternalLeak(md)).toBe(false);

    const csv = buildScopeCsvReport({
      analysis,
      settings: DEFAULT_SCOPE_SETTINGS,
      presets: withCustom.presets,
    });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,2)検品");
    expect(hasScopeInternalLeak(csv)).toBe(false);

    expect(importScopeJsonPack("{invalid", withCustom.presets, "skip").ok).toBe(false);
    expect(
      importScopeJsonPack(
        JSON.stringify({ schema: "bad", version: 99, presets: [] }),
        withCustom.presets,
        "skip",
      ).ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      schema: SCOPE_PACK_SCHEMA,
      version: SCOPE_PACK_VERSION,
      presets: [
        {
          name: "=SUM(1,2)検品\u0007",
          memo: "更新メモ",
          favorite: true,
          settings: { mode: "invalid", showSafeGuides: "bad", gain: 999 },
        },
        {
          name: "放送納品検品",
          memo: "既定衝突",
          settings: { mode: "waveform", showSafeGuides: true, showSkinToneLine: true, gain: -5 },
        },
      ],
    });

    const skipped = importScopeJsonPack(incoming, withCustom.presets, "skip");
    expect(skipped.skipped).toBe(2);

    const overwritten = importScopeJsonPack(incoming, withCustom.presets, "overwrite");
    expect(overwritten.overwritten).toBe(1);
    expect(overwritten.skipped).toBe(1);
    const updated = overwritten.presets.find((p) => p.name === "=SUM(1,2)検品");
    expect(updated?.memo).toBe("更新メモ");
    expect(updated?.settings.mode).toBe("quad");
    expect(updated?.settings.gain).toBe(3.0);

    const renamed = importScopeJsonPack(incoming, withCustom.presets, "rename");
    expect(renamed.renamed).toBe(2);
    expect(renamed.presets.some((p) => p.name.includes("放送納品検品 (2)"))).toBe(true);
  });
});
