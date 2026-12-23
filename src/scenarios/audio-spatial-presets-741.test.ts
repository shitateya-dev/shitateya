import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { AudioSpatialPitchPanel } from "../features/audio/AudioSpatialPitchPanel";
import {
  applyBackendReverbPresetToChain,
  applyInteractiveEchoEdit,
  applyInteractivePitchEdit,
  buildPanSweepAutomationLane,
  createDefaultFairlightChain,
} from "../features/audio/audioDspTypes";
import {
  AUDIO_SPATIAL_PRESET_PACK_SCHEMA,
  AUDIO_SPATIAL_PRESET_STORAGE_KEY,
  applyAudioSpatialParamsToChain,
  audioSpatialPresetActions,
  diffAudioSpatialParams,
  exportAudioSpatialPresetsToJson,
  extractAudioSpatialParams,
  filterAndSortAudioSpatialPresets,
  getAudioSpatialPresetStoreSnapshot,
  importAudioSpatialPresetsFromJson,
} from "../features/audio/audioSpatialPresetStore";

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
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("Issue #741: 空間リバーブ・エコー・音程・左右定位 自作設定・コピー貼付・A/B比較・Undo/Redo・JSON共有 シナリオ", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    audioSpatialPresetActions.resetAllForTests();
  });

  it("シナリオ 1: 複合空間設定の保存・お気に入り先頭固定・検索・適用（非空間&timeStretch保持）・既定4残響名保護・永続化復旧", () => {
    let chain = createDefaultFairlightChain();
    chain = applyBackendReverbPresetToChain(chain, "hall");
    chain = applyInteractiveEchoEdit(chain, {
      delayMs: 250,
      feedback: 0.45,
      wetMix: 0.35,
      pingPong: true,
    });
    chain = applyInteractivePitchEdit(chain, -3.5);
    chain = {
      ...chain,
      panAutomation: {
        enabled: true,
        points: [
          { timeMs: 0, value: -0.8, easing: "smooth" },
          { timeMs: 5000, value: 0.2, easing: "linear" },
          { timeMs: 10000, value: 0.9, easing: "ease_out" },
        ],
      },
      pitchTime: { ...chain.pitchTime, timeStretch: 1.25, preservePitch: true },
      eq: { ...chain.eq, enabled: true },
    };

    // 空名・既定 4 残響名衝突拒否
    expect(audioSpatialPresetActions.savePreset({ name: "  ", chain, durationMs: 10000 }).ok).toBe(
      false,
    );
    for (const reserved of ["ルーム", "ホール", "プレート", "アンビエント"]) {
      expect(
        audioSpatialPresetActions.savePreset({ name: reserved, chain, durationMs: 10000 }).ok,
      ).toBe(false);
    }

    const savedA = audioSpatialPresetActions.savePreset({
      name: "回想シーン・柔らか残響",
      note: "モノローグ用・微エコー付き",
      chain,
      durationMs: 10000,
      favorite: true,
    });
    expect(savedA.ok).toBe(true);
    expect(
      audioSpatialPresetActions.savePreset({
        name: "  回想シーン・柔らか残響 ",
        chain,
        durationMs: 10000,
      }).ok,
    ).toBe(false);

    audioSpatialPresetActions.savePreset({
      name: "洞窟・重低音",
      note: "悪役ボイス用",
      chain: createDefaultFairlightChain(),
      durationMs: 10000,
    });

    // 再読込（永続化復元）後も維持、お気に入り先頭固定 & 検索
    audioSpatialPresetActions.reloadFromStorage();
    const snap = getAudioSpatialPresetStoreSnapshot();
    expect(snap.presets).toHaveLength(2);
    expect(snap.favoriteIds).toEqual([savedA.preset?.id]);
    const sorted = filterAndSortAudioSpatialPresets(snap.presets, snap.favoriteIds, "", false);
    expect(sorted[0].name).toBe("回想シーン・柔らか残響");
    expect(
      filterAndSortAudioSpatialPresets(snap.presets, snap.favoriteIds, "モノローグ", false),
    ).toHaveLength(1);
    expect(filterAndSortAudioSpatialPresets(snap.presets, snap.favoriteIds, "", true)).toHaveLength(
      1,
    );

    // 別トラック（尺 4000ms, timeStretch=1.5）へ適用 → 非空間&timeStretch保持、パン点が 4000ms に安全クランプ
    const target = createDefaultFairlightChain();
    const targetWithCustom = {
      ...target,
      eq: { ...target.eq, enabled: false },
      pitchTime: { ...target.pitchTime, timeStretch: 1.5, preservePitch: false },
    };
    const applied = applyAudioSpatialParamsToChain(
      targetWithCustom,
      savedA.preset?.params as NonNullable<typeof savedA.preset>["params"],
      4000,
    );
    expect(applied.eq.enabled).toBe(false);
    expect(applied.pitchTime.timeStretch).toBe(1.5);
    expect(applied.pitchTime.preservePitch).toBe(false);
    expect(applied.spatial.reverb.backendPreset).toBe("hall");
    expect(applied.spatial.delay.pingPong).toBe(true);
    expect(applied.pitchTime.pitchSemitones).toBeCloseTo(-3.5, 2);
    expect(applied.panAutomation.points.every((p) => p.timeMs <= 4000)).toBe(true);

    // 破損 JSON & 孤立お気に入り ID 復旧
    globalThis.localStorage.setItem(AUDIO_SPATIAL_PRESET_STORAGE_KEY, "{broken-json");
    audioSpatialPresetActions.reloadFromStorage();
    expect(getAudioSpatialPresetStoreSnapshot().presets).toHaveLength(0);

    globalThis.localStorage.setItem(
      AUDIO_SPATIAL_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: [
          {
            id: "keep-1",
            name: "復旧残響",
            note: "",
            params: { reverb: { enabled: true, wetMix: 9, decaySec: 99 } },
          },
        ],
        favoriteIds: ["keep-1", "orphan-999"],
      }),
    );
    audioSpatialPresetActions.reloadFromStorage();
    const recovered = getAudioSpatialPresetStoreSnapshot();
    expect(recovered.presets).toHaveLength(1);
    expect(recovered.presets[0].params.reverb.wetMix).toBe(1);
    expect(recovered.presets[0].params.reverb.decaySec).toBe(6);
    expect(recovered.favoriteIds).toEqual(["keep-1"]);
  });

  it("シナリオ 2: トラック横断コピー＆貼付（ディープコピー・尺クランプ）および A/B 差異項目数計算", () => {
    const trackB = createDefaultFairlightChain();
    expect(audioSpatialPresetActions.pasteOntoChain(trackB, 4000)).toBeNull();

    let trackA = createDefaultFairlightChain();
    trackA = applyBackendReverbPresetToChain(trackA, "plate");
    trackA = {
      ...trackA,
      panAutomation: buildPanSweepAutomationLane("left_to_right", 10000),
    };
    audioSpatialPresetActions.copyFromChain(trackA, 10000);

    const pasted = audioSpatialPresetActions.pasteOntoChain(trackB, 4000);
    expect(pasted).not.toBeNull();
    expect(pasted?.spatial.reverb.backendPreset).toBe("plate");
    expect(pasted?.panAutomation.points.every((pt) => pt.timeMs <= 4000)).toBe(true);

    // 貼付後の配列変更がクリップボードへ干渉しない
    pasted?.panAutomation.points.push({ timeMs: 2000, value: 0.5, easing: "linear" });
    expect(getAudioSpatialPresetStoreSnapshot().clipboard?.panAutomation.points).toHaveLength(2);

    const diff = diffAudioSpatialParams(
      extractAudioSpatialParams(createDefaultFairlightChain(), 10000),
      extractAudioSpatialParams(trackA, 10000),
    );
    expect(diff.length).toBeGreaterThanOrEqual(4);
  });

  it("シナリオ 3: JSON 書出（0件ガード・内部ID非露出）と重複解決3方針・既定名保護・範囲補正・破損防御", () => {
    expect(exportAudioSpatialPresetsToJson([], []).ok).toBe(false);

    let hallChain = createDefaultFairlightChain();
    hallChain = applyBackendReverbPresetToChain(hallChain, "hall");
    const saved = audioSpatialPresetActions.savePreset({
      name: "劇場ホール演出",
      note: "大舞台向け",
      chain: hallChain,
      durationMs: 8000,
      favorite: true,
    });
    audioSpatialPresetActions.savePreset({
      name: "電話越しボイス",
      note: "回想会話",
      chain: applyInteractiveEchoEdit(createDefaultFairlightChain(), {
        delayMs: 180,
        wetMix: 0.25,
      }),
      durationMs: 8000,
    });

    const exported = audioSpatialPresetActions.exportToJson();
    expect(exported.ok).toBe(true);
    expect(exported.count).toBe(2);
    expect(exported.json).toContain(AUDIO_SPATIAL_PRESET_PACK_SCHEMA);
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("sp-");
    expect(exported.json).not.toContain(AUDIO_SPATIAL_PRESET_STORAGE_KEY);

    expect(importAudioSpatialPresetsFromJson("{bad", [], [], "skip").ok).toBe(false);
    expect(
      importAudioSpatialPresetsFromJson(JSON.stringify({ presets: [] }), [], [], "skip").ok,
    ).toBe(false);

    const mixedPack = JSON.stringify({
      schema: AUDIO_SPATIAL_PRESET_PACK_SCHEMA,
      version: 1,
      presets: [
        {
          name: "劇場ホール演出",
          note: "共有上書き版",
          favorite: false,
          params: {
            reverb: { enabled: true, wetMix: 5, decaySec: 99, preDelayMs: -10 },
            delay: { enabled: true, delayMs: 9999, feedback: 2 },
            pitch: { enabled: true, pitchSemitones: 50 },
            panAutomation: { enabled: true, points: [{ timeMs: -50, value: 9 }] },
          },
        },
        {
          name: "ホール",
          note: "既定残響衝突",
          params: { reverb: { enabled: true, wetMix: 0.4 } },
        },
        { name: "壊れた項目", params: {} },
        "not-an-object",
      ],
    });

    const snap = getAudioSpatialPresetStoreSnapshot();
    const skipRes = importAudioSpatialPresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "skip",
    );
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.defaultConflictCount).toBe(1);
    expect(skipRes.invalidCount).toBe(2);
    expect(skipRes.sanitizedCount).toBe(1);

    const overwriteRes = importAudioSpatialPresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "overwrite",
    );
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.defaultConflictCount).toBe(1);
    expect(overwriteRes.renamedCount).toBe(1);
    const updated = overwriteRes.presets.find((p) => p.name === "劇場ホール演出");
    expect(updated?.id).toBe(saved.preset?.id);
    expect(updated?.note).toBe("共有上書き版");
    expect(updated?.params.reverb.wetMix).toBe(1);
    expect(updated?.params.reverb.decaySec).toBe(6);
    expect(updated?.params.reverb.preDelayMs).toBe(0);
    expect(updated?.params.delay.delayMs).toBe(1500);
    expect(updated?.params.delay.feedback).toBe(0.85);
    expect(updated?.params.pitch.pitchSemitones).toBe(12);
    expect(updated?.params.panAutomation.points).toEqual([
      { timeMs: 0, value: 1, easing: "linear" },
    ]);
    expect(overwriteRes.favoriteIds).toContain(saved.preset?.id);

    const renameRes = importAudioSpatialPresetsFromJson(
      mixedPack,
      snap.presets,
      snap.favoriteIds,
      "rename",
    );
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.presets.some((p) => p.name === "劇場ホール演出 (2)")).toBe(true);
    expect(renameRes.presets.some((p) => p.name === "ホール (2)")).toBe(true);
  });

  it("シナリオ 4: SSR 描画で旧極小文字・固定UI色・内部IDが 0 件、全追加領域が描画される", () => {
    const chain = applyBackendReverbPresetToChain(createDefaultFairlightChain(), "hall");
    const saved = audioSpatialPresetActions.savePreset({
      name: "夕景ナレーション残響",
      note: "柔らかめ",
      chain,
      durationMs: 10000,
      favorite: true,
    });

    const html = renderToStaticMarkup(
      createElement(AudioSpatialPitchPanel, {
        chain,
        durationMs: 10000,
        defaultOpen: true,
        defaultExchangeOpen: true,
        onChangeChain: () => {},
      }),
    );

    expect(html).toContain('data-testid="spatial-quick-ops-bar"');
    expect(html).toContain('data-testid="spatial-custom-presets-section"');
    expect(html).toContain('data-testid="spatial-exchange-drawer"');
    expect(html).toContain("夕景ナレーション残響");
    expect(html).not.toContain(saved.preset?.id ?? "__never__");
    expect(html).not.toMatch(/text-\[(?:[0-9]|8\.5|9\.5)px\]/);
    expect(html).not.toContain("ring-[#a78bfa]");
    expect(html).not.toContain("ring-[#38bdf8]");
    expect(html).not.toContain("ring-[#f59e0b]");
    expect(html).not.toContain("accent-[#3fb97a]");
  });
});
