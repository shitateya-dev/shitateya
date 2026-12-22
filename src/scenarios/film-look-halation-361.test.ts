import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import { colorNodeGraphActions } from "../features/timeline/colorNodeGraphStore";
import { FilmLookPanel } from "../features/timeline/FilmLookPanel";
import {
  applyFilmLookToImageData,
  buildFilmLookPresetSpec,
  createDefaultFilmLookSpec,
  DEFAULT_FILM_LOOK_SPEC,
  FILM_GRAIN_SIZE_OPTIONS,
  FILM_LOOK_PRESETS,
  type FilmLookPresetId,
  type FilmLookSpec,
  getFilmLookSummaryBadge,
  hasActiveFilmLookEffect,
  isFilmLookDefault,
  normalizeFilmLookSpec,
} from "../features/timeline/filmLookEngine";
import {
  buildFilmLookKey,
  DEFAULT_FILM_LOOK,
  FILM_LOOK_STORAGE_KEY,
  filmLookActions,
  getFilmLookStoreSnapshot,
  resolveActiveFilmLookForFrame,
  resolveClipFilmLook,
} from "../features/timeline/filmLookStore";
import { applyFilmLookPostProcessToCanvas } from "../features/timeline/ProgramMonitor";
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

function createSolidFrame(width: number, height: number, r: number, g: number, b: number) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const o = i * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = 255;
  }
  return { width, height, data };
}

function createBrightSpotFrame(width = 64, height = 64, bg = 10, spotRadius = 6, spotVal = 255) {
  const frame = createSolidFrame(width, height, bg, bg, bg);
  const cx = width / 2;
  const cy = height / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= spotRadius * spotRadius) {
        const o = (y * width + x) * 4;
        frame.data[o] = spotVal;
        frame.data[o + 1] = spotVal;
        frame.data[o + 2] = spotVal;
      }
    }
  }
  return frame;
}

function sampleRingStats(
  frame: { width: number; height: number; data: Uint8ClampedArray },
  minRadius: number,
  maxRadius: number,
) {
  const cx = frame.width / 2;
  const cy = frame.height / 2;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let y = 0; y < frame.height; y += 1) {
    for (let x = 0; x < frame.width; x += 1) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist >= minRadius && dist <= maxRadius) {
        const o = (y * frame.width + x) * 4;
        rSum += frame.data[o];
        gSum += frame.data[o + 1];
        bSum += frame.data[o + 2];
        count += 1;
      }
    }
  }
  return {
    r: count > 0 ? rSum / count : 0,
    g: count > 0 ? gSum / count : 0,
    b: count > 0 ? bSum / count : 0,
    luma: count > 0 ? (0.2126 * rSum + 0.7152 * gSum + 0.0722 * bSum) / count : 0,
    count,
  };
}

function computeLumaVariance(frame: { width: number; height: number; data: Uint8ClampedArray }) {
  const n = frame.width * frame.height;
  const lumas = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i += 1) {
    const o = i * 4;
    const y = 0.2126 * frame.data[o] + 0.7152 * frame.data[o + 1] + 0.0722 * frame.data[o + 2];
    lumas[i] = y;
    mean += y;
  }
  mean /= n;
  let sq = 0;
  for (let i = 0; i < n; i += 1) {
    const d = lumas[i] - mean;
    sq += d * d;
  }
  return sq / n;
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
  overrides: Partial<StudioStateController> = {},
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
    setPan: noop,
    resetView: noop,
    toggleGrid: noop,
    toggleRulers: noop,
    toggleGuides: noop,
    toggleSnapToGrid: noop,
    toggleSnapToGuides: noop,
    addGuide: noop,
    removeGuide: noop,
    clearGuides: noop,
    setPlayheadMs: noop,
    setIsPlaying: noop,
    togglePlaying: noop,
    setTimelineZoom: noop,
    selectLayer: noop,
    selectClip: noop,
    selectSubtitleCue: noop,
    createNewProject: asyncNoop,
    openProjectFromPath: asyncNoop,
    saveProject: asyncNoop,
    saveProjectAs: asyncNoop,
    exportProject: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    addLayer: asyncNoop,
    importImageLayer: asyncNoop,
    deleteLayer: asyncNoop,
    duplicateLayer: asyncNoop,
    toggleLayerVisibility: asyncNoop,
    toggleLayerLock: asyncNoop,
    setLayerOpacity: asyncNoop,
    setLayerBlendMode: asyncNoop,
    renameLayer: asyncNoop,
    moveLayerTransform: asyncNoop,
    reorderLayer: asyncNoop,
    updateLayerAdjustment: asyncNoop,
    resetLayerAdjustment: asyncNoop,
    updateLayerText: asyncNoop,
    commitBrushStroke: asyncNoop,
    commitShape: asyncNoop,
    commitCloneStampStroke: asyncNoop,
    commitEraserStroke: asyncNoop,
    addLayerMask: asyncNoop,
    removeLayerMask: asyncNoop,
    invertLayerMask: asyncNoop,
    paintLayerMask: asyncNoop,
    applyAdjustmentLayerPreset: asyncNoop,
    applyLayerEffects: asyncNoop,
    cropProjectCanvas: asyncNoop,
    resizeProjectCanvas: asyncNoop,
    setCanvasBackgroundColor: asyncNoop,
    importMediaToTimeline: asyncNoop,
    addTimelineTrack: asyncNoop,
    toggleTrackMute: asyncNoop,
    toggleTrackSolo: asyncNoop,
    toggleTrackLock: asyncNoop,
    toggleTrackVisibility: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitSelectedClipAtPlayhead: asyncNoop,
    deleteSelectedClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    updateClipAdjustment: asyncNoop,
    batchUpdateClipAdjustments: asyncNoop,
    updateSelectedClipSpeed: asyncNoop,
    updateSelectedClipVolume: asyncNoop,
    setClipTransition: asyncNoop,
    addSubtitleCue: asyncNoop,
    updateSubtitleCue: asyncNoop,
    deleteSubtitleCue: asyncNoop,
    setSubtitleTrackStyle: asyncNoop,
    exportTimelineVideo: asyncNoop,
    clearError: noop,
    refreshSync: asyncNoop,
    ...overrides,
  } as unknown as StudioStateController;
}

describe("Issue #361: Film Look Creator (Halation / Bloom / Film Grain / 6 Cinema Presets)", () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  beforeEach(() => {
    const mem = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: mem,
      configurable: true,
      writable: true,
    });
    filmLookActions.resetAll({ clearStorage: true });
    colorNodeGraphActions.resetAll({ clearStorage: true });
  });

  afterEach(() => {
    filmLookActions.resetAll({ clearStorage: true });
    colorNodeGraphActions.resetAll({ clearStorage: true });
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
    }
  });

  it("produces 100% bit-identical output when enabled is false (zero overhead bypass)", () => {
    const frame = createBrightSpotFrame(48, 48, 22, 6, 255);
    const before = new Uint8ClampedArray(frame.data);
    const spec: FilmLookSpec = {
      ...buildFilmLookPresetSpec("neon_night_halation"),
      enabled: false,
    };

    const returned = applyFilmLookToImageData(frame, spec, 42);
    expect(returned).toBe(frame);
    expect(Array.from(frame.data)).toEqual(Array.from(before));
  });

  it("generates a warm red-orange halation halo (R > G > B) around bright highlights over dark background", () => {
    const frame = createBrightSpotFrame(64, 64, 10, 6, 255);
    const spec: FilmLookSpec = {
      ...createDefaultFilmLookSpec(),
      enabled: true,
      halationStrength: 0.9,
      halationThreshold: 0.72,
      halationSpread: 0.75,
      halationHueShift: -4,
    };

    applyFilmLookToImageData(frame, spec, 1);

    const haloRing = sampleRingStats(frame, 7.5, 13);
    const farBackground = sampleRingStats(frame, 26, 30);

    // Warm crimson-orange bleed clearly lifts red far above blue & green
    expect(haloRing.r).toBeGreaterThan(35);
    expect(haloRing.r).toBeGreaterThan(haloRing.g + 15);
    expect(haloRing.g).toBeGreaterThan(haloRing.b);
    expect(haloRing.r - haloRing.b).toBeGreaterThan(25);
    // Distant dark background stays dark
    expect(farBackground.r).toBeLessThan(16);

    // Hue shift shifts crimson (-20) vs amber (+20)
    const crimsonFrame = createBrightSpotFrame(64, 64, 10, 6, 255);
    const amberFrame = createBrightSpotFrame(64, 64, 10, 6, 255);
    applyFilmLookToImageData(crimsonFrame, { ...spec, halationHueShift: -20 }, 1);
    applyFilmLookToImageData(amberFrame, { ...spec, halationHueShift: 20 }, 1);
    const crimsonRing = sampleRingStats(crimsonFrame, 7.5, 13);
    const amberRing = sampleRingStats(amberFrame, 7.5, 13);
    expect(amberRing.g / Math.max(1, amberRing.r)).toBeGreaterThan(
      crimsonRing.g / Math.max(1, crimsonRing.r),
    );
  });

  it("expands highlight luminance smoothly with optical bloom without turning monochrome glow red", () => {
    const baseline = createBrightSpotFrame(64, 64, 14, 6, 255);
    const beforeRing = sampleRingStats(baseline, 7.5, 14);

    const bloomed = createBrightSpotFrame(64, 64, 14, 6, 255);
    applyFilmLookToImageData(
      bloomed,
      {
        ...createDefaultFilmLookSpec(),
        enabled: true,
        bloomStrength: 0.85,
        bloomRadius: 0.7,
      },
      0,
    );

    const afterRing = sampleRingStats(bloomed, 7.5, 14);
    expect(afterRing.luma).toBeGreaterThan(beforeRing.luma + 12);
    // Neutral white highlight bloom expands R, G, and B evenly
    expect(Math.abs(afterRing.r - afterRing.b)).toBeLessThan(2);
  });

  it("applies deterministic luminance-weighted film grain that peaks in midtones and scales with 35mm / 16mm / 8mm gauge", () => {
    const midA = createSolidFrame(48, 48, 128, 128, 128);
    const midB = createSolidFrame(48, 48, 128, 128, 128);
    const midOtherFrame = createSolidFrame(48, 48, 128, 128, 128);
    const dark = createSolidFrame(48, 48, 12, 12, 12);
    const bright = createSolidFrame(48, 48, 246, 246, 246);

    const grainSpec: FilmLookSpec = {
      ...createDefaultFilmLookSpec(),
      enabled: true,
      grainAmount: 0.75,
      grainSize: "16mm",
    };

    applyFilmLookToImageData(midA, grainSpec, 10);
    applyFilmLookToImageData(midB, grainSpec, 10);
    applyFilmLookToImageData(midOtherFrame, grainSpec, 11);
    applyFilmLookToImageData(dark, grainSpec, 10);
    applyFilmLookToImageData(bright, grainSpec, 10);

    // Deterministic for same frameSeed, animated across different frameSeed
    expect(Array.from(midA.data)).toEqual(Array.from(midB.data));
    expect(Array.from(midA.data)).not.toEqual(Array.from(midOtherFrame.data));

    // Measurable midtone variance, stronger than deep shadows and clipped highlights
    const varMid = computeLumaVariance(midA);
    const varDark = computeLumaVariance(dark);
    const varBright = computeLumaVariance(bright);
    expect(varMid).toBeGreaterThan(45);
    expect(varMid).toBeGreaterThan(varDark * 2);
    expect(varMid).toBeGreaterThan(varBright * 2);

    // 8mm coarse grain produces higher variance than fine 35mm grain at equal grainAmount
    const fine35 = createSolidFrame(48, 48, 128, 128, 128);
    const coarse8 = createSolidFrame(48, 48, 128, 128, 128);
    applyFilmLookToImageData(fine35, { ...grainSpec, grainSize: "35mm" }, 7);
    applyFilmLookToImageData(coarse8, { ...grainSpec, grainSize: "8mm" }, 7);
    expect(computeLumaVariance(coarse8)).toBeGreaterThan(computeLumaVariance(fine35) * 1.8);
  });

  it("supports all 6 curated cinema presets with distinct filmic transforms, lifted blacks, vignette, split-tone, and monochrome", () => {
    expect(FILM_LOOK_PRESETS).toHaveLength(6);
    const expectedIds: readonly FilmLookPresetId[] = [
      "cinema_2383",
      "warm_35mm",
      "neon_night_halation",
      "retro_8mm",
      "silver_bw",
      "documentary_natural",
    ];
    expect(FILM_LOOK_PRESETS.map((p) => p.id)).toEqual(expectedIds);

    const outputs = new Map<FilmLookPresetId, string>();
    for (const preset of FILM_LOOK_PRESETS) {
      const spec = buildFilmLookPresetSpec(preset.id);
      expect(spec.enabled).toBe(true);
      expect(spec.presetId).toBe(preset.id);
      expect(hasActiveFilmLookEffect(spec)).toBe(true);
      expect(isFilmLookDefault(spec)).toBe(false);
      expect(getFilmLookSummaryBadge(spec)).toBe(preset.shortLabel);

      // Multi-tone color + bright highlight test frame
      const frame = createBrightSpotFrame(40, 40, 48, 5, 255);
      // Add a colorful patch in bottom-left
      for (let y = 26; y < 36; y += 1) {
        for (let x = 4; x < 14; x += 1) {
          const o = (y * 40 + x) * 4;
          frame.data[o] = 210;
          frame.data[o + 1] = 80;
          frame.data[o + 2] = 55;
        }
      }
      applyFilmLookToImageData(frame, spec, 5);
      outputs.set(preset.id, Array.from(frame.data.slice(0, 240)).join(","));
    }

    // All 6 presets yield distinct pixel outputs
    expect(new Set(outputs.values()).size).toBe(6);

    // Silver B&W converts colorful pixels to crisp monochrome (R === G === B)
    const bwFrame = createSolidFrame(24, 24, 220, 70, 40);
    applyFilmLookToImageData(bwFrame, buildFilmLookPresetSpec("silver_bw"), 3);
    const centerOff = (12 * 24 + 12) * 4;
    expect(bwFrame.data[centerOff]).toBe(bwFrame.data[centerOff + 1]);
    expect(bwFrame.data[centerOff + 1]).toBe(bwFrame.data[centerOff + 2]);

    // Cinema 2383 pushes dark shadows slightly teal (B > R) and bright highlights warm (R > B)
    const darkNeutral = createSolidFrame(24, 24, 32, 32, 32);
    const brightNeutral = createSolidFrame(24, 24, 215, 215, 215);
    const spec2383 = { ...buildFilmLookPresetSpec("cinema_2383"), grainAmount: 0, vignette: 0 };
    applyFilmLookToImageData(darkNeutral, spec2383, 0);
    applyFilmLookToImageData(brightNeutral, spec2383, 0);
    expect(darkNeutral.data[centerOff + 2]).toBeGreaterThan(darkNeutral.data[centerOff]);
    expect(brightNeutral.data[centerOff]).toBeGreaterThan(brightNeutral.data[centerOff + 2]);

    // Retro 8mm lifts pure blacks (shadowFade) and darkens corners relative to center (vignette)
    const blackFrame = createSolidFrame(32, 32, 0, 0, 0);
    applyFilmLookToImageData(
      blackFrame,
      { ...buildFilmLookPresetSpec("retro_8mm"), grainAmount: 0 },
      0,
    );
    const cIdx = (16 * 32 + 16) * 4;
    const cornerIdx = 0;
    expect(blackFrame.data[cIdx]).toBeGreaterThan(15);
    expect(blackFrame.data[cIdx]).toBeGreaterThan(blackFrame.data[cornerIdx]);
  });

  it("persists per-clip film look specs in localStorage with auto-enable on slider edits and stable default snapshots", () => {
    const snap0 = getFilmLookStoreSnapshot();
    const resolvedA = resolveClipFilmLook(snap0, "proj-1", "clip-a");
    const resolvedB = resolveClipFilmLook(snap0, "proj-1", "clip-a");
    expect(resolvedA).toBe(DEFAULT_FILM_LOOK);
    expect(resolvedB).toBe(DEFAULT_FILM_LOOK);
    expect(buildFilmLookKey("proj-1", "clip-a")).toBe("proj-1::clip-a");

    // Moving any slider via patchClipFilmLook auto-enables enabled=true
    const patched = filmLookActions.patchClipFilmLook("proj-1", "clip-a", {
      halationStrength: 0.62,
      bloomStrength: 0.35,
    });
    expect(patched.enabled).toBe(true);
    expect(patched.halationStrength).toBe(0.62);
    expect(patched.bloomStrength).toBe(0.35);

    // Preset applied to a separate clip stays isolated per clip
    const presetB = filmLookActions.applyPreset("proj-1", "clip-b", "retro_8mm");
    expect(presetB.presetId).toBe("retro_8mm");
    expect(presetB.grainSize).toBe("8mm");

    // Stored in localStorage and re-hydrated cleanly
    const rawSaved = globalThis.localStorage.getItem(FILM_LOOK_STORAGE_KEY);
    expect(rawSaved).toBeTruthy();
    filmLookActions.resetAll({ clearStorage: false });
    expect(resolveClipFilmLook(getFilmLookStoreSnapshot(), "proj-1", "clip-a").enabled).toBe(false);

    filmLookActions.hydrateFromStorage();
    const hydratedA = resolveClipFilmLook(getFilmLookStoreSnapshot(), "proj-1", "clip-a");
    const hydratedB = resolveClipFilmLook(getFilmLookStoreSnapshot(), "proj-1", "clip-b");
    expect(hydratedA.enabled).toBe(true);
    expect(hydratedA.halationStrength).toBe(0.62);
    expect(hydratedB.presetId).toBe("retro_8mm");

    // Active frame resolver prefers selected clip and skips disabled specs
    const activeForSelected = resolveActiveFilmLookForFrame(
      getFilmLookStoreSnapshot(),
      "proj-1",
      [{ id: "clip-a" }, { id: "clip-b" }],
      "clip-a",
    );
    expect(activeForSelected?.halationStrength).toBe(0.62);

    // Canvas post-processor helper updates canvas pixels when active and no-ops when disabled
    const frame = createBrightSpotFrame(32, 32, 12, 4, 255);
    const before = new Uint8ClampedArray(frame.data);
    const canvas = createMockCanvasFromRgba(frame.data, 32, 32);
    expect(applyFilmLookPostProcessToCanvas(canvas, { ...presetB, enabled: false }, 1)).toBe(false);
    expect(Array.from(frame.data)).toEqual(Array.from(before));

    expect(applyFilmLookPostProcessToCanvas(canvas, presetB, 1)).toBe(true);
    expect(Array.from(frame.data)).not.toEqual(Array.from(before));

    // Resetting returns to default spec
    const resetSpec = filmLookActions.resetClipFilmLook("proj-1", "clip-a");
    expect(resetSpec).toBe(DEFAULT_FILM_LOOK);
    expect(
      normalizeFilmLookSpec({ halationStrength: 99, halationThreshold: 0.1 }).halationStrength,
    ).toBe(1);
    expect(
      normalizeFilmLookSpec({ halationStrength: 99, halationThreshold: 0.1 }).halationThreshold,
    ).toBe(0.5);
  });

  it("mounts Film Look panel as a default-collapsed <details> accordion inside ColorWheelsPanel with pure natural Japanese labels", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "フィルムルック検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/night_neon_street.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "夜景ネオン", durationMs: 4000 }],
    });
    const selectedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0] ?? null;
    expect(selectedClip).not.toBeNull();
    if (!selectedClip) return;

    const studioLaptop = buildMockStudio(added.project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      selectedTrackId: "v1",
      selectedClipId: selectedClip.id,
    });
    const studioDesktop = buildMockStudio(added.project, timeline, {
      density: "desktop",
      viewportWidth: 1920,
      selectedTrackId: "v1",
      selectedClipId: selectedClip.id,
    });

    // Collapsed by default on both laptop (1280) and desktop (1920)
    for (const studio of [studioLaptop, studioDesktop]) {
      const html = renderToStaticMarkup(
        createElement(ColorWheelsPanel, {
          studio,
          selectedClip,
        }),
      );
      expect(html).toContain('data-testid="timeline-film-look-section"');
      expect(html).toContain("フィルムルック・ハレーション");
      // `<details` must NOT carry the `open` attribute by default
      const detailsTagMatch = html.match(
        /<details[^>]*data-testid="timeline-film-look-section"[^>]*>/,
      );
      expect(detailsTagMatch).not.toBeNull();
      expect(detailsTagMatch?.[0]).not.toMatch(/\bopen(?:=|\s|>)/);
    }

    // Expanded panel renders all 6 Japanese presets, 3 grain sizes, and sliders with natural Japanese labels
    const expandedHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: studioLaptop,
        selectedClip,
        initialFilmLookOpen: true,
      }),
    );
    expect(expandedHtml).toContain('data-testid="film-look-panel"');
    expect(expandedHtml).toContain('data-testid="film-look-enabled-toggle"');
    expect(expandedHtml).toContain('data-testid="film-look-reset-btn"');
    for (const preset of FILM_LOOK_PRESETS) {
      expect(expandedHtml).toContain(`data-testid="film-look-preset-${preset.id}"`);
      expect(expandedHtml).toContain(preset.label);
    }
    for (const sizeOpt of FILM_GRAIN_SIZE_OPTIONS) {
      expect(expandedHtml).toContain(`data-testid="film-look-grain-size-${sizeOpt.id}"`);
      expect(expandedHtml).toContain(sizeOpt.label);
    }
    expect(expandedHtml).toContain("ハレーション");
    expect(expandedHtml).toContain("ブルーム拡散");
    expect(expandedHtml).toContain("フィルム粒子");
    expect(expandedHtml).toContain("シャドウ持ち上げ");
    expect(expandedHtml).toContain("周辺減光");

    // Node bypass notice renders when lut_film node is bypassed while film look is enabled
    const bypassedNoticeHtml = renderToStaticMarkup(
      createElement(FilmLookPanel, {
        spec: buildFilmLookPresetSpec("neon_night_halation"),
        nodeBypassed: true,
        onChange: () => {},
        onReset: () => {},
      }),
    );
    expect(bypassedNoticeHtml).toContain('data-testid="film-look-node-bypass-notice"');
    expect(bypassedNoticeHtml).toContain("バイパス中");
    expect(DEFAULT_FILM_LOOK_SPEC.enabled).toBe(false);
  });
});
