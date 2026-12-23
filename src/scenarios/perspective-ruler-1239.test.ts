import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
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
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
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
import { renderPhotoProToCanvas } from "../features/photo/photoProRenderer";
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

  it("S8: 独立監査回帰（2点透視方向なし/短移動・直交残差・overwrite名前衝突防止・64件超過原子拒否・ロールバック復元・非破壊描画一致）", async () => {
    const base = createDefaultSettings();
    const s2 = {
      ...base,
      enabled: true,
      snapEnabled: true,
      perspective: {
        ...base.perspective,
        mode: "two_point" as const,
        vp1: { x: -0.25, y: 0.5 },
        vp2: { x: 1.25, y: 0.5 },
        horizonAngleDeg: 0,
      },
    };

    // (1) Two-point direction-less & sub-1px direction snap to VP1/VP2/vertical guides (never horizon, never zero-distance pPx trap)
    for (const dir of [null, { x: 0.0001, y: 0.0001 }, { x: Number.NaN, y: 0 }]) {
      const res = snapPointToPerspectiveRuler(s2, { x: 0.38, y: 0.32 }, 1920, 1080, dir);
      expect(res.snapped).toBe(true);
      expect(res.axisKind).not.toBe("horizon");
      expect(["vp1", "vp2", "vertical"]).toContain(res.axisKind);
      expect(res.segment).not.toBeNull();
      if (res.segment) {
        // Compute orthogonal residual from res.point to res.segment in document pixel space
        const ax = res.segment.p0.x * 1920;
        const ay = res.segment.p0.y * 1080;
        const bx = res.segment.p1.x * 1920;
        const by = res.segment.p1.y * 1080;
        const px = res.point.x * 1920;
        const py = res.point.y * 1080;
        const len = Math.hypot(bx - ax, by - ay);
        const residualPx = Math.abs((px - ax) * (by - ay) - (py - ay) * (bx - ax)) / len;
        expect(residualPx).toBeLessThanOrEqual(0.05);
      }
    }

    // Point clearly closest to VP1 ray (far from vertical guides at 0.25/0.5/0.75) snaps to VP1/VP2
    const vpClose = snapPointToPerspectiveRuler(s2, { x: 0.12, y: 0.5 }, 1920, 1080, null);
    expect(vpClose.snapped).toBe(true);
    expect(["vp1", "vp2"]).toContain(vpClose.axisKind);

    // (2) Overwrite cross-ID name collision protection + duplicate ID / non-finite / out-of-range / 64-cap atomic reject
    const storage = createMemoryStorage();
    const pid = "proj-s8-merge";
    perspectiveRulerActions.saveCustomPreset(pid, "Foo", "メモ1", storage);
    perspectiveRulerActions.saveCustomPreset(pid, "Bar", "メモ2", storage);
    const snap0 = getPerspectiveRulerSnapshot(pid, storage);
    const idA = snap0.data.customPresets[0].id;

    // Overwrite idA with name "Bar" (which collides with idB!) -> names stay unique
    const collisionPack = JSON.stringify({
      format: PERSPECTIVE_RULER_PACK_FORMAT,
      version: PERSPECTIVE_RULER_VERSION,
      activeSettings: createDefaultSettings(),
      presets: [
        { id: idA, name: "Bar", note: "上書き", builtin: false, settings: createDefaultSettings() },
      ],
    });
    expect(
      perspectiveRulerActions.importSharePackJson(pid, collisionPack, "overwrite", storage).ok,
    ).toBe(true);
    const afterOverwrite = getPerspectiveRulerSnapshot(pid, storage).data.customPresets;
    const normNames = afterOverwrite.map((p) => p.name.trim().toLocaleLowerCase("ja"));
    expect(new Set(normNames).size).toBe(afterOverwrite.length);

    // Duplicate ID in pack rejected atomically
    const dupIdPack = JSON.stringify({
      format: PERSPECTIVE_RULER_PACK_FORMAT,
      version: PERSPECTIVE_RULER_VERSION,
      activeSettings: createDefaultSettings(),
      presets: [
        { id: "dup", name: "One", note: "", builtin: false, settings: createDefaultSettings() },
        { id: "dup", name: "Two", note: "", builtin: false, settings: createDefaultSettings() },
      ],
    });
    const beforeReject = getPerspectiveRulerSnapshot(pid, storage);
    expect(perspectiveRulerActions.importSharePackJson(pid, dupIdPack, "rename", storage).ok).toBe(
      false,
    );
    expect(getPerspectiveRulerSnapshot(pid, storage)).toEqual(beforeReject);

    // Out-of-range VP coordinate rejected atomically
    const badRange = createDefaultSettings();
    const badRangePack = JSON.stringify({
      format: PERSPECTIVE_RULER_PACK_FORMAT,
      version: PERSPECTIVE_RULER_VERSION,
      activeSettings: createDefaultSettings(),
      presets: [
        {
          id: "bad-vp",
          name: "BadVP",
          note: "",
          builtin: false,
          settings: {
            ...badRange,
            perspective: { ...badRange.perspective, vp1: { x: 9.9, y: 0.5 } },
          },
        },
      ],
    });
    expect(
      perspectiveRulerActions.importSharePackJson(pid, badRangePack, "rename", storage).ok,
    ).toBe(false);
    expect(getPerspectiveRulerSnapshot(pid, storage)).toEqual(beforeReject);

    // Post-merge > 64 custom presets rejected atomically
    const capPid = "proj-s8-cap";
    for (let i = 1; i <= MAX_CUSTOM_PRESETS; i += 1) {
      perspectiveRulerActions.saveCustomPreset(capPid, `Cap${i}`, "", storage);
    }
    const beforeCap = getPerspectiveRulerSnapshot(capPid, storage);
    const extraPack = JSON.stringify({
      format: PERSPECTIVE_RULER_PACK_FORMAT,
      version: PERSPECTIVE_RULER_VERSION,
      activeSettings: createDefaultSettings(),
      presets: [
        {
          id: "extra-65",
          name: "Extra65",
          note: "",
          builtin: false,
          settings: createDefaultSettings(),
        },
      ],
    });
    expect(
      perspectiveRulerActions.importSharePackJson(capPid, extraPack, "rename", storage).ok,
    ).toBe(false);
    expect(getPerspectiveRulerSnapshot(capPid, storage)).toEqual(beforeCap);

    // Rename mode appends suffix when colliding
    const renPid = "proj-s8-rename";
    perspectiveRulerActions.saveCustomPreset(renPid, "街並み", "", storage);
    const renPack = JSON.stringify({
      format: PERSPECTIVE_RULER_PACK_FORMAT,
      version: PERSPECTIVE_RULER_VERSION,
      activeSettings: createDefaultSettings(),
      presets: [
        {
          id: "ren-1",
          name: "街並み",
          note: "",
          builtin: false,
          settings: createDefaultSettings(),
        },
      ],
    });
    expect(perspectiveRulerActions.importSharePackJson(renPid, renPack, "rename", storage).ok).toBe(
      true,
    );
    expect(getPerspectiveRulerSnapshot(renPid, storage).data.customPresets.length).toBe(2);

    // Rollback restores prior raw storage text AND subsequent valid write succeeds
    let failOnce = false;
    const flakyStorage = createMemoryStorage();
    const origSet = flakyStorage.setItem.bind(flakyStorage);
    flakyStorage.setItem = (k: string, v: string) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("SimulatedFail");
      }
      origSet(k, v);
    };
    const rPid = "proj-s8-rollback";
    expect(
      perspectiveRulerActions.updateSettings(rPid, (p) => ({ ...p, enabled: true }), {
        storage: flakyStorage,
      }).ok,
    ).toBe(true);
    const key = `${PERSPECTIVE_RULER_STORAGE_PREFIX}${rPid}`;
    const savedRaw = flakyStorage.rawMap.get(key);
    failOnce = true;
    expect(
      perspectiveRulerActions.updateSettings(rPid, (p) => ({ ...p, locked: true }), {
        storage: flakyStorage,
      }).ok,
    ).toBe(false);
    expect(flakyStorage.rawMap.get(key)).toBe(savedRaw);
    expect(getPerspectiveRulerSnapshot(rPid, flakyStorage).data.settings.locked).toBe(false);
    // Next valid write succeeds cleanly
    expect(
      perspectiveRulerActions.updateSettings(rPid, (p) => ({ ...p, locked: true }), {
        storage: flakyStorage,
      }).ok,
    ).toBe(true);
    expect(getPerspectiveRulerSnapshot(rPid, flakyStorage).data.settings.locked).toBe(true);

    // Non-destructive rendering: renderPhotoProToCanvas output is byte-identical regardless of ruler ON/OFF
    const client = createBrowserStudioClient();
    const proj = await client.createProject({
      name: "NonDestructive_1239",
      canvas: { width: 8, height: 8, fps: 30, backgroundHex: "#141518" },
    });
    const makeCanvas = (w: number, h: number) => {
      const buf = new Uint8ClampedArray(w * h * 4);
      const ctx = {
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        clip() {},
        translate() {},
        rotate() {},
        scale() {},
        drawImage() {},
        fillStyle: "#000",
        globalAlpha: 1,
        globalCompositeOperation: "source-over",
        fillRect(x: number, y: number, rw: number, rh: number) {
          for (let yy = Math.max(0, y); yy < Math.min(h, y + rh); yy += 1) {
            for (let xx = Math.max(0, x); xx < Math.min(w, x + rw); xx += 1) {
              const i = (yy * w + xx) * 4;
              buf[i] = 40;
              buf[i + 1] = 80;
              buf[i + 2] = 120;
              buf[i + 3] = 255;
            }
          }
        },
        fill() {},
        clearRect() {
          buf.fill(0);
        },
        getImageData: () => ({ data: new Uint8ClampedArray(buf), width: w, height: h }),
        putImageData: (img: { data: Uint8ClampedArray }) => buf.set(img.data),
      };
      return {
        width: w,
        height: h,
        __buf: buf,
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement & { __buf: Uint8ClampedArray };
    };
    const cOff = makeCanvas(8, 8);
    const cOn = makeCanvas(8, 8);
    renderPhotoProToCanvas(cOff, proj, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      createOffscreenCanvas: makeCanvas,
    });
    perspectiveRulerActions.applyPreset(proj.id, "three_point_worm", storage);
    renderPhotoProToCanvas(cOn, proj, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
      createOffscreenCanvas: makeCanvas,
    });
    expect(Array.from(cOn.__buf)).toEqual(Array.from(cOff.__buf));
  });

  it("S9: 実DOM + StrictMode 検証（ドラッグ確定/Escape・blur・lostpointercapture・pointerId不一致・projectId切替・IME/e.repeat・単一alert・Blob3点解放・LIFO）", async () => {
    // Lightweight DOM harness compatible with React 19 createRoot
    type Listener = { fn: (ev: Record<string, unknown>) => void; capture: boolean };
    class MiniNode {
      nodeType: number;
      nodeName: string;
      ownerDocument: MiniDoc | null;
      parentNode: MiniNode | null = null;
      childNodes: MiniNode[] = [];
      listeners = new Map<string, Listener[]>();
      constructor(nodeType: number, nodeName: string, doc: MiniDoc | null) {
        this.nodeType = nodeType;
        this.nodeName = nodeName;
        this.ownerDocument = doc;
      }
      get firstChild() {
        return this.childNodes[0] ?? null;
      }
      get nextSibling(): MiniNode | null {
        if (!this.parentNode) return null;
        const i = this.parentNode.childNodes.indexOf(this);
        return this.parentNode.childNodes[i + 1] ?? null;
      }
      get textContent(): string {
        return this.childNodes.map((c) => c.textContent).join("");
      }
      set textContent(v: string) {
        this.childNodes = v ? [new MiniText(v, this.ownerDocument)] : [];
        if (this.childNodes[0]) this.childNodes[0].parentNode = this;
      }
      appendChild<T extends MiniNode>(child: T): T {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      }
      insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        const i = ref ? this.childNodes.indexOf(ref) : -1;
        if (i < 0) this.childNodes.push(child);
        else this.childNodes.splice(i, 0, child);
        return child;
      }
      removeChild<T extends MiniNode>(child: T): T {
        const i = this.childNodes.indexOf(child);
        if (i >= 0) {
          this.childNodes.splice(i, 1);
          child.parentNode = null;
        }
        return child;
      }
      remove() {
        this.parentNode?.removeChild(this);
      }
      addEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
        const capture =
          typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
        const list = this.listeners.get(type) ?? [];
        list.push({ fn, capture });
        this.listeners.set(type, list);
      }
      removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
        const capture =
          typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
        const list = this.listeners.get(type) ?? [];
        this.listeners.set(
          type,
          list.filter((l) => !(l.fn === fn && l.capture === capture)),
        );
      }
      dispatchEvent(ev: Record<string, unknown>) {
        const list = [...(this.listeners.get(String(ev.type)) ?? [])];
        for (const l of list) l.fn(ev);
        return !ev.defaultPrevented;
      }
    }
    class MiniText extends MiniNode {
      nodeValue: string;
      constructor(t: string, doc: MiniDoc | null) {
        super(3, "#text", doc);
        this.nodeValue = t;
      }
      override get textContent() {
        return this.nodeValue;
      }
      override set textContent(v: string) {
        this.nodeValue = v;
      }
    }
    const getProps = (el: MiniEl): Record<string, unknown> => {
      const k = Object.keys(el).find((n) => n.startsWith("__reactProps$"));
      return k ? ((el as unknown as Record<string, Record<string, unknown>>)[k] ?? {}) : {};
    };
    class MiniEl extends MiniNode {
      tagName: string;
      namespaceURI: string | null;
      attrs = new Map<string, string>();
      style: Record<string, string> = {};
      value = "";
      disabled = false;
      checked = false;
      href = "";
      download = "";
      capturedIds = new Set<number>();
      constructor(tag: string, doc: MiniDoc | null, ns: string | null = null) {
        super(1, tag.toUpperCase(), doc);
        this.tagName = tag.toUpperCase();
        this.namespaceURI = ns;
      }
      setAttribute(k: string, v: string) {
        const s = String(v);
        this.attrs.set(k, s);
        if (k === "value") this.value = s;
        if (k === "disabled") this.disabled = true;
      }
      setAttributeNS(_ns: string | null, k: string, v: string) {
        this.setAttribute(k, v);
      }
      getAttribute(k: string) {
        return this.attrs.get(k) ?? null;
      }
      hasAttribute(k: string) {
        return this.attrs.has(k);
      }
      removeAttribute(k: string) {
        this.attrs.delete(k);
        if (k === "disabled") this.disabled = false;
      }
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500 };
      }
      get options(): MiniEl[] {
        return this.queryAll((e) => e.tagName === "OPTION");
      }
      setPointerCapture(id: number) {
        this.capturedIds.add(id);
      }
      releasePointerCapture(id: number) {
        this.capturedIds.delete(id);
        const props = getProps(this);
        if (typeof props.onLostPointerCapture === "function") {
          props.onLostPointerCapture({ pointerId: id, currentTarget: this, target: this });
        }
      }
      hasPointerCapture(id: number) {
        return this.capturedIds.has(id);
      }
      click() {
        if (this.disabled) return;
        const fn = getProps(this).onClick;
        if (typeof fn === "function") {
          fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} });
        }
      }
      queryAll(pred: (el: MiniEl) => boolean, out: MiniEl[] = []): MiniEl[] {
        for (const c of this.childNodes) {
          if (c instanceof MiniEl) {
            if (pred(c)) out.push(c);
            c.queryAll(pred, out);
          }
        }
        return out;
      }
      findTestId(id: string): MiniEl | null {
        return this.queryAll((e) => e.getAttribute("data-testid") === id)[0] ?? null;
      }
    }
    class MiniDoc extends MiniNode {
      body: MiniEl;
      documentElement: MiniEl;
      activeElement: MiniEl | null = null;
      constructor() {
        super(9, "#document", null);
        this.documentElement = new MiniEl("html", this);
        this.body = new MiniEl("body", this);
        this.documentElement.appendChild(this.body);
        this.appendChild(this.documentElement);
      }
      createElement(tag: string) {
        return new MiniEl(tag, this);
      }
      createElementNS(ns: string, tag: string) {
        return new MiniEl(tag, this, ns);
      }
      createTextNode(t: string) {
        return new MiniText(t, this);
      }
    }

    const g = globalThis as Record<string, unknown>;
    const saved = {
      document: g.document,
      window: g.window,
      Element: g.Element,
      HTMLElement: g.HTMLElement,
      SVGElement: g.SVGElement,
      Node: g.Node,
      ShadowRoot: g.ShadowRoot,
      HTMLIFrameElement: g.HTMLIFrameElement,
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
      createObjectURL: URL.createObjectURL,
      revokeObjectURL: URL.revokeObjectURL,
    };
    const doc = new MiniDoc();
    const winListeners = new Map<string, Listener[]>();
    const fakeWin = {
      document: doc,
      HTMLIFrameElement: class {},
      addEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
        const capture =
          typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
        const list = winListeners.get(type) ?? [];
        list.push({ fn, capture });
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: (ev: Record<string, unknown>) => void, opt?: unknown) {
        const capture =
          typeof opt === "boolean" ? opt : Boolean((opt as { capture?: boolean })?.capture);
        const list = winListeners.get(type) ?? [];
        winListeners.set(
          type,
          list.filter((l) => !(l.fn === fn && l.capture === capture)),
        );
      },
      dispatch(type: string, ev: Record<string, unknown>) {
        const list = [...(winListeners.get(type) ?? [])];
        for (const l of list) l.fn({ type, ...ev });
      },
    };
    g.document = doc;
    g.window = fakeWin;
    g.Element = MiniEl;
    g.HTMLElement = MiniEl;
    g.SVGElement = MiniEl;
    g.Node = MiniNode;
    g.ShadowRoot = class {};
    g.HTMLIFrameElement = class {};
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const revoked: string[] = [];
    let urlSeq = 0;
    URL.createObjectURL = () => `blob:persp-${++urlSeq}`;
    URL.revokeObjectURL = (u: string) => {
      revoked.push(u);
    };

    const host = doc.createElement("div");
    doc.body.appendChild(host);
    const root: Root = createRoot(host as unknown as Element);

    try {
      // (A) Drag lifecycle: commit with synchronous lostpointercapture, pointerId mismatch ignored, Escape/blur cancel, projectId switch cancel
      const commits: unknown[] = [];
      const baseSettings = {
        ...createDefaultSettings(),
        enabled: true,
        visible: true,
        locked: false,
        perspective: {
          ...createDefaultSettings().perspective,
          mode: "two_point" as const,
          vp1: { x: 0.3, y: 0.5 },
          vp2: { x: 0.8, y: 0.5 },
        },
      };
      const renderOverlay = (pid: string | null) =>
        act(() => {
          root.render(
            createElement(
              StrictMode,
              null,
              createElement(PerspectiveRulerOverlay, {
                projectId: pid,
                settings: baseSettings,
                canvasWidth: 1000,
                canvasHeight: 500,
                onCommitSettings: (next) => commits.push({ pid, next }),
              }),
            ),
          );
        });

      renderOverlay("proj-drag-a");
      const vp1Btn = host.findTestId("persp-ruler-vp-handle-vp1");
      expect(vp1Btn).not.toBeNull();

      // Pointer drag commit (even with synchronous lostpointercapture!)
      act(() => {
        (getProps(vp1Btn!).onPointerDown as (e: unknown) => void)({
          button: 0,
          pointerId: 7,
          currentTarget: vp1Btn,
          preventDefault() {},
          stopPropagation() {},
        });
      });
      // Mismatched pointerId move is ignored
      act(() => {
        fakeWin.dispatch("pointermove", { pointerId: 99, clientX: 999, clientY: 250 });
        fakeWin.dispatch("pointermove", { pointerId: 7, clientX: 420, clientY: 210 });
      });
      act(() => {
        (getProps(vp1Btn!).onPointerUp as (e: unknown) => void)({
          pointerId: 7,
          currentTarget: vp1Btn,
        });
      });
      expect(commits.length).toBe(1);
      expect((commits[0] as { next: typeof baseSettings }).next.perspective.vp1.x).toBeCloseTo(
        0.42,
        3,
      );
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Escape cancels drag with zero commit
      act(() => {
        (getProps(vp1Btn!).onPointerDown as (e: unknown) => void)({
          button: 0,
          pointerId: 8,
          currentTarget: vp1Btn,
          preventDefault() {},
          stopPropagation() {},
        });
        fakeWin.dispatch("pointermove", { pointerId: 8, clientX: 600, clientY: 200 });
        invokeTopModalEscapeHandler();
      });
      expect(commits.length).toBe(1);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // Switching projectId mid-drag cancels without committing to B
      act(() => {
        (getProps(vp1Btn!).onPointerDown as (e: unknown) => void)({
          button: 0,
          pointerId: 9,
          currentTarget: vp1Btn,
          preventDefault() {},
          stopPropagation() {},
        });
        fakeWin.dispatch("pointermove", { pointerId: 9, clientX: 700, clientY: 180 });
      });
      renderOverlay("proj-drag-b");
      expect(commits.length).toBe(1);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // (B) Panel under StrictMode: 1 action = 1 write, single role="alert", aria-invalid, IME/repeat guard,
      //     isLocked hides loadCorrupted, Escape LIFO on share drawer, Blob URL 3-point cleanup
      const storage = createMemoryStorage();
      const pidPanel = "proj-panel-dom";
      const renderPanel = (props: {
        projectId: string | null;
        disabled?: boolean;
        share?: boolean;
      }) =>
        act(() => {
          root.render(
            createElement(
              StrictMode,
              null,
              createElement(PerspectiveRulerPanel, {
                projectId: props.projectId,
                canvasWidth: 1920,
                canvasHeight: 1080,
                disabled: props.disabled,
                defaultShareOpen: props.share,
                storage,
                blobRevokeGraceMs: 40,
              }),
            ),
          );
        });

      renderPanel({ projectId: pidPanel });
      const beforeSetCount = storage.setCount;
      act(() => {
        host.findTestId("persp-ruler-enabled-toggle")?.click();
      });
      expect(storage.setCount - beforeSetCount).toBe(1);

      // Invalid empty save => single role="alert" + aria-invalid="true"
      act(() => {
        host.findTestId("persp-ruler-preset-save-btn")?.click();
      });
      const alerts = host.queryAll((e) => e.getAttribute("role") === "alert");
      expect(alerts.length).toBe(1);
      expect(host.findTestId("persp-ruler-preset-name-input")?.getAttribute("aria-invalid")).toBe(
        "true",
      );

      // IME & e.repeat prevented on Undo button
      let repPrevented = false;
      const undoBtn = host.findTestId("persp-ruler-undo-btn")!;
      (getProps(undoBtn).onKeyDown as (e: unknown) => void)({
        key: "Enter",
        repeat: true,
        nativeEvent: { isComposing: false },
        preventDefault() {
          repPrevented = true;
        },
      });
      expect(repPrevented).toBe(true);

      // Text input preserves IME composing Enter (neither preventDefault nor save) and Backspace repeat
      const nameInput = host.findTestId("persp-ruler-preset-name-input")!;
      const presetCountBefore = getPerspectiveRulerSnapshot(pidPanel, storage).data.customPresets
        .length;
      let imeEnterPrevented = false;
      (getProps(nameInput).onKeyDown as (e: unknown) => void)({
        key: "Enter",
        repeat: false,
        nativeEvent: { isComposing: true, keyCode: 229 },
        preventDefault() {
          imeEnterPrevented = true;
        },
      });
      expect(imeEnterPrevented).toBe(false);
      expect(getPerspectiveRulerSnapshot(pidPanel, storage).data.customPresets.length).toBe(
        presetCountBefore,
      );

      let backspacePrevented = false;
      (getProps(nameInput).onKeyDown as (e: unknown) => void)({
        key: "Backspace",
        repeat: true,
        nativeEvent: { isComposing: false },
        preventDefault() {
          backspacePrevented = true;
        },
      });
      expect(backspacePrevented).toBe(false);

      let enterRepeatPrevented = false;
      (getProps(nameInput).onKeyDown as (e: unknown) => void)({
        key: "Enter",
        repeat: true,
        nativeEvent: { isComposing: false },
        preventDefault() {
          enterRepeatPrevented = true;
        },
      });
      expect(enterRepeatPrevented).toBe(true);
      expect(getPerspectiveRulerSnapshot(pidPanel, storage).data.customPresets.length).toBe(
        presetCountBefore,
      );

      // Share drawer Escape LIFO & Blob URL 3-point cleanup (click toggle to open real drawer)
      act(() => {
        host.findTestId("persp-ruler-share-toggle")?.click();
      });
      expect(hasActiveModalEscapeHandler()).toBe(true);

      act(() => {
        host.findTestId("persp-ruler-export-json-btn")?.click();
      });
      // (1) NOT revoked synchronously
      expect(revoked.length).toBe(0);

      // (2) Revoked after grace timer
      await act(async () => {
        await new Promise((r) => setTimeout(r, 80));
      });
      expect(revoked.length).toBe(1);

      // (3) Unmount before grace timer fires revokes immediately & clears handler
      act(() => {
        host.findTestId("persp-ruler-export-csv-btn")?.click();
      });
      expect(revoked.length).toBe(1);
      act(() => {
        root.unmount();
      });
      expect(revoked.length).toBe(2);
      expect(hasActiveModalEscapeHandler()).toBe(false);

      // loadCorrupted alert hidden when disabled
      const corruptStorage = createMemoryStorage();
      corruptStorage.rawMap.set(`${PERSPECTIVE_RULER_STORAGE_PREFIX}proj-corrupt`, "{not json");
      perspectiveRulerActions.resetMemoryCacheForTests();
      const lockedHtml = renderToStaticMarkup(
        createElement(PerspectiveRulerPanel, {
          projectId: "proj-corrupt",
          canvasWidth: 1920,
          canvasHeight: 1080,
          disabled: true,
          storage: corruptStorage,
        }),
      );
      expect(lockedHtml).not.toContain('role="alert"');
    } finally {
      try {
        act(() => {
          root.unmount();
        });
      } catch {
        // already unmounted
      }
      g.document = saved.document;
      g.window = saved.window;
      g.Element = saved.Element;
      g.HTMLElement = saved.HTMLElement;
      g.SVGElement = saved.SVGElement;
      g.Node = saved.Node;
      g.ShadowRoot = saved.ShadowRoot;
      g.HTMLIFrameElement = saved.HTMLIFrameElement;
      g.IS_REACT_ACT_ENVIRONMENT = saved.IS_REACT_ACT_ENVIRONMENT;
      URL.createObjectURL = saved.createObjectURL;
      URL.revokeObjectURL = saved.revokeObjectURL;
    }
  });
});
