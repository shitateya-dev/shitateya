import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import {
  countActiveFavoritesForIds,
  deleteCameraBookmark,
  deleteCustomLightingRig,
  exportScene3DRigPackJson,
  filterAndSortCameraBookmarks,
  filterAndSortCustomLightingRigs,
  importScene3DRigPackJson,
  loadScene3DRigPresetState,
  SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY,
  SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY,
  SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY,
  saveCameraBookmark,
  saveCustomLightingRig,
  saveScene3DRigPresetState,
  toggleScene3DRigFavorite,
} from "../features/scene3d/scene3dRigPresetStore";
import {
  buildScene3DSpecCsv,
  buildScene3DSpecMarkdown,
} from "../features/scene3d/scene3dSpecExchangeEngine";
import { getScene3DState, scene3dActions } from "../features/scene3d/scene3dStore";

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
      map.set(key, String(value));
    },
  };
}

describe("Issue #729: 3D 空間スタジオのカメラ構図・照明リグ・構成仕様書・JSON 共有", () => {
  beforeEach(() => {
    scene3dActions.reset();
  });

  it("シナリオ 1: 自作カメラ構図ブックマークの保存・お気に入り固定/孤立除外・検索・切替 Undo・削除・破損復旧", () => {
    const storage = createMemoryStorage();
    let state = loadScene3DRigPresetState(storage);
    expect(state.cameraBookmarks).toHaveLength(0);

    // 初期カメラを退避してから独自構図へ変更
    const initialCamera = getScene3DState().camera;
    scene3dActions.updateCamera({
      yawDeg: -24,
      pitchDeg: 18,
      distance: 4.5,
      fovDeg: 35,
      target: { x: 0.4, y: 1.1, z: -0.2 },
    });
    scene3dActions.updateDof({ enabled: true, focusDistance: 4.5, focusRange: 0.9, blurRadius: 8 });
    const heroState = getScene3DState();

    // 負の検証: 空名 / 空白のみ
    expect(
      saveCameraBookmark(state, { name: "   ", camera: heroState.camera, dof: heroState.dof }).ok,
    ).toBe(false);

    const savedA = saveCameraBookmark(state, {
      name: "正面ヒーロー",
      memo: "商品メインカット",
      camera: heroState.camera,
      dof: heroState.dof,
    });
    expect(savedA.ok).toBe(true);
    if (!savedA.ok) return;
    state = savedA.state;

    // 負の検証: 重複名（前後空白含む）
    expect(
      saveCameraBookmark(state, {
        name: "  正面ヒーロー  ",
        camera: heroState.camera,
        dof: heroState.dof,
      }).ok,
    ).toBe(false);

    // 2件目保存 & お気に入り固定
    const savedB = saveCameraBookmark(state, {
      name: "Top Macro",
      memo: "ロゴ寄り",
      camera: { ...heroState.camera, pitchDeg: 72, distance: 3.1, fovDeg: 28 },
      dof: { ...heroState.dof, blurRadius: 12 },
    });
    expect(savedB.ok).toBe(true);
    if (!savedB.ok) return;
    state = savedB.state;
    expect(
      saveCameraBookmark(state, {
        name: "top macro",
        camera: heroState.camera,
        dof: heroState.dof,
      }).ok,
    ).toBe(false);

    state = toggleScene3DRigFavorite(state, savedB.bookmark.id);
    expect(countActiveFavoritesForIds(state.cameraBookmarks, state.favoriteIds)).toBe(1);
    expect(filterAndSortCameraBookmarks(state, "", false)[0]?.name).toBe("Top Macro");
    expect(filterAndSortCameraBookmarks(state, "メインカット", false).map((b) => b.name)).toEqual([
      "正面ヒーロー",
    ]);

    // 永続化 & 孤立お気に入り ID 除外
    saveScene3DRigPresetState(state, storage);
    storage.setItem(
      SCENE3D_RIG_FAVORITE_IDS_STORAGE_KEY,
      JSON.stringify([savedB.bookmark.id, "s3dc_orphan_deleted"]),
    );
    const reloaded = loadScene3DRigPresetState(storage);
    expect(reloaded.cameraBookmarks).toHaveLength(2);
    expect(countActiveFavoritesForIds(reloaded.cameraBookmarks, reloaded.favoriteIds)).toBe(1);

    // ディープコピー確認 & 既存 Undo 1 操作復帰
    const mutableBookmark = savedA.bookmark;
    mutableBookmark.camera.target.x = 999;
    expect(state.cameraBookmarks.find((b) => b.id === savedA.bookmark.id)?.camera.target.x).toBe(
      0.4,
    );

    scene3dActions.updateCamera({
      yawDeg: initialCamera.yawDeg,
      pitchDeg: initialCamera.pitchDeg,
      distance: initialCamera.distance,
      fovDeg: initialCamera.fovDeg,
      target: initialCamera.target,
    });
    scene3dActions.updateDof({ enabled: false, blurRadius: 0 });

    const beforeApply = getScene3DState();
    const storedA = reloaded.cameraBookmarks.find((b) => b.name === "正面ヒーロー");
    if (!storedA) throw new Error("missing bookmark");
    scene3dActions.applyCameraBookmarkSnapshot(storedA.name, storedA.camera, storedA.dof);
    expect(getScene3DState().camera.fovDeg).toBe(35);
    expect(getScene3DState().dof.enabled).toBe(true);

    expect(scene3dActions.undo()).toBe(true);
    expect(getScene3DState().camera.fovDeg).toBe(beforeApply.camera.fovDeg);
    expect(getScene3DState().dof.enabled).toBe(false);

    // 削除時にお気に入りからも除外
    const afterDelete = deleteCameraBookmark(reloaded, savedB.bookmark.id);
    expect(afterDelete.cameraBookmarks).toHaveLength(1);
    expect(countActiveFavoritesForIds(afterDelete.cameraBookmarks, afterDelete.favoriteIds)).toBe(
      0,
    );

    // 破損ストレージ復旧
    storage.setItem(SCENE3D_CAMERA_BOOKMARKS_STORAGE_KEY, "{broken");
    expect(loadScene3DRigPresetState(storage).cameraBookmarks).toEqual([]);
  });

  it("シナリオ 2: 自作スタジオ照明リグの保存・お気に入り・検索・適用 Undo・既定5種保護", () => {
    const storage = createMemoryStorage();
    let state = loadScene3DRigPresetState(storage);

    scene3dActions.setLightingRig("neon_cyber");
    scene3dActions.updateDirectionalLight({ intensity: 2.2 });
    scene3dActions.updateEnvironment({ floorReflection: 0.45, rimLightIntensity: 0.9 });
    const tuned = getScene3DState();

    // 負の検証: 空名 / 既定 5 種ラベル・短縮名衝突
    expect(
      saveCustomLightingRig(state, {
        name: "",
        baseRigId: tuned.lightingRigId,
        useCustomLighting: tuned.useCustomLighting,
        lighting: tuned.lighting,
        environment: tuned.environment,
      }).ok,
    ).toBe(false);
    expect(
      saveCustomLightingRig(state, {
        name: "3点スタジオ照明",
        baseRigId: tuned.lightingRigId,
        useCustomLighting: tuned.useCustomLighting,
        lighting: tuned.lighting,
        environment: tuned.environment,
      }).ok,
    ).toBe(false);
    expect(
      saveCustomLightingRig(state, {
        name: "ネオン",
        baseRigId: tuned.lightingRigId,
        useCustomLighting: tuned.useCustomLighting,
        lighting: tuned.lighting,
        environment: tuned.environment,
      }).ok,
    ).toBe(false);

    const saved = saveCustomLightingRig(state, {
      name: "商品金属リム強め",
      memo: "金属ロゴ向け",
      baseRigId: tuned.lightingRigId,
      useCustomLighting: tuned.useCustomLighting,
      lighting: tuned.lighting,
      environment: tuned.environment,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    state = toggleScene3DRigFavorite(saved.state, saved.rig.id);
    expect(filterAndSortCustomLightingRigs(state, "ネオン", false).map((r) => r.name)).toEqual([
      "商品金属リム強め",
    ]);

    // 既定照明を deleteCustomLightingRig へ渡しても既存状態は不変（保護）
    expect(deleteCustomLightingRig(state, "three_point")).toBe(state);

    // 切替 → 適用 → Undo で直前照明へ復帰
    scene3dActions.setLightingRig("high_key_white");
    expect(getScene3DState().lightingRigId).toBe("high_key_white");
    scene3dActions.applyCustomLightingRigSnapshot(
      saved.rig.name,
      saved.rig.baseRigId,
      saved.rig.useCustomLighting,
      saved.rig.lighting,
      saved.rig.environment,
    );
    expect(getScene3DState().lighting.directional.intensity).toBe(2.2);
    expect(getScene3DState().environment.floorReflection).toBe(0.45);
    expect(scene3dActions.undo()).toBe(true);
    expect(getScene3DState().lightingRigId).toBe("high_key_white");

    // 永続化 & 破損復旧
    saveScene3DRigPresetState(state, storage);
    expect(loadScene3DRigPresetState(storage).customLightingRigs).toHaveLength(1);
    storage.setItem(SCENE3D_CUSTOM_LIGHTING_RIGS_STORAGE_KEY, "bad json");
    expect(loadScene3DRigPresetState(storage).customLightingRigs).toEqual([]);
  });

  it("シナリオ 3: 3D シーン構成仕様書（Markdown / UTF-8 BOM CSV）と特殊文字エスケープ・空シーン・内部 ID 非露出", () => {
    const storage = createMemoryStorage();
    const added = scene3dActions.addPrimitive("cube");
    scene3dActions.renameObject(added.id, '製品|箱,"限定"\nA');

    const s = getScene3DState();
    const savedCam = saveCameraBookmark(loadScene3DRigPresetState(storage), {
      name: "案|1",
      memo: '特注,"俯瞰"\n確認用',
      camera: s.camera,
      dof: s.dof,
    });
    expect(savedCam.ok).toBe(true);
    if (!savedCam.ok) return;
    const savedLight = saveCustomLightingRig(savedCam.state, {
      name: "照明|暖色",
      memo: "主役用",
      baseRigId: s.lightingRigId,
      useCustomLighting: s.useCustomLighting,
      lighting: s.lighting,
      environment: s.environment,
    });
    expect(savedLight.ok).toBe(true);
    if (!savedLight.ok) return;

    const md = buildScene3DSpecMarkdown(
      s,
      savedLight.state.cameraBookmarks,
      savedLight.state.customLightingRigs,
    );
    expect(md).toContain("# 3D シーン構成仕様書");
    expect(md).toContain("製品\\|箱");
    expect(md).toContain("案\\|1");
    expect(md).toContain("照明\\|暖色");
    expect(md).not.toContain(added.id);
    expect(md).not.toContain("s3dc_");
    expect(md).not.toContain("s3dl_");

    const csv = buildScene3DSpecCsv(
      s,
      savedLight.state.cameraBookmarks,
      savedLight.state.customLightingRigs,
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"製品|箱,""限定""\nA"');
    expect(csv).not.toContain(added.id);
    expect(csv).not.toContain("s3dc_");
    expect(csv).not.toContain("s3dl_");

    // 空シーンでも安全生成
    scene3dActions.reset();
    const emptyState = { ...getScene3DState(), objects: [] };
    const emptyMd = buildScene3DSpecMarkdown(emptyState, [], []);
    expect(emptyMd).toContain("配置されているオブジェクトはありません。");
  });

  it("シナリオ 4: JSON パック往復・ID非露出・重複3方針（既定保護・お気に入り維持）・サニタイズ", () => {
    let state = loadScene3DRigPresetState(createMemoryStorage());
    expect(exportScene3DRigPackJson(state).ok).toBe(false);

    const s = getScene3DState();
    const camRes = saveCameraBookmark(state, {
      name: "メイン構図",
      memo: "元メモ",
      camera: { ...s.camera, fovDeg: 40, distance: 5.5 },
      dof: s.dof,
    });
    expect(camRes.ok).toBe(true);
    if (!camRes.ok) return;
    const lightRes = saveCustomLightingRig(camRes.state, {
      name: "ブランド照明",
      memo: "元照明メモ",
      baseRigId: "three_point",
      useCustomLighting: true,
      lighting: s.lighting,
      environment: s.environment,
    });
    expect(lightRes.ok).toBe(true);
    if (!lightRes.ok) return;
    state = toggleScene3DRigFavorite(
      toggleScene3DRigFavorite(lightRes.state, camRes.bookmark.id),
      lightRes.rig.id,
    );

    const exported = exportScene3DRigPackJson(state);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.json).not.toContain("s3dc_");
    expect(exported.json).not.toContain("s3dl_");

    // 破損 JSON 拒否
    expect(importScene3DRigPackJson(state, "{bad", "skip").ok).toBe(false);
    expect(importScene3DRigPackJson(state, "{}", "skip").ok).toBe(false);

    // 混在パック: 極端値・不正HEX・既定照明名・欠損項目
    const mixed = JSON.stringify({
      format: "shitateya-scene3d-rig-pack",
      version: 1,
      cameraBookmarks: [
        {
          name: "メイン構図",
          memo: "更新後カメラメモ",
          camera: {
            target: { x: 0, y: 0, z: 0 },
            distance: 9999,
            yawDeg: 0,
            pitchDeg: -999,
            fovDeg: 500,
            near: -1,
            far: 999999,
          },
          dof: { enabled: true, focusDistance: -5, focusRange: 999, blurRadius: 999 },
        },
        { name: "  ", camera: s.camera },
      ],
      customLightingRigs: [
        {
          name: "ブランド照明",
          memo: "更新後照明メモ",
          baseRigId: "unknown_rig",
          lighting: {
            ambient: { colorHex: "not-hex", intensity: 99 },
            directional: {
              enabled: true,
              direction: { x: 999, y: 1, z: 1 },
              colorHex: "#abc",
              intensity: -5,
            },
            point: {
              enabled: true,
              position: { x: 0, y: 0, z: 0 },
              colorHex: "#123456",
              intensity: 50,
              range: 0,
            },
          },
          environment: { shadowOpacity: 9, floorReflection: -2 },
        },
        {
          name: "3点スタジオ照明",
          memo: "既定名衝突は拒否",
          lighting: s.lighting,
        },
      ],
    });

    const skipped = importScene3DRigPackJson(state, mixed, "skip");
    expect(skipped.ok).toBe(true);
    expect(skipped.cameraSkipped).toBe(1);
    expect(skipped.lightingSkipped).toBe(1);
    expect(skipped.rejected).toBe(2);

    const renamed = importScene3DRigPackJson(state, mixed, "rename");
    expect(renamed.ok).toBe(true);
    expect(renamed.cameraAdded).toBe(1);
    expect(renamed.lightingAdded).toBe(1);
    expect(renamed.state.cameraBookmarks.some((b) => b.name === "メイン構図 (2)")).toBe(true);
    expect(renamed.state.customLightingRigs.some((r) => r.name === "ブランド照明 (2)")).toBe(true);

    const overwritten = importScene3DRigPackJson(state, mixed, "overwrite");
    expect(overwritten.ok).toBe(true);
    expect(overwritten.cameraOverwritten).toBe(1);
    expect(overwritten.lightingOverwritten).toBe(1);
    expect(overwritten.rejected).toBe(2);
    // お気に入り維持 & クランプ確認
    expect(
      countActiveFavoritesForIds(overwritten.state.cameraBookmarks, overwritten.state.favoriteIds),
    ).toBe(1);
    expect(
      countActiveFavoritesForIds(
        overwritten.state.customLightingRigs,
        overwritten.state.favoriteIds,
      ),
    ).toBe(1);
    const owCam = overwritten.state.cameraBookmarks.find((b) => b.name === "メイン構図");
    expect(owCam?.camera.distance).toBe(100);
    expect(owCam?.camera.pitchDeg).toBe(-85);
    expect(owCam?.camera.fovDeg).toBe(110);
    expect(owCam?.dof.blurRadius).toBe(24);
    const owLight = overwritten.state.customLightingRigs.find((r) => r.name === "ブランド照明");
    expect(owLight?.lighting.ambient.colorHex).toMatch(/^#[0-9a-f]{6}$/);
    expect(owLight?.lighting.ambient.intensity).toBe(3);
    expect(owLight?.lighting.directional.intensity).toBe(0);
    expect(owLight?.lighting.directional.colorHex).toBe("#aabbcc");
    expect(owLight?.environment.shadowOpacity).toBe(1);
    expect(owLight?.environment.floorReflection).toBe(0);
  });

  it("シナリオ 5: Scene3DStudioPanel のカメラ・照明タブ SSR 描画と品質（10px 以上・固定色禁止・内部 ID 非露出）", () => {
    const storage = createMemoryStorage();
    const s = getScene3DState();
    const camRes = saveCameraBookmark(loadScene3DRigPresetState(storage), {
      name: "ヒーロー構図",
      memo: "サムネ正面",
      camera: s.camera,
      dof: s.dof,
    });
    if (!camRes.ok) throw new Error("save failed");
    const lightRes = saveCustomLightingRig(camRes.state, {
      name: "強リム商品",
      memo: "メタリック用",
      baseRigId: s.lightingRigId,
      useCustomLighting: s.useCustomLighting,
      lighting: s.lighting,
      environment: s.environment,
    });
    if (!lightRes.ok) throw new Error("save failed");
    saveScene3DRigPresetState(lightRes.state, storage);

    const camHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        initialInspectorTab: "camera",
        rigStorage: storage,
      }),
    );
    expect(camHtml).toContain('data-testid="scene3d-camera-bookmarks-card"');
    expect(camHtml).toContain("ヒーロー構図");
    expect(camHtml).not.toContain("s3dc_");
    expect(camHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(camHtml).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    const lightHtml = renderToStaticMarkup(
      createElement(Scene3DStudioPanel, {
        initialInspectorTab: "lighting",
        defaultSpecShareOpen: true,
        rigStorage: storage,
      }),
    );
    expect(lightHtml).toContain('data-testid="scene3d-custom-lighting-card"');
    expect(lightHtml).toContain('data-testid="scene3d-spec-share-card"');
    expect(lightHtml).toContain('data-testid="scene3d-spec-share-body"');
    expect(lightHtml).toContain("強リム商品");
    expect(lightHtml).not.toContain("s3dl_");
    expect(lightHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(lightHtml).not.toMatch(/disabled:opacity-(?!100\b)\d+/);
    const fileInputTags = lightHtml.match(/<input[^>]*type="file"[^>]*>/g) ?? [];
    for (const tag of fileInputTags) {
      expect(tag).not.toContain("disabled");
    }

    const storeSrc = readFileSync(
      resolve(process.cwd(), "src/features/scene3d/scene3dRigPresetStore.ts"),
      "utf8",
    );
    const specSrc = readFileSync(
      resolve(process.cwd(), "src/features/scene3d/scene3dSpecExchangeEngine.ts"),
      "utf8",
    );
    expect(storeSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    expect(specSrc).not.toMatch(/#[0-9a-fA-F]{3,8}/);
  });
});
