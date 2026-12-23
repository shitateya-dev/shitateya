import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDollyRackFocusPreset,
  buildLateralParallaxPreset,
  createDefaultClipDepthPlaneConfig,
  createDefaultDepthCameraConfig,
} from "../features/timeline/depthCameraMath";
import {
  applyPresetToOrderedClipIds,
  CSV_UTF8_BOM,
  captureDepthCameraAbSlot,
  compareDepthCameraSnapshots,
  createDepthCameraHistory,
  DEPTH_CAMERA_HISTORY_LIMIT,
  DEPTH_CAMERA_PACK_SCHEMA,
  DEPTH_CAMERA_STORAGE_KEY,
  deleteDepthCameraPreset,
  escapeCsvCell,
  exportDepthCameraCsv,
  exportDepthCameraJson,
  exportDepthCameraMarkdown,
  importDepthCameraJson,
  loadDepthCameraPresets,
  persistDepthCameraPresets,
  pushDepthCameraHistory,
  redoDepthCameraHistory,
  saveDepthCameraPreset,
  sortAndFilterDepthCameraPresets,
  toggleDepthCameraPresetFavorite,
  undoDepthCameraHistory,
} from "../features/timeline/depthCameraPresetStore";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("Issue #1014: 多層カメラ・ピントスタジオ独自設定・2案比較・履歴・指示表共有", () => {
  it("シナリオ 1: 裸 hover:brightness-* と text-muted が除去され、テーマ連動トークンが統一されている", () => {
    const src = readFileSync(
      path.resolve(process.cwd(), "src/features/timeline/DepthCameraStudioModal.tsx"),
      "utf8",
    );
    expect(src).toContain("hover:bg-[var(--tone-blue-bg-hover)]");
    expect(src).not.toMatch(/(?<!enabled:)hover:brightness-\d+/);
    expect(src).not.toContain("var(--text-muted)");
    expect(src).toContain('data-testid="depth-ops-toolbar"');
    expect(src).toContain('data-testid="depth-presets-drawer"');
    expect(src).toContain('data-testid="depth-share-drawer"');
    expect(src.match(/重複時の扱い:/g)?.length ?? 0).toBe(1);
  });

  it("シナリオ 2: 独自カメラ設定の保存・永続化・★先頭固定・検索・削除・層順適用・既定3種保護・破損復旧", () => {
    const storage = createMemoryStorage();
    storage.setItem(DEPTH_CAMERA_STORAGE_KEY, "{broken");
    expect(loadDepthCameraPresets(storage)).toEqual([]);

    const orderedLayers = [
      { id: "clip_bg_01", displayName: "背景・建物" },
      { id: "clip_sub_02", displayName: "人物・主役" },
      { id: "clip_fg_03", displayName: "前景・花" },
    ];
    const clipPlanes = {
      clip_bg_01: createDefaultClipDepthPlaneConfig(-3.0),
      clip_sub_02: createDefaultClipDepthPlaneConfig(0.0),
      clip_fg_03: createDefaultClipDepthPlaneConfig(1.6),
    };
    const camA = {
      ...createDefaultDepthCameraConfig(),
      enabled: true,
      cameraFovYDeg: 38,
      ...buildLateralParallaxPreset(3000, "clip_sub_02"),
    };
    const camB = {
      ...createDefaultDepthCameraConfig(),
      enabled: true,
      cameraFovYDeg: 55,
      ...buildDollyRackFocusPreset(3000, "clip_sub_02", "clip_bg_01"),
    };

    // 既定3種名は保護され保存・削除できない
    expect(
      saveDepthCameraPreset([], {
        name: "横移動で視差をつける",
        camera: camA,
        clipPlanes,
        orderedLayers,
      }).ok,
    ).toBe(false);
    expect(deleteDepthCameraPreset([], "auto-3layer").ok).toBe(false);

    const s1 = saveDepthCameraPreset([], {
      name: "引き寄り視差",
      memo: "オープニング /Users/alice/raw.mov",
      camera: camA,
      clipPlanes,
      orderedLayers,
    });
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    expect(s1.saved.memo).not.toContain("/Users/alice");

    const s2 = saveDepthCameraPreset(s1.presets, {
      name: "遠景ラック",
      memo: "クライマックス用",
      camera: camB,
      clipPlanes,
      orderedLayers,
    });
    expect(s2.ok).toBe(true);
    if (!s2.ok) return;

    const starred = toggleDepthCameraPresetFavorite(s2.presets, s1.saved.id);
    expect(persistDepthCameraPresets(starred, storage)).toBe(true);
    const reloaded = loadDepthCameraPresets(storage);
    expect(reloaded).toHaveLength(2);
    expect(sortAndFilterDepthCameraPresets(reloaded, "", false)[0]?.name).toBe("引き寄り視差");
    expect(sortAndFilterDepthCameraPresets(reloaded, "クライマックス", false)).toHaveLength(1);
    expect(sortAndFilterDepthCameraPresets(reloaded, "", true)).toHaveLength(1);

    // 別のタイムラインクリップID列へ層順ベースで適用できる
    const applied = applyPresetToOrderedClipIds(reloaded[0], ["new_bg", "new_hero", "new_fg"]);
    expect(applied.clipPlanes.new_bg?.depthZ).toBe(-3.0);
    expect(applied.clipPlanes.new_hero?.depthZ).toBe(0.0);
    expect(applied.clipPlanes.new_fg?.depthZ).toBe(1.6);
    expect(applied.camera.dofFocusTargetClipId).toBe("new_hero");

    const del = deleteDepthCameraPreset(reloaded, reloaded[1].id);
    expect(del.ok && del.presets.length === 1).toBe(true);
  });

  it("シナリオ 3: 専用 50 段 Undo / Redo 上限と 2 案（A / B）演出比較差分カウント", () => {
    const basePlanes = { __demo_bg__: createDefaultClipDepthPlaneConfig(-3.0) };
    let history = createDepthCameraHistory();
    let current = {
      camera: { ...createDefaultDepthCameraConfig(), cameraFovYDeg: 30 },
      clipPlanes: basePlanes,
    };

    for (let i = 1; i <= DEPTH_CAMERA_HISTORY_LIMIT + 5; i += 1) {
      history = pushDepthCameraHistory(history, current);
      current = {
        camera: { ...current.camera, cameraFovYDeg: 30 + i * 0.5 },
        clipPlanes: basePlanes,
      };
    }
    expect(history.past).toHaveLength(DEPTH_CAMERA_HISTORY_LIMIT);

    const undone = undoDepthCameraHistory(history, current);
    expect(undone.snapshot).not.toBeNull();
    if (!undone.snapshot) return;
    expect(undone.history.future).toHaveLength(1);
    const redone = redoDepthCameraHistory(undone.history, undone.snapshot);
    expect(redone.snapshot?.camera.cameraFovYDeg).toBe(current.camera.cameraFovYDeg);

    const slotA = captureDepthCameraAbSlot("A", {
      camera: { ...createDefaultDepthCameraConfig(), cameraFovYDeg: 40, dofBlurRadius: 6 },
      clipPlanes: basePlanes,
    });
    const slotB = captureDepthCameraAbSlot("B", {
      camera: {
        ...createDefaultDepthCameraConfig(),
        cameraFovYDeg: 55,
        dofBlurRadius: 12,
        dofEnabled: false,
      },
      clipPlanes: { __demo_bg__: createDefaultClipDepthPlaneConfig(-4.0) },
    });
    const cmp = compareDepthCameraSnapshots(slotA.snapshot, slotB.snapshot);
    expect(cmp.diffCount).toBe(4);
    expect(compareDepthCameraSnapshots(slotA.snapshot, slotA.snapshot).diffCount).toBe(0);
  });

  it("シナリオ 4: 3 形式指示表書出（0件ガード・BOM＋数式防御・内部ID/絶対パス非露出）と重複3方針・異常値防御 JSON 取込", () => {
    expect(exportDepthCameraJson([]).ok).toBe(false);

    const layers = [
      { id: "clip_secret_bg", displayName: "背景" },
      { id: "clip_secret_fg", displayName: "前景" },
    ];
    const planes = {
      clip_secret_bg: createDefaultClipDepthPlaneConfig(-3.0),
      clip_secret_fg: createDefaultClipDepthPlaneConfig(1.6),
    };
    const cam = {
      ...createDefaultDepthCameraConfig(),
      enabled: true,
      ...buildLateralParallaxPreset(3000, "clip_secret_bg"),
    };
    const saved = saveDepthCameraPreset([], {
      name: '=HYPERLINK("x")',
      memo: "C:\\shot\\cam.mov /home/bob/bg.png file:///tmp/a",
      favorite: true,
      camera: cam,
      clipPlanes: planes,
      orderedLayers: layers,
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    const md = exportDepthCameraMarkdown(cam, planes, layers, saved.presets);
    const csv = exportDepthCameraCsv(cam, planes, layers, saved.presets);
    const json = exportDepthCameraJson(saved.presets);
    expect(md.ok && csv.ok && json.ok).toBe(true);
    if (!md.ok || !csv.ok || !json.ok) return;

    expect(csv.content.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(escapeCsvCell("+1+1")).toBe("'+1+1");
    expect(csv.content).toContain("'=HYPERLINK");

    for (const content of [md.content, csv.content, json.content]) {
      expect(content).not.toContain(saved.saved.id);
      expect(content).not.toContain("clip_secret_bg");
      expect(content).not.toContain("clip_secret_fg");
      expect(content).not.toContain("C:\\shot");
      expect(content).not.toContain("/home/bob");
      expect(content).not.toContain("file://");
    }

    expect(importDepthCameraJson(json.content, saved.presets, "skip").skipped).toBe(1);
    expect(importDepthCameraJson(json.content, saved.presets, "overwrite").overwritten).toBe(1);
    const renamed = importDepthCameraJson(json.content, saved.presets, "rename");
    expect(renamed.renamed === 1 && renamed.presets.length === 2).toBe(true);

    expect(importDepthCameraJson("{broken", saved.presets, "skip").ok).toBe(false);
    expect(
      importDepthCameraJson(JSON.stringify({ schema: "bad", presets: [] }), saved.presets, "skip")
        .ok,
    ).toBe(false);

    const dirty = JSON.stringify({
      schema: DEPTH_CAMERA_PACK_SCHEMA,
      presets: [
        { name: "横移動で視差をつける", camera: {}, planes: [] },
        {
          name: "異常値ケース",
          memo: "ok\u0007 /Users/eve/cam.png",
          camera: {
            enabled: true,
            cameraPosition: [999, -999, -5],
            cameraTarget: [0, 0, 0],
            cameraFovYDeg: 400,
            dofBlurRadius: 99,
            dofFocusMode: "bogus_mode",
            cameraKeyframes: [
              { timeMs: 0, position: [0, 0, 5], target: [0, 0, 0], easing: "invalid" },
            ],
            focusKeyframes: [{ timeMs: 100, focusDistance: 5, focusRange: 1, blurRadius: 8 }],
          },
          planes: [
            { layerIndex: 0, depthZ: 999, scale: 99 },
            { layerIndex: -1, depthZ: 2 },
          ],
        },
      ],
    });
    const dirtyRes = importDepthCameraJson(dirty, [], "skip");
    expect(dirtyRes.ok).toBe(true);
    expect(dirtyRes.rejected).toBe(1);
    expect(dirtyRes.added).toBe(1);
    expect(dirtyRes.sanitizedCount).toBeGreaterThan(0);
    const imp = dirtyRes.presets[0];
    expect(imp?.memo).not.toContain("/Users/eve");
    expect(imp?.memo).not.toContain("\u0007");
    expect(imp?.camera.cameraFovYDeg).toBe(175);
    expect(imp?.camera.dofBlurRadius).toBe(24);
    expect(imp?.camera.dofFocusMode).toBe("follow_clip");
    expect(imp?.planes).toHaveLength(1);
    expect(imp?.planes[0]?.depthZ).toBe(50);
  });
});
