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
import { createDefaultLayerStyleConfig } from "../features/photo/layerStylesEngine";
import { createDefaultMagicWandConfig } from "../features/photo/magicWandRefineEngine";
import {
  computeNormalizedCanvasSeedFromClient,
  PhotoViewport,
} from "../features/photo/PhotoViewport";
import {
  applyMagicWandToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  hasActiveMagicWandForProject,
  photoProActions,
  resolveProjectMagicWand,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

/**
 * 64x64 studio product photo on pure white backdrop:
 * - Outer white backdrop: (255, 255, 255, 255)
 * - Centered opaque subject square x in [18..45], y in [18..45]: (220, 42, 38, 255)
 * - Enclosed inner white highlight pocket x in [28..35], y in [28..35]: (255, 255, 255, 255)
 */
function createWhiteBackdropSubjectBuffer(width = 64, height = 64): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const inSubject = x >= 18 && x <= 45 && y >= 18 && y <= 45;
      const inInnerPocket = x >= 28 && x <= 35 && y >= 28 && y <= 35;
      if (inSubject && !inInnerPocket) {
        data[idx] = 220;
        data[idx + 1] = 42;
        data[idx + 2] = 38;
      } else {
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
      }
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function readPixel(
  rgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const idx = (y * width + x) * 4;
  return [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]];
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

function installMockLocalStorage(): Storage {
  const store = new Map<string, string>();
  const mock: Storage = {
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
  Object.defineProperty(globalThis, "localStorage", {
    value: mock,
    configurable: true,
    writable: true,
  });
  return mock;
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
});

describe("Issue #212 Part 2: PhotoInspector・PhotoViewport・photoProStore・photoProRenderer のマジックワンド非破壊背景透過ライブ接続シナリオ", () => {
  it("シナリオ 1: PhotoInspector の「効果・変形」タブから白背景ワンクリック透過を有効化すると photoProStore と localStorage にプロジェクト単位で永続化され、キャンバス基準点指定トグル経由で photoProRenderer が白背景を透明 (alpha=0)・被写体を不透明 (alpha=255) に描画する", async () => {
    const storage = installMockLocalStorage();
    const client = createBrowserStudioClient();
    const baseA = await client.createProject({
      name: "EC_White_Bg_Cutout_A",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const projectA = await client.addLayer({
      projectId: baseA.id,
      name: "商品カット",
      kind: "image",
      sourcePath: "/samples/product.jpg",
    });
    const baseB = await client.createProject({
      name: "EC_Other_Project_B",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const projectB = await client.addLayer({
      projectId: baseB.id,
      name: "別プロジェクト背景",
      kind: "image",
      sourcePath: "/samples/other.jpg",
    });

    // 1. PhotoInspector は 4 カテゴリ構成を維持し、「効果・変形」カテゴリに magicWand セクションが配置されている
    expect(PHOTO_INSPECTOR_CATEGORIES).toHaveLength(4);
    const effectsCat = PHOTO_INSPECTOR_CATEGORIES.find((cat) => cat.id === "effects");
    expect(effectsCat?.label).toBe("効果・変形");
    expect(effectsCat?.sections).toContain("magicWand");
    expect(resolvePhotoInspectorCategory("magicWand")).toBe("effects");

    // 2. 初期状態では無効（バイパス）で、キャンバス基準点指定トグルが表示される
    const studioA = buildMockStudioController(projectA);
    const initialInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioA, initialOpenSection: "magicWand" }),
    );
    expect(initialInspectorHtml).toContain('data-active-category="effects"');
    expect(initialInspectorHtml).toContain('data-active-section="magicWand"');
    expect(initialInspectorHtml).toContain('data-testid="photo-inspector-magic-wand-section"');
    expect(initialInspectorHtml).toContain('data-testid="magic-wand-refine-panel"');
    expect(initialInspectorHtml).toContain('data-testid="magic-wand-canvas-seed-pick-toggle"');
    expect(initialInspectorHtml).toContain("キャンバスをクリックして色・開始点を指定");
    expect(initialInspectorHtml).not.toContain('data-testid="photo-magic-wand-modified-dot"');

    // 3. キャンバス基準点指定トグルを ON にすると PhotoViewport がクロスヘア選択モードへ切り替わる
    photoProActions.toggleMagicWandSeedPickActive();
    expect(getPhotoProState().magicWandSeedPickActive).toBe(true);

    const pickActiveInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioA, initialOpenSection: "magicWand" }),
    );
    expect(pickActiveInspectorHtml).toContain(
      'data-testid="magic-wand-canvas-seed-pick-active-badge"',
    );

    const pickActiveViewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: studioA }),
    );
    expect(pickActiveViewportHtml).toContain('data-magic-wand-seed-pick="true"');
    expect(pickActiveViewportHtml).toContain('data-testid="photo-magic-wand-seed-pick-banner"');
    expect(pickActiveViewportHtml).toContain('data-testid="photo-magic-wand-seed-marker"');

    // 4. キャンバス左上（白背景領域）をクリックして開始点と基準色を取得し、白背景ワンクリック透過を適用
    const pickedSeed = computeNormalizedCanvasSeedFromClient(120, 110, {
      left: 100,
      top: 100,
      width: 640,
      height: 360,
    });
    expect(pickedSeed).not.toBeNull();
    photoProActions.pickMagicWandSeedFromCanvas(
      pickedSeed?.seedX ?? 0.03,
      pickedSeed?.seedY ?? 0.03,
      {
        targetColorHex: "#FFFFFF",
        projectId: projectA.id,
      },
    );
    // クリック取得後は自動で指定モードが解除され、白背景透過が有効になる
    expect(getPhotoProState().magicWandSeedPickActive).toBe(false);
    photoProActions.applyMagicWandPreset("white_bg_cutout", projectA.id);

    const activeConfigA = resolveProjectMagicWand(getPhotoProState(), projectA.id);
    expect(activeConfigA.enabled).toBe(true);
    expect(activeConfigA.contiguous).toBe(true);
    expect(activeConfigA.actionMode).toBe("remove_selected_bg");
    expect(hasActiveMagicWandForProject(getPhotoProState(), projectA.id)).toBe(true);

    // 5. PhotoInspector と PhotoViewport に適用中状態が反映され、別プロジェクト B には一切漏れない
    const activeInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: studioA, initialOpenSection: "magicWand" }),
    );
    expect(activeInspectorHtml).toContain('data-testid="photo-magic-wand-modified-dot"');
    expect(activeInspectorHtml).toContain("透過中");

    const activeViewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: studioA }),
    );
    expect(activeViewportHtml).toContain('data-magic-wand-enabled="true"');
    expect(activeViewportHtml).toContain('data-magic-wand-seed-pick="false"');

    expect(hasActiveMagicWandForProject(getPhotoProState(), projectB.id)).toBe(false);
    expect(resolveProjectMagicWand(getPhotoProState(), projectB.id)).toEqual(
      createDefaultMagicWandConfig(),
    );

    // 6. localStorage に保存され、メモリ初期化後の再読込でもプロジェクト A の設定が完全復元される
    const persistedRaw = storage.getItem("shitateya.photo.magicWand.v1");
    expect(persistedRaw).not.toBeNull();
    expect(persistedRaw).toContain(projectA.id);

    photoProActions.resetPhotoProState({ clearStorage: false });
    expect(hasActiveMagicWandForProject(getPhotoProState(), projectA.id)).toBe(false);

    photoProActions.hydrateMagicWandFromStorage();
    expect(resolveProjectMagicWand(getPhotoProState(), projectA.id)).toEqual(activeConfigA);
    expect(hasActiveMagicWandForProject(getPhotoProState(), projectB.id)).toBe(false);

    // 7. photoProRenderer が photoProStore の設定を読み込んで白背景を alpha=0、赤い被写体を alpha=255 で描画する
    const renderBuf = createWhiteBackdropSubjectBuffer(64, 64);
    const canvas = createMockCanvasFromBuffer(renderBuf);
    renderPhotoProToCanvas(canvas, projectA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      strokes: [],
    });

    // 外側の白背景四隅は完全に透明 (alpha == 0)
    expect(readPixel(renderBuf.data, 64, 2, 2)[3]).toBe(0);
    expect(readPixel(renderBuf.data, 64, 61, 2)[3]).toBe(0);
    expect(readPixel(renderBuf.data, 64, 2, 61)[3]).toBe(0);
    expect(readPixel(renderBuf.data, 64, 61, 61)[3]).toBe(0);

    // 被写体の赤いリング本体は完全不透明 (alpha == 255) のまま保持
    const subjectPixel = readPixel(renderBuf.data, 64, 22, 32);
    expect(subjectPixel[0]).toBe(220);
    expect(subjectPixel[1]).toBe(42);
    expect(subjectPixel[2]).toBe(38);
    expect(subjectPixel[3]).toBe(255);

    // 隣接モード (contiguous: true) なので被写体の内側に閉じた白ハイライトは抜かれず alpha == 255 を維持
    expect(readPixel(renderBuf.data, 64, 32, 32)[3]).toBe(255);
  });

  it("シナリオ 2: マジックワンド背景透過とレイヤースタイル (fx 白フチステッカー枠線) を同時適用すると切り抜き輪郭の外周に白フチが綺麗に描画され、バイパス・リセットすると元画像の RGBA バイト列が1バイトの劣化もなく完全復元される", async () => {
    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "YouTube_Sticker_Cutout_Fx",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: base.id,
      name: "人物レイヤー",
      kind: "image",
      sourcePath: "/samples/creator.png",
    });
    const targetLayerId = project.layers[project.layers.length - 1].id;

    const originalBuffer = createWhiteBackdropSubjectBuffer(64, 64);
    const originalSnapshot = new Uint8ClampedArray(originalBuffer.data);

    // 1. マジックワンドで白背景をシャープに切り抜き (featherPx=0 で輪郭を明瞭化)
    photoProActions.setMagicWand(
      {
        ...createDefaultMagicWandConfig(),
        enabled: true,
        seedX: 0.02,
        seedY: 0.02,
        sampleMode: "seed_pixel",
        tolerance: 32,
        contiguous: true,
        featherPx: 0,
        expandContractPx: 0,
        edgeContrastPct: 0,
        invertMask: false,
        actionMode: "remove_selected_bg",
      },
      project.id,
    );

    // 2. 同じレイヤーへ YouTube 白フチステッカー用レイヤースタイル (fx: outside 白 4px 枠線) を設定
    const whiteStickerStyle = {
      ...createDefaultLayerStyleConfig(),
      enabled: true,
      stroke: {
        enabled: true,
        colorHex: "#FFFFFF",
        opacity: 1,
        sizePx: 4,
        position: "outside" as const,
      },
    };
    photoProActions.setLayerStyle(targetLayerId, whiteStickerStyle);

    // 3. photoProRenderer でライブ描画（Magic Wand が Layer Styles fx より先に実行される）
    const combinedBuf: PixelBufferLike = {
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(originalSnapshot),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(combinedBuf), project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: targetLayerId,
      strokes: [],
    });

    // 3a. 遠くの外側背景 (2, 2) は透明 (alpha == 0) のまま
    expect(readPixel(combinedBuf.data, 64, 2, 2)[3]).toBe(0);
    expect(readPixel(combinedBuf.data, 64, 61, 61)[3]).toBe(0);

    // 3b. 切り抜き輪郭の外側 2px（x=16, y=32 および x=47, y=32）に白いステッカー枠線が不透明で描画される
    const leftStroke = readPixel(combinedBuf.data, 64, 16, 32);
    const rightStroke = readPixel(combinedBuf.data, 64, 47, 32);
    const topStroke = readPixel(combinedBuf.data, 64, 32, 16);
    expect(leftStroke[0]).toBeGreaterThanOrEqual(245);
    expect(leftStroke[1]).toBeGreaterThanOrEqual(245);
    expect(leftStroke[2]).toBeGreaterThanOrEqual(245);
    expect(leftStroke[3]).toBe(255);
    expect(rightStroke[3]).toBe(255);
    expect(topStroke[3]).toBe(255);

    // 3c. 被写体内部 (22, 32) は元の赤いピクセルがそのまま不透明で維持される
    const subjectInside = readPixel(combinedBuf.data, 64, 22, 32);
    expect(subjectInside).toEqual([220, 42, 38, 255]);

    // 4. マジックワンドを一時バイパス（enabled=false）しレイヤースタイルも解除して再描画すると元画像バイト列を 100% 完全復元
    photoProActions.setMagicWandBypass(true, project.id);
    expect(resolveProjectMagicWand(getPhotoProState(), project.id).enabled).toBe(false);

    const bypassedBuf: PixelBufferLike = {
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(originalSnapshot),
    };
    applyMagicWandToImageData(bypassedBuf, resolveProjectMagicWand(getPhotoProState(), project.id));
    expect(bypassedBuf.data).toEqual(originalSnapshot);

    // 5. リセット操作後、photoProRenderer 通しでも 1 バイトの差分もなく完全復元される
    photoProActions.resetMagicWand(project.id);
    photoProActions.resetLayerStyle(targetLayerId);
    expect(resolveProjectMagicWand(getPhotoProState(), project.id)).toEqual(
      createDefaultMagicWandConfig(),
    );

    const restoredBuf: PixelBufferLike = {
      width: 64,
      height: 64,
      data: new Uint8ClampedArray(originalSnapshot),
    };
    renderPhotoProToCanvas(createMockCanvasFromBuffer(restoredBuf), project, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      activeLayerId: targetLayerId,
      strokes: [],
    });
    expect(restoredBuf.data).toEqual(originalSnapshot);
  });
});
