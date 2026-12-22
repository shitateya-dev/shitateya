import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ColorCurvesPanel } from "../features/timeline/ColorCurvesPanel";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import {
  applyColorCurvesToImageData,
  buildColorCurvesLut,
  buildColorCurvesPresetSpec,
  buildQuickHueAnchorPoints,
  COLOR_CURVE_CHANNELS,
  COLOR_CURVE_LUT_SIZE,
  COLOR_CURVE_QUICK_ANCHORS,
  COLOR_CURVES_PRESETS,
  type ColorCurvesSpec,
  createDefaultColorCurvesSpec,
  DEFAULT_COLOR_CURVES_SPEC,
  evaluateColorCurve,
  getColorCurvesSummaryBadge,
  hasActiveColorCurvesEffect,
  hueDegToUnit,
  isColorCurvesDefault,
  isCurveFlat,
  rgbToHsl,
} from "../features/timeline/colorCurvesEngine";
import {
  buildColorCurvesKey,
  COLOR_CURVES_STORAGE_KEY,
  colorCurvesActions,
  DEFAULT_COLOR_CURVES,
  getColorCurvesStoreSnapshot,
  resolveActiveColorCurvesForFrame,
  resolveClipColorCurves,
} from "../features/timeline/colorCurvesStore";
import { applyColorCurvesPostProcessToCanvas } from "../features/timeline/ProgramMonitor";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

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

function createTwoPatchFrame(
  leftRgb: readonly [number, number, number],
  rightRgb: readonly [number, number, number],
  width = 32,
  height = 16,
) {
  const data = new Uint8ClampedArray(width * height * 4);
  const halfX = Math.floor(width / 2);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const rgb = x < halfX ? leftRgb : rightRgb;
      const o = (y * width + x) * 4;
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      data[o + 3] = 255;
    }
  }
  return { width, height, data };
}

function samplePatchMeanRgb(
  frame: { width: number; height: number; data: Uint8ClampedArray },
  side: "left" | "right",
): [number, number, number] {
  const halfX = Math.floor(frame.width / 2);
  const startX = side === "left" ? 0 : halfX;
  const endX = side === "left" ? halfX : frame.width;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let y = 0; y < frame.height; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const o = (y * frame.width + x) * 4;
      rSum += frame.data[o];
      gSum += frame.data[o + 1];
      bSum += frame.data[o + 2];
      count += 1;
    }
  }
  return [rSum / count, gSum / count, bSum / count];
}

function maxRgbDelta(a: readonly [number, number, number], b: readonly [number, number, number]) {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

function maxBufferAbsDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let maxDiff = 0;
  for (let i = 0; i < a.length; i += 1) {
    const diff = Math.abs(a[i] - b[i]);
    if (diff > maxDiff) maxDiff = diff;
  }
  return maxDiff;
}

function createMockCanvasFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): HTMLCanvasElement {
  const imageData = { width, height, data: rgba };
  const ctx = {
    getImageData: () => imageData,
    putImageData: (next: { data: Uint8ClampedArray }) => {
      if (next.data !== rgba) {
        rgba.set(next.data);
      }
    },
  };
  return {
    width,
    height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstVideoTrack = timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0);
  const firstClip = firstVideoTrack?.clips[0] ?? null;

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.17",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
    density: "laptop",
    viewportWidth: 1280,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: project.filePath ?? null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: project.id,
      lastRevision: project.revision,
      lastSyncedAtMs: null,
      externalUpdateCount: 0,
      syncSource: "browser-demo",
    },
    canUndo: false,
    canRedo: false,
    selectedLayerId: null,
    selectedLayer: null,
    selectedClipId: firstClip?.id ?? null,
    selectedTrackId: firstVideoTrack?.id ?? null,
    selectedSubtitleCueId: null,
    selectedClip: firstClip,
    playheadMs: 0,
    isPlaying: false,
    timelineZoom: 1,
    loadedImages: new Map(),
    activeTool: "select",
    brushColor: "#ffffff",
    brushSize: 16,
    brushOpacity: 1,
    activeShapeTool: "rectangle",
    shapeFillColor: "#ffffff",
    shapeStrokeColor: "#000000",
    shapeStrokeWidth: 2,
    shapeCornerRadius: 0,
    activeBrush: { size: 16, hardness: 0.8, opacity: 1, spacing: 0.25, color: "#ffffff" },
    activeCloneBrush: { size: 24, hardness: 0.7, opacity: 1 },
    cloneSourcePoint: null,
    activeEraser: { size: 24, hardness: 0.8, opacity: 1 },
    activeMaskBrush: { size: 24, hardness: 0.8, opacity: 1, paintValue: 255 },
    selectionMask: null,
    selectionDraft: null,
    isEditingMask: false,
    zoomPercent: 100,
    fitZoomPercent: 100,
    panX: 0,
    panY: 0,
    showGrid: false,
    showRulers: true,
    showGuides: true,
    snapToGrid: true,
    snapToGuides: true,
    activeGuides: [],
    setWorkspace: noop,
    setActiveTool: noop,
    setBrushColor: noop,
    setBrushSize: noop,
    setBrushOpacity: noop,
    setActiveShapeTool: noop,
    setShapeFillColor: noop,
    setShapeStrokeColor: noop,
    setShapeStrokeWidth: noop,
    setShapeCornerRadius: noop,
    setActiveBrush: noop,
    setActiveCloneBrush: noop,
    setCloneSourcePoint: noop,
    setActiveEraser: noop,
    setActiveMaskBrush: noop,
    setSelectionMask: noop,
    setSelectionDraft: noop,
    setIsEditingMask: noop,
    setZoomPercent: noop,
    setFitZoomPercent: noop,
    setPanX: noop,
    setPanY: noop,
    resetViewport: noop,
    toggleGrid: noop,
    toggleRulers: noop,
    toggleGuides: noop,
    toggleSnapToGrid: noop,
    toggleSnapToGuides: noop,
    setActiveGuides: noop,
    selectLayer: noop,
    selectClip: noop,
    selectSubtitleCue: noop,
    setPlayheadMs: noop,
    setIsPlaying: noop,
    setTimelineZoom: noop,
    loopPlayback: false,
    setLoopPlayback: noop,
    createNewProject: asyncNoop,
    openProject: asyncNoop,
    saveProject: asyncNoop,
    saveProjectAs: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    addRasterLayer: asyncNoop,
    addTextLayer: asyncNoop,
    addShapeLayer: asyncNoop,
    addAdjustmentLayer: asyncNoop,
    duplicateLayer: asyncNoop,
    deleteLayer: asyncNoop,
    toggleLayerVisibility: asyncNoop,
    toggleLayerLock: asyncNoop,
    renameLayer: asyncNoop,
    updateLayerOpacity: asyncNoop,
    updateLayerBlendMode: asyncNoop,
    reorderLayer: asyncNoop,
    updateLayerTransform: asyncNoop,
    updateLayerText: asyncNoop,
    updateLayerShape: asyncNoop,
    updateLayerAdjustment: asyncNoop,
    setLayerEffects: asyncNoop,
    addLayerMask: asyncNoop,
    removeLayerMask: asyncNoop,
    toggleLayerMaskEnabled: asyncNoop,
    invertLayerMask: asyncNoop,
    commitBrushStroke: asyncNoop,
    applyRetouchFilter: asyncNoop,
    fillSelection: asyncNoop,
    clearSelectionPixels: asyncNoop,
    addTimelineClip: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitSelectedClip: asyncNoop,
    deleteSelectedClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    updateClipAdjustmentById: asyncNoop,
    updateSelectedClipTransition: asyncNoop,
    updateSelectedClipKeyframes: asyncNoop,
    updateSelectedClipBlendMode: asyncNoop,
    updateSelectedClipSpeed: asyncNoop,
    addSubtitleCue: asyncNoop,
    updateSubtitleCue: asyncNoop,
    deleteSubtitleCue: asyncNoop,
    toggleTrackMute: asyncNoop,
    toggleTrackSolo: asyncNoop,
    toggleTrackLock: asyncNoop,
    importMediaFile: asyncNoop,
    mediaAssets: [],
    importMediaFromDisk: asyncNoop,
    exportImage: asyncNoop,
    exportVideo: asyncNoop,
    refreshSync: asyncNoop,
    applyExternalSnapshot: noop,
  } as unknown as StudioStateController;
}

describe("Issue #399: DaVinci Resolve Selective Color Curves Studio", () => {
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    colorCurvesActions.resetAll({ clearStorage: true });
  });

  afterEach(() => {
    colorCurvesActions.resetAll({ clearStorage: true });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("Test 1 (hue_vs_hue): localized blue anchor shifts 240° -> 270° cleanly while red (0°) stays untouched (delta <= 2)", () => {
    const redRgb: [number, number, number] = [255, 0, 0];
    const blueRgb: [number, number, number] = [0, 0, 255];
    const frame = createTwoPatchFrame(redRgb, blueRgb);

    // +0.5 on hue_vs_hue = +30° shift (240° -> 270° violet-blue) with ±25° guard anchors
    const bluePoints = buildQuickHueAnchorPoints([], 240, 0.5);
    expect(bluePoints).toHaveLength(3);

    const spec: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_hue: bluePoints,
    };

    // Verify zero overshoot at red (0°) in the precomputed 256-entry LUT
    const lut = buildColorCurvesLut(spec);
    expect(lut.hueVsHue).toHaveLength(COLOR_CURVE_LUT_SIZE);
    expect(Math.abs(evaluateColorCurve("hue_vs_hue", bluePoints, hueDegToUnit(0)))).toBeLessThan(
      1e-5,
    );
    expect(evaluateColorCurve("hue_vs_hue", bluePoints, hueDegToUnit(240))).toBeCloseTo(0.5, 4);

    applyColorCurvesToImageData(frame, spec);

    const afterRed = samplePatchMeanRgb(frame, "left");
    const afterBlue = samplePatchMeanRgb(frame, "right");

    // Red patch stays untouched within delta <= 2
    expect(maxRgbDelta(afterRed, redRgb)).toBeLessThanOrEqual(2);

    // Blue patch shifts from 240° to ~270° (R rises to ~128, B stays ~255, G stays ~0)
    const [blueHueAfter] = rgbToHsl(afterBlue[0], afterBlue[1], afterBlue[2]);
    const blueHueDeg = blueHueAfter * 360;
    expect(blueHueDeg).toBeGreaterThan(266);
    expect(blueHueDeg).toBeLessThan(274);
  });

  it("Test 2 (hue_vs_sat): boosting green (120°) saturation increases green vividness while red stays unchanged", () => {
    const redRgb: [number, number, number] = [205, 65, 65];
    const greenRgb: [number, number, number] = [80, 175, 80];
    const frame = createTwoPatchFrame(redRgb, greenRgb);

    const [, greenSatBefore] = rgbToHsl(greenRgb[0], greenRgb[1], greenRgb[2]);

    const greenSatPoints = buildQuickHueAnchorPoints([], 120, 0.75);
    const spec: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_sat: greenSatPoints,
    };

    applyColorCurvesToImageData(frame, spec);

    const afterRed = samplePatchMeanRgb(frame, "left");
    const afterGreen = samplePatchMeanRgb(frame, "right");
    const [, greenSatAfter] = rgbToHsl(afterGreen[0], afterGreen[1], afterGreen[2]);

    expect(maxRgbDelta(afterRed, redRgb)).toBeLessThanOrEqual(2);
    expect(greenSatAfter).toBeGreaterThan(greenSatBefore + 0.18);
  });

  it("Test 3 (hue_vs_lum): lifting orange/skin (30°) luminance brightens orange while blue stays unchanged", () => {
    const orangeRgb: [number, number, number] = [195, 115, 35]; // hue = 30°
    const blueRgb: [number, number, number] = [40, 70, 210]; // hue ≈ 229°
    const frame = createTwoPatchFrame(orangeRgb, blueRgb);

    const [, , orangeLumBefore] = rgbToHsl(orangeRgb[0], orangeRgb[1], orangeRgb[2]);

    const orangeLumPoints = buildQuickHueAnchorPoints([], 30, 0.6);
    const spec: ColorCurvesSpec = {
      ...createDefaultColorCurvesSpec(),
      enabled: true,
      hue_vs_lum: orangeLumPoints,
    };

    applyColorCurvesToImageData(frame, spec);

    const afterOrange = samplePatchMeanRgb(frame, "left");
    const afterBlue = samplePatchMeanRgb(frame, "right");
    const [, , orangeLumAfter] = rgbToHsl(afterOrange[0], afterOrange[1], afterOrange[2]);

    expect(orangeLumAfter).toBeGreaterThan(orangeLumBefore + 0.14);
    expect(maxRgbDelta(afterBlue, blueRgb)).toBeLessThanOrEqual(2);
  });

  it("Test 4 (lum_vs_sat): pulling dark shadows (luma=0.10) to -1.0 yields neutral gray while bright patch (luma=0.60) stays vivid", () => {
    // Dark colored shadow: luma = (0.2126*52 + 0.7152*20 + 0.0722*12) / 255 ≈ 0.103
    const darkShadowRgb: [number, number, number] = [52, 20, 12];
    // Bright saturated warm orange: luma = (0.2126*245 + 0.7152*135 + 0.0722*40) / 255 ≈ 0.594
    const brightVividRgb: [number, number, number] = [245, 135, 40];
    const frame = createTwoPatchFrame(darkShadowRgb, brightVividRgb);

    const spec = buildColorCurvesPresetSpec("clean_neutral_blacks");
    expect(spec.enabled).toBe(true);
    expect(evaluateColorCurve("lum_vs_sat", spec.lum_vs_sat, 0.1)).toBeCloseTo(-1, 4);
    expect(evaluateColorCurve("lum_vs_sat", spec.lum_vs_sat, 0.6)).toBeCloseTo(0, 4);

    applyColorCurvesToImageData(frame, spec);

    const afterShadow = samplePatchMeanRgb(frame, "left");
    const afterBright = samplePatchMeanRgb(frame, "right");

    const shadowChromaSpread =
      Math.max(afterShadow[0], afterShadow[1], afterShadow[2]) -
      Math.min(afterShadow[0], afterShadow[1], afterShadow[2]);
    expect(shadowChromaSpread).toBeLessThanOrEqual(2);

    // Bright saturated patch at luma ≈ 0.60 remains vivid and untouched
    expect(maxRgbDelta(afterBright, brightVividRgb)).toBeLessThanOrEqual(1);
    const [, brightSatAfter] = rgbToHsl(afterBright[0], afterBright[1], afterBright[2]);
    expect(brightSatAfter).toBeGreaterThan(0.8);
  });

  it("Test 5: enabled=false or resetAll() restores pixels bit-identically (maxAbsDiff === 0)", () => {
    const redRgb: [number, number, number] = [230, 50, 40];
    const blueRgb: [number, number, number] = [40, 110, 235];
    const baseline = createTwoPatchFrame(redRgb, blueRgb);
    const originalCopy = new Uint8ClampedArray(baseline.data);

    // Apply an active cinema preset first and verify pixels actually change
    const activePreset = buildColorCurvesPresetSpec("teal_orange_cinema");
    const graded = createTwoPatchFrame(redRgb, blueRgb);
    applyColorCurvesToImageData(graded, activePreset);
    expect(maxBufferAbsDiff(graded.data, originalCopy)).toBeGreaterThan(5);

    // Disabled spec is a bit-identical no-op
    const disabledSpec: ColorCurvesSpec = { ...activePreset, enabled: false };
    const withDisabled = createTwoPatchFrame(redRgb, blueRgb);
    applyColorCurvesToImageData(withDisabled, disabledSpec);
    expect(maxBufferAbsDiff(withDisabled.data, originalCopy)).toBe(0);

    // Store resetAll() reverts clip spec to default flat curve -> bit-identical no-op
    colorCurvesActions.applyPreset("proj-1", "clip-1", "teal_orange_cinema");
    expect(
      hasActiveColorCurvesEffect(colorCurvesActions.getClipColorCurves("proj-1", "clip-1")),
    ).toBe(true);
    colorCurvesActions.resetAll("proj-1", "clip-1");
    const afterResetSpec = colorCurvesActions.getClipColorCurves("proj-1", "clip-1");
    expect(isColorCurvesDefault(afterResetSpec)).toBe(true);
    expect(hasActiveColorCurvesEffect(afterResetSpec)).toBe(false);

    const withReset = createTwoPatchFrame(redRgb, blueRgb);
    applyColorCurvesToImageData(withReset, afterResetSpec);
    expect(maxBufferAbsDiff(withReset.data, originalCopy)).toBe(0);

    // Canvas post-process helper also skips cleanly when disabled/reset
    const canvas = createMockCanvasFromRgba(
      new Uint8ClampedArray(originalCopy),
      baseline.width,
      baseline.height,
    );
    expect(applyColorCurvesPostProcessToCanvas(canvas, afterResetSpec)).toBe(false);
    expect(applyColorCurvesPostProcessToCanvas(canvas, activePreset)).toBe(true);
  });

  it("supports periodic wrap-around at red (0°), store persistence, presets, and default-collapsed ColorWheelsPanel accordion", async () => {
    // Quick anchor at red 0° wraps cleanly across 335° -> 0° -> 25°
    const redWrapped = buildQuickHueAnchorPoints([], 0, 0.5);
    expect(redWrapped).toHaveLength(3);
    expect(evaluateColorCurve("hue_vs_hue", redWrapped, 0)).toBeCloseTo(0.5, 4);
    expect(evaluateColorCurve("hue_vs_hue", redWrapped, hueDegToUnit(180))).toBeCloseTo(0, 4);

    // Verify all 5 presets and 6 quick anchors + 4 channels
    expect(COLOR_CURVE_CHANNELS).toHaveLength(4);
    expect(COLOR_CURVE_QUICK_ANCHORS).toHaveLength(6);
    expect(COLOR_CURVES_PRESETS).toHaveLength(5);
    for (const preset of COLOR_CURVES_PRESETS) {
      expect(hasActiveColorCurvesEffect(preset.spec)).toBe(true);
      expect(getColorCurvesSummaryBadge(preset.spec)).toBe(preset.shortLabel);
    }

    // Store persistence keyed by projectId::clipId + referential stability on default
    expect(buildColorCurvesKey("proj-A", "clip-9")).toBe("proj-A::clip-9");
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj-A", "clip-9")).toBe(
      DEFAULT_COLOR_CURVES,
    );

    colorCurvesActions.addQuickHueAnchor("proj-A", "clip-9", "hue_vs_sat", 240, 0.6);
    expect(globalThis.localStorage.getItem(COLOR_CURVES_STORAGE_KEY)).toContain("proj-A::clip-9");
    colorCurvesActions.toggleEnabled("proj-A", "clip-9");
    expect(colorCurvesActions.getClipColorCurves("proj-A", "clip-9").enabled).toBe(false);
    colorCurvesActions.toggleEnabled("proj-A", "clip-9");
    expect(colorCurvesActions.getClipColorCurves("proj-A", "clip-9").enabled).toBe(true);

    // Hydrate after in-memory wipe restores persisted curves
    colorCurvesActions.resetAll({ clearStorage: false });
    expect(resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj-A", "clip-9")).toBe(
      DEFAULT_COLOR_CURVES,
    );
    colorCurvesActions.hydrateFromStorage();
    const hydrated = resolveClipColorCurves(getColorCurvesStoreSnapshot(), "proj-A", "clip-9");
    expect(hydrated.enabled).toBe(true);
    expect(isCurveFlat(hydrated.hue_vs_sat)).toBe(false);

    // resolveActiveColorCurvesForFrame picks selected active clip
    expect(
      resolveActiveColorCurvesForFrame(
        getColorCurvesStoreSnapshot(),
        "proj-A",
        [{ id: "clip-9" }],
        "clip-9",
      ),
    ).toBe(hydrated);

    // resetCurve clears only the targeted channel
    colorCurvesActions.resetCurve("proj-A", "clip-9", "hue_vs_sat");
    expect(isCurveFlat(colorCurvesActions.getClipColorCurves("proj-A", "clip-9").hue_vs_sat)).toBe(
      true,
    );

    // Verify ColorWheelsPanel renders default-collapsed <details> right below FilmLookPanel
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "色相カーブ検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/cinema_sky_portrait.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "青空ポートレート", durationMs: 4000 }],
    });
    const selectedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0] ?? null;
    expect(selectedClip).not.toBeNull();
    if (!selectedClip) return;

    const studio = buildMockStudio(added.project, timeline);
    const panelHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio,
        selectedClip,
      }),
    );
    expect(panelHtml).toContain('data-testid="timeline-color-curves-section"');
    expect(panelHtml).toContain("色相・彩度・輝度カーブ");
    // Verify it appears right after FilmLookPanel section
    const filmLookIdx = panelHtml.indexOf('data-testid="timeline-film-look-section"');
    const colorCurvesIdx = panelHtml.indexOf('data-testid="timeline-color-curves-section"');
    expect(filmLookIdx).toBeGreaterThan(-1);
    expect(colorCurvesIdx).toBeGreaterThan(filmLookIdx);
    // Default collapsed: no `open` attribute on timeline-color-curves-section
    const sectionMatch = panelHtml.match(
      /<details[^>]*data-testid="timeline-color-curves-section"[^>]*>/,
    );
    expect(sectionMatch).not.toBeNull();
    expect(sectionMatch?.[0]).not.toMatch(/\bopen(?:=|\s|>)/);

    // Verify ColorCurvesPanel renders all 4 tabs, 6 quick anchors, 5 presets, and SVG canvas
    const curvesHtml = renderToStaticMarkup(
      createElement(ColorCurvesPanel, {
        spec: DEFAULT_COLOR_CURVES_SPEC,
        onChange: () => {},
        onResetAll: () => {},
      }),
    );
    expect(curvesHtml).toContain("色相→色相");
    expect(curvesHtml).toContain("色相→彩度");
    expect(curvesHtml).toContain("色相→輝度");
    expect(curvesHtml).toContain("輝度→彩度");
    expect(curvesHtml).toContain('data-testid="color-curves-svg"');
    expect(curvesHtml).toContain("ティール＆オレンジ");
    expect(curvesHtml).toContain("暗部の黒を引き締め");
    expect(curvesHtml).toContain("空の青を深く鮮やかに");
    expect(curvesHtml).toContain("肌色を明るく整える");
    expect(curvesHtml).toContain("緑を深みのある映画調へ");
    expect(curvesHtml).toContain("このカーブを戻す");
    expect(curvesHtml).toContain("すべて戻す");
  });
});
