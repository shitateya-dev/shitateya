import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import {
  computeEffectiveCropOutputDimensions,
  createDefaultCropStraightenConfig,
  hasActiveCropStraighten,
  rotateCrop90,
  selectCropAspectPreset,
  setStraightenAngle,
  toggleCropFlip,
} from "../features/photo/cropStraightenEngine";
import {
  applyCropStraightenToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  hasActiveCropStraightenForProject,
  photoProActions,
  resolveProjectCropStraighten,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

const STORAGE_KEY = "shitateya.photo.cropStraighten.v1";

/**
 * Creates a 4-quadrant marker RGBA buffer with high-contrast opaque colors
 * so aspect crop, +10° straighten, 90° rotation, and H/V flip can be verified pixel-by-pixel:
 * - Top-Left:     Red    (240, 40, 40, 255)
 * - Top-Right:    Green  (40, 220, 60, 255)
 * - Bottom-Left:  Blue   (40, 80, 240, 255)
 * - Bottom-Right: Yellow (240, 220, 40, 255)
 */
function createQuadrantTestBuffer(width: number, height: number): PixelBufferLike {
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

function readPixel(buf: PixelBufferLike, x: number, y: number): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

interface ResizableMockCanvasHarness {
  canvas: HTMLCanvasElement;
  getCommittedBuffer: () => PixelBufferLike;
}

/**
 * Resizable 2D canvas harness matching real HTMLCanvasElement behavior when
 * `renderPhotoProToCanvas` resizes the output canvas during crop / straighten / 90° rotate.
 */
function createResizableMockCanvas(initialBuf: PixelBufferLike): ResizableMockCanvasHarness {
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

function assertToggleExpandedState(html: string, testId: string, expected: boolean): void {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`data-testid="${escaped}"[^>]*aria-expanded="${String(expected)}"`);
  expect(html).toMatch(pattern);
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
      version: "0.0.10",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1920,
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
  } else {
    delete (globalThis as { localStorage?: Storage }).localStorage;
  }
}

afterEach(() => {
  photoProActions.resetPhotoProState();
  restoreLocalStorage();
});

describe("Issue #180 第2弾: Photo 非破壊切り抜き・水平傾き補正・90°回転・反転のストア永続化・キャンバス実描画・インスペクタライブ配線シナリオ", () => {
  it("シナリオ 1: PhotoInspector の「切り抜き」ピルから 1:1 / 9:16 比率クロップや +10° 傾き補正を選ぶと photoProStore へプロジェクト別に永続化され、photoProRenderer が四隅の黒余白ゼロで正確な出力解像度と画素を描画する", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const projectA = await client.addLayer({
      projectId: (
        await client.createProject({
          name: "SNS_Square_And_Vertical_Photo",
          canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
        })
      ).id,
      name: "メイン写真",
      kind: "image",
      sourcePath: "/samples/horizon.jpg",
    });
    const projectB = await client.createProject({
      name: "Unrelated_Thumbnail_Project",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });

    const studioA = buildMockStudioController(projectA);

    // 1. 初期状態：PhotoInspector 上部ピルバーに「切り抜き」ピルがあり、初期は折りたたみ・未変更状態
    const initialHtml = renderToStaticMarkup(createElement(PhotoInspector, { studio: studioA }));
    expect(initialHtml).toContain('data-inspector-pill="cropStraighten"');
    expect(initialHtml).toContain(">切り抜き<");
    expect(initialHtml).toContain('data-testid="photo-inspector-crop-straighten-section"');
    assertToggleExpandedState(initialHtml, "photo-grade-toggle", true);
    assertToggleExpandedState(initialHtml, "photo-crop-straighten-toggle", false);
    expect(initialHtml).not.toContain('data-testid="photo-crop-straighten-modified-dot"');

    // 2. 1:1 比率クロップをプロジェクト A へ適用し、localStorage 永続化・プロジェクト B 隔離・Inspector 表示を検証
    const squareConfig = selectCropAspectPreset(
      photoProActions.getCropStraighten(projectA.id),
      "1:1",
      projectA.canvas.width,
      projectA.canvas.height,
    );
    photoProActions.setCropStraighten(squareConfig, projectA.id);

    expect(hasActiveCropStraightenForProject(getPhotoProState(), projectA.id)).toBe(true);
    expect(hasActiveCropStraightenForProject(getPhotoProState(), projectB.id)).toBe(false);
    expect(resolveProjectCropStraighten(getPhotoProState(), projectA.id).aspectPreset).toBe("1:1");
    expect(resolveProjectCropStraighten(getPhotoProState(), projectB.id).aspectPreset).toBe("free");

    // localStorage（shitateya.photo.cropStraighten.v1）への永続化と再水和を検証
    const rawSaved = storage.getItem(STORAGE_KEY);
    expect(rawSaved).not.toBeNull();
    expect(rawSaved).toContain(projectA.id);
    expect(rawSaved).toContain('"1:1"');

    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(hasActiveCropStraightenForProject(getPhotoProState(), projectA.id)).toBe(false);
    photoProActions.hydrateCropStraightenFromStorage();
    expect(resolveProjectCropStraighten(getPhotoProState(), projectA.id).aspectPreset).toBe("1:1");

    // PhotoInspector で「切り抜き」セクションを開くと 1080 × 1080 px・適用中バッジ・変更ドットが表示される
    const squareInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioA, initialOpenSection: "cropStraighten" }),
    );
    assertToggleExpandedState(squareInspectorHtml, "photo-crop-straighten-toggle", true);
    expect(squareInspectorHtml).toContain('data-testid="crop-straighten-panel"');
    expect(squareInspectorHtml).toContain('data-testid="photo-crop-straighten-modified-dot"');
    expect(squareInspectorHtml).toContain("1080×1080");
    expect(squareInspectorHtml).toContain("1080 × 1080 px");
    expect(squareInspectorHtml).toContain('data-testid="crop-apply-button"');
    expect(squareInspectorHtml).toContain('data-testid="crop-straighten-bypass-toggle"');
    expect(squareInspectorHtml).toContain('data-testid="crop-reset-button"');

    // 3. photoProRenderer がストアの 1:1 クロップをライブ適用し、160x90 の16:9画像から正確な 90x90 出力を生成
    const src16x9 = createQuadrantTestBuffer(160, 90);
    const squareHarness = createResizableMockCanvas(src16x9);
    const squareHist = renderPhotoProToCanvas(squareHarness.canvas, projectA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    expect(squareHist).not.toBeNull();
    const squareOut = squareHarness.getCommittedBuffer();
    expect(squareHarness.canvas.width).toBe(90);
    expect(squareHarness.canvas.height).toBe(90);
    expect(squareOut.width).toBe(90);
    expect(squareOut.height).toBe(90);
    // 1:1 中央切り抜きでも 4 象限すべてが残っている（TL=赤, TR=緑, BL=青, BR=黄）
    expect(readPixel(squareOut, 5, 5)).toEqual([240, 40, 40, 255]);
    expect(readPixel(squareOut, 84, 5)).toEqual([40, 220, 60, 255]);
    expect(readPixel(squareOut, 5, 84)).toEqual([40, 80, 240, 255]);
    expect(readPixel(squareOut, 84, 84)).toEqual([240, 220, 40, 255]);

    // 4. 9:16 縦型ショート比率へ切り替え -> 正確な 51x90 出力（160x90 基準）
    const verticalConfig = selectCropAspectPreset(
      photoProActions.getCropStraighten(projectA.id),
      "9:16",
      projectA.canvas.width,
      projectA.canvas.height,
    );
    photoProActions.setCropStraighten(verticalConfig, projectA.id);
    const expectedVerticalDims = computeEffectiveCropOutputDimensions(160, 90, verticalConfig);
    expect(expectedVerticalDims.width).toBe(51);
    expect(expectedVerticalDims.height).toBe(90);

    const verticalHarness = createResizableMockCanvas(src16x9);
    renderPhotoProToCanvas(verticalHarness.canvas, projectA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });
    const verticalOut = verticalHarness.getCommittedBuffer();
    expect(verticalHarness.canvas.width).toBe(51);
    expect(verticalHarness.canvas.height).toBe(90);
    expect(verticalOut.width).toBe(51);
    expect(verticalOut.height).toBe(90);

    // 5. +10° 水平傾き補正（自動内側収め ON）を適用 -> PhotoInspector 反映 & 四隅の黒・透明余白が 0 ピクセル
    const straightenedConfig = setStraightenAngle(
      createDefaultCropStraightenConfig(),
      10,
      projectA.canvas.width,
      projectA.canvas.height,
    );
    photoProActions.setCropStraighten(straightenedConfig, projectA.id);

    const straightenedInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioA, initialOpenSection: "cropStraighten" }),
    );
    expect(straightenedInspectorHtml).toContain("+10.0°");
    expect(straightenedInspectorHtml).toContain('data-testid="photo-crop-straighten-modified-dot"');

    const expectedStraightenDims = computeEffectiveCropOutputDimensions(
      160,
      90,
      straightenedConfig,
    );
    expect(expectedStraightenDims.width).toBeLessThan(160);
    expect(expectedStraightenDims.height).toBeLessThan(90);

    // ブラウザ合成パスと Tauri プレビューパスの両方で四隅の黒・透明余白ゼロを検証
    for (const isTauriMode of [false, true]) {
      const harness = createResizableMockCanvas(src16x9);
      const fakePreviewImg = isTauriMode
        ? ({ complete: true, naturalWidth: 160, naturalHeight: 90 } as unknown as HTMLImageElement)
        : null;
      const hist = renderPhotoProToCanvas(harness.canvas, projectA, new Map(), {
        bypassAdjustment: false,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
        isTauriMode,
        tauriPreviewImage: fakePreviewImg,
      });
      expect(hist).not.toBeNull();
      const out = harness.getCommittedBuffer();
      expect(out.width).toBe(expectedStraightenDims.width);
      expect(out.height).toBe(expectedStraightenDims.height);
      expect(harness.canvas.width).toBe(expectedStraightenDims.width);
      expect(harness.canvas.height).toBe(expectedStraightenDims.height);

      // 全画素および 4 隅すべてが不透明かつ非黒（黒い三角余白が発生していない）
      let blackOrTransparentCorners = 0;
      for (let i = 0; i < out.data.length; i += 4) {
        const isBlack = out.data[i] === 0 && out.data[i + 1] === 0 && out.data[i + 2] === 0;
        if (out.data[i + 3] < 255 || isBlack) {
          blackOrTransparentCorners += 1;
        }
      }
      expect(blackOrTransparentCorners).toBe(0);
    }
  });

  it("シナリオ 2: 左右反転と 90° 回転が RGBA 出力へ正確に反映され、バイパス無効化・Before比較・リセットで元の解像度と全画素が 1 バイト単位で完全復元される", async () => {
    installMockLocalStorage();
    const client = createBrowserStudioClient();
    const project = await client.addLayer({
      projectId: (
        await client.createProject({
          name: "Orientation_And_NonDestructive_Reset",
          canvas: { width: 1200, height: 800, fps: 30, backgroundHex: "#141518" },
        })
      ).id,
      name: "商品カット",
      kind: "image",
      sourcePath: "/samples/product.jpg",
    });

    const studio = buildMockStudioController(project);
    const source = createQuadrantTestBuffer(120, 80);

    const renderWithStore = (bypassAdjustment = false) => {
      const harness = createResizableMockCanvas(source);
      const hist = renderPhotoProToCanvas(harness.canvas, project, new Map(), {
        bypassAdjustment,
        toneCurve: createDefaultToneCurve(),
        strokes: [],
      });
      return {
        canvas: harness.canvas,
        buf: harness.getCommittedBuffer(),
        hist,
      };
    };

    // ベースライン取得（デフォルト状態では元画素と 1 バイト単位で完全一致）
    const baseline = renderWithStore();
    expect(baseline.buf.width).toBe(120);
    expect(baseline.buf.height).toBe(80);
    expect(baseline.buf.data).toEqual(source.data);

    // 1. 左右反転：120x80 のまま TL<->TR（赤<->緑）、BL<->BR（青<->黄）が正確に入れ替わる
    const flippedCfg = toggleCropFlip(createDefaultCropStraightenConfig(), "horizontal");
    photoProActions.setCropStraighten(flippedCfg, project.id);

    const flipped = renderWithStore();
    expect(flipped.buf.width).toBe(120);
    expect(flipped.buf.height).toBe(80);
    expect(readPixel(flipped.buf, 10, 10)).toEqual([40, 220, 60, 255]); // Green moved to TL
    expect(readPixel(flipped.buf, 110, 10)).toEqual([240, 40, 40, 255]); // Red moved to TR
    expect(readPixel(flipped.buf, 10, 70)).toEqual([240, 220, 40, 255]); // Yellow moved to BL
    expect(readPixel(flipped.buf, 110, 70)).toEqual([40, 80, 240, 255]); // Blue moved to BR

    // 2. 右 90° 回転（反転なし）：120x80 -> 80x120 に縦横入替し、TL=青・TR=赤・BL=黄・BR=緑 へ正確に写像される
    const rotated90Cfg = rotateCrop90(createDefaultCropStraightenConfig(), "cw", 1200, 800);
    photoProActions.setCropStraighten(rotated90Cfg, project.id);

    const rotated = renderWithStore();
    expect(rotated.canvas.width).toBe(80);
    expect(rotated.canvas.height).toBe(120);
    expect(rotated.buf.width).toBe(80);
    expect(rotated.buf.height).toBe(120);
    expect(readPixel(rotated.buf, 10, 10)).toEqual([40, 80, 240, 255]); // Old BL (Blue) -> New TL
    expect(readPixel(rotated.buf, 70, 10)).toEqual([240, 40, 40, 255]); // Old TL (Red) -> New TR
    expect(readPixel(rotated.buf, 10, 110)).toEqual([240, 220, 40, 255]); // Old BR (Yellow) -> New BL
    expect(readPixel(rotated.buf, 70, 110)).toEqual([40, 220, 60, 255]); // Old TR (Green) -> New BR

    // Before 比較（bypassAdjustment: true）は切り抜き・回転が有効でも元解像度・元画素を 1 バイト単位で保持する
    const beforeSplit = renderWithStore(true);
    expect(beforeSplit.buf.width).toBe(120);
    expect(beforeSplit.buf.height).toBe(80);
    expect(beforeSplit.buf.data).toEqual(baseline.buf.data);

    // 3. バイパス無効化：設定値を保ったまま PhotoInspector に「バイパス」が表示され、描画出力は元画素と完全一致する
    const bypassedCfg = photoProActions.setCropStraightenBypass(true, project.id);
    expect(bypassedCfg.enabled).toBe(false);
    expect(bypassedCfg.rotate90Steps).toBe(1);
    expect(hasActiveCropStraighten(bypassedCfg)).toBe(false);

    const bypassedInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "cropStraighten" }),
    );
    expect(bypassedInspectorHtml).toContain("バイパス");
    expect(bypassedInspectorHtml).toContain('data-testid="crop-straighten-bypass-banner"');
    expect(bypassedInspectorHtml).not.toContain('data-testid="photo-crop-straighten-modified-dot"');

    const bypassedRender = renderWithStore();
    expect(bypassedRender.canvas.width).toBe(120);
    expect(bypassedRender.canvas.height).toBe(80);
    expect(bypassedRender.buf.width).toBe(120);
    expect(bypassedRender.buf.height).toBe(80);
    expect(bypassedRender.buf.data).toEqual(baseline.buf.data);

    // 直接ヘルパー applyCropStraightenToImageData もバイパス時は無変更で元バッファを返す
    const directBypassed = applyCropStraightenToImageData(source, bypassedCfg);
    expect(directBypassed.applied).toBe(false);
    expect(directBypassed.width).toBe(120);
    expect(directBypassed.height).toBe(80);
    expect(directBypassed.data).toEqual(source.data);

    // 4. バイパス再有効化後にリセット -> 元の 120x80 と全画素が 1 バイト単位で完全復元される
    photoProActions.setCropStraightenBypass(false, project.id);
    expect(renderWithStore().buf.width).toBe(80);

    const resetCfg = photoProActions.resetCropStraighten(project.id);
    expect(resetCfg.enabled).toBe(true);
    expect(resetCfg.rotate90Steps).toBe(0);
    expect(resetCfg.flipHorizontal).toBe(false);
    expect(resetCfg.flipVertical).toBe(false);
    expect(resetCfg.straightenDeg).toBe(0);
    expect(resetCfg.aspectPreset).toBe("free");
    expect(hasActiveCropStraightenForProject(getPhotoProState(), project.id)).toBe(false);

    const resetInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio, initialOpenSection: "cropStraighten" }),
    );
    expect(resetInspectorHtml).toContain("1200 × 800 px");
    expect(resetInspectorHtml).toContain("元のまま");
    expect(resetInspectorHtml).not.toContain('data-testid="photo-crop-straighten-modified-dot"');

    const restored = renderWithStore();
    expect(restored.canvas.width).toBe(120);
    expect(restored.canvas.height).toBe(80);
    expect(restored.buf.width).toBe(120);
    expect(restored.buf.height).toBe(80);
    expect(restored.buf.data).toEqual(baseline.buf.data);
  });
});
