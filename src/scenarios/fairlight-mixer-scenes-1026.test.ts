import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FairlightMixerConsole } from "../features/audio/FairlightMixerConsole";
import {
  createDefaultFairlightMixerState,
  updateBusStrip,
} from "../features/audio/fairlightMixerModel";
import {
  addMixerScene,
  BUILT_IN_MIXER_SCENES,
  buildMixerCsvReport,
  buildMixerJsonPack,
  buildMixerMarkdownReport,
  captureMixerSnapshot,
  computeMixerAbDiff,
  createMixerHistory,
  deleteMixerScene,
  extractPayloadFromMixerState,
  filterAndSortMixerScenes,
  hasMixerInternalLeak,
  importMixerJsonPack,
  loadMixerScenes,
  MAX_MIXER_HISTORY,
  MIXER_PACK_SCHEMA,
  MIXER_PACK_VERSION,
  MIXER_SCENES_STORAGE_KEY,
  type MixerStorageLike,
  pushMixerHistory,
  redoMixerHistory,
  saveMixerScenes,
  toggleFavoriteMixerScene,
  undoMixerHistory,
} from "../features/audio/fairlightMixerScenesStore";

function makeMemoryStorage(): MixerStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe("Issue #1026: ミキサーコンソールの10px目盛・配色統一・独自シーン・2案比較・バランス表共有", () => {
  it("シナリオ 1: 極小8px文字・固定暗色パンつまみ・meter-well-bg・裸hover:brightnessを撤去し禁則違反ゼロで描画する", () => {
    const html = renderToStaticMarkup(createElement(FairlightMixerConsole, {}));
    expect(html).toContain('data-testid="mixer-scenes-ops-bar"');
    expect(html).not.toContain("text-[8px]");
    expect(html).not.toContain("#14161a");
    expect(html).not.toContain("#1b1e24");
    expect(html).not.toContain("var(--meter-well-bg)");
    expect(html).not.toContain("text-[var(--text-muted)]");
    expect(html).not.toContain("opacity-50");
    expect(html).not.toContain("opacity-80");
    expect(html).toContain("disabled:opacity-100");
    expect(html).not.toContain("重複時の扱い");
    expect(hasMixerInternalLeak(html)).toBe(false);

    const src = readFileSync(
      resolve(process.cwd(), "src/features/audio/FairlightMixerConsole.tsx"),
      "utf8",
    );
    expect(src).not.toContain("text-[8px]");
    expect(src).not.toContain("#14161a");
    expect(src).not.toContain("#1b1e24");
    expect(src).not.toContain("meter-well-bg");
    expect(src).not.toContain("text-[var(--text-muted)]");
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect((src.match(/重複時の扱い/g) ?? []).length).toBe(1);
  });

  it("シナリオ 2: 既定4シーンの誤削除・上書きを保護し、独自シーンの永続化・破損復旧・★先頭固定・検索が機能する", () => {
    const storage = makeMemoryStorage();
    const initial = loadMixerScenes(storage);
    expect(initial).toHaveLength(BUILT_IN_MIXER_SCENES.length);

    const baseState = createDefaultFairlightMixerState();
    const payload = extractPayloadFromMixerState(baseState);
    expect(
      addMixerScene(initial, { name: "放送標準バランス", memo: "上書き試行", payload }).ok,
    ).toBe(false);
    expect(deleteMixerScene(initial, initial[0].id).ok).toBe(false);

    const added1 = addMixerScene(initial, {
      name: "対談BGM控えめ",
      memo: "収録後バランス wb_secret_1 /home/user/mix.wav",
      payload,
    });
    const added2 = addMixerScene(added1.scenes, {
      name: "ライブ効果音重視",
      memo: "インパクト強調設定",
      payload,
    });
    const saved1 = added2.scenes.find((s) => s.name === "対談BGM控えめ");
    expect(saved1?.memo).not.toContain("wb_secret_1");
    expect(saved1?.memo).not.toContain("/home/user/");

    const pinned = toggleFavoriteMixerScene(added2.scenes, added1.affectedId ?? "");
    expect(saveMixerScenes(pinned.scenes, storage)).toBe(true);

    const reloaded = loadMixerScenes(storage);
    expect(filterAndSortMixerScenes(reloaded, "")[0].name).toBe("対談BGM控えめ");
    expect(filterAndSortMixerScenes(reloaded, "ライブ効果音")).toHaveLength(1);
    expect(deleteMixerScene(reloaded, added2.affectedId ?? "").ok).toBe(true);

    storage.setItem(MIXER_SCENES_STORAGE_KEY, "{broken");
    expect(loadMixerScenes(storage)).toHaveLength(BUILT_IN_MIXER_SCENES.length);
  });

  it("シナリオ 3: コンソール全体2案（A/B）比較差分と最大50段階の専用履歴が正しく動作する", () => {
    const stateA = createDefaultFairlightMixerState();
    const stateB = updateBusStrip(stateA, "bgm", { gainDb: -8, pan: 20 });
    const snapA = captureMixerSnapshot("案A", stateA);
    const snapB = captureMixerSnapshot("案B", stateB);

    const diff = computeMixerAbDiff(snapA, snapB);
    expect(diff).not.toBeNull();
    expect(diff?.busDiffCount).toBe(1);
    expect(diff?.changedCount).toBeGreaterThanOrEqual(1);
    expect(computeMixerAbDiff(snapA, null)).toBeNull();

    let hist = createMixerHistory(stateA);
    hist = pushMixerHistory(hist, stateA);
    expect(hist.past).toHaveLength(0);
    for (let i = 1; i <= 55; i++) {
      hist = pushMixerHistory(
        hist,
        updateBusStrip(stateA, "dialogue", { gainDb: (i % 12) - 4 }),
        MAX_MIXER_HISTORY,
      );
    }
    expect(hist.past).toHaveLength(MAX_MIXER_HISTORY);
    const before = hist.present;
    const undone = undoMixerHistory(hist);
    expect(undone.future).toHaveLength(1);
    expect(redoMixerHistory(undone).present).toEqual(before);
  });

  it("シナリオ 4: 3形式バランス表（MD/BOM付CSV数式防御/JSON 0件案内）と重複3方針・異常値補正付きJSON読込", () => {
    const state = createDefaultFairlightMixerState();
    const baseScenes = loadMixerScenes(null);
    const emptyPack = buildMixerJsonPack({ state, scenes: baseScenes });
    expect(emptyPack.customCount).toBe(0);
    expect(emptyPack.warning).toContain("0 件");
    expect(hasMixerInternalLeak(emptyPack.json)).toBe(false);

    const withCustom = addMixerScene(baseScenes, {
      name: "=SUM(1,2)シーン",
      memo: "@cmd track_abc C:\\secret\\a.wav",
      payload: extractPayloadFromMixerState(state),
    });

    const md = buildMixerMarkdownReport({ state, scenes: withCustom.scenes });
    expect(md).toContain("# ミキサーコンソール バランス表");
    expect(hasMixerInternalLeak(md)).toBe(false);

    const csv = buildMixerCsvReport({ state, scenes: withCustom.scenes });
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=SUM(1,2)シーン");
    expect(hasMixerInternalLeak(csv)).toBe(false);

    expect(importMixerJsonPack("{broken", withCustom.scenes, "skip").ok).toBe(false);
    expect(
      importMixerJsonPack(
        JSON.stringify({ schema: "bad", version: 99, scenes: [] }),
        withCustom.scenes,
        "skip",
      ).ok,
    ).toBe(false);

    const incoming = JSON.stringify({
      schema: MIXER_PACK_SCHEMA,
      version: MIXER_PACK_VERSION,
      scenes: [
        {
          name: "=SUM(1,2)シーン\u0007",
          memo: "更新メモ",
          favorite: true,
          payload: {
            buses: {
              dialogue: { gainDb: 999, pan: -999 },
              bgm: { gainDb: -999, pan: 500 },
              sfx: { gainDb: 0, pan: 0 },
              master: { gainDb: 0, pan: 0 },
            },
            ducking: {
              enabled: true,
              maxReductionDb: 999,
              thresholdDb: -200,
              attackMs: 1,
              releaseMs: 99999,
            },
          },
        },
        {
          name: "放送標準バランス",
          memo: "既定衝突",
          payload: extractPayloadFromMixerState(state),
        },
      ],
    });

    const skipped = importMixerJsonPack(incoming, withCustom.scenes, "skip");
    expect(skipped.skipped).toBe(2);

    const overwritten = importMixerJsonPack(incoming, withCustom.scenes, "overwrite");
    expect(overwritten.overwritten).toBe(1);
    expect(overwritten.skipped).toBe(1);
    const updated = overwritten.scenes.find((s) => s.name === "=SUM(1,2)シーン");
    expect(updated?.memo).toBe("更新メモ");
    expect(updated?.payload.buses.dialogue.gainDb).toBe(12);
    expect(updated?.payload.buses.dialogue.pan).toBe(-100);
    expect(updated?.payload.buses.bgm.gainDb).toBe(-60);
    expect(updated?.payload.buses.bgm.pan).toBe(100);
    expect(updated?.payload.ducking.maxReductionDb).toBe(24);
    expect(updated?.payload.ducking.thresholdDb).toBe(-48);
    expect(updated?.payload.ducking.attackMs).toBe(5);
    expect(updated?.payload.ducking.releaseMs).toBe(1500);

    const renamed = importMixerJsonPack(incoming, withCustom.scenes, "rename");
    expect(renamed.renamed).toBe(2);
    expect(renamed.scenes.some((s) => s.name.includes("放送標準バランス (2)"))).toBe(true);
  });
});
