import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  PHOTO_INSPECTOR_CATEGORIES,
  PhotoInspector,
  resolvePhotoInspectorCategory,
} from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { LiquifyPanel } from "../features/photo/LiquifyPanel";
import {
  appendLiquifyStroke,
  applyLiquifyPreset,
  applyLiquifyWarpToRgba,
  compileLiquifyDisplacementField,
  createDefaultLiquifyConfig,
  detectActiveLiquifyPreset,
  hasActiveLiquify,
  LIQUIFY_BRUSH_MODES,
  LIQUIFY_PRESETS,
  resetLiquifyConfig,
  sampleDisplacementAtNormalized,
  toggleLiquifyEnabled,
  undoLastLiquifyStroke,
} from "../features/photo/liquifyWarpEngine";
import {
  captureMagicWandPreviewSample,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  hasActiveLiquifyForLayer,
  photoProActions,
  resolveLayerLiquify,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

/**
 * Generates a high-contrast 64x64 RGBA test photo with:
 * - Distinct smooth spatial gradient across X/Y
 * - Centered bright coral disc (radius ~14px)
 * - Crisp dark reference grid lines every 8px
 * so push, bloat, pucker, twirl, reconstruct, and edge-pinning produce clear,
 * measurable pixel changes.
 */
function createStructuredPortraitRgba(width = 64, height = 64): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;
  const discR = Math.min(width, height) * 0.22;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      const isGrid = x % 8 === 0 || y % 8 === 0;
      if (dist <= discR) {
        rgba[idx] = isGrid ? 255 : 235;
        rgba[idx + 1] = isGrid ? 140 : 96;
        rgba[idx + 2] = isGrid ? 110 : 78;
        rgba[idx + 3] = 255;
      } else {
        const gx = Math.round((x / Math.max(1, width - 1)) * 180) + 30;
        const gy = Math.round((y / Math.max(1, height - 1)) * 180) + 30;
        rgba[idx] = isGrid ? 24 : gx;
        rgba[idx + 1] = isGrid ? 28 : gy;
        rgba[idx + 2] = isGrid ? 36 : 210 - Math.round((gx + gy) * 0.25);
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

function computeMeanAbsRgbDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let sum = 0;
  const count = Math.min(a.length, b.length);
  for (let i = 0; i < count; i += 4) {
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  }
  return sum / Math.max(1, (count / 4) * 3);
}

function countChangedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      changed += 1;
    }
  }
  return changed;
}

function countBrightCoralPixels(rgba: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i] >= 215 && rgba[i + 1] <= 150 && rgba[i + 2] <= 125) {
      count += 1;
    }
  }
  return count;
}

function isBitIdentical(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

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

function createMockCanvasFromBuffer(buf: PixelBufferLike): HTMLCanvasElement {
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    shadowColor: "transparent",
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    filter: "none",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    clip: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    rect: () => {},
    ellipse: () => {},
    arc: () => {},
    fill: () => {},
    stroke: () => {},
    drawImage: () => {},
    fillText: () => {},
    strokeText: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    getImageData: () => buf,
    putImageData: (next: PixelBufferLike) => {
      if (next.data !== buf.data) {
        buf.data.set(next.data);
      }
    },
  };
  return {
    width: buf.width,
    height: buf.height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noopAsync = async () => {};
  return {
    clientMode: "web",
    workspace: "photo",
    setWorkspace: () => {},
    activeStudioMode: "photo",
    setActiveStudioMode: () => {},
    density: "laptop",
    compactDrawer: "none",
    setCompactDrawer: () => {},
    docksHidden: false,
    setDocksHidden: () => {},
    project,
    timeline: null,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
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
    setInPointMs: () => {},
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
    addTimelineClip: noopAsync,
    moveTimelineClip: noopAsync,
    trimTimelineClip: noopAsync,
    splitTimelineClip: noopAsync,
    deleteTimelineClip: noopAsync,
    addSubtitleCue: noopAsync,
    setAudioGain: noopAsync,
    setMixPreset: noopAsync,
    applyTimelineColorGrade: noopAsync,
    applyTimelineColorWheels: noopAsync,
    addMediaTrack: noopAsync,
    toggleTrackMute: noopAsync,
    toggleTrackSolo: noopAsync,
    toggleTrackLock: noopAsync,
    rippleDeleteClip: noopAsync,
    addTimelineMarker: noopAsync,
    removeTimelineMarker: noopAsync,
    toggleTimelineMarker: noopAsync,
    clearTimelineMarkers: noopAsync,
    undo: noopAsync,
    redo: noopAsync,
    exportAsset: async () => null,
    ...overrides,
  } as unknown as StudioStateController;
}

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

afterEach(() => {
  photoProActions.resetPhotoProState();
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorageDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("Issue #247: Photo ゆがみ補正・リキファイ（非破壊メッシュ変形スタジオ）シナリオ", () => {
  it("シナリオ 1: 押し出し・膨張・収縮・渦巻きで実RGBAピクセルが明確に変形され、復元ブラシで元の形へ滑らかに戻り、リセットで完全に元画像へ復帰する", () => {
    const width = 64;
    const height = 64;
    const sourceRgba = createStructuredPortraitRgba(width, height);
    const baseCoralCount = countBrightCoralPixels(sourceRgba);

    // 1-A. 押し出し (push)
    const pushConfig = appendLiquifyStroke(createDefaultLiquifyConfig(), {
      mode: "push",
      x: 0.5,
      y: 0.5,
      dx: 0.14,
      dy: -0.04,
      radius: 0.28,
      strength: 85,
      pinEdges: true,
    });
    const pushedRgba = applyLiquifyWarpToRgba(sourceRgba, width, height, pushConfig);
    expect(countChangedPixels(sourceRgba, pushedRgba)).toBeGreaterThan(200);
    expect(computeMeanAbsRgbDiff(sourceRgba, pushedRgba)).toBeGreaterThan(2);

    // 1-B. 膨張 (bloat) は中央被写体の面積を増やし、収縮 (pucker) は中央被写体の面積を減らす
    const bloatConfig = appendLiquifyStroke(createDefaultLiquifyConfig(), {
      mode: "bloat",
      x: 0.5,
      y: 0.5,
      dx: 0,
      dy: 0,
      radius: 0.34,
      strength: 90,
      pinEdges: true,
    });
    const bloatedRgba = applyLiquifyWarpToRgba(sourceRgba, width, height, bloatConfig);
    expect(countBrightCoralPixels(bloatedRgba)).toBeGreaterThan(baseCoralCount + 30);

    const puckerConfig = appendLiquifyStroke(createDefaultLiquifyConfig(), {
      mode: "pucker",
      x: 0.5,
      y: 0.5,
      dx: 0,
      dy: 0,
      radius: 0.34,
      strength: 90,
      pinEdges: true,
    });
    const puckeredRgba = applyLiquifyWarpToRgba(sourceRgba, width, height, puckerConfig);
    expect(countBrightCoralPixels(puckeredRgba)).toBeLessThan(baseCoralCount - 30);

    // 1-C. 右渦巻き (twirl_cw) と左渦巻き (twirl_ccw) が異なる非対称な回転変形を生む
    const twirlCwConfig = appendLiquifyStroke(createDefaultLiquifyConfig(), {
      mode: "twirl_cw",
      x: 0.5,
      y: 0.5,
      dx: 0,
      dy: 0,
      radius: 0.34,
      strength: 90,
      pinEdges: true,
    });
    const twirlCcwConfig = appendLiquifyStroke(createDefaultLiquifyConfig(), {
      mode: "twirl_ccw",
      x: 0.5,
      y: 0.5,
      dx: 0,
      dy: 0,
      radius: 0.34,
      strength: 90,
      pinEdges: true,
    });
    const twirledCwRgba = applyLiquifyWarpToRgba(sourceRgba, width, height, twirlCwConfig);
    const twirledCcwRgba = applyLiquifyWarpToRgba(sourceRgba, width, height, twirlCcwConfig);
    expect(countChangedPixels(sourceRgba, twirledCwRgba)).toBeGreaterThan(250);
    expect(countChangedPixels(twirledCwRgba, twirledCcwRgba)).toBeGreaterThan(250);

    // 1-D. 複数ストローク後の復元ブラシ (reconstruct) は変形量を確実に元画像側へ緩和する
    let combinedConfig = appendLiquifyStroke(pushConfig, {
      mode: "twirl_cw",
      x: 0.5,
      y: 0.5,
      dx: 0,
      dy: 0,
      radius: 0.3,
      strength: 75,
      pinEdges: true,
    });
    const warpedBeforeReconstruct = applyLiquifyWarpToRgba(
      sourceRgba,
      width,
      height,
      combinedConfig,
    );
    const diffBefore = computeMeanAbsRgbDiff(sourceRgba, warpedBeforeReconstruct);
    expect(diffBefore).toBeGreaterThan(3);

    combinedConfig = appendLiquifyStroke(combinedConfig, {
      mode: "reconstruct",
      x: 0.5,
      y: 0.5,
      dx: 0,
      dy: 0,
      radius: 0.42,
      strength: 85,
      pinEdges: true,
    });
    const afterReconstruct1 = applyLiquifyWarpToRgba(sourceRgba, width, height, combinedConfig);
    const diffAfter1 = computeMeanAbsRgbDiff(sourceRgba, afterReconstruct1);
    expect(diffAfter1).toBeLessThan(diffBefore * 0.8);

    combinedConfig = appendLiquifyStroke(combinedConfig, {
      mode: "reconstruct",
      x: 0.5,
      y: 0.5,
      dx: 0,
      dy: 0,
      radius: 0.48,
      strength: 100,
      pinEdges: true,
    });
    const afterReconstruct2 = applyLiquifyWarpToRgba(sourceRgba, width, height, combinedConfig);
    const diffAfter2 = computeMeanAbsRgbDiff(sourceRgba, afterReconstruct2);
    expect(diffAfter2).toBeLessThan(diffAfter1 * 0.75);

    // 1-E. 1手戻す・一時無効・全体強度0・リセットで非破壊制御と完全復帰が成立する
    const undone = undoLastLiquifyStroke(combinedConfig);
    expect(undone.strokes).toHaveLength(combinedConfig.strokes.length - 1);

    const bypassed = toggleLiquifyEnabled(combinedConfig);
    expect(hasActiveLiquify(bypassed)).toBe(false);
    expect(
      isBitIdentical(sourceRgba, applyLiquifyWarpToRgba(sourceRgba, width, height, bypassed)),
    ).toBe(true);

    const zeroIntensity = { ...combinedConfig, intensity: 0 };
    expect(
      isBitIdentical(sourceRgba, applyLiquifyWarpToRgba(sourceRgba, width, height, zeroIntensity)),
    ).toBe(true);

    const reset = resetLiquifyConfig();
    expect(reset.strokes).toHaveLength(0);
    expect(
      isBitIdentical(sourceRgba, applyLiquifyWarpToRgba(sourceRgba, width, height, reset)),
    ).toBe(true);

    // 1-F. 4種のスタジオクイックプリセットすべてが有効な変形を適用できる
    for (const preset of LIQUIFY_PRESETS) {
      const presetCfg = applyLiquifyPreset(preset.id);
      expect(detectActiveLiquifyPreset(presetCfg)).toBe(preset.id);
      const presetRgba = applyLiquifyWarpToRgba(sourceRgba, width, height, presetCfg);
      expect(countChangedPixels(sourceRgba, presetRgba)).toBeGreaterThan(80);
    }
  });

  it("シナリオ 2: 端の固定保護 (pinEdges: true) を有効にすると画像の四辺付近を押しても四辺の変位が常に0で元ピクセルが完全保持され、内側だけが滑らかに変形する", () => {
    const width = 64;
    const height = 64;
    const sourceRgba = createStructuredPortraitRgba(width, height);

    // 四辺のすぐ近くへ強い押し出しストロークを集中適用
    let pinnedConfig = createDefaultLiquifyConfig();
    const borderStrokes = [
      { x: 0.04, y: 0.5, dx: 0.18, dy: 0.08 },
      { x: 0.96, y: 0.5, dx: -0.18, dy: -0.08 },
      { x: 0.5, y: 0.04, dx: 0.08, dy: 0.18 },
      { x: 0.5, y: 0.96, dx: -0.08, dy: -0.18 },
    ];
    for (const item of borderStrokes) {
      pinnedConfig = appendLiquifyStroke(pinnedConfig, {
        mode: "push",
        x: item.x,
        y: item.y,
        dx: item.dx,
        dy: item.dy,
        radius: 0.28,
        strength: 100,
        pinEdges: true,
      });
    }

    // 2-A. コンパイル済みメッシュの四辺すべてで変位が厳密に 0
    const field = compileLiquifyDisplacementField(pinnedConfig);
    expect(field.isIdentity).toBe(false);
    for (let i = 0; i <= 16; i += 1) {
      const t = i / 16;
      expect(sampleDisplacementAtNormalized(field, 0, t)).toEqual([0, 0]);
      expect(sampleDisplacementAtNormalized(field, 1, t)).toEqual([0, 0]);
      expect(sampleDisplacementAtNormalized(field, t, 0)).toEqual([0, 0]);
      expect(sampleDisplacementAtNormalized(field, t, 1)).toEqual([0, 0]);
    }

    // 2-B. 実RGBA出力でも四辺 (x=0, x=w-1, y=0, y=h-1) 全ピクセルが元画像とビット完全一致
    const pinnedRgba = applyLiquifyWarpToRgba(sourceRgba, width, height, pinnedConfig);
    for (let x = 0; x < width; x += 1) {
      const topIdx = x * 4;
      const bottomIdx = ((height - 1) * width + x) * 4;
      expect(Array.from(pinnedRgba.slice(topIdx, topIdx + 4))).toEqual(
        Array.from(sourceRgba.slice(topIdx, topIdx + 4)),
      );
      expect(Array.from(pinnedRgba.slice(bottomIdx, bottomIdx + 4))).toEqual(
        Array.from(sourceRgba.slice(bottomIdx, bottomIdx + 4)),
      );
    }
    for (let y = 0; y < height; y += 1) {
      const leftIdx = y * width * 4;
      const rightIdx = (y * width + (width - 1)) * 4;
      expect(Array.from(pinnedRgba.slice(leftIdx, leftIdx + 4))).toEqual(
        Array.from(sourceRgba.slice(leftIdx, leftIdx + 4)),
      );
      expect(Array.from(pinnedRgba.slice(rightIdx, rightIdx + 4))).toEqual(
        Array.from(sourceRgba.slice(rightIdx, rightIdx + 4)),
      );
    }

    // 2-C. 一方で画像内側は滑らかに変形されている
    const [interiorDx] = sampleDisplacementAtNormalized(field, 0.14, 0.5);
    expect(Math.abs(interiorDx)).toBeGreaterThan(0.02);
    expect(countChangedPixels(sourceRgba, pinnedRgba)).toBeGreaterThan(300);

    // 2-D. pinEdges: false にすると四辺の変位制限が外れることも確認
    const unpinnedConfig = {
      ...pinnedConfig,
      pinEdges: false,
      strokes: pinnedConfig.strokes.map((s) => ({ ...s, pinEdges: false })),
    };
    const unpinnedField = compileLiquifyDisplacementField(unpinnedConfig);
    const [leftEdgeDx] = sampleDisplacementAtNormalized(unpinnedField, 0, 0.5);
    expect(Math.abs(leftEdgeDx)).toBeGreaterThan(0.02);
  });

  it("シナリオ 3: photoProStore がレイヤー別・プロジェクト別にゆがみ補正を永続化し、photoProRenderer がライブ反映、PhotoInspector 内の LiquifyPanel が純日本語UIと単一リセットボタンで描画される", async () => {
    const memoryStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memoryStorage,
      configurable: true,
      writable: true,
    });

    const client = createBrowserStudioClient();
    const baseA = await client.createProject({
      name: "Portrait_Liquify_247_A",
      canvas: { width: 640, height: 360, fps: 30, backgroundHex: "#141518" },
    });
    const projectA = await client.addLayer({
      projectId: baseA.id,
      name: "人物ポートレート.png",
      kind: "image",
      sourcePath: "/samples/portrait-a.png",
    });
    const layerAId = projectA.layers[0].id;

    const baseB = await client.createProject({
      name: "Thumbnail_Liquify_247_B",
      canvas: { width: 640, height: 360, fps: 30, backgroundHex: "#141518" },
    });
    const projectB = await client.addLayer({
      projectId: baseB.id,
      name: "サムネイル素材.png",
      kind: "image",
      sourcePath: "/samples/thumb-b.png",
    });
    const layerBId = projectB.layers[0].id;

    // 3-A. レイヤー別・プロジェクト別保存と再読み込み復元 (localStorage)
    photoProActions.appendLayerLiquifyStroke(
      layerAId,
      {
        mode: "push",
        x: 0.35,
        y: 0.5,
        dx: 0.12,
        dy: 0,
        radius: 0.25,
        strength: 80,
        pinEdges: true,
      },
      projectA.id,
    );
    photoProActions.applyLayerLiquifyPreset(layerBId, "swirl_accent", projectB.id);

    expect(hasActiveLiquifyForLayer(getPhotoProState(), layerAId, projectA.id)).toBe(true);
    expect(hasActiveLiquifyForLayer(getPhotoProState(), layerBId, projectB.id)).toBe(true);
    expect(resolveLayerLiquify(getPhotoProState(), layerAId, projectB.id).strokes).toHaveLength(0);

    // メモリをクリアしてストレージから再ハイドレート
    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(resolveLayerLiquify(getPhotoProState(), layerAId, projectA.id).strokes).toHaveLength(0);

    photoProActions.hydrateLiquifyFromStorage();
    const restoredA = resolveLayerLiquify(getPhotoProState(), layerAId, projectA.id);
    const restoredB = resolveLayerLiquify(getPhotoProState(), layerBId, projectB.id);
    expect(restoredA.strokes).toHaveLength(1);
    expect(restoredA.strokes[0].mode).toBe("push");
    expect(restoredB.strokes).toHaveLength(1);
    expect(restoredB.strokes[0].mode).toBe("twirl_cw");

    // 3-B. photoProRenderer がストアのゆがみ補正をライブ描画へ反映し、無効化・リセットで元画像へ戻る
    const basePixels = createStructuredPortraitRgba(64, 64);
    const warpedBuf: PixelBufferLike = {
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(basePixels),
    };
    const warpedCanvas = createMockCanvasFromBuffer(warpedBuf);
    renderPhotoProToCanvas(warpedCanvas, projectA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerAId,
      strokes: [],
    });
    expect(countChangedPixels(basePixels, warpedBuf.data)).toBeGreaterThan(150);

    // 一時無効（バイパス）時は描画画素が一切変化しない
    photoProActions.toggleLayerLiquifyBypass(layerAId, projectA.id);
    const bypassedBuf: PixelBufferLike = {
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(basePixels),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(bypassedBuf), projectA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: layerAId,
      strokes: [],
    });
    expect(isBitIdentical(basePixels, bypassedBuf.data)).toBe(true);

    // 再有効化してリセットすると元画像に完全一致する
    photoProActions.toggleLayerLiquifyBypass(layerAId, projectA.id);
    photoProActions.resetLayerLiquify(layerAId, projectA.id);
    expect(hasActiveLiquifyForLayer(getPhotoProState(), layerAId, projectA.id)).toBe(false);

    // 3-C. PhotoInspector の「効果・変形」カテゴリにゆがみ補正が組み込まれ、実画像プレビュー・純日本語UI・単一リセットボタンで描画される
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCat?.label).toBe("効果・変形");
    expect(effectsCat?.sections).toContain("liquify");
    expect(resolvePhotoInspectorCategory("liquify")).toBe("effects");

    const previewSample = captureMagicWandPreviewSample(projectA, new Map(), {
      activeLayerId: layerAId,
      createCanvas: (w, h) =>
        createMockCanvasFromBuffer({
          width: w,
          height: h,
          data: createStructuredPortraitRgba(w, h),
        }),
    });
    expect(previewSample).not.toBeNull();
    if (previewSample) {
      photoProActions.setMagicWandPreviewSample(previewSample);
    }

    const studioA = buildMockStudioController(projectA);
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioA, initialOpenSection: "liquify" }),
    );
    expect(inspectorHtml).toContain('data-active-category="effects"');
    expect(inspectorHtml).toContain('data-active-section="liquify"');
    expect(inspectorHtml).toContain('data-inspector-pill="liquify"');
    expect(inspectorHtml).toContain('data-testid="photo-inspector-liquify-section"');
    expect(inspectorHtml).toContain('data-testid="liquify-panel"');
    expect(inspectorHtml).toContain('data-testid="liquify-warp-pad"');
    expect(inspectorHtml).toContain('data-preview-source="live-photo"');
    expect(inspectorHtml).toContain("実画像連動");

    // ゆがみ補正セクション内にリセットボタンが単一の1つだけであること
    const liquifySectionMatch = inspectorHtml.match(
      /data-testid="photo-inspector-liquify-section"[\s\S]*?data-testid="photo-inspector-crop-straighten-section"/,
    );
    const liquifySectionHtml = liquifySectionMatch?.[0] ?? inspectorHtml;
    expect(liquifySectionHtml.match(/data-testid="[^"]*\breset\b[^"]*"/g)).toEqual([
      'data-testid="liquify-reset-button"',
    ]);
    expect(liquifySectionHtml.match(/>リセット</g)).toEqual([">リセット<"]);
    expect(liquifySectionHtml).toContain("リセット");
    expect(liquifySectionHtml).toContain("1手戻す");
    expect(liquifySectionHtml).toContain("ブラシサイズ");
    expect(liquifySectionHtml).toContain("強さ");
    expect(liquifySectionHtml).toContain("全体強度");
    expect(liquifySectionHtml).toContain("端を固定");

    // 6ブラシモード・4クイックプリセットがすべて見切れない純日本語で描画される
    for (const mode of LIQUIFY_BRUSH_MODES) {
      expect(liquifySectionHtml).toContain(`data-testid="liquify-mode-${mode.id}"`);
      expect(liquifySectionHtml).toContain(mode.label);
      expect(mode.label.length).toBeLessThanOrEqual(5);
    }
    for (const preset of LIQUIFY_PRESETS) {
      expect(liquifySectionHtml).toContain(`data-testid="liquify-preset-${preset.id}"`);
      expect(liquifySectionHtml).toContain(preset.label);
      expect(preset.label.length).toBeLessThanOrEqual(8);
    }

    // 生の専門英語ラベルがUI文言に一切露出しないこと
    const standaloneHtml = renderToStaticMarkup(
      createElement(LiquifyPanel, {
        config: applyLiquifyPreset("portrait_slim"),
        layerName: "人物ポートレート.png",
        onChange: () => {},
      }),
    );
    expect(standaloneHtml).not.toMatch(
      />\s*(Liquify|Push|Bloat|Pucker|Twirl|Reconstruct|Pin Edges|Reset|Bypass)\s*</i,
    );
    expect(standaloneHtml).toContain('data-testid="liquify-presets-details"');
  });
});
