import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StoryboardAnimaticMonitor } from "../features/storyboard/StoryboardAnimaticMonitor";
import {
  ANIMATIC_PRESET_PACK_SCHEMA,
  ANIMATIC_PRESET_PACK_VERSION,
  BUILTIN_ANIMATIC_PRESETS,
  clampPlaybackSpeed,
  compareAnimaticSlots,
  createAnimaticHistory,
  DEFAULT_ANIMATIC_SETTINGS,
  deleteCustomAnimaticPreset,
  exportAnimaticPresetPackJson,
  exportAnimaticQueueCsv,
  exportAnimaticQueueMarkdown,
  filterAndSortAnimaticPresets,
  hasAnimaticLeak,
  importAnimaticPresetPackJson,
  loadAnimaticPresets,
  MAX_ANIMATIC_HISTORY,
  pushAnimaticHistory,
  redoAnimaticHistory,
  sanitizeAnimaticSettings,
  sanitizeCsvFormulaCell,
  saveAnimaticPresets,
  saveCustomAnimaticPreset,
  toggleAnimaticPresetFavorite,
  undoAnimaticHistory,
} from "../features/storyboard/storyboardAnimaticPresetStore";
import {
  createDefaultStoryboardCuts,
  createStoryboardCut,
} from "../features/storyboard/storyboardEngine";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("Issue #1129: 仮再生モニターのテーマ連動配色・試写基準管理・比較・キューシート共有", () => {
  it("シナリオ1: 直書きhex 30箇所・text-muted 2箇所・disabled:opacity-* の完全撤去と既存 testid 維持", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/features/storyboard/StoryboardAnimaticMonitor.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toContain("--text-muted");
    expect(src).not.toContain("text-white");
    expect(src).not.toContain("--tone-red-");
    expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-/);
    expect(src).not.toMatch(/disabled:opacity-\d+/);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);

    const html = renderToStaticMarkup(
      createElement(StoryboardAnimaticMonitor, {
        cuts: createDefaultStoryboardCuts(),
        fps: 30,
        playheadMs: 0,
        isPlaying: false,
        loopPlayback: false,
        onSetPlayheadMs: () => {},
        onTogglePlayback: () => {},
        onSetIsPlaying: () => {},
        onStepCut: () => {},
        onSetLoopPlayback: () => {},
        onSelectCut: () => {},
      }),
    );
    expect(html).toContain("animatic-stage-viewport");
    expect(html).toContain("animatic-history-badge");
    expect(html).not.toContain("重複時の扱い");
  });

  it("シナリオ2: 既定試写基準3件保護、独自保存・★先頭固定・検索・永続化・削除・速度クランプ・破損復旧", () => {
    const storage = createMemoryStorage();
    const initial = loadAnimaticPresets("anm-1129", storage);
    expect(initial).toHaveLength(3);
    expect(deleteCustomAnimaticPreset(initial, BUILTIN_ANIMATIC_PRESETS[0].id).deleted).toBe(false);
    expect(
      saveCustomAnimaticPreset(initial, { name: "   ", settings: DEFAULT_ANIMATIC_SETTINGS }).saved,
    ).toBeNull();

    expect(clampPlaybackSpeed(10)).toBe(2);
    expect(clampPlaybackSpeed(0.1)).toBe(0.5);
    expect(clampPlaybackSpeed(Number.NaN)).toBe(1);

    const saved = saveCustomAnimaticPreset(initial, {
      name: "監督試写 cut_abc",
      memo: "パス /home/dev/cue.csv",
      settings: sanitizeAnimaticSettings({
        playbackSpeed: 99,
        loopPlayback: true,
        showInfoOverlay: false,
        showDialogueOverlay: true,
      }),
    });
    const savedPreset = saved.saved;
    expect(savedPreset).not.toBeNull();
    if (!savedPreset) throw new Error("savedPreset must exist");
    expect(hasAnimaticLeak(savedPreset.name)).toBe(false);
    expect(hasAnimaticLeak(savedPreset.memo)).toBe(false);
    expect(savedPreset.settings.playbackSpeed).toBe(2);

    const fav = toggleAnimaticPresetFavorite(saved.presets, savedPreset.id);
    saveAnimaticPresets(fav, "anm-1129", storage);
    const reloaded = loadAnimaticPresets("anm-1129", storage);
    const sorted = filterAndSortAnimaticPresets(reloaded, "");
    expect(sorted[0].id).toBe(savedPreset.id);
    expect(sorted[0].favorite).toBe(true);
    expect(filterAndSortAnimaticPresets(reloaded, "監督試写")).toHaveLength(1);
    expect(deleteCustomAnimaticPreset(reloaded, savedPreset.id).deleted).toBe(true);

    storage.setItem("anm-corrupt", "{bad json");
    expect(loadAnimaticPresets("anm-corrupt", storage)).toHaveLength(3);
  });

  it("シナリオ3: 専用 50 手 Undo/Redo・重複抑止・2 案 A/B 比較（時刻差・カット差）", () => {
    let history = createAnimaticHistory({ settings: DEFAULT_ANIMATIC_SETTINGS, playheadMs: 0 });
    expect(
      pushAnimaticHistory(history, { settings: DEFAULT_ANIMATIC_SETTINGS, playheadMs: 0 }).past,
    ).toHaveLength(0);

    for (let i = 1; i <= 55; i += 1) {
      history = pushAnimaticHistory(history, {
        settings: DEFAULT_ANIMATIC_SETTINGS,
        playheadMs: i * 100,
      });
    }
    expect(history.past).toHaveLength(MAX_ANIMATIC_HISTORY);
    history = undoAnimaticHistory(history);
    expect(history.present.playheadMs).toBe(5400);
    history = redoAnimaticHistory(history);
    expect(history.present.playheadMs).toBe(5500);

    const diff = compareAnimaticSlots(
      {
        settings: BUILTIN_ANIMATIC_PRESETS[0].settings,
        playheadMs: 0,
        activeCutCode: "C-001",
        capturedAt: "22:30",
      },
      {
        settings: BUILTIN_ANIMATIC_PRESETS[2].settings,
        playheadMs: 4000,
        activeCutCode: "C-002",
        capturedAt: "22:31",
      },
    );
    expect(diff.diffCount).toBe(4);
    expect(diff.items.map((i) => i.label)).toEqual([
      "試写速度",
      "ループ",
      "情報表示",
      "字幕表示",
      "再生位置",
      "注目カット",
    ]);
  });

  it("シナリオ4: 3 形式キューシート＆試写基準パック共有（0 件警告・重複 3 方針・数式防御）", () => {
    const base = loadAnimaticPresets("anm-empty", createMemoryStorage());
    const emptyPack = exportAnimaticPresetPackJson(base);
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(JSON.parse(emptyPack.json).schema).toBe(ANIMATIC_PRESET_PACK_SCHEMA);
    expect(JSON.parse(emptyPack.json).version).toBe(ANIMATIC_PRESET_PACK_VERSION);

    expect(importAnimaticPresetPackJson("{bad", base, "skip").ok).toBe(false);
    expect(
      importAnimaticPresetPackJson(
        JSON.stringify({ schema: "wrong", version: 1, presets: [] }),
        base,
        "skip",
      ).ok,
    ).toBe(false);

    const packJson = JSON.stringify({
      schema: ANIMATIC_PRESET_PACK_SCHEMA,
      version: ANIMATIC_PRESET_PACK_VERSION,
      exportedAt: "2026-12-23T00:00:00.000Z",
      presets: [
        {
          name: "通常等倍通し試写",
          memo: "既定保護",
          favorite: true,
          settings: {
            playbackSpeed: 2,
            loopPlayback: true,
            showInfoOverlay: false,
            showDialogueOverlay: false,
          },
        },
        {
          name: "音声合わせ確認 ver_99",
          memo: "パス /Users/dev/x.csv",
          favorite: true,
          settings: {
            playbackSpeed: 0.75,
            loopPlayback: true,
            showInfoOverlay: true,
            showDialogueOverlay: true,
          },
        },
      ],
    });

    const skipRes = importAnimaticPresetPackJson(packJson, base, "skip");
    expect(skipRes.ok).toBe(true);
    expect(skipRes.imported).toBe(1);
    expect(skipRes.skipped).toBe(1);

    const overwriteRes = importAnimaticPresetPackJson(packJson, skipRes.presets, "overwrite");
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.overwritten).toBe(1);
    expect(overwriteRes.renamed).toBe(1);
    expect(
      overwriteRes.presets.find((p) => p.id === BUILTIN_ANIMATIC_PRESETS[0].id)?.settings
        .playbackSpeed,
    ).toBe(1);

    const renameRes = importAnimaticPresetPackJson(packJson, skipRes.presets, "rename");
    expect(renameRes.ok).toBe(true);
    expect(renameRes.renamed).toBe(2);

    expect(sanitizeCsvFormulaCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    const cut = createStoryboardCut({
      cutId: "cut_secret_99",
      cutCode: "C-888",
      title: "テスト",
      durationMs: 3000,
      dialogue: "=HYPERLINK('x')",
      directionNotes: "+123",
    });
    const md = exportAnimaticQueueMarkdown([cut], 30, skipRes.presets);
    const csv = exportAnimaticQueueCsv([cut], 30, skipRes.presets);
    expect(md).toContain("# アニマティック試写キューシート");
    expect(hasAnimaticLeak(md)).toBe(false);
    expect(csv).toContain("'=HYPERLINK('x')");
    expect(csv).toContain("'+123");
    expect(hasAnimaticLeak(csv)).toBe(false);
  });
});
