import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  hasActiveModalEscapeHandler,
  invokeTopModalEscapeHandler,
  registerModalEscapeHandler,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import { PHOTO_INSPECTOR_CATEGORIES, PhotoInspector } from "../features/inspector/PhotoInspector";
import { PerspectiveRulerOverlay } from "../features/photo/PerspectiveRulerOverlay";
import { PerspectiveRulerPanel } from "../features/photo/PerspectiveRulerPanel";
import {
  BUILTIN_PRESETS,
  computeGoldenSpiralGeometry,
  computeMangaFrameGeometry,
  computePerspectiveOverlayGeometry,
  computePhiGridLines,
  computeSymmetryAxes,
  computeSymmetryStrokeCopies,
  createDefaultSettings,
  exportSharePackJson,
  exportSummaryCsv,
  exportSummaryMarkdown,
  GOLDEN_RATIO,
  MAX_CUSTOM_PRESETS,
  MAX_PACK_DEPTH,
  MAX_PACK_NODES,
  MAX_PACK_UTF8_BYTES,
  normToPx,
  PERSPECTIVE_RULER_PACK_FORMAT,
  PERSPECTIVE_RULER_STORAGE_PREFIX,
  PERSPECTIVE_RULER_VERSION,
  parseSharePackJson,
  reflectPointPx,
  sanitizeCsvCell,
  sanitizeMarkdownCell,
  snapPointToPerspectiveRuler,
  stripLocalAbsolutePaths,
  validatePresetName,
  validateRawJsonTextSafety,
} from "../features/photo/perspectiveRulerEngine";
import {
  getPerspectiveRulerSnapshot,
  perspectiveRulerActions,
} from "../features/photo/perspectiveRulerStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

function createMemoryStorage(options?: {
  throwOnSet?: boolean;
  corruptReadBack?: boolean;
}): Storage & { rawMap: Map<string, string>; setCount: number } {
  const rawMap = new Map<string, string>();
  const api = {
    rawMap,
    setCount: 0,
    get length() {
      return rawMap.size;
    },
    clear() {
      rawMap.clear();
    },
    getItem(key: string) {
      return rawMap.has(key) ? (rawMap.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(rawMap.keys())[index] ?? null;
    },
    removeItem(key: string) {
      rawMap.delete(key);
    },
    setItem(key: string, value: string) {
      api.setCount += 1;
      if (options?.throwOnSet) {
        throw new Error("QuotaExceededError");
      }
      if (options?.corruptReadBack) {
        rawMap.set(key, `${value}__corrupted__`);
        return;
      }
      rawMap.set(key, String(value));
    },
  };
  return api;
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize | null,
): StudioStateController {
  const noopAsync = async () => {};
  return {
    clientMode: "web",
    workspace: "photo",
    setWorkspace: () => {},
    activeStudioMode: "photo",
    setActiveStudioMode: () => {},
    density: "desktop",
    compactDrawer: "none",
    setCompactDrawer: () => {},
    docksHidden: false,
    setDocksHidden: () => {},
    project,
    timeline: null,
    selectedLayerId: project?.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: () => {},
    selectedClipId: null,
    setSelectedClipId: () => {},
    selectedClipIds: [],
    setSelectedClipIds: () => {},
    activeTool: "select",
    setActiveTool: () => {},
    timelineTool: "select",
    setTimelineTool: () => {},
    timelineZoom: 1,
    setTimelineZoom: () => {},
    magneticSnap: true,
    setMagneticSnap: () => {},
    activeTrackId: null,
    setActiveTrackId: () => {},
    timelineSelection: null,
    setTimelineSelection: () => {},
    zoom: 1,
    setZoom: () => {},
    fitMode: true,
    setFitMode: () => {},
    showRulers: true,
    setShowRulers: () => {},
    compareBefore: false,
    setCompareBefore: () => {},
    playing: false,
    setPlaying: () => {},
    playheadMs: 0,
    setPlayheadMs: () => {},
    inPointMs: null,
    setInPointMs: null,
    outPointMs: null,
    setOutPointMs: () => {},
    cursorInfo: null,
    setCursorInfo: () => {},
    histogram: null,
    setHistogram: () => {},
    loadedImages: new Map(),
    exportModalOpen: false,
    setExportModalOpen: () => {},
    busy: false,
    error: null,
    clearError: () => {},
    createNewProject: noopAsync,
    openProjectFromFile: noopAsync,
    saveProject: noopAsync,
    addImageFromFile: noopAsync,
    addImageViaDialog: noopAsync,
    importPsdFromFile: noopAsync,
    importPsdViaDialog: noopAsync,
    addLayerQuick: noopAsync,
    deleteLayer: noopAsync,
    setLayerVisibility: noopAsync,
    setLayerOpacity: noopAsync,
    setLayerBlendMode: noopAsync,
    reorderLayers: noopAsync,
    applyMasterAdjustment: noopAsync,
    applyColorWheels: noopAsync,
    applyCrop: noopAsync,
    undo: noopAsync,
    redo: noopAsync,
    exportAsset: async () => null,
  } as unknown as StudioStateController;
}

describe("Issue #1239: 1・2・3点透視定規・対称定規・構図／漫画原稿枠ガイドスタジオ", () => {
  beforeEach(() => {
    perspectiveRulerActions.resetMemoryCacheForTests();
  });

  afterEach(() => {
    perspectiveRulerActions.resetMemoryCacheForTests();
    while (hasActiveModalEscapeHandler()) {
      invokeTopModalEscapeHandler();
    }
  });

  it("S1: 1/2/3点透視定規のハンドル数・キャンバス外座標保持・誘導チップ・ロック全無効化・背景pointer-events-none", () => {
    const base = createDefaultSettings();
    const cases: Array<{ mode: "one_point" | "two_point" | "three_point"; expected: number }> = [
      { mode: "one_point", expected: 1 },
      { mode: "two_point", expected: 2 },
      { mode: "three_point", expected: 3 },
    ];

    for (const c of cases) {
      const settings = {
        ...base,
        enabled: true,
        visible: true,
        locked: false,
        perspective: {
          ...base.perspective,
          mode: c.mode,
          vp1: { x: -1.4, y: 0.45 },
          vp2: { x: 2.35, y: 0.5 },
          vp3: { x: 0.5, y: -1.8 },
          horizonAngleDeg: 12.5,
        },
      };
      const geo = computePerspectiveOverlayGeometry(settings.perspective, 1920, 1080);
      expect(geo.handleMarkers.length).toBe(c.expected);
      expect(geo.handleMarkers[0].offCanvas).toBe(true);
      expect(geo.handleMarkers[0].actual).toEqual({ x: -1.4, y: 0.45 });
      expect(geo.handleMarkers[0].display.x).toBeGreaterThanOrEqual(0.03);
      expect(geo.handleMarkers[0].display.x).toBeLessThanOrEqual(0.97);

      const html = renderToStaticMarkup(
        createElement(PerspectiveRulerOverlay, {
          settings,
          canvasWidth: 1920,
          canvasHeight: 1080,
          onCommitSettings: () => {},
        }),
      );
      expect(html).toContain('data-testid="photo-perspective-ruler-overlay"');
      expect(html).toContain("pointer-events-none");
      expect(html).toContain('data-off-canvas="true"');
      expect(html).toContain("場外");
    }

    // Locked disables ALL interactive handles (VP1/VP2/VP3, horizon, symmetry center)
    const lockedSettings = {
      ...base,
      enabled: true,
      visible: true,
      locked: true,
      perspective: { ...base.perspective, mode: "three_point" as const },
      symmetry: { ...base.symmetry, enabled: true },
    };
    const lockedHtml = renderToStaticMarkup(
      createElement(PerspectiveRulerOverlay, {
        settings: lockedSettings,
        canvasWidth: 1920,
        canvasHeight: 1080,
        onCommitSettings: () => {},
      }),
    );
    for (const id of [
      "persp-ruler-vp-handle-vp1",
      "persp-ruler-vp-handle-vp2",
      "persp-ruler-vp-handle-vp3",
      "persp-ruler-horizon-handle",
      "persp-ruler-sym-center-handle",
    ]) {
      const m = lockedHtml.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`));
      expect(m).not.toBeNull();
      expect(m?.[0]).toContain("disabled");
      expect(m?.[0]).toContain('data-locked="true"');
    }
  });

  it("S2: 透視スナップの方向優先スコア・アイレベル回転フレーム統一・非正方形等方計算・退化/非有限防御・ロック時吸着維持", () => {
    const base = createDefaultSettings();
    const s1 = {
      ...base,
      enabled: true,
      snapEnabled: true,
      locked: true, // locked must STILL snap
      perspective: {
        ...base.perspective,
        mode: "one_point" as const,
        vp1: { x: 0.5, y: 0.5 },
        horizonAngleDeg: 0,
      },
    };

    // Moving horizontally switches to horizon axis
    const hSnap = snapPointToPerspectiveRuler(s1, { x: 0.72, y: 0.62 }, 1920, 1080, {
      x: 0.04,
      y: 0,
    });
    expect(hSnap.snapped).toBe(true);
    expect(hSnap.axisKind).toBe("horizon");
    expect(hSnap.distancePx).toBeLessThanOrEqual(0.05);

    // Moving vertically switches to vertical axis
    const vSnap = snapPointToPerspectiveRuler(s1, { x: 0.72, y: 0.62 }, 1920, 1080, {
      x: 0,
      y: 0.04,
    });
    expect(vSnap.snapped).toBe(true);
    expect(vSnap.axisKind).toBe("vertical");
    expect(vSnap.distancePx).toBeLessThanOrEqual(0.05);

    // Moving toward VP1 switches to vp1 ray
    const vpSnap = snapPointToPerspectiveRuler(s1, { x: 0.72, y: 0.62 }, 1920, 1080, {
      x: -0.022,
      y: -0.012,
    });
    expect(vpSnap.snapped).toBe(true);
    expect(vpSnap.axisKind).toBe("vp1");
    expect(vpSnap.distancePx).toBeLessThanOrEqual(0.5);

    // Horizon tilt rotates local horizontal/vertical frame consistently
    const tilted = {
      ...s1,
      perspective: { ...s1.perspective, horizonAngleDeg: 20 },
    };
    const tiltRad = (20 * Math.PI) / 180;
    const tiltSnap = snapPointToPerspectiveRuler(tilted, { x: 0.7, y: 0.6 }, 1920, 1080, {
      x: Math.cos(tiltRad) * 0.05,
      y: (Math.sin(tiltRad) * 0.05 * 1920) / 1080,
    });
    expect(tiltSnap.snapped).toBe(true);
    expect(tiltSnap.axisKind).toBe("horizon");
    expect(tiltSnap.distancePx).toBeLessThanOrEqual(0.05);

    // Non-square aspect ratio test (1080x1920 portrait vs 1920x1080 landscape) on 3pt VP rays
    const landscapeSnap = snapPointToPerspectiveRuler(
      { ...s1, perspective: { ...s1.perspective, mode: "three_point" as const } },
      { x: 0.4, y: 0.3 },
      1920,
      1080,
      null,
    );
    const portraitSnap = snapPointToPerspectiveRuler(
      { ...s1, perspective: { ...s1.perspective, mode: "three_point" as const } },
      { x: 0.4, y: 0.3 },
      1080,
      1920,
      null,
    );
    expect(landscapeSnap.snapped).toBe(true);
    expect(portraitSnap.snapped).toBe(true);
    expect(
      Math.abs(landscapeSnap.point.x - portraitSnap.point.x) +
        Math.abs(landscapeSnap.point.y - portraitSnap.point.y),
    ).toBeGreaterThan(1e-4);

    // VP1 === VP2 degeneracy does not crash or emit NaN
    const degSnap = snapPointToPerspectiveRuler(
      {
        ...s1,
        perspective: {
          ...s1.perspective,
          mode: "two_point",
          vp1: { x: 0.5, y: 0.5 },
          vp2: { x: 0.5, y: 0.5 },
        },
      },
      { x: 0.5, y: 0.5 }, // pointer coincident with VP
      1920,
      1080,
      null,
    );
    expect(Number.isFinite(degSnap.point.x)).toBe(true);
    expect(Number.isFinite(degSnap.point.y)).toBe(true);

    // Non-finite inputs return snapped: false and axisLabel: null
    const nanSnap = snapPointToPerspectiveRuler(s1, { x: Number.NaN, y: 0.5 }, 1920, 1080, null);
    expect(nanSnap.snapped).toBe(false);
    expect(nanSnap.axisLabel).toBeNull();
    expect(nanSnap.segment).toBeNull();

    // Disabled snap returns input unchanged
    const offSnap = snapPointToPerspectiveRuler(
      { ...s1, snapEnabled: false },
      { x: 0.37, y: 0.61 },
      1920,
      1080,
      { x: 0.05, y: 0 },
    );
    expect(offSnap.snapped).toBe(false);
    expect(offSnap.point).toEqual({ x: 0.37, y: 0.61 });
  });

  it("S3: 線対称・放射対称（2〜16分割・万華鏡鏡像ON/OFF・2〜32本）と真の鏡像性・等方距離保存", () => {
    const w = 1920;
    const h = 1080;
    const asymmetricInput = [
      { x: 0.72, y: 0.31 },
      { x: 0.78, y: 0.39 },
      { x: Number.NaN, y: 0.5 }, // filtered out
      { x: 0.81, y: Number.POSITIVE_INFINITY }, // filtered out
    ];
    const baseSym = {
      enabled: true,
      mode: "line" as const,
      center: { x: 0.5, y: 0.5 },
      baseAngleDeg: 27,
      divisions: 8,
      mirror: true,
      showSamplePreview: true,
    };

    // Line symmetry => 2 copies
    const lineCopies = computeSymmetryStrokeCopies(baseSym, asymmetricInput, w, h);
    expect(lineCopies.length).toBe(2);
    expect(lineCopies[0].points.length).toBe(2); // NaN/Inf filtered
    expect(lineCopies[1].mirrored).toBe(true);

    // 2x reflection identity <= 1e-6 px
    const cPx = normToPx(baseSym.center, w, h);
    const pPx = normToPx(asymmetricInput[0], w, h);
    const axisRad = (27 * Math.PI) / 180;
    const once = reflectPointPx(pPx, cPx, axisRad);
    const twice = reflectPointPx(once, cPx, axisRad);
    expect(Math.hypot(twice.x - pPx.x, twice.y - pPx.y)).toBeLessThanOrEqual(1e-6);

    // Radial counts: N=2 off (2), N=8 off (8), N=8 on (16), N=16 on (32)
    expect(
      computeSymmetryStrokeCopies(
        { ...baseSym, mode: "radial", divisions: 2, mirror: false },
        asymmetricInput,
        w,
        h,
      ).length,
    ).toBe(2);
    expect(
      computeSymmetryStrokeCopies(
        { ...baseSym, mode: "radial", divisions: 8, mirror: false },
        asymmetricInput,
        w,
        h,
      ).length,
    ).toBe(8);

    const k16 = computeSymmetryStrokeCopies(
      { ...baseSym, mode: "radial", divisions: 8, mirror: true },
      asymmetricInput,
      w,
      h,
    );
    expect(k16.length).toBe(16);

    const k32 = computeSymmetryStrokeCopies(
      { ...baseSym, mode: "radial", divisions: 16, mirror: true },
      asymmetricInput,
      w,
      h,
    );
    expect(k32.length).toBe(32);

    // Prove mirror copy is TRUE reflection (NOT pure 360/(2N) rotation!)
    const pureRotHalf = computeSymmetryStrokeCopies(
      { ...baseSym, mode: "radial", divisions: 16, mirror: false },
      asymmetricInput,
      w,
      h,
    )[1].points[0];
    const mirrored0 = k16[1].points[0];
    const mPx = normToPx(mirrored0, w, h);
    const rPx = normToPx(pureRotHalf, w, h);
    expect(Math.hypot(mPx.x - rPx.x, mPx.y - rPx.y)).toBeGreaterThan(5);

    // Isotropic radius preservation across ALL 32 copies on non-square 1920x1080 canvas
    const baseDistPx = Math.hypot(pPx.x - cPx.x, pPx.y - cPx.y);
    for (const copy of k32) {
      const cp = normToPx(copy.points[0], w, h);
      expect(Number.isFinite(cp.x) && Number.isFinite(cp.y)).toBe(true);
      const d = Math.hypot(cp.x - cPx.x, cp.y - cPx.y);
      expect(Math.abs(d - baseDistPx)).toBeLessThanOrEqual(1e-4);
    }

    expect(computeSymmetryAxes({ ...baseSym, mode: "radial", divisions: 8 }, w, h).length).toBe(8);
  });

  it("S4: 黄金比・黄金螺旋4向き定量幾何（端点連続性・半径比1/φ・象限分離）と漫画原稿枠B4/A4等方内接", () => {
    // Phi grid exact ratios
    const phi = computePhiGridLines();
    expect(Math.abs(phi.ratios[0] - 0.381966)).toBeLessThanOrEqual(1e-5);
    expect(Math.abs(phi.ratios[1] - 0.618034)).toBeLessThanOrEqual(1e-5);

    // Golden spiral across all 4 orientations
    const focusPoints: Array<{ x: number; y: number }> = [];
    for (const ori of ["tl", "tr", "bl", "br"] as const) {
      const sp = computeGoldenSpiralGeometry(ori, 1920, 1080, 7);
      expect(sp.arcs.length).toBe(7);
      for (let i = 1; i < sp.arcs.length; i += 1) {
        const prev = sp.arcs[i - 1];
        const curr = sp.arcs[i];
        const gap = Math.hypot(
          curr.startPoint.x - prev.endPoint.x,
          curr.startPoint.y - prev.endPoint.y,
        );
        expect(gap).toBeLessThanOrEqual(1e-4);
        const ratio = curr.radius / prev.radius;
        expect(Math.abs(ratio - 1 / GOLDEN_RATIO)).toBeLessThanOrEqual(1e-4);
      }
      focusPoints.push(sp.focusPoint);
    }
    // All 4 orientations have distinct quadrant convergence focus points
    const quadrants = new Set(
      focusPoints.map((p) => `${p.x < 0.5 ? "L" : "R"}${p.y < 0.5 ? "T" : "B"}`),
    );
    expect(quadrants.size).toBe(4);

    // Manga B4 (257x364mm paper) fitted centered into 1920x1080
    const b4Right = computeMangaFrameGeometry("manga_b4", "right", 1920, 1080);
    const sB4 = Math.min(1920 / 257, 1080 / 364);
    expect(Math.abs(b4Right.scalePxPerMm - sB4)).toBeLessThanOrEqual(1e-6);
    expect(Math.abs(b4Right.bleedPx.width - 230 * sB4)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(b4Right.trimPx.width - 220 * sB4)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(b4Right.innerPx.width - 180 * sB4)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(b4Right.gutterPx.width - 20 * sB4)).toBeLessThanOrEqual(0.5);
    expect(b4Right.bleedPx.width).toBeGreaterThan(b4Right.trimPx.width);
    expect(b4Right.trimPx.width).toBeGreaterThan(b4Right.innerPx.width);

    const b4Left = computeMangaFrameGeometry("manga_b4", "left", 1920, 1080);
    expect(b4Right.gutterPx.x).toBeGreaterThan(b4Left.gutterPx.x);

    // Manga A4 (210x297mm paper, B5 trim 182x257mm)
    const a4 = computeMangaFrameGeometry("manga_a4", "right", 1920, 1080);
    const sA4 = Math.min(1920 / 210, 1080 / 297);
    expect(Math.abs(a4.trimPx.height - 257 * sA4)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(a4.gutterPx.width - 16 * sA4)).toBeLessThanOrEqual(0.5);
  });

  it("S5: 定番6種・カスタム64件上限＋削除後再追加・50段Undo/Redo到達一致・作品分離・破損耐性・障害時完全ロールバック", () => {
    expect(BUILTIN_PRESETS.length).toBe(6);

    const storage = createMemoryStorage();
    const pidA = "proj-persp-a";
    const pidB = "proj-persp-b";

    // Name validation
    expect(validatePresetName("", []).ok).toBe(false);
    expect(validatePresetName("   ", []).ok).toBe(false);
    expect(validatePresetName("あ".repeat(49), []).ok).toBe(false);
    expect(validatePresetName("bad\u0007name", []).ok).toBe(false);
    expect(validatePresetName("室内パース", []).ok).toBe(true);

    // 55 changes -> 50 Undos MUST land at exact 5th change (rayDensity = 4 + ((5-1) % 30))
    for (let step = 1; step <= 55; step += 1) {
      const res = perspectiveRulerActions.updateSettings(
        pidA,
        (prev) => ({
          ...prev,
          enabled: true,
          perspective: {
            ...prev.perspective,
            rayDensity: 4 + (step % 30),
            horizonAngleDeg: -20 + step * 0.5,
          },
        }),
        { storage },
      );
      expect(res.ok).toBe(true);
    }
    expect(getPerspectiveRulerSnapshot(pidA, storage).undoStack.length).toBe(50);

    for (let u = 0; u < 50; u += 1) {
      expect(perspectiveRulerActions.undo(pidA, storage).ok).toBe(true);
    }
    const at5th = getPerspectiveRulerSnapshot(pidA, storage).data.settings.perspective;
    expect(at5th.rayDensity).toBe(4 + (5 % 30));
    expect(at5th.horizonAngleDeg).toBeCloseTo(-20 + 5 * 0.5, 5);
    expect(getPerspectiveRulerSnapshot(pidA, storage).redoStack.length).toBe(50);

    // New edit after Undo clears Redo stack
    perspectiveRulerActions.updateSettings(
      pidA,
      (prev) => ({ ...prev, perspective: { ...prev.perspective, rayDensity: 33 } }),
      { storage },
    );
    expect(getPerspectiveRulerSnapshot(pidA, storage).redoStack.length).toBe(0);

    // 64 custom presets cap + delete 1 + re-add
    for (let i = 1; i <= MAX_CUSTOM_PRESETS; i += 1) {
      const r = perspectiveRulerActions.saveCustomPreset(pidA, `構図${i}`, "", storage);
      expect(r.ok).toBe(true);
    }
    expect(perspectiveRulerActions.saveCustomPreset(pidA, "構図65", "", storage).ok).toBe(false);
    const firstId = getPerspectiveRulerSnapshot(pidA, storage).data.customPresets[0].id;
    expect(perspectiveRulerActions.deleteCustomPreset(pidA, firstId, storage).ok).toBe(true);
    expect(perspectiveRulerActions.saveCustomPreset(pidA, "構図65再", "", storage).ok).toBe(true);

    // Duplicate name rejected (trimmed + case-insensitive)
    expect(perspectiveRulerActions.saveCustomPreset(pidA, "  構図65再  ", "", storage).ok).toBe(
      false,
    );

    // Separate project B
    perspectiveRulerActions.applyPreset(pidB, "radial_kaleidoscope_8", storage);

    // Corrupt ONLY project A storage & cold reload
    perspectiveRulerActions.resetMemoryCacheForTests();
    const loadedB = getPerspectiveRulerSnapshot(pidB, storage);
    expect(loadedB.loadCorrupted).toBe(false);
    expect(loadedB.data.settings.symmetry.enabled).toBe(true);
    expect(loadedB.data.settings.symmetry.divisions).toBe(8);

    storage.rawMap.set(`${PERSPECTIVE_RULER_STORAGE_PREFIX}${pidA}`, "{broken json");
    perspectiveRulerActions.resetMemoryCacheForTests();
    expect(getPerspectiveRulerSnapshot(pidA, storage).loadCorrupted).toBe(true);
    expect(getPerspectiveRulerSnapshot(pidB, storage).loadCorrupted).toBe(false);

    // Write throw rollback
    const throwStorage = createMemoryStorage({ throwOnSet: true });
    const pidErr = "proj-err";
    const beforeThrow = getPerspectiveRulerSnapshot(pidErr, throwStorage);
    const failRes = perspectiveRulerActions.updateSettings(
      pidErr,
      (prev) => ({ ...prev, enabled: true, locked: true }),
      { storage: throwStorage },
    );
    expect(failRes.ok).toBe(false);
    const afterThrow = getPerspectiveRulerSnapshot(pidErr, throwStorage);
    expect(afterThrow.data.settings).toEqual(beforeThrow.data.settings);
    expect(afterThrow.undoStack.length).toBe(0);

    // Read-back mismatch rollback
    const corruptStorage = createMemoryStorage({ corruptReadBack: true });
    const pidCorrupt = "proj-rb-err";
    const failRb = perspectiveRulerActions.updateSettings(
      pidCorrupt,
      (prev) => ({ ...prev, enabled: true }),
      { storage: corruptStorage },
    );
    expect(failRb.ok).toBe(false);
    expect(getPerspectiveRulerSnapshot(pidCorrupt, corruptStorage).data.settings.enabled).toBe(
      false,
    );
    expect(getPerspectiveRulerSnapshot(pidCorrupt, corruptStorage).undoStack.length).toBe(0);
  });

  it("S6: JSON共有パック原子検証（UTF-8日本語1MiB・深さ16/17・ノード10,000/10,001・汚染キー・値非誤拒否）とCSV/MD防御", () => {
    const storage = createMemoryStorage();
    const pid = "proj-share";
    perspectiveRulerActions.applyPreset(pid, "two_point_street", storage);
    perspectiveRulerActions.saveCustomPreset(
      pid,
      "街並み=テスト",
      "参考 /Users/alice/ref.png および C:/secret/bg.psd | 改行\nあり",
      storage,
    );

    const exported = exportSharePackJson(getPerspectiveRulerSnapshot(pid, storage).data);
    const parsed = parseSharePackJson(exported);
    expect(parsed.ok).toBe(true);

    // All-duplicate skip preserves active settings and returns ok
    perspectiveRulerActions.applyPreset(pid, "one_point_interior", storage);
    const skipRes = perspectiveRulerActions.importSharePackJson(pid, exported, "skip", storage);
    expect(skipRes.ok).toBe(true);
    expect(getPerspectiveRulerSnapshot(pid, storage).data.settings.perspective.mode).toBe(
      "one_point",
    );

    // UTF-8 multibyte boundary (Japanese chars: 3 bytes each)
    const padTargetExact = `{"a":"${"あ".repeat(Math.floor((MAX_PACK_UTF8_BYTES - 8) / 3))}"}`;
    expect(new TextEncoder().encode(padTargetExact).byteLength).toBeLessThanOrEqual(
      MAX_PACK_UTF8_BYTES,
    );
    expect(validateRawJsonTextSafety(padTargetExact).ok).toBe(true);

    const overUtf8 = `{"a":"${"あ".repeat(Math.floor(MAX_PACK_UTF8_BYTES / 3))}"}`;
    expect(overUtf8.length).toBeLessThan(MAX_PACK_UTF8_BYTES);
    expect(new TextEncoder().encode(overUtf8).byteLength).toBeGreaterThan(MAX_PACK_UTF8_BYTES);
    expect(validateRawJsonTextSafety(overUtf8).ok).toBe(false);

    // Nesting depth 16 ok / 17 rejected
    const depth16 = `${"[".repeat(MAX_PACK_DEPTH)}1${"]".repeat(MAX_PACK_DEPTH)}`;
    const depth17 = `${"[".repeat(MAX_PACK_DEPTH + 1)}1${"]".repeat(MAX_PACK_DEPTH + 1)}`;
    expect(validateRawJsonTextSafety(depth16).ok).toBe(true);
    expect(validateRawJsonTextSafety(depth17).ok).toBe(false);

    // Value node count 10,000 ok (1 array node + 9,999 numbers = 10,000) / 10,001 rejected
    const nodes10000 = `[${Array.from({ length: MAX_PACK_NODES - 1 }, () => "0").join(",")}]`;
    const nodes10001 = `[${Array.from({ length: MAX_PACK_NODES }, () => "0").join(",")}]`;
    expect(validateRawJsonTextSafety(nodes10000).ok).toBe(true);
    expect(validateRawJsonTextSafety(nodes10001).ok).toBe(false);

    // Polluted keys (including \u005f escape) and control char keys rejected
    expect(validateRawJsonTextSafety('{"\\u005f_proto__":{}}').ok).toBe(false);
    expect(validateRawJsonTextSafety('{"constructor":{}}').ok).toBe(false);
    expect(validateRawJsonTextSafety('{"prototype":{}}').ok).toBe(false);
    expect(validateRawJsonTextSafety('{"a\\u0007b":1}').ok).toBe(false);

    // String VALUE containing "__proto__" is NOT falsely rejected, while polluted key right after IS rejected
    expect(validateRawJsonTextSafety('{"note":"__proto__ is text","ok":true}').ok).toBe(true);
    expect(validateRawJsonTextSafety('{"note":"__proto__","__proto__":{}}').ok).toBe(false);

    // Empty presets array rejected atomically
    const emptyPack = JSON.stringify({
      format: PERSPECTIVE_RULER_PACK_FORMAT,
      version: PERSPECTIVE_RULER_VERSION,
      activeSettings: createDefaultSettings(),
      presets: [],
    });
    expect(parseSharePackJson(emptyPack).ok).toBe(false);

    // CSV BOM + formula defense + path redaction + Markdown table safety
    const csv = exportSummaryCsv(getPerspectiveRulerSnapshot(pid, storage).data);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(sanitizeCsvCell("=1+1")).toBe('"\'=1+1"');
    expect(sanitizeCsvCell("  +SUM(A1)")).toBe('"\'  +SUM(A1)"');
    expect(csv).not.toContain("/Users/alice/");
    expect(csv).not.toContain("C:/secret/");

    const md = exportSummaryMarkdown(getPerspectiveRulerSnapshot(pid, storage).data);
    expect(md).not.toContain("/Users/alice/");
    expect(md).not.toContain("C:/secret/");
    expect(sanitizeMarkdownCell("a|b\nc")).toBe("a\\|b c");
    expect(stripLocalAbsolutePaths("/home/bob/x.png と C:\\win\\y.png")).not.toContain("bob");
  });

  it("S7: 新規4ファイルのテーマ静的ガード・既存PhotoInspector非退行・Escape LIFO確認", async () => {
    const newFiles = [
      "src/features/photo/perspectiveRulerEngine.ts",
      "src/features/photo/perspectiveRulerStore.ts",
      "src/features/photo/PerspectiveRulerOverlay.tsx",
      "src/features/photo/PerspectiveRulerPanel.tsx",
    ];
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf-8");
    const definedVars = new Set(Array.from(themeCss.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1]));

    for (const rel of newFiles) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf-8");
      // No raw hex colors or rgba(
      expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(src).not.toContain("rgba(");
      // No sub-10px fonts or disabled:opacity-*
      expect(src).not.toMatch(/text-\[[0-9](?:\.[0-9]+)?px\]/);
      expect(src).not.toContain("disabled:opacity-");
      // All var(--...) exist in theme.css
      for (const m of src.matchAll(/var\((--[a-z0-9-]+)\)/gi)) {
        expect(definedVars.has(m[1])).toBe(true);
      }
    }

    // Existing frameScopes category contract untouched
    const frameCat = PHOTO_INSPECTOR_CATEGORIES.find((c) => c.id === "frameScopes");
    expect(frameCat?.sections).toEqual(["cropStraighten", "lensPerspective", "scopes"]);

    // PhotoInspector renders new section inside frameScopes scroll area, collapsed by default
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Persp_1239",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const studio = buildMockStudioController(project);
    const inspHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "cropStraighten" }),
    );
    expect(inspHtml).toContain('data-testid="photo-inspector-perspective-ruler-section"');
    expect(inspHtml).toContain('data-testid="photo-perspective-ruler-panel"');

    // Disabled when project === null
    const nullHtml = renderToStaticMarkup(
      createElement(PerspectiveRulerPanel, {
        projectId: null,
        canvasWidth: 1920,
        canvasHeight: 1080,
        disabled: true,
      }),
    );
    expect(nullHtml).toContain("disabled");

    // Escape LIFO check leaves zero orphan handlers
    const order: string[] = [];
    const u1 = registerModalEscapeHandler(() => order.push("share"));
    const u2 = registerModalEscapeHandler(() => order.push("drag"));
    invokeTopModalEscapeHandler();
    expect(order).toEqual(["drag"]);
    u2();
    invokeTopModalEscapeHandler();
    expect(order).toEqual(["drag", "share"]);
    u1();
    expect(hasActiveModalEscapeHandler()).toBe(false);
  });
});
