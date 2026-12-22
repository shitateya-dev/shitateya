import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  buildPhotoScopeColorGrade,
  isPhotoScopeGradeModified,
  PhotoInspector,
} from "../features/inspector/PhotoInspector";
import {
  applyKeyerPreset,
  createDefaultKeyerConfig,
  KEYER_PRESETS,
} from "../features/keying/keyerMath";
import { photoProActions } from "../features/photo/photoProStore";
import { analyzeVideoScopes, generateGradedSampleFrame } from "../features/scopes/scopeMath";
import { buildClipScopeColorGrade, ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import {
  buildClipKeyerEffectSpec,
  deriveClipKeyerConfig,
  EffectsInspectorTab,
} from "../features/timeline/EffectsInspectorTab";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize | null,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstVideoTrack = timeline?.tracks.find((t) => t.kind === "video" && t.clips.length > 0);

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.8",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: timeline ? "timeline" : "photo",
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
    selectedTrackId: firstVideoTrack?.id ?? null,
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

describe("Issue #118 / #119: 映像計器 (VideoScopesPanel) ＆ クロマキー/ルマキー (ChromaKeyPanel) ライブインスペクタ統合シナリオ", () => {
  it("シナリオ 1: PhotoInspector 上で映像計器セクションを開閉でき、露出・彩度・色温度の変更が Waveform / RGB Parade / Vectorscope へ即時連動する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "Photo_Scopes_Live_Wiring",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const photoProject = await client.addLayer({
      projectId: baseProject.id,
      name: "人物ポートレート",
      kind: "image",
      sourcePath: "/samples/portrait_studio.jpg",
    });

    const neutralStudio = buildMockStudio(photoProject, null);

    // 展開状態: 映像計器セクション・4-Up 計器群・既存セクションすべてが共存描画される
    const expandedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: neutralStudio }),
    );
    expect(expandedHtml).toContain('data-testid="photo-inspector-scopes-section"');
    expect(expandedHtml).toContain('data-testid="photo-scopes-toggle"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("映像計器 (Waveform / Parade / Vectorscope)");
    expect(expandedHtml).toContain('data-testid="video-scopes-panel"');
    expect(expandedHtml).toContain('data-scope-active-mode="quad"');
    expect(expandedHtml).toContain('data-testid="scope-waveform-svg"');
    expect(expandedHtml).toContain('data-testid="scope-parade-svg"');
    expect(expandedHtml).toContain('data-testid="scope-vectorscope-svg"');
    expect(expandedHtml).toContain("Photo マスター");
    expect(expandedHtml).not.toContain('data-testid="photo-scopes-modified-dot"');
    expect(expandedHtml).toContain('data-highlight-clipped="false"');
    // 既存のカラー・トーンカーブ・レベル/HSL・変形・クロップ導線が維持される
    expect(expandedHtml).toContain("トーンカーブ (RGB)");
    expect(expandedHtml).toContain("カラーホイール (Lift / Gamma / Gain)");
    expect(expandedHtml).toContain("レベル補正 ＆ HSL ミキサー");
    expect(expandedHtml).toContain("色調補正 (マスター)");
    expect(expandedHtml).toContain("切り抜き・傾き補正");

    // 折りたたみ状態: ヘッダトグルは残りつつ計器本体が格納される
    const collapsedHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: neutralStudio, initialScopesOpen: false }),
    );
    expect(collapsedHtml).toContain('data-testid="photo-inspector-scopes-section"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-testid="video-scopes-panel"');

    // 色補正連動: 露出を大きく上げ暖色・高彩度へ振ると、変更ドット点灯・白飛び警告・赤寄り判定が即時追従する
    const warmOverExposed = await client.applyMasterAdjustment({
      projectId: photoProject.id,
      adjustment: {
        ...photoProject.masterAdjustment,
        exposure: 1.75,
        saturation: 0.45,
        temperature: 0.7,
        contrast: 0.2,
      },
    });
    const warmGrade = buildPhotoScopeColorGrade(warmOverExposed.masterAdjustment);
    expect(isPhotoScopeGradeModified(warmGrade)).toBe(true);
    expect(warmGrade.exposure).toBe(1.75);
    expect(warmGrade.saturation).toBe(0.45);
    expect(warmGrade.temperature).toBe(0.7);

    const warmHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudio(warmOverExposed, null),
      }),
    );
    expect(warmHtml).toContain('data-testid="photo-scopes-modified-dot"');
    expect(warmHtml).toContain('data-highlight-clipped="true"');
    expect(warmHtml).toContain("白飛び警告");
    expect(warmHtml).toContain("R-B +");

    // 寒色・低彩度へ切り替えると RGB Parade が青寄り（R-B 負値）へ反転し、単一モード (parade) 指定も反映される
    const coolProject = await client.applyMasterAdjustment({
      projectId: photoProject.id,
      adjustment: {
        ...photoProject.masterAdjustment,
        exposure: -0.3,
        saturation: -0.6,
        temperature: -0.75,
      },
    });
    const coolParadeHtml = renderToStaticMarkup(
      createElement(PhotoInspector, {
        studio: buildMockStudio(coolProject, null),
        initialScopeMode: "parade",
      }),
    );
    expect(coolParadeHtml).toContain('data-scope-active-mode="parade"');
    expect(coolParadeHtml).toContain('data-highlight-clipped="false"');
    expect(coolParadeHtml).toContain("青寄り");
  });

  it("シナリオ 2: Timeline カラー調整タブ (ColorWheelsPanel) 下部で映像計器が開閉でき、選択クリップの色補正状態とリアルタイム連動する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Timeline_Color_Scopes_Wiring",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/interview_a.mp4", "/media/broll_night.mp4"],
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: added.addedAssets.map((asset) => ({
        assetId: asset.id,
        name: asset.name,
        durationMs: 4000,
      })),
    });

    const v1Track = timeline.tracks.find((t) => t.id === "v1");
    const clipA = v1Track?.clips[0] ?? null;
    const clipB = v1Track?.clips[1] ?? null;
    expect(clipA).not.toBeNull();
    expect(clipB).not.toBeNull();
    if (!clipA || !clipB) return;

    // クリップ A に高露出・暖色・高彩度、クリップ B に暗め・寒色・低彩度を設定
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: clipA.id,
      adjustment: {
        exposure: 1.65,
        contrast: 0.25,
        highlights: 0.1,
        shadows: 0,
        saturation: 0.5,
        temperature: 0.72,
        tint: 0,
      },
    });
    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: clipB.id,
      adjustment: {
        exposure: -0.8,
        contrast: -0.15,
        highlights: 0,
        shadows: -0.2,
        saturation: -0.35,
        temperature: -0.8,
        tint: 0,
      },
    });

    const updatedTrack = timeline.tracks.find((t) => t.id === "v1");
    const gradedClipA = updatedTrack?.clips.find((c) => c.id === clipA.id) ?? null;
    const gradedClipB = updatedTrack?.clips.find((c) => c.id === clipB.id) ?? null;
    expect(gradedClipA).not.toBeNull();
    expect(gradedClipB).not.toBeNull();
    if (!gradedClipA || !gradedClipB) return;

    // TimelineInspector「カラー」タブ経由でも ColorWheelsPanel 下部に映像計器が表示される
    const studioA = buildMockStudio(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: gradedClipA.id,
    });
    const colorTabHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioA, initialTab: "color" }),
    );
    expect(colorTabHtml).toContain("プライマリ・カラーホイール");
    expect(colorTabHtml).toContain('data-testid="timeline-color-scopes-section"');
    expect(colorTabHtml).toContain('data-testid="timeline-scopes-toggle"');
    expect(colorTabHtml).toContain('data-testid="timeline-scopes-modified-dot"');
    expect(colorTabHtml).toContain('data-testid="video-scopes-panel"');
    expect(colorTabHtml).toContain("LIVE");
    expect(colorTabHtml).toContain(gradedClipA.name);
    expect(colorTabHtml).toContain('data-highlight-clipped="true"');
    expect(colorTabHtml).toContain("白飛び警告");
    expect(colorTabHtml).toContain("R-B +");

    // 選択クリップを B へ切り替えると、計器の数値・色被り・クリップ警告がクリップ B の値へ即座に切り替わる
    const studioB = buildMockStudio(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: gradedClipB.id,
    });
    const clipBHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioB, selectedClip: gradedClipB }),
    );
    expect(clipBHtml).toContain(gradedClipB.name);
    expect(clipBHtml).toContain('data-highlight-clipped="false"');
    expect(clipBHtml).toContain("R-B -");
    expect(clipBHtml).toContain("青寄り");

    // 数値検証: クリップ A と B のスコープ解析結果に明確なルマ・彩度・R-B 差が出る
    const frameA = generateGradedSampleFrame(buildClipScopeColorGrade(gradedClipA.adjustment));
    const frameB = generateGradedSampleFrame(buildClipScopeColorGrade(gradedClipB.adjustment));
    const analysisA = analyzeVideoScopes(frameA.data, frameA.width, frameA.height);
    const analysisB = analyzeVideoScopes(frameB.data, frameB.width, frameB.height);
    expect(analysisA.waveform.avgIre).toBeGreaterThan(analysisB.waveform.avgIre + 40);
    expect(analysisA.parade.redBlueBalance).toBeGreaterThan(analysisB.parade.redBlueBalance + 25);
    expect(analysisA.vectorscope.maxSaturation).toBeGreaterThan(
      analysisB.vectorscope.maxSaturation,
    );

    // 折りたたみ動作と未選択クリップ時の安全描画
    const collapsedHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: studioA,
        selectedClip: gradedClipA,
        initialScopesOpen: false,
      }),
    );
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).not.toContain('data-testid="video-scopes-panel"');

    const emptyClipHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, { studio: studioA, selectedClip: null }),
    );
    expect(emptyClipHtml).toContain("クリップ未選択");
    expect(emptyClipHtml).toContain("待機");
  });

  it("シナリオ 3: Timeline エフェクトタブ (EffectsInspectorTab) 内でクロマキー/ルマキーパネルを開閉し、クリップ単位でグリーンバック・ブルーバック・ルマキーとスピル抑制を設定・永続化できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Timeline_Keyer_Wiring",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/presenter_green.mp4", "/media/logo_black.mp4"],
    });
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: added.addedAssets.map((asset) => ({
        assetId: asset.id,
        name: asset.name,
        durationMs: 5000,
      })),
    });

    const v1Track = timeline.tracks.find((t) => t.id === "v1");
    const presenterClip = v1Track?.clips[0] ?? null;
    const logoClip = v1Track?.clips[1] ?? null;
    expect(presenterClip).not.toBeNull();
    expect(logoClip).not.toBeNull();
    if (!presenterClip || !logoClip) return;

    const studio = buildMockStudio(added.project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: presenterClip.id,
    });

    // 1. TimelineInspector「FX」タブ経由で折りたたみ可能なクロマキー/ルマキーセクションが表示される
    const fxTabHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio, initialTab: "effects" }),
    );
    expect(fxTabHtml).toContain('data-testid="effects-chroma-key-section"');
    expect(fxTabHtml).toContain('data-testid="effects-keyer-toggle"');
    expect(fxTabHtml).toContain('aria-expanded="true"');
    expect(fxTabHtml).toContain("クロマキー / ルマキー透過合成");
    expect(fxTabHtml).toContain('data-testid="chroma-key-panel"');
    expect(fxTabHtml).toContain(`対象クリップ: ${presenterClip.name}`);
    expect(fxTabHtml).toContain("Chroma");
    expect(fxTabHtml).toContain("スピル抑制");
    expect(fxTabHtml).toContain('data-testid="keyer-status-summary"');
    expect(fxTabHtml).toContain("#00B140");
    expect(fxTabHtml).not.toContain("chromakey=color=");
    for (const preset of KEYER_PRESETS) {
      expect(fxTabHtml).toContain(`data-keyer-preset="${preset.id}"`);
    }

    // 2. 折りたたみ時はパネル本体が格納され、既存のエフェクトスタック追加 UI はそのまま残る
    const collapsedFxHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio,
        selectedClip: presenterClip,
        initialKeyerOpen: false,
      }),
    );
    expect(collapsedFxHtml).toContain('data-testid="effects-chroma-key-section"');
    expect(collapsedFxHtml).toContain('aria-expanded="false"');
    expect(collapsedFxHtml).not.toContain('data-testid="chroma-key-panel"');
    expect(collapsedFxHtml).toContain("エフェクトスタックを追加");

    // 3. ブルーバック + スピル抑制強化へ設定変更してクリップエフェクトへ永続化できる
    const blueConfig = {
      ...applyKeyerPreset(createDefaultKeyerConfig(), "blue_screen"),
      similarity: 0.34,
      smoothness: 0.11,
      spillSuppression: 0.85,
    };
    const blueEffectSpec = buildClipKeyerEffectSpec(presenterClip, blueConfig);
    expect(blueEffectSpec.kind).toBe("chroma_key");
    expect(blueEffectSpec.enabled).toBe(true);
    expect(blueEffectSpec.colorHex).toBe("#0047bb");
    expect(blueEffectSpec.intensity).toBe(0.34);
    expect(blueEffectSpec.secondary).toBe(0.11);

    timeline = await client.addClipEffect({
      projectId: project.id,
      trackId: "v1",
      clipId: presenterClip.id,
      effect: blueEffectSpec,
    });
    const updatedV1 = timeline.tracks.find((t) => t.id === "v1");
    const keyedPresenterClip = updatedV1?.clips.find((c) => c.id === presenterClip.id) ?? null;
    const untouchedLogoClip = updatedV1?.clips.find((c) => c.id === logoClip.id) ?? null;
    expect(keyedPresenterClip).not.toBeNull();
    expect(untouchedLogoClip).not.toBeNull();
    if (!keyedPresenterClip || !untouchedLogoClip) return;

    // クリップ単位の独立性: 永続化したクリップはブルーバック設定を復元し、別クリップは既定値のまま干渉しない
    const restoredPresenterConfig = deriveClipKeyerConfig(keyedPresenterClip);
    const untouchedLogoConfig = deriveClipKeyerConfig(untouchedLogoClip);
    expect(restoredPresenterConfig.keyColorHex).toBe("#0047bb");
    expect(restoredPresenterConfig.similarity).toBeCloseTo(0.34, 4);
    expect(restoredPresenterConfig.smoothness).toBeCloseTo(0.11, 4);
    expect(untouchedLogoConfig.keyColorHex).toBe("#00b140");
    expect(untouchedLogoConfig.similarity).toBeCloseTo(0.28, 4);

    const blueRenderedHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: buildMockStudio(added.project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: keyedPresenterClip.id,
        }),
        selectedClip: keyedPresenterClip,
        keyerConfig: blueConfig,
      }),
    );
    expect(blueRenderedHtml).toContain("クリップ適用中");
    expect(blueRenderedHtml).toContain("#0047BB");
    expect(blueRenderedHtml).toContain("スピル抑制 85%");
    expect(blueRenderedHtml).toContain("85%");

    // 4. ルマキー（黒背景抜き）へ切り替えるとルマキー UI・バッジ・状態サマリーが反映される
    const lumaConfig = applyKeyerPreset(createDefaultKeyerConfig(), "black_luma");
    const lumaRenderedHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: buildMockStudio(added.project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: untouchedLogoClip.id,
        }),
        selectedClip: untouchedLogoClip,
        keyerConfig: lumaConfig,
      }),
    );
    expect(lumaRenderedHtml).toContain('data-testid="keyer-luma-controls"');
    expect(lumaRenderedHtml).toContain("Luma");
    expect(lumaRenderedHtml).toContain("ルマキー有効");
    expect(lumaRenderedHtml).not.toContain("lumakey=threshold=");

    // 5. クリップ未選択時は既存の案内文が安全に描画される
    const noClipHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, { studio, selectedClip: null }),
    );
    expect(noClipHtml).toContain(
      "エフェクトを追加するクリップをタイムラインから選択してください。",
    );
    expect(noClipHtml).not.toContain('data-testid="chroma-key-panel"');
  });
});
