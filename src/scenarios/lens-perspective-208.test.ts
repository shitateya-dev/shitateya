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
import {
  createDefaultCropStraightenConfig,
  selectCropAspectPreset,
} from "../features/photo/cropStraightenEngine";
import {
  applyHomographyPoint,
  applyLensPerspectivePreset,
  applyLensPerspectiveToRgbaBuffer,
  createDefaultLensPerspectiveConfig,
  hasActiveLensPerspective,
  invertHomographyMatrix,
  isIdentityLensPerspectiveConfig,
  LENS_PERSPECTIVE_PRESETS,
  type LensPerspectiveConfig,
  type QuadPoints,
  solveHomographyMatrix,
} from "../features/photo/lensPerspectiveEngine";
import {
  applyLensPerspectiveToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  hasActiveLensPerspectiveForProject,
  photoProActions,
  resolveProjectLensPerspective,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

const STORAGE_KEY = "shitateya.photo.lensPerspective.v1";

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

const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function installMockLocalStorage(): Storage {
  const mem = createMemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: mem,
    configurable: true,
    writable: true,
  });
  return mem;
}

function restoreLocalStorage(): void {
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalLocalStorage);
  }
}

function createQuadrantBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const halfW = width / 2;
  const halfH = height / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const isRight = x >= halfW;
      const isBottom = y >= halfH;
      if (!isRight && !isBottom) {
        data[idx] = 240;
        data[idx + 1] = 40;
        data[idx + 2] = 40;
      } else if (isRight && !isBottom) {
        data[idx] = 40;
        data[idx + 1] = 220;
        data[idx + 2] = 60;
      } else if (!isRight && isBottom) {
        data[idx] = 40;
        data[idx + 1] = 80;
        data[idx + 2] = 240;
      } else {
        data[idx] = 240;
        data[idx + 1] = 220;
        data[idx + 2] = 40;
      }
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Creates a smooth radial ring with intentional lateral chromatic aberration:
 * - Green ring centered at radius R0
 * - Red ring shifted radially outward to 1.02 * R0 (red/cyan fringe)
 * - Blue ring shifted radially inward to 0.98 * R0 (blue/yellow fringe)
 */
function createChromaticFringeRingBuffer(width: number, height: number): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const ringR = Math.min(width, height) * 0.38;
  const sigma = 2.4;

  const gauss = (dist: number, targetR: number): number => {
    const delta = dist - targetR;
    return Math.round(255 * Math.exp(-(delta * delta) / (2 * sigma * sigma)));
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const r = Math.hypot(x - cx, y - cy);
      const idx = (y * width + x) * 4;
      data[idx] = gauss(r, ringR * 1.02);
      data[idx + 1] = gauss(r, ringR);
      data[idx + 2] = gauss(r, ringR * 0.98);
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function readPixel(buf: PixelBufferLike, x: number, y: number): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

function measureChromaticFringeError(buf: PixelBufferLike): number {
  let totalDiff = 0;
  for (let i = 0; i < buf.data.length; i += 4) {
    const r = buf.data[i];
    const g = buf.data[i + 1];
    const b = buf.data[i + 2];
    totalDiff += Math.abs(r - g) + Math.abs(b - g);
  }
  return totalDiff / (buf.width * buf.height);
}

function createMockCanvasHarness(initialBuf: PixelBufferLike): {
  canvas: HTMLCanvasElement;
  getCommittedBuffer: () => PixelBufferLike;
} {
  let committed: PixelBufferLike = {
    width: initialBuf.width,
    height: initialBuf.height,
    data: new Uint8ClampedArray(initialBuf.data),
  };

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
    createImageData: (width: number, height: number): PixelBufferLike => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
    getImageData: () => ({
      width: committed.width,
      height: committed.height,
      data: new Uint8ClampedArray(committed.data),
    }),
    putImageData: (next: PixelBufferLike) => {
      committed = {
        width: next.width,
        height: next.height,
        data: new Uint8ClampedArray(next.data),
      };
    },
  };

  const canvas = {
    width: initialBuf.width,
    height: initialBuf.height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    getCommittedBuffer: () => committed,
  };
}

function buildMockStudioController(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.12",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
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
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: false,
    setExportModalOpen: noop,
    lastExportSummary: null,
    activeTool: "select",
    setActiveTool: noop,
    zoom: 1,
    setZoom: noop,
    fitMode: true,
    setFitMode: noop,
    zoomIn: noop,
    zoomOut: noop,
    zoomFit: noop,
    zoomActual: noop,
    showSafeGuides: false,
    setShowSafeGuides: noop,
    showRulers: true,
    setShowRulers: noop,
    compareBefore: false,
    setCompareBefore: noop,
    docksHidden: false,
    setDocksHidden: noop,
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: noop,
    histogram: null,
    setHistogram: noop,
    cursorInfo: null,
    setCursorInfo: noop,
    loadedImages: new Map(),
    timelineTool: "select",
    setTimelineTool: noop,
    snapEnabled: true,
    setSnapEnabled: noop,
    playheadMs: 0,
    setPlayheadMs: noop,
    isPlaying: false,
    setIsPlaying: noop,
    togglePlayback: noop,
    stepFrames: noop,
    loopPlayback: true,
    setLoopPlayback: noop,
    timelineZoom: 1,
    setTimelineZoom: noop,
    monitorAspectId: "landscape_16_9",
    setMonitorAspectId: noop,
    previewScale: "half",
    setPreviewScale: noop,
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: [],
    mediaPool: [],
    mediaThumbUrls: new Map(),
    compactDrawer: "inspector",
    setCompactDrawer: noop,
    createNewProject: asyncNoop,
    openProject: asyncNoop,
    openExistingProject: asyncNoop,
    saveProject: asyncNoop,
    saveProjectAs: asyncNoop,
    saveCurrentProject: asyncNoop,
    switchWorkspace: asyncNoop,
    addMediaAssetsViaDialog: asyncNoop,
    addMediaAssetsFromPaths: asyncNoop,
    addMediaAssetsFromFiles: asyncNoop,
    removeMediaAsset: asyncNoop,
    addImageFromFile: asyncNoop,
    addImageViaDialog: asyncNoop,
    addLayerOfKind: asyncNoop,
    importPsdViaDialog: asyncNoop,
    importPsdFromFile: asyncNoop,
    updateLayer: asyncNoop,
    moveLayerOrder: asyncNoop,
    applyMasterAdjustment: asyncNoop,
    applyCrop: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    exportPhotoImage: async () => null,
    addMediaItemToTimeline: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    addTrack: asyncNoop,
    toggleTrackMute: noop,
    toggleTrackSolo: noop,
    toggleTrackVisible: asyncNoop,
    moveTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    splitTimelineClip: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeTimelineClip: asyncNoop,
    removeSelectedTimelineClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertDuckingRule: asyncNoop,
    setAudioMixPreset: asyncNoop,
    upsertSubtitleCue: asyncNoop,
    removeSubtitleCue: asyncNoop,
    importSubtitlesSrt: asyncNoop,
    exportSubtitlesSrt: async () => null,
    exportTimelineVideo: async () => null,
    ...overrides,
  };
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  restoreLocalStorage();
});

describe("Issue #208: Photo 広角レンズ歪み・色収差・垂直水平パース・四隅遠近変形シナリオ", () => {
  it("シナリオ 1: Brown-Conrady 樽型／糸巻き歪み補正が放射座標を正確にワープし、赤／シアン・青／黄の色収差補正が R/B フリンジのズレを解消する", () => {
    const size = 97;
    const cx = (size - 1) / 2;
    const cy = (size - 1) / 2;

    // 1-A: 半径 30px に白いリングを描いたテスト画像で樽型補正(+)と糸巻き補正(-)の放射変位を確認
    const ringSrc = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const r = Math.hypot(x - cx, y - cy);
        const intensity = Math.round(255 * Math.exp(-((r - 30) * (r - 30)) / (2 * 2.0 * 2.0)));
        const idx = (y * size + x) * 4;
        ringSrc[idx] = intensity;
        ringSrc[idx + 1] = intensity;
        ringSrc[idx + 2] = intensity;
        ringSrc[idx + 3] = 255;
      }
    }

    const findHorizontalPeakRadius = (rgba: Uint8ClampedArray): number => {
      let bestR = 0;
      let bestVal = -1;
      for (let x = cx + 5; x < size - 2; x += 1) {
        const val = rgba[(cy * size + x) * 4 + 1];
        if (val > bestVal) {
          bestVal = val;
          bestR = x - cx;
        }
      }
      return bestR;
    };

    const barrelCorrectCfg: LensPerspectiveConfig = {
      ...createDefaultLensPerspectiveConfig(),
      barrelDistortion: 70,
      autoScaleToFill: false,
    };
    const pincushionCfg: LensPerspectiveConfig = {
      ...createDefaultLensPerspectiveConfig(),
      barrelDistortion: -70,
      autoScaleToFill: false,
    };

    const barrelOut = applyLensPerspectiveToRgbaBuffer(ringSrc, size, size, barrelCorrectCfg);
    const pincushionOut = applyLensPerspectiveToRgbaBuffer(ringSrc, size, size, pincushionCfg);

    const origPeak = findHorizontalPeakRadius(ringSrc);
    const barrelPeak = findHorizontalPeakRadius(barrelOut);
    const pincushionPeak = findHorizontalPeakRadius(pincushionOut);

    // 樽型補正(+70)は周囲を外側へ引き延ばすためリング半径が大きくなり、糸巻き(-70)は内側へ寄る
    expect(origPeak).toBe(30);
    expect(barrelPeak).toBeGreaterThan(origPeak);
    expect(pincushionPeak).toBeLessThan(origPeak);

    // 糸巻き(-70)で autoScaleToFill=false のとき四隅は画像外(透明)になるが、autoScaleToFill=true で四隅の不透明余白ゼロへ自動拡大される
    expect(pincushionOut[3]).toBe(0);
    const autoScaledOut = applyLensPerspectiveToRgbaBuffer(ringSrc, size, size, {
      ...pincushionCfg,
      autoScaleToFill: true,
    });
    expect(autoScaledOut[3]).toBe(255);

    // 1-B: R が +2% 外側、B が -2% 内側へズレた色収差リングに CA 補正を適用して R/B を G へ再整列する
    const fringeBuf = createChromaticFringeRingBuffer(101, 101);
    const beforeError = measureChromaticFringeError(fringeBuf);
    expect(beforeError).toBeGreaterThan(1.5);

    const fixedData = applyLensPerspectiveToRgbaBuffer(
      fringeBuf.data,
      fringeBuf.width,
      fringeBuf.height,
      {
        ...createDefaultLensPerspectiveConfig(),
        chromaticRedCyan: 50, // +50 -> scaleR = 1.02
        chromaticBlueYellow: -50, // -50 -> scaleB = 0.98
      },
    );
    const afterError = measureChromaticFringeError({
      width: fringeBuf.width,
      height: fringeBuf.height,
      data: fixedData,
    });
    expect(afterError).toBeLessThan(beforeError * 0.25);
  });

  it("シナリオ 2: 3×3 射影ホモグラフィが四隅座標を斜めの四角形へ高精度写像し、四隅コーナーピンと垂直キーストーン補正が破綻なくレンダリングされる", () => {
    const W = 120;
    const H = 90;
    const srcQuad: QuadPoints = [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H },
      { x: 0, y: H },
    ];
    const tiltedDstQuad: QuadPoints = [
      { x: 18, y: 12 },
      { x: 108, y: 20 },
      { x: 100, y: 84 },
      { x: 10, y: 76 },
    ];

    const h = solveHomographyMatrix(srcQuad, tiltedDstQuad);
    expect(h).not.toBeNull();
    if (!h) return;

    for (let i = 0; i < 4; i += 1) {
      const mapped = applyHomographyPoint(h, srcQuad[i].x, srcQuad[i].y);
      expect(mapped).not.toBeNull();
      expect(mapped?.x).toBeCloseTo(tiltedDstQuad[i].x, 6);
      expect(mapped?.y).toBeCloseTo(tiltedDstQuad[i].y, 6);
    }

    // 逆ホモグラフィで四隅が元の (0,0),(W,0),(W,H),(0,H) へ完全に戻る
    const hInv = invertHomographyMatrix(h);
    expect(hInv).not.toBeNull();
    if (!hInv) return;
    for (let i = 0; i < 4; i += 1) {
      const back = applyHomographyPoint(hInv, tiltedDstQuad[i].x, tiltedDstQuad[i].y);
      expect(back).not.toBeNull();
      expect(back?.x).toBeCloseTo(srcQuad[i].x, 6);
      expect(back?.y).toBeCloseTo(srcQuad[i].y, 6);
    }

    // 実画素バッファに対して「斜めモックアップはめ込み」プリセットで 4 隅コーナーピンを実行
    const quadBuf = createQuadrantBuffer(100, 100);
    const mockupPreset = applyLensPerspectivePreset("angled-mockup-pin");
    const warped = applyLensPerspectiveToRgbaBuffer(
      quadBuf.data,
      quadBuf.width,
      quadBuf.height,
      mockupPreset,
    );
    const warpedBuf: PixelBufferLike = { width: 100, height: 100, data: warped };

    // 斜め四角形の外側（例：元の四隅 (1,1) や (98,1)）は透明になる
    expect(readPixel(warpedBuf, 1, 1)[3]).toBe(0);
    expect(readPixel(warpedBuf, 98, 1)[3]).toBe(0);

    // 変形後四角形の内側 4 象限に元画像の赤・緑・青・黄が破綻なく写像される
    const tlSample = readPixel(warpedBuf, 26, 26); // TL=Red
    const trSample = readPixel(warpedBuf, 76, 30); // TR=Green
    const blSample = readPixel(warpedBuf, 24, 74); // BL=Blue
    const brSample = readPixel(warpedBuf, 72, 78); // BR=Yellow
    expect(tlSample[0]).toBeGreaterThan(200);
    expect(tlSample[1]).toBeLessThan(80);
    expect(trSample[1]).toBeGreaterThan(180);
    expect(trSample[0]).toBeLessThan(80);
    expect(blSample[2]).toBeGreaterThan(200);
    expect(blSample[0]).toBeLessThan(80);
    expect(brSample[0]).toBeGreaterThan(200);
    expect(brSample[1]).toBeGreaterThan(180);
    expect(brSample[2]).toBeLessThan(80);

    // 建物あおり補正（垂直）プリセット: autoScaleToFill により四隅に黒・透明余白を出さず垂直パースを補正する
    const archPreset = applyLensPerspectivePreset("architecture-vertical");
    const archOut = applyLensPerspectiveToRgbaBuffer(
      quadBuf.data,
      quadBuf.width,
      quadBuf.height,
      archPreset,
    );
    const archBuf: PixelBufferLike = { width: 100, height: 100, data: archOut };
    expect(readPixel(archBuf, 0, 0)[3]).toBe(255);
    expect(readPixel(archBuf, 99, 0)[3]).toBe(255);
    expect(readPixel(archBuf, 0, 99)[3]).toBe(255);
    expect(readPixel(archBuf, 99, 99)[3]).toBe(255);
  });

  it("シナリオ 3: photoProStore のプロジェクト別永続化、photoProRenderer（レンズ→切り抜き順）、PhotoInspector「切り抜き・計器」タブ表示、および無効化・リセットによる1バイト完全復元", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseA = await client.createProject({
      name: "Architecture_Lens_Project_A",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const projectA = await client.addLayer({
      projectId: baseA.id,
      name: "高層ビル外観",
      kind: "image",
      sourcePath: "/samples/building.jpg",
    });
    const projectB = await client.createProject({
      name: "Mockup_Pin_Project_B",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });

    // 3-A: プロジェクト A と B で個別にレンズ・遠近設定を保存し localStorage から再読込しても分離維持される
    const barrelPreset = applyLensPerspectivePreset("wide-angle-barrel");
    const pinPreset = applyLensPerspectivePreset("angled-mockup-pin");
    photoProActions.setLensPerspective(barrelPreset, projectA.id);
    photoProActions.setLensPerspective(pinPreset, projectB.id);

    expect(storage.getItem(STORAGE_KEY)).toBeTruthy();
    expect(hasActiveLensPerspectiveForProject(getPhotoProState(), projectA.id)).toBe(true);
    expect(hasActiveLensPerspectiveForProject(getPhotoProState(), projectB.id)).toBe(true);

    // メモリをクリアしてストレージから復元（再起動相当）
    photoProActions.resetPhotoProState({ clearStorage: false });
    photoProActions.hydrateLensPerspectiveFromStorage();
    const restoredA = resolveProjectLensPerspective(getPhotoProState(), projectA.id);
    const restoredB = resolveProjectLensPerspective(getPhotoProState(), projectB.id);
    expect(restoredA.barrelDistortion).toBe(barrelPreset.barrelDistortion);
    expect(restoredA.chromaticRedCyan).toBe(barrelPreset.chromaticRedCyan);
    expect(restoredA.cornerPinEnabled).toBe(false);
    expect(restoredB.cornerPinEnabled).toBe(true);
    expect(restoredB.corners.tl.x).toBeCloseTo(pinPreset.corners.tl.x, 3);

    // 3-B: PhotoInspector の「切り抜き・計器」カテゴリタブ内に切り抜き・レンズ遠近・映像計器の 3 項目として整理表示される
    const frameCat = PHOTO_INSPECTOR_CATEGORIES.find((c) => c.id === "frameScopes");
    expect(frameCat?.label).toBe("切り抜き・計器");
    expect(frameCat?.sections).toEqual(["cropStraighten", "lensPerspective", "scopes"]);
    expect(resolvePhotoInspectorCategory("lensPerspective")).toBe("frameScopes");

    const studio = buildMockStudioController(projectA);
    const inspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "lensPerspective" }),
    );
    expect(inspectorHtml).toContain('data-active-category="frameScopes"');
    expect(inspectorHtml).toContain('data-active-section="lensPerspective"');
    expect(inspectorHtml).toContain('data-inspector-pill="lensPerspective"');
    expect(inspectorHtml).toContain('data-testid="photo-inspector-lens-perspective-section"');
    expect(inspectorHtml).toContain('data-testid="lens-perspective-panel"');
    expect(inspectorHtml).toContain('data-testid="lens-corner-pin-svg-preview"');
    expect(inspectorHtml).toContain('data-testid="lens-corner-coordinates-grid"');
    expect(inspectorHtml).toContain('data-testid="photo-lens-perspective-modified-dot"');
    for (const preset of LENS_PERSPECTIVE_PRESETS) {
      expect(inspectorHtml).toContain(`data-lens-preset="${preset.id}"`);
      expect(inspectorHtml).toContain(preset.label);
    }

    // 3-C: photoProRenderer 経由でレンダリングし、レンズ補正→切り抜き順で動作することと、バイパス・リセット時の 1 バイト完全復元を確認
    const sourceBuf = createQuadrantBuffer(80, 60);
    const originalCopy = new Uint8ClampedArray(sourceBuf.data);

    // アクティブ設定（斜めコーナーピン）で renderPhotoProToCanvas を実行
    const activeHarness = createMockCanvasHarness(sourceBuf);
    renderPhotoProToCanvas(activeHarness.canvas, projectB, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    const renderedActive = activeHarness.getCommittedBuffer();
    expect(readPixel(renderedActive, 1, 1)[3]).toBe(0); // 四隅コーナーピンで外周が透明化

    // レンズ補正の後に 1:1 切り抜きを併用すると、レンズ変形後の画像が 60×60 へ切り抜かれる
    const crop1x1 = selectCropAspectPreset(createDefaultCropStraightenConfig(), "1:1", 80, 60);
    const combinedHarness = createMockCanvasHarness(sourceBuf);
    renderPhotoProToCanvas(combinedHarness.canvas, projectB, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      cropStraighten: crop1x1,
      strokes: [],
    });
    const combinedBuf = combinedHarness.getCommittedBuffer();
    expect(combinedBuf.width).toBe(60);
    expect(combinedBuf.height).toBe(60);

    // バイパス（無効化）時は元画像の全バイトが 1 バイトの誤差もなく復元される
    photoProActions.setLensPerspectiveBypass(true, projectB.id);
    const bypassedCfg = resolveProjectLensPerspective(getPhotoProState(), projectB.id);
    expect(bypassedCfg.enabled).toBe(false);
    expect(hasActiveLensPerspective(bypassedCfg)).toBe(false);

    const directBypassed = applyLensPerspectiveToRgbaBuffer(
      originalCopy,
      sourceBuf.width,
      sourceBuf.height,
      bypassedCfg,
    );
    expect(Array.from(directBypassed)).toEqual(Array.from(originalCopy));

    const bypassBuf: PixelBufferLike = {
      width: sourceBuf.width,
      height: sourceBuf.height,
      data: new Uint8ClampedArray(originalCopy),
    };
    applyLensPerspectiveToImageData(bypassBuf, bypassedCfg);
    expect(Array.from(bypassBuf.data)).toEqual(Array.from(originalCopy));

    // リセット時も初期ニュートラルに戻り、元画像が 1 バイト単位でそのまま復元される
    const resetCfg = photoProActions.resetLensPerspective(projectB.id);
    expect(isIdentityLensPerspectiveConfig(resetCfg)).toBe(true);
    expect(hasActiveLensPerspective(resetCfg)).toBe(false);

    const directReset = applyLensPerspectiveToRgbaBuffer(
      originalCopy,
      sourceBuf.width,
      sourceBuf.height,
      resetCfg,
    );
    expect(Array.from(directReset)).toEqual(Array.from(originalCopy));

    const resetHarness = createMockCanvasHarness(sourceBuf);
    renderPhotoProToCanvas(resetHarness.canvas, projectB, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    expect(Array.from(resetHarness.getCommittedBuffer().data)).toEqual(Array.from(originalCopy));
  });
});
