import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import { HslQualifierPanel } from "../features/timeline/HslQualifierPanel";
import {
  applyHslQualifierToRgba,
  buildHslQualifierPresetConfig,
  circularHueDistanceDeg,
  computeHueSpectrumSegments,
  createDefaultHslQualifierConfig,
  evaluateHslQualifierMask,
  HSL_QUALIFIER_PRESETS,
  hslToRgb,
  rgbToHsl,
} from "../features/timeline/hslQualifierEngine";
import {
  applyHslQualifierPostProcessToCanvas,
  ProgramMonitor,
  resolveActiveHslQualifierForFrame,
} from "../features/timeline/ProgramMonitor";
import {
  getProEditsState,
  proEditsStoreActions,
  resetProEditsState,
  resolveClipHslQualifier,
} from "../features/timeline/proEditsStore";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

interface RgbaPixel {
  r: number;
  g: number;
  b: number;
  a: number;
  luma: number;
}

function buildFrameFromPixels(pixels: readonly [number, number, number][]): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(pixels.length * 4);
  for (let i = 0; i < pixels.length; i += 1) {
    const [r, g, b] = pixels[i];
    const o = i * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = 255;
  }
  return rgba;
}

function readPixel(rgba: Uint8ClampedArray, index: number): RgbaPixel {
  const o = index * 4;
  const r = rgba[o];
  const g = rgba[o + 1];
  const b = rgba[o + 2];
  const a = rgba[o + 3];
  return {
    r,
    g,
    b,
    a,
    luma: 0.2126 * r + 0.7152 * g + 0.0722 * b,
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

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstVideoTrack = timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0);

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.14",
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
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: false,
    setExportModalOpen: noop,
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    setTrackAudioMix: asyncNoop,
    setClipAudioMix: asyncNoop,
    setClipMuted: asyncNoop,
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
    selectedLayerId: null,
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
    playheadMs: 1200,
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
    selectedTrackId: firstVideoTrack?.id ?? "v1",
    selectedClipId: firstVideoTrack?.clips[0]?.id ?? null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: project.mediaPool,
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
    exportPhotoPsd: async () => null,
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

describe("Issue #281: 特定色キー色補正（HSL クオリファイヤー）利用者シナリオ", () => {
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    resetProEditsState({ clearStorage: true });
  });

  afterEach(() => {
    resetProEditsState({ clearStorage: true });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ 1: 青空プリセット (sky_deep_blue) は青画素 (40,120,235) のみを抽出して色相・彩度・露出を補正し、肌色画素 (220,160,130) を変化量 0 で完全に保護する", () => {
    const skyPreset = buildHslQualifierPresetConfig("sky_deep_blue");
    expect(skyPreset.enabled).toBe(true);
    expect(skyPreset.hueCenterDeg).toBe(210);
    expect(skyPreset.invert).toBe(false);

    const blueRgb: [number, number, number] = [40, 120, 235];
    const skinRgb: [number, number, number] = [220, 160, 130];

    // 1. マスク評価: 青空画素は ~1.0、肌色画素は 0.0
    const blueMask = evaluateHslQualifierMask(...blueRgb, skyPreset);
    const skinMask = evaluateHslQualifierMask(...skinRgb, skyPreset);
    expect(blueMask).toBeCloseTo(1, 3);
    expect(skinMask).toBe(0);

    // 2. 境界フェザー領域の青緑画素は 0 < mask < 1 で滑らかに遷移する
    const edgeRgbObj = hslToRgb(
      210 - skyPreset.hueWidthDeg / 2 - skyPreset.hueSoftnessDeg * 0.5,
      0.75,
      0.52,
    );
    const edgeMask = evaluateHslQualifierMask(edgeRgbObj.r, edgeRgbObj.g, edgeRgbObj.b, skyPreset);
    expect(edgeMask).toBeGreaterThan(0.1);
    expect(edgeMask).toBeLessThan(0.9);

    // 3. フレーム全体へ適用しても肌色画素は 1 階調も変化せず (delta == 0)、青画素の色相・彩度・露出だけが変化する
    const rgba = buildFrameFromPixels([blueRgb, skinRgb]);
    applyHslQualifierToRgba(rgba, 2, 1, skyPreset);

    const gradedBlue = readPixel(rgba, 0);
    const gradedSkin = readPixel(rgba, 1);

    expect(gradedSkin.r - skinRgb[0]).toBe(0);
    expect(gradedSkin.g - skinRgb[1]).toBe(0);
    expect(gradedSkin.b - skinRgb[2]).toBe(0);
    expect(gradedSkin.a).toBe(255);

    const origBlueHsl = rgbToHsl(...blueRgb);
    const nextBlueHsl = rgbToHsl(gradedBlue.r, gradedBlue.g, gradedBlue.b);
    expect(nextBlueHsl.h).toBeGreaterThan(origBlueHsl.h + 4);
    expect(nextBlueHsl.s).toBeGreaterThan(origBlueHsl.s);
    expect(gradedBlue.luma).toBeLessThan(
      0.2126 * blueRgb[0] + 0.7152 * blueRgb[1] + 0.0722 * blueRgb[2] - 10,
    );
    expect(gradedBlue.a).toBe(255);

    // 4. 無効時はゼロコスト早期終了で 1 ピクセルも変化しない
    const disabledRgba = buildFrameFromPixels([blueRgb, skinRgb]);
    applyHslQualifierToRgba(disabledRgba, 2, 1, { ...skyPreset, enabled: false });
    expect(readPixel(disabledRgba, 0)).toMatchObject({ r: 40, g: 120, b: 235, a: 255 });
    expect(readPixel(disabledRgba, 1)).toMatchObject({ r: 220, g: 160, b: 130, a: 255 });

    // 5. 抽出範囲を確認 (showMatteOverlay: true) 時は選択画素をフルカラーで残し、範囲外画素を無彩色グレーへ落とす
    const matteRgba = buildFrameFromPixels([blueRgb, skinRgb]);
    applyHslQualifierToRgba(matteRgba, 2, 1, { ...skyPreset, showMatteOverlay: true });
    const matteBlue = readPixel(matteRgba, 0);
    const matteSkin = readPixel(matteRgba, 1);
    expect(matteBlue.r).toBe(gradedBlue.r);
    expect(matteBlue.g).toBe(gradedBlue.g);
    expect(matteBlue.b).toBe(gradedBlue.b);
    expect(Math.abs(matteSkin.r - matteSkin.g)).toBeLessThanOrEqual(1);
    expect(Math.abs(matteSkin.g - matteSkin.b)).toBeLessThanOrEqual(1);
    expect(matteSkin.luma).toBeLessThan(
      0.2126 * skinRgb[0] + 0.7152 * skinRgb[1] + 0.0722 * skinRgb[2] - 40,
    );
  });

  it("シナリオ 2: 赤域ラップアラウンド (hueCenterDeg=0, crimson_accent) は 355° と 5° の赤画素を両方抽出し、反転 (invert: true) で赤を保護して背景を補正する", () => {
    expect(circularHueDistanceDeg(355, 0)).toBeCloseTo(5, 4);
    expect(circularHueDistanceDeg(5, 0)).toBeCloseTo(5, 4);
    expect(circularHueDistanceDeg(358, 2)).toBeCloseTo(4, 4);

    const crimson = buildHslQualifierPresetConfig("crimson_accent");
    expect(crimson.hueCenterDeg).toBe(0);

    // スペクトルバーのラップアラウンド帯が左右2区間 ([342..360], [0..18]) に分割されること
    const wrappedSegments = computeHueSpectrumSegments(
      crimson.hueCenterDeg,
      crimson.hueWidthDeg * 0.5,
    );
    expect(wrappedSegments).toHaveLength(2);
    expect(wrappedSegments[0].endDeg).toBe(360);
    expect(wrappedSegments[1].startDeg).toBe(0);

    const red355Obj = hslToRgb(355, 0.82, 0.48);
    const red5Obj = hslToRgb(5, 0.82, 0.48);
    const red355: [number, number, number] = [
      Math.round(red355Obj.r),
      Math.round(red355Obj.g),
      Math.round(red355Obj.b),
    ];
    const red5: [number, number, number] = [
      Math.round(red5Obj.r),
      Math.round(red5Obj.g),
      Math.round(red5Obj.b),
    ];
    const bgBlue: [number, number, number] = [55, 130, 210];

    // 1. 通常モード: 355°・5° の赤は両方 mask=1、背景の青は mask=0
    expect(evaluateHslQualifierMask(...red355, crimson)).toBeCloseTo(1, 3);
    expect(evaluateHslQualifierMask(...red5, crimson)).toBeCloseTo(1, 3);
    expect(evaluateHslQualifierMask(...bgBlue, crimson)).toBe(0);

    const normalFrame = buildFrameFromPixels([red355, red5, bgBlue]);
    applyHslQualifierToRgba(normalFrame, 3, 1, crimson);
    expect(readPixel(normalFrame, 0)).not.toMatchObject({
      r: red355[0],
      g: red355[1],
      b: red355[2],
    });
    expect(readPixel(normalFrame, 1)).not.toMatchObject({
      r: red5[0],
      g: red5[1],
      b: red5[2],
    });
    expect(readPixel(normalFrame, 2)).toMatchObject({
      r: bgBlue[0],
      g: bgBlue[1],
      b: bgBlue[2],
    });

    // 2. 反転モード (invert: true): 355°・5° の赤が完全に保護 (mask=0, delta==0) され、背景の青が補正される
    const invertedCrimson = {
      ...crimson,
      invert: true,
      grade: {
        hueShiftDeg: 25,
        saturation: -0.3,
        exposure: -0.4,
        temperature: -0.25,
      },
    };
    expect(evaluateHslQualifierMask(...red355, invertedCrimson)).toBe(0);
    expect(evaluateHslQualifierMask(...red5, invertedCrimson)).toBe(0);
    expect(evaluateHslQualifierMask(...bgBlue, invertedCrimson)).toBeCloseTo(1, 3);

    // キャンバス後処理経由で適用
    const invertedFrame = buildFrameFromPixels([red355, red5, bgBlue]);
    const canvas = createMockCanvasFromRgba(invertedFrame, 3, 1);
    const applied = applyHslQualifierPostProcessToCanvas(canvas, invertedCrimson);
    expect(applied).toBe(true);

    expect(readPixel(invertedFrame, 0)).toMatchObject({
      r: red355[0],
      g: red355[1],
      b: red355[2],
    });
    expect(readPixel(invertedFrame, 1)).toMatchObject({
      r: red5[0],
      g: red5[1],
      b: red5[2],
    });
    const gradedBg = readPixel(invertedFrame, 2);
    expect(gradedBg.luma).toBeLessThan(
      0.2126 * bgBlue[0] + 0.7152 * bgBlue[1] + 0.0722 * bgBlue[2] - 15,
    );

    // 3. 残り 2 プリセット（肌色・緑の木々）も意図した色域だけを正確に抽出する
    const skinPreset = buildHslQualifierPresetConfig("skin_protect_grade");
    expect(evaluateHslQualifierMask(220, 160, 130, skinPreset)).toBeCloseTo(1, 3);
    expect(evaluateHslQualifierMask(40, 120, 235, skinPreset)).toBe(0);

    const foliagePreset = buildHslQualifierPresetConfig("foliage_vibrant");
    const greenRgb = hslToRgb(115, 0.7, 0.45);
    expect(evaluateHslQualifierMask(greenRgb.r, greenRgb.g, greenRgb.b, foliagePreset)).toBeCloseTo(
      1,
      3,
    );
    expect(evaluateHslQualifierMask(220, 160, 130, foliagePreset)).toBe(0);
  });

  it("シナリオ 3: proEditsStore がクリップごとの特定色キー設定を永続化・復元し、ColorWheelsPanel 内で純日本語・既定折りたたみ・単一リセットボタン・英語専門用語ゼロで描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "特定色キー色補正検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/portrait_interview.mp4", "/media/blue_sky_scene.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [
        { assetId: added.addedAssets[0].id, name: "人物インタビュー", durationMs: 4000 },
        { assetId: added.addedAssets[1].id, name: "青空カット", durationMs: 4000 },
      ],
    });

    const videoTrack = timeline.tracks.find((t) => t.id === "v1");
    expect(videoTrack?.clips.length).toBe(2);
    const clipA = videoTrack?.clips[0];
    const clipB = videoTrack?.clips[1];
    expect(clipA).toBeDefined();
    expect(clipB).toBeDefined();
    if (!clipA || !clipB) return;

    // 1. クリップ A にプリセットを適用し、反転と抽出範囲確認を有効化して保存
    const appliedA = proEditsStoreActions.applyHslQualifierPreset(clipA.id, "skin_protect_grade");
    proEditsStoreActions.setHslQualifier(clipA.id, {
      ...appliedA,
      invert: true,
      showMatteOverlay: true,
      grade: {
        ...appliedA.grade,
        hueShiftDeg: -12,
        exposure: -0.25,
      },
    });

    // クリップ B は未設定のまま既定値（既存クリップを壊さない）
    expect(resolveClipHslQualifier(getProEditsState(), clipB.id)).toEqual(
      createDefaultHslQualifierConfig(),
    );

    // 2. 再読み込みシミュレーション（ストレージを残したままメモリ初期化 → 再水和）
    resetProEditsState({ clearStorage: false });
    expect(resolveClipHslQualifier(getProEditsState(), clipA.id).enabled).toBe(false);

    proEditsStoreActions.hydrateHslQualifiersFromStorage();
    const restoredA = resolveClipHslQualifier(getProEditsState(), clipA.id);
    expect(restoredA.enabled).toBe(true);
    expect(restoredA.hueCenterDeg).toBe(22);
    expect(restoredA.invert).toBe(true);
    expect(restoredA.showMatteOverlay).toBe(true);
    expect(restoredA.grade.hueShiftDeg).toBe(-12);
    expect(restoredA.grade.exposure).toBeCloseTo(-0.25, 2);

    // 3. ProgramMonitor のアクティブ判定とライブ描画属性が選択クリップ設定と連動する
    const resolvedForMonitor = resolveActiveHslQualifierForFrame(
      [clipA],
      clipA.id,
      getProEditsState().hslQualifiers,
    );
    expect(resolvedForMonitor?.enabled).toBe(true);

    const laptopStudio = buildMockStudio(added.project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      playheadMs: 1200,
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });

    const monitorHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: laptopStudio }),
    );
    expect(monitorHtml).toContain('data-hsl-qualifier-active="true"');
    expect(monitorHtml).toContain('data-hsl-qualifier-matte-overlay="true"');

    // 4. 既定では 1280×720 (laptop) と 1920×1080 (desktop) の両方で「部分色補正ウィンドウ」「特定色キー色補正」ともに折りたたまれ、全セクション見出しへすぐ到達できる (Issue #292)
    const desktopStudio = buildMockStudio(added.project, timeline, {
      density: "desktop",
      viewportWidth: 1920,
      playheadMs: 1200,
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });

    for (const studioVariant of [laptopStudio, desktopStudio]) {
      const collapsedColorHtml = renderToStaticMarkup(
        createElement(ColorWheelsPanel, {
          studio: studioVariant,
          selectedClip: clipA,
        }),
      );
      const hslDetailsTag =
        collapsedColorHtml.match(
          /<details[^>]*data-testid="timeline-hsl-qualifier-section"[^>]*>/,
        )?.[0] ?? "";
      const powerWindowDetailsTag =
        collapsedColorHtml.match(
          /<details[^>]*data-testid="timeline-power-window-section"[^>]*>/,
        )?.[0] ?? "";
      expect(hslDetailsTag).not.toBe("");
      expect(hslDetailsTag).not.toContain(" open");
      expect(powerWindowDetailsTag).not.toBe("");
      expect(powerWindowDetailsTag).not.toContain(" open");
      for (const sectionHeading of [
        "部分色補正ウィンドウ",
        "特定色キー色補正",
        "3D LUT (.cube)",
        "色合わせ・比較",
        "PowerGrades",
        "映像計器（波形・パレード）",
      ]) {
        expect(collapsedColorHtml).toContain(sectionHeading);
      }
    }

    // 5. 展開時および HslQualifierPanel 単体で純日本語ラベル・ライブ色相スペクトルバー・4 プリセット・単一リセットボタン・英語専門用語ゼロを検証
    const expandedColorHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: laptopStudio,
        selectedClip: clipA,
        initialHslQualifierOpen: true,
      }),
    );
    const expandedDetailsTag =
      expandedColorHtml.match(
        /<details[^>]*data-testid="timeline-hsl-qualifier-section"[^>]*>/,
      )?.[0] ?? "";
    expect(expandedDetailsTag).toContain("open");
    expect(expandedColorHtml).toContain('data-testid="hsl-qualifier-panel"');

    const panelHtml = renderToStaticMarkup(
      createElement(HslQualifierPanel, {
        config: restoredA,
        onChange: () => {},
        onReset: () => {},
      }),
    );

    expect(panelHtml).toContain('data-testid="hsl-qualifier-spectrum-bar"');
    expect(panelHtml).toContain('data-testid="hsl-qualifier-core-band"');
    expect(panelHtml).toContain('data-testid="hsl-qualifier-center-marker"');

    // 反転・抽出範囲確認の2ボタンが 1280×720 でも 1 行に収まる簡潔ラベル＋whitespace-nowrap＋詳細ツールチップを備える (Issue #292)
    const invertButtonTag =
      panelHtml.match(/<button[^>]*data-testid="hsl-qualifier-invert-btn"[^>]*>/)?.[0] ?? "";
    const matteButtonTag =
      panelHtml.match(/<button[^>]*data-testid="hsl-qualifier-matte-btn"[^>]*>/)?.[0] ?? "";
    expect(invertButtonTag).toContain("whitespace-nowrap");
    expect(invertButtonTag).toContain(
      'title="選択した特定色以外を補正対象にします（肌色保護などに有効）"',
    );
    expect(matteButtonTag).toContain("whitespace-nowrap");
    expect(panelHtml).not.toContain("選択色以外を補正（反転）");

    // 必須日本語ラベルすべてが存在する
    for (const label of [
      "特定色キーを有効",
      "色相スペクトル",
      "プリセット",
      "選択外を補正",
      "抽出範囲を確認",
      "色相中心",
      "幅",
      "ぼかし",
      "彩度範囲",
      "明るさ範囲",
      "色相シフト",
      "彩度",
      "露出",
      "色温度",
      "リセット",
    ]) {
      expect(panelHtml).toContain(label);
    }

    // 4 プリセットすべてが省略なしで描画される
    expect(HSL_QUALIFIER_PRESETS).toHaveLength(4);
    for (const preset of HSL_QUALIFIER_PRESETS) {
      expect(panelHtml).toContain(preset.label);
    }

    // 「リセット」ボタンは単一のみ
    const resetTextMatches = panelHtml.match(/>リセット</g) ?? [];
    expect(resetTextMatches).toHaveLength(1);

    // パネルの可視テキストに生の英語専門用語が含まれない
    const visibleText = panelHtml.replace(/<[^>]+>/g, " ");
    for (const forbiddenEnglish of [
      "HSL",
      "Qualifier",
      "Hue",
      "Saturation",
      "Luminance",
      "Feather",
      "Softness",
      "Invert",
      "Highlight",
      "Matte",
      "Mask",
      "Overlay",
      "Exposure",
      "Temperature",
      "Shift",
      "Preset",
      "Reset",
    ]) {
      expect(visibleText).not.toContain(forbiddenEnglish);
    }

    // 6. リセット操作で既定値へ戻り永続ストレージからも削除される
    proEditsStoreActions.resetHslQualifier(clipA.id);
    resetProEditsState({ clearStorage: false });
    proEditsStoreActions.hydrateHslQualifiersFromStorage();
    expect(resolveClipHslQualifier(getProEditsState(), clipA.id).enabled).toBe(false);
  });
});
