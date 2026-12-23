import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { ParticleLayerPanel } from "../features/timeline/ParticleLayerPanel";
import type { ParticleLayerSpec } from "../features/timeline/particleMath";
import {
  exportParticleRecipesToJson,
  filterAndSortParticleRecipes,
  getParticlePresetStoreSnapshot,
  importParticleRecipesFromJson,
  PARTICLE_PRESET_PACK_SCHEMA,
  PARTICLE_PRESET_STORAGE_KEY,
  particlePresetActions,
} from "../features/timeline/particlePresetStore";
import { getParticleStoreState, particleStoreActions } from "../features/timeline/particleStore";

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

function createStudioStub(playheadMs = 1000, totalDurationMs = 5000): StudioStateController {
  return {
    playheadMs,
    timeline: {
      projectId: "proj-730",
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs,
      activeMixPreset: "full_mix",
      audibleTrackIds: [],
      tracks: [],
      duckingRules: [],
      revision: 1,
    },
  } as unknown as StudioStateController;
}

describe("Issue #730: 雨・紙吹雪パーティクル演出 自作レシピ・層複製・コピー貼付・JSON共有 シナリオ", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    particlePresetActions.resetAllForTests();
    particleStoreActions.reset();
    particleStoreActions.setIpcBridge(null);
  });

  it("シナリオ 1: 自作レシピ保存・メモ・お気に入り先頭固定・検索・選択層反映/新規層追加・削除・永続化復旧", () => {
    const confetti = particleStoreActions.addPreset("confetti", "front", 1000, 4000);
    particleStoreActions.updateLayer(confetti.id, (prev) => ({
      ...prev,
      name: "サビ紙吹雪",
      angleDeg: 22,
      windSpeed: 0.85,
      density: 180,
      sizePx: 16,
      speed: 0.75,
      seed: 777,
      densityOverrides: [{ id: "ov_src_1", startMs: 2500, endMs: 4500, density: 420 }],
    }));
    const sourceLayer = getParticleStoreState().particleLayers[0];

    // 空名・既定名衝突は拒否される
    expect(particlePresetActions.saveRecipe({ name: "   ", layer: sourceLayer }).ok).toBe(false);
    expect(particlePresetActions.saveRecipe({ name: "雨", layer: sourceLayer }).ok).toBe(false);
    expect(particlePresetActions.saveRecipe({ name: "紙吹雪", layer: sourceLayer }).ok).toBe(false);

    // 正常保存 & 重複名拒否
    const savedA = particlePresetActions.saveRecipe({
      name: "クライマックス強風紙吹雪",
      note: "サビ後半で奥と重ねる",
      layer: sourceLayer,
      favorite: true,
    });
    expect(savedA.ok).toBe(true);
    expect(savedA.recipe?.params.densityOverrides).toEqual([
      { offsetStartMs: 1500, offsetEndMs: 3500, density: 420 },
    ]);
    expect(
      particlePresetActions.saveRecipe({ name: "  クライマックス強風紙吹雪 ", layer: sourceLayer })
        .ok,
    ).toBe(false);

    // 2 件目（非お気に入り）
    const rain = particleStoreActions.addPreset("rain", "behind", 0, 3000);
    particlePresetActions.saveRecipe({
      name: "静かな夜の小雨",
      note: "導入カット用",
      layer: rain,
    });

    // 再読込（永続化復元）後も維持、お気に入り先頭固定 & 検索
    particlePresetActions.reloadFromStorage();
    const snap = getParticlePresetStoreSnapshot();
    expect(snap.recipes).toHaveLength(2);
    expect(snap.favoriteIds).toEqual([savedA.recipe?.id]);

    const sorted = filterAndSortParticleRecipes(snap.recipes, snap.favoriteIds, "", false);
    expect(sorted[0].name).toBe("クライマックス強風紙吹雪");
    expect(
      filterAndSortParticleRecipes(snap.recipes, snap.favoriteIds, "サビ", false),
    ).toHaveLength(1);
    expect(filterAndSortParticleRecipes(snap.recipes, snap.favoriteIds, "", true)).toHaveLength(1);

    // 短い雨レイヤー（duration=2500ms）へ反映 → 区間が [1500..2500] へ安全クランプされ元ID・名前・開始時刻維持
    particleStoreActions.updateLayer(rain.id, (prev) => ({
      ...prev,
      startMs: 500,
      durationMs: 2500,
    }));
    const appliedOk = particleStoreActions.applyParamsToLayer(
      rain.id,
      savedA.recipe?.params as NonNullable<typeof savedA.recipe>["params"],
    );
    expect(appliedOk).toBe(true);
    const updatedRain = getParticleStoreState().particleLayers.find((l) => l.id === rain.id);
    expect(updatedRain?.kind).toBe("confetti");
    expect(updatedRain?.startMs).toBe(500);
    expect(updatedRain?.durationMs).toBe(2500);
    expect(updatedRain?.densityOverrides).toHaveLength(1);
    expect(updatedRain?.densityOverrides[0].startMs).toBe(2000);
    expect(updatedRain?.densityOverrides[0].endMs).toBe(3000);
    expect(updatedRain?.densityOverrides[0].id).not.toBe("ov_src_1");

    // Undo で反映前の雨へ復帰
    expect(particleStoreActions.undo()).toBe(true);
    const revertedRain = getParticleStoreState().particleLayers.find((l) => l.id === rain.id);
    expect(revertedRain?.kind).toBe("rain");

    // 破損 JSON と孤立お気に入り ID からの安全復旧
    globalThis.localStorage.setItem(PARTICLE_PRESET_STORAGE_KEY, "{broken-json");
    particlePresetActions.reloadFromStorage();
    expect(getParticlePresetStoreSnapshot().recipes).toHaveLength(0);

    globalThis.localStorage.setItem(
      PARTICLE_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        recipes: [
          {
            id: "keep-1",
            name: "復旧雨",
            note: "",
            params: { kind: "rain", density: 99999, colorHex: "#00b5d8" },
          },
        ],
        favoriteIds: ["keep-1", "orphan-123"],
      }),
    );
    particlePresetActions.reloadFromStorage();
    const recovered = getParticlePresetStoreSnapshot();
    expect(recovered.recipes).toHaveLength(1);
    expect(recovered.recipes[0].params.density).toBe(2000);
    expect(recovered.favoriteIds).toEqual(["keep-1"]);
  });

  it("シナリオ 2: ワンクリック複製・設定コピー＆貼付（ディープコピー・短い層クランプ・Undo・IPCロールバック）", async () => {
    const upsertSpy = vi.fn(async (_layer: ParticleLayerSpec) => true);
    particleStoreActions.setIpcBridge({ upsertParticleLayer: upsertSpy });

    const layerA = particleStoreActions.addPreset("rain", "behind", 1000, 4000);
    particleStoreActions.updateLayer(layerA.id, (prev) => ({
      ...prev,
      density: 120,
      angleDeg: 18,
      densityOverrides: [
        { id: "ov_a_1", startMs: 1500, endMs: 2500, density: 260 },
        { id: "ov_a_2", startMs: 4200, endMs: 4800, density: 500 },
      ],
    }));

    // 複製: 新ID・一意名・新区間ID・ディープコピー
    const duplicated = particleStoreActions.duplicateLayer(layerA.id);
    expect(duplicated).not.toBeNull();
    expect(duplicated?.id).not.toBe(layerA.id);
    expect(duplicated?.name).toContain("コピー");
    expect(duplicated?.densityOverrides).toHaveLength(2);
    expect(duplicated?.densityOverrides[0].id).not.toBe("ov_a_1");
    expect(particleStoreActions.duplicateLayer("missing-id")).toBeNull();

    // 元層変更が複製先に干渉しない
    particleStoreActions.updateLayer(layerA.id, (prev) => ({ ...prev, density: 30 }));
    expect(
      getParticleStoreState().particleLayers.find((l) => l.id === duplicated?.id)?.density,
    ).toBe(120);

    // Undo で戻せる
    expect(particleStoreActions.undo()).toBe(true);
    expect(particleStoreActions.undo()).toBe(true);
    expect(getParticleStoreState().particleLayers).toHaveLength(1);

    // コピーして短い別層（duration=1500ms）へ貼付 → 範囲外 ov_a_2 (offset 3200..3800) は安全除外
    const refreshedA = getParticleStoreState().particleLayers[0];
    const copied = particlePresetActions.copyFromLayer(refreshedA);
    const shortB = particleStoreActions.addPreset("confetti", "front", 0, 1500);
    expect(particleStoreActions.applyParamsToLayer(shortB.id, copied)).toBe(true);
    const pastedB = getParticleStoreState().particleLayers.find((l) => l.id === shortB.id);
    expect(pastedB?.kind).toBe("rain");
    expect(pastedB?.densityOverrides).toHaveLength(1);
    expect(pastedB?.densityOverrides[0].startMs).toBe(500);
    expect(pastedB?.densityOverrides[0].endMs).toBe(1500);

    // IPC 同期失敗時のロールバック
    upsertSpy.mockResolvedValueOnce(false);
    const beforeFailCount = getParticleStoreState().particleLayers.length;
    particleStoreActions.duplicateLayer(shortB.id);
    await Promise.resolve();
    expect(getParticleStoreState().particleLayers).toHaveLength(beforeFailCount);
    expect(getParticleStoreState().lastError).toBeTruthy();
  });

  it("シナリオ 3: JSON レシピパック書出（0件ガード・内部ID非露出）＆重複解決3方針・既定名保護・範囲補正・破損防御", () => {
    expect(exportParticleRecipesToJson([], []).ok).toBe(false);

    const rain = particleStoreActions.addPreset("rain", "behind", 0, 3000);
    particleStoreActions.updateLayer(rain.id, (prev) => ({
      ...prev,
      densityOverrides: [{ id: "ov_secret_99", startMs: 1000, endMs: 2000, density: 200 }],
    }));
    const saved = particlePresetActions.saveRecipe({
      name: "土砂降りシネマ",
      note: "夜外シーン",
      layer: getParticleStoreState().particleLayers[0],
      favorite: true,
    });
    particlePresetActions.saveRecipe({
      name: "祝祭紙吹雪",
      note: "エンディング",
      layer: particleStoreActions.addPreset("confetti", "front", 0, 3000),
    });

    const exported = particlePresetActions.exportToJson();
    expect(exported.ok).toBe(true);
    expect(exported.count).toBe(2);
    expect(exported.json).toContain(PARTICLE_PRESET_PACK_SCHEMA);
    // 内部 ID 非露出
    expect(exported.json).not.toContain('"id"');
    expect(exported.json).not.toContain("particle_");
    expect(exported.json).not.toContain("ov_secret_99");
    expect(exported.json).not.toContain("pr-");
    expect(exported.json).not.toContain(PARTICLE_PRESET_STORAGE_KEY);

    // 破損 JSON / 空配列防御
    expect(importParticleRecipesFromJson("{bad", [], [], "skip").ok).toBe(false);
    expect(importParticleRecipesFromJson(JSON.stringify({ recipes: [] }), [], [], "skip").ok).toBe(
      false,
    );

    const mixedPack = JSON.stringify({
      schema: PARTICLE_PRESET_PACK_SCHEMA,
      version: 1,
      recipes: [
        {
          name: "土砂降りシネマ",
          note: "上書きメモ",
          favorite: false,
          params: {
            kind: "rain",
            depth: "invalid_depth",
            colorHex: "bad-color",
            density: 99999,
            angleDeg: 180,
            densityOverrides: [
              { offsetStartMs: -50, offsetEndMs: 800, density: 300 },
              { offsetStartMs: 900, offsetEndMs: 400, density: 100 },
            ],
          },
        },
        {
          name: "雨",
          note: "既定名テスト",
          params: { kind: "rain", density: 50 },
        },
        {
          name: "不正種別",
          params: { kind: "snow" },
        },
        "invalid-entry",
      ],
    });

    const snap = getParticlePresetStoreSnapshot();
    const skipRes = importParticleRecipesFromJson(
      mixedPack,
      snap.recipes,
      snap.favoriteIds,
      "skip",
    );
    expect(skipRes.skippedCount).toBe(2);
    expect(skipRes.defaultConflictCount).toBe(1);
    expect(skipRes.invalidCount).toBe(2);
    expect(skipRes.sanitizedCount).toBe(1);

    const overwriteRes = importParticleRecipesFromJson(
      mixedPack,
      snap.recipes,
      snap.favoriteIds,
      "overwrite",
    );
    expect(overwriteRes.overwrittenCount).toBe(1);
    expect(overwriteRes.defaultConflictCount).toBe(1);
    expect(overwriteRes.renamedCount).toBe(1);
    const updated = overwriteRes.recipes.find((r) => r.name === "土砂降りシネマ");
    expect(updated?.id).toBe(saved.recipe?.id);
    expect(updated?.note).toBe("上書きメモ");
    expect(updated?.params.depth).toBe("front");
    expect(updated?.params.colorHex).toBe("#bae6fd");
    expect(updated?.params.density).toBe(2000);
    expect(updated?.params.angleDeg).toBe(75);
    expect(updated?.params.densityOverrides).toEqual([
      { offsetStartMs: 0, offsetEndMs: 800, density: 300 },
    ]);
    expect(overwriteRes.favoriteIds).toContain(saved.recipe?.id);

    const renameRes = importParticleRecipesFromJson(
      mixedPack,
      snap.recipes,
      snap.favoriteIds,
      "rename",
    );
    expect(renameRes.renamedCount).toBe(2);
    expect(renameRes.recipes.some((r) => r.name === "土砂降りシネマ (2)")).toBe(true);
    expect(renameRes.recipes.some((r) => r.name === "雨 (2)")).toBe(true);
  });

  it("シナリオ 4: SSR 描画で旧極小文字・内部ID・固定UI色が 0 件、全追加領域が描画される", () => {
    const layer = particleStoreActions.addPreset("confetti", "front", 0, 3000);
    const saved = particlePresetActions.saveRecipe({
      name: "エンディング紙吹雪",
      note: "全体ラスト用",
      layer,
      favorite: true,
    });

    const html = renderToStaticMarkup(
      createElement(ParticleLayerPanel, {
        studio: createStudioStub(0, 3000),
        defaultExchangeOpen: true,
      }),
    );

    expect(html).toContain('data-testid="particle-quick-ops-bar"');
    expect(html).toContain('data-testid="particle-recipes-section"');
    expect(html).toContain('data-testid="particle-exchange-drawer"');
    expect(html).toContain("エンディング紙吹雪");
    expect(html).toContain("全体ラスト用");
    expect(html).not.toContain(saved.recipe?.id ?? "__never__");
    expect(html).not.toContain("text-[9px]");
    expect(html).not.toContain("text-[9.5px]");
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
  });
});
