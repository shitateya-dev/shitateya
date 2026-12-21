import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  createDefaultHslMixerState,
  createDefaultLevelsState,
  updateHslBand,
} from "../features/inspector/PhotoLevelsHslPanel";
import { createDefaultToneCurve } from "../features/inspector/toneCurveMath";
import { PhotoToolBar } from "../features/photo/PhotoToolBar";
import {
  clientCoordToGuideDocPx,
  computeRulerOriginPx,
  computeRulerTicks,
  isPointerOverRulerTrack,
  PhotoViewport,
  RULER_THICKNESS_PX,
} from "../features/photo/PhotoViewport";
import {
  applyCloneStampToImageData,
  applyLevelsAndHslToImageData,
  applySpotHealingToImageData,
  type PixelBufferLike,
  renderPhotoProToCanvas,
} from "../features/photo/photoProRenderer";
import {
  getPhotoProState,
  photoProActions,
  resolveProjectHslMixer,
  resolveProjectLevels,
} from "../features/photo/photoProStore";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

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
      version: "0.0.8",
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

function createSolidBuffer(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
): PixelBufferLike {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgba[0];
    data[i + 1] = rgba[1];
    data[i + 2] = rgba[2];
    data[i + 3] = rgba[3];
  }
  return { width, height, data };
}

function setPixel(
  buf: PixelBufferLike,
  x: number,
  y: number,
  rgba: readonly [number, number, number, number],
): void {
  const idx = (y * buf.width + x) * 4;
  buf.data[idx] = rgba[0];
  buf.data[idx + 1] = rgba[1];
  buf.data[idx + 2] = rgba[2];
  buf.data[idx + 3] = rgba[3];
}

function getPixel(buf: PixelBufferLike, x: number, y: number): [number, number, number, number] {
  const idx = (y * buf.width + x) * 4;
  return [buf.data[idx], buf.data[idx + 1], buf.data[idx + 2], buf.data[idx + 3]];
}

function createMockCanvasFromBuffer(buf: PixelBufferLike): HTMLCanvasElement {
  const noop = () => {};
  const ctx = {
    fillStyle: "#000000",
    strokeStyle: "#000000",
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    filter: "none",
    shadowColor: "transparent",
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowBlur: 0,
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    font: "12px sans-serif",
    textAlign: "left",
    textBaseline: "alphabetic",
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    closePath: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    getImageData: () => ({
      width: buf.width,
      height: buf.height,
      data: buf.data,
    }),
    putImageData: (next: PixelBufferLike) => {
      buf.data.set(next.data);
    },
  };
  return {
    width: buf.width,
    height: buf.height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

afterEach(() => {
  photoProActions.resetPhotoProState();
});

describe("Photo ライブ非破壊レタッチ強化 利用者シナリオ (Issue #92・#125・#126)", () => {
  it("シナリオ 1 (#92): レベル補正・HSL 状態が photoProStore にプロジェクト単位で永続保持され、実ピクセル描画で輝度・特定色が変化する", async () => {
    const client = createBrowserStudioClient();
    const projectA = await client.createProject({
      name: "Portrait_Grading_A",
      canvas: { width: 64, height: 64, fps: 30, backgroundHex: "#141518" },
    });
    const projectB = await client.createProject({
      name: "Landscape_Grading_B",
      canvas: { width: 64, height: 64, fps: 30, backgroundHex: "#141518" },
    });
    const withLayerA = await client.addLayer({
      projectId: projectA.id,
      name: "被写体",
      kind: "solid_fill",
      sourcePath: null,
    });

    // プロジェクト A へレベル補正（中間調ガンマ持ち上げ）と赤色帯 HSL シフトを設定
    const editedLevels = {
      ...createDefaultLevelsState(),
      rgb: {
        inputBlack: 20,
        gamma: 1.8,
        inputWhite: 220,
        outputBlack: 0,
        outputWhite: 255,
      },
    };
    const editedHsl = updateHslBand(createDefaultHslMixerState(), "red", {
      hue: 120, // 赤 (0°) -> 緑 (120°) へシフト
      saturation: 20,
      lightness: 5,
    });

    photoProActions.setLevels(editedLevels, projectA.id);
    photoProActions.setHslMixer(editedHsl, projectA.id);

    // プロジェクト切替・タブ切替を跨いでもプロジェクト A の値は保持され、別プロジェクト B は中立を保つ
    expect(resolveProjectLevels(getPhotoProState(), projectA.id).rgb.gamma).toBe(1.8);
    expect(resolveProjectHslMixer(getPhotoProState(), projectA.id).red.hue).toBe(120);
    expect(resolveProjectLevels(getPhotoProState(), projectB.id).rgb.gamma).toBe(1);
    expect(resolveProjectHslMixer(getPhotoProState(), projectB.id).red.hue).toBe(0);

    // 左半分＝赤 (210, 40, 40)、右半分＝青 (40, 90, 210) の実ピクセルバッファを用意
    const pixelBuf = createSolidBuffer(16, 16, [40, 90, 210, 255]);
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 8; x += 1) {
        setPixel(pixelBuf, x, y, [210, 40, 40, 255]);
      }
    }
    const beforeGrayBuf = createSolidBuffer(16, 16, [120, 120, 120, 255]);

    // 1. レベル補正（gamma 1.8）で中間グレーの輝度が明確に明るくなる
    const levelsHist = applyLevelsAndHslToImageData(
      beforeGrayBuf,
      resolveProjectLevels(getPhotoProState(), projectA.id),
      null,
    );
    const [brightR, brightG, brightB] = getPixel(beforeGrayBuf, 8, 8);
    expect(brightR).toBeGreaterThan(150);
    expect(brightG).toBeGreaterThan(150);
    expect(brightB).toBeGreaterThan(150);
    expect(levelsHist.meanRgb[0]).toBeGreaterThan(150);

    // 2. renderPhotoProToCanvas パイプライン経由で Levels + HSL が実ピクセルへ反映される
    //    赤領域は緑へ大きくシフトする一方、青領域は青優勢を保つ
    const mockCanvas = createMockCanvasFromBuffer(pixelBuf);
    const finalHist = renderPhotoProToCanvas(mockCanvas, withLayerA, new Map(), {
      bypassAdjustment: false,
      toneCurve: createDefaultToneCurve(),
      levels: resolveProjectLevels(getPhotoProState(), projectA.id),
      hslMixer: resolveProjectHslMixer(getPhotoProState(), projectA.id),
      strokes: [],
    });
    expect(finalHist).not.toBeNull();
    const [redShiftedR, redShiftedG, redShiftedB] = getPixel(pixelBuf, 3, 8);
    expect(redShiftedG).toBeGreaterThan(redShiftedR + 60);
    expect(redShiftedG).toBeGreaterThan(redShiftedB + 60);

    const [blueKeptR, blueKeptG, blueKeptB] = getPixel(pixelBuf, 12, 8);
    expect(blueKeptB).toBeGreaterThan(blueKeptR + 60);
    expect(blueKeptB).toBeGreaterThan(blueKeptG + 20);

    // リセット操作で中立へ戻る
    photoProActions.resetLevelsAndHsl(projectA.id);
    expect(resolveProjectLevels(getPhotoProState(), projectA.id).rgb.gamma).toBe(1);
    expect(resolveProjectHslMixer(getPhotoProState(), projectA.id).red.hue).toBe(0);
  });

  it("シナリオ 2 (#126): スポット修復で中央の赤いシミを周囲の緑ピクセルで自然に消去し、非破壊管理できる", () => {
    // 64x64 の均一な緑背景 (40, 180, 60) の中央 (32, 32) に半径 5px の赤いシミ (235, 35, 35) を配置
    const buf = createSolidBuffer(64, 64, [40, 180, 60, 255]);
    for (let y = 26; y <= 38; y += 1) {
      for (let x = 26; x <= 38; x += 1) {
        if (Math.hypot(x - 32, y - 32) <= 5) {
          setPixel(buf, x, y, [235, 35, 35, 255]);
        }
      }
    }

    // 修復前：中央ピクセルは真っ赤
    const [beforeR, beforeG, beforeB] = getPixel(buf, 32, 32);
    expect(beforeR).toBe(235);
    expect(beforeG).toBe(35);
    expect(beforeB).toBe(35);

    // スポット修復パッチをストアへ追加（非破壊配列）
    photoProActions.setExtendedTool("healing");
    expect(getPhotoProState().extendedTool).toBe("healing");
    const patch = {
      id: "heal_blemish_1",
      points: [{ x: 32, y: 32 }],
      radiusPx: 9,
      opacity: 1,
      hardness: 0.65,
      clipSelection: null,
    };
    photoProActions.appendHealingPatch(patch);
    expect(getPhotoProState().healingPatches).toHaveLength(1);

    // 実ピクセル修復を実行
    applySpotHealingToImageData(buf, getPhotoProState().healingPatches, 64, 64);

    // 修復後：中央の赤いシミが周囲の緑 (40, 180, 60) へ自然になじんで消去される
    const [afterR, afterG, afterB] = getPixel(buf, 32, 32);
    expect(afterG).toBeGreaterThan(165);
    expect(afterR).toBeLessThan(60);
    expect(Math.abs(afterR - 40)).toBeLessThanOrEqual(5);
    expect(Math.abs(afterG - 180)).toBeLessThanOrEqual(5);
    expect(Math.abs(afterB - 60)).toBeLessThanOrEqual(5);

    // 周囲の背景ピクセルも破壊されず維持される
    expect(getPixel(buf, 4, 4)).toEqual([40, 180, 60, 255]);

    // 非破壊アンドゥで修復パッチを取り消せる
    photoProActions.undoHealingPatch();
    expect(getPhotoProState().healingPatches).toHaveLength(0);
  });

  it("シナリオ 3 (#126): コピースタンプでソース座標の模様を別座標へ転写でき、ツールバーと十字マーカーが描画される", async () => {
    // 64x64 のダーク背景 (30, 34, 42) の左上領域 (12..24, 12..24) に青＋黄ストライプ模様を描画
    const buf = createSolidBuffer(64, 64, [30, 34, 42, 255]);
    for (let y = 12; y <= 24; y += 1) {
      for (let x = 12; x <= 24; x += 1) {
        const isStripe = (x + y) % 2 === 0;
        setPixel(buf, x, y, isStripe ? [50, 140, 245, 255] : [240, 210, 50, 255]);
      }
    }

    // Alt+Click で参照元 (18, 18) を設定し、コピー先 (46, 46) へスタンプ転写
    photoProActions.setExtendedTool("clone");
    photoProActions.setCloneSource({ x: 18, y: 18 });
    expect(getPhotoProState().cloneSource).toEqual({ x: 18, y: 18 });

    photoProActions.appendCloneStroke({
      id: "clone_pattern_1",
      sourceOrigin: { x: 18, y: 18 },
      destOrigin: { x: 46, y: 46 },
      points: [
        { x: 46, y: 46 },
        { x: 48, y: 46 },
      ],
      radiusPx: 7,
      opacity: 1,
      hardness: 0.75,
      clipSelection: null,
    });
    expect(getPhotoProState().cloneStrokes).toHaveLength(1);

    // 転写前はコピー先がダーク背景のまま
    expect(getPixel(buf, 46, 46)).toEqual([30, 34, 42, 255]);

    // 実ピクセル転写を実行
    applyCloneStampToImageData(buf, getPhotoProState().cloneStrokes, 64, 64);

    // コピー先中心 (46, 46) に参照元 (18, 18) の青ピクセルが正確に転写され、隣接 (47, 46) に黄ストライプが追従転写される
    expect(getPixel(buf, 46, 46)).toEqual([50, 140, 245, 255]);
    expect(getPixel(buf, 47, 46)).toEqual([240, 210, 50, 255]);
    expect(getPixel(buf, 48, 46)).toEqual([50, 140, 245, 255]);

    // 関係ない離れた領域は未変更のまま
    expect(getPixel(buf, 4, 58)).toEqual([30, 34, 42, 255]);

    // PhotoToolBar にスポット修復ブラシ (J) とコピースタンプ (S) が追加され、PhotoViewport に十字マーカーが描画される
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Retouch_Toolbar_Check",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "ポートレート",
      kind: "image",
      sourcePath: "/samples/portrait.png",
    });
    const studio = buildMockStudioController(withLayer);

    const toolbarHtml = renderToStaticMarkup(createElement(PhotoToolBar, { studio }));
    expect(toolbarHtml).toContain('data-photo-tool="healing"');
    expect(toolbarHtml).toContain('data-tool-shortcut="J"');
    expect(toolbarHtml).toContain("スポット修復ブラシ");
    expect(toolbarHtml).toContain('data-photo-tool="clone"');
    expect(toolbarHtml).toContain('data-tool-shortcut="S"');
    expect(toolbarHtml).toContain("コピースタンプ");

    const viewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(viewportHtml).toContain('data-testid="clone-source-marker"');
    expect(viewportHtml).toContain('data-clone-source-x="18"');
    expect(viewportHtml).toContain('data-clone-source-y="18"');
  });

  it("シナリオ 4 (#125): ルーラー目盛り計算がズーム・パンに追従し、水平/垂直ガイド線の追加・移動・削除ができる", async () => {
    const containerW = 960;
    const docW = 1920;

    // 1. ズーム 1x / パン 0 でのルーラー原点と目盛り計算
    const scale1x = 0.45;
    const displayW1x = Math.round(docW * scale1x);
    const origin1x = computeRulerOriginPx(containerW, displayW1x, 0, RULER_THICKNESS_PX);
    const ticks1x = computeRulerTicks({
      rulerLengthPx: containerW - RULER_THICKNESS_PX,
      originInRulerPx: origin1x,
      scalePxPerDoc: scale1x,
    });
    const major1x = ticks1x.filter((t) => t.major);
    expect(major1x.length).toBeGreaterThanOrEqual(4);
    const step1x = major1x[1].docPx - major1x[0].docPx;
    const zeroTick1x = major1x.find((t) => t.docPx === 0);
    expect(zeroTick1x).toBeDefined();
    expect(zeroTick1x?.screenPx).toBeCloseTo(origin1x, 2);

    // 2. ズーム 4x に拡大すると目盛り間隔 (docPx) が細かくなり、0px 目盛り位置が拡大座標に追従する
    const scale4x = scale1x * 4;
    const displayW4x = Math.round(docW * scale4x);
    const origin4x = computeRulerOriginPx(containerW, displayW4x, 0, RULER_THICKNESS_PX);
    const ticks4x = computeRulerTicks({
      rulerLengthPx: containerW - RULER_THICKNESS_PX,
      originInRulerPx: origin4x,
      scalePxPerDoc: scale4x,
    });
    const major4x = ticks4x.filter((t) => t.major);
    const step4x = major4x[1].docPx - major4x[0].docPx;
    expect(step4x).toBeLessThan(step1x);

    // 3. 右へ +120px パンすると同一ドキュメント座標の目盛り画面位置がちょうど +120px 移動する
    const originPanned = computeRulerOriginPx(containerW, displayW1x, 120, RULER_THICKNESS_PX);
    const ticksPanned = computeRulerTicks({
      rulerLengthPx: containerW - RULER_THICKNESS_PX,
      originInRulerPx: originPanned,
      scalePxPerDoc: scale1x,
    });
    const zeroTickPanned = ticksPanned.find((t) => t.major && t.docPx === 0);
    expect(zeroTickPanned).toBeDefined();
    expect((zeroTickPanned?.screenPx ?? 0) - (zeroTick1x?.screenPx ?? 0)).toBeCloseTo(120, 2);

    // 4. 水平・垂直ガイド線の追加・移動・ルーラー戻し削除判定とストア管理
    const docYFromDrag = clientCoordToGuideDocPx(350, 100, 500, 1080);
    expect(docYFromDrag).toBe(540);
    expect(isPointerOverRulerTrack(110, 100, RULER_THICKNESS_PX)).toBe(true);
    expect(isPointerOverRulerTrack(130, 100, RULER_THICKNESS_PX)).toBe(false);

    const hGuide = photoProActions.addGuide("h", docYFromDrag);
    const vGuide = photoProActions.addGuide("v", 960);
    expect(getPhotoProState().guides).toHaveLength(2);
    expect(getPhotoProState().guides[0]).toEqual({ id: hGuide.id, axis: "h", positionPx: 540 });
    expect(getPhotoProState().guides[1]).toEqual({ id: vGuide.id, axis: "v", positionPx: 960 });

    // ガイド線を移動
    photoProActions.moveGuide(hGuide.id, 360);
    expect(getPhotoProState().guides.find((g) => g.id === hGuide.id)?.positionPx).toBe(360);

    // PhotoViewport に連動ルーラーと水平・垂直ガイド線が実描画される
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Rulers_And_Guides_Render",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "レイアウト下絵",
      kind: "solid_fill",
      sourcePath: null,
    });
    const studio = buildMockStudioController(withLayer, { showRulers: true });
    const viewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(viewportHtml).toContain('data-testid="photo-ruler-horizontal"');
    expect(viewportHtml).toContain('data-testid="photo-ruler-vertical"');
    expect(viewportHtml).toContain('data-testid="photo-guides-overlay"');
    expect(viewportHtml).toContain(`data-guide-id="${hGuide.id}"`);
    expect(viewportHtml).toContain('data-guide-position="360"');
    expect(viewportHtml).toContain(`data-guide-id="${vGuide.id}"`);
    expect(viewportHtml).toContain('data-guide-position="960"');

    // ルーラー戻し等でガイド線を削除
    photoProActions.removeGuide(hGuide.id);
    expect(getPhotoProState().guides.map((g) => g.id)).toEqual([vGuide.id]);
    photoProActions.clearGuides();
    expect(getPhotoProState().guides).toHaveLength(0);
  });
});
