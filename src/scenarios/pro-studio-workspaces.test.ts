import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  App,
  applyTimelineHistorySnapshot,
  buildExportStudioController,
  captureScene3DHistorySlice,
  computeTimelineHistoryFingerprint,
  resolveAudioStudioTargets,
  resolveScene3DBackgroundPreviewUrl,
  restoreScene3DHistorySlice,
  type StudioHistorySnapshot,
} from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE, type MediaPoolItem } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { applyFairlightPreset } from "../features/audio/audioDspTypes";
import { createHistoryStore } from "../features/history/historyStore";
import { getScene3DState, scene3dActions } from "../features/scene3d/scene3dStore";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
import { ExportModal } from "../features/topbar/ExportModal";
import type { ProjectSettingsDraft } from "../features/topbar/ProjectSettingsModal";
import {
  formatProjectResolutionBadge,
  type ProStudioMode,
  TopBar,
} from "../features/topbar/TopBar";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.1",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    density: "desktop",
    viewportWidth: 1680,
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
    setExportModalOpen: vi.fn(),
    presetsPanelOpen: false,
    setPresetsPanelOpen: vi.fn(),
    togglePresetsPanel: vi.fn(),
    applyCreativePreset: vi.fn(),
    lastExportSummary: null,
    activeTool: "select",
    setActiveTool: vi.fn(),
    zoom: 1,
    setZoom: vi.fn(),
    fitMode: true,
    setFitMode: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    zoomFit: vi.fn(),
    zoomActual: vi.fn(),
    showSafeGuides: false,
    setShowSafeGuides: vi.fn(),
    showRulers: true,
    setShowRulers: vi.fn(),
    compareBefore: false,
    setCompareBefore: vi.fn(),
    docksHidden: false,
    setDocksHidden: vi.fn(),
    selectedLayerId: project.layers[project.layers.length - 1]?.id ?? null,
    setSelectedLayerId: vi.fn(),
    histogram: null,
    setHistogram: vi.fn(),
    cursorInfo: null,
    setCursorInfo: vi.fn(),
    loadedImages: new Map<string, HTMLImageElement>(),
    timelineTool: "select",
    setTimelineTool: vi.fn(),
    snapEnabled: true,
    setSnapEnabled: vi.fn(),
    playheadMs: 0,
    setPlayheadMs: vi.fn(),
    isPlaying: false,
    setIsPlaying: vi.fn(),
    togglePlayback: vi.fn(),
    stepFrames: vi.fn(),
    loopPlayback: false,
    setLoopPlayback: vi.fn(),
    timelineZoom: 1,
    setTimelineZoom: vi.fn(),
    monitorAspectId: "landscape_16_9",
    setMonitorAspectId: vi.fn(),
    previewScale: "full",
    setPreviewScale: vi.fn(),
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: vi.fn(),
    clearClipSelection: vi.fn(),
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: vi.fn(),
    mediaAssets: project.mediaPool,
    mediaPool: [] as MediaPoolItem[],
    mediaThumbUrls: new Map<string, string>(),
    compactDrawer: "inspector",
    setCompactDrawer: vi.fn(),
    createNewProject: vi.fn(),
    openProject: vi.fn(),
    openExistingProject: vi.fn(),
    saveProject: vi.fn(),
    saveProjectAs: vi.fn(),
    saveCurrentProject: vi.fn(),
    switchWorkspace: vi.fn(),
    addMediaAssetsViaDialog: vi.fn(),
    addMediaAssetsFromPaths: vi.fn(),
    addMediaAssetsFromFiles: vi.fn(),
    removeMediaAsset: vi.fn(),
    addImageFromFile: vi.fn(),
    addImageViaDialog: vi.fn(),
    addLayerOfKind: vi.fn(),
    importPsdViaDialog: vi.fn(),
    importPsdFromFile: vi.fn(),
    updateLayer: vi.fn(),
    moveLayerOrder: vi.fn(),
    applyMasterAdjustment: vi.fn(),
    applyCrop: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    exportPhotoImage: vi.fn(),
    exportPhotoPsd: vi.fn(),
    addMediaItemToTimeline: vi.fn(),
    appendMediaClipsToTimeline: vi.fn(),
    addTrack: vi.fn(),
    toggleTrackMute: vi.fn(),
    toggleTrackSolo: vi.fn(),
    toggleTrackVisible: vi.fn(),
    moveTimelineClip: vi.fn(),
    trimTimelineClip: vi.fn(),
    splitTimelineClip: vi.fn(),
    splitClipAtPlayhead: vi.fn(),
    removeTimelineClip: vi.fn(),
    removeSelectedTimelineClip: vi.fn(),
    updateSelectedClipTransform: vi.fn(),
    updateSelectedClipAdjustment: vi.fn(),
    setSelectedClipTransition: vi.fn(),
    upsertClipKeyframe: vi.fn(),
    removeClipKeyframe: vi.fn(),
    addClipEffect: vi.fn(),
    removeClipEffect: vi.fn(),
    upsertDuckingRule: vi.fn(),
    setAudioMixPreset: vi.fn(),
    upsertSubtitleCue: vi.fn(),
    removeSubtitleCue: vi.fn(),
    importSubtitlesSrt: vi.fn(),
    exportSubtitlesSrt: vi.fn(),
    exportTimelineVideo: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  timelineEditingStoreActions.resetTimelineEditingSession();
  scene3dActions.reset();
});

describe("Pro Studio 4 ワークスペース・統合履歴・作品設定・書き出し接続 利用者シナリオ (Issues #88・#89・#90・#94)", () => {
  it("シナリオ 1: TopBar が 4 ワークスペース切替 (Photo/Timeline/Audio/3D)・履歴トグル・作品設定解像度バッジを提供し既存互換を維持する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Studio_Shell_Test",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const studio = buildMockStudio(project, timeline);

    // 1. 後方互換呼び出し（studio のみ）でも 4 タブ・履歴・作品設定バッジが安全に描画される
    const compatHtml = renderToStaticMarkup(createElement(TopBar, { studio }));
    expect(compatHtml).toContain('data-testid="workspace-tab-photo"');
    expect(compatHtml).toContain('data-testid="workspace-tab-timeline"');
    expect(compatHtml).toContain('data-testid="workspace-tab-audio"');
    expect(compatHtml).toContain('data-testid="workspace-tab-scene3d"');
    expect(compatHtml).toContain("Photo / Composite");
    expect(compatHtml).toContain("Timeline / Edit");
    expect(compatHtml).toContain("Audio / Fairlight");
    expect(compatHtml).toContain("3D / Fusion");
    expect(compatHtml).toContain('data-testid="topbar-history-toggle"');
    expect(compatHtml).toContain("履歴");
    expect(compatHtml).toContain('data-testid="topbar-project-settings-btn"');
    expect(compatHtml).toContain("1920×1080 · 30fps");

    // 2. 各モードの選択状態とカスタム解像度・履歴件数表示
    expect(
      formatProjectResolutionBadge({ width: 3840, height: 2160, fps: 60, compact: false }),
    ).toBe("3840×2160 · 60fps");
    expect(
      formatProjectResolutionBadge({ width: 1080, height: 1920, fps: 30, compact: true }),
    ).toBe("1080×1920");

    const onSelectStudioMode = vi.fn();
    const onToggleHistoryPanel = vi.fn();
    const onOpenProjectSettings = vi.fn();
    const onHistoryUndo = vi.fn();
    const onHistoryRedo = vi.fn();

    const modes: ProStudioMode[] = ["photo", "timeline", "audio", "scene3d"];
    for (const mode of modes) {
      const html = renderToStaticMarkup(
        createElement(TopBar, {
          studio,
          activeStudioMode: mode,
          onSelectStudioMode,
          historyPanelOpen: mode === "audio",
          onToggleHistoryPanel,
          historyStepCount: 7,
          historyCanUndo: true,
          historyCanRedo: true,
          onHistoryUndo,
          onHistoryRedo,
          projectSettings: {
            width: 3840,
            height: 2160,
            fps: 60,
            colorSpace: "rec709",
            audioSampleRateHz: 48000,
          },
          onOpenProjectSettings,
        }),
      );
      expect(html).toContain("3840×2160 · 60fps");
      expect(html).toContain(`data-testid="workspace-tab-${mode}"`);
    }

    // 3. Audio 選択時の aria-selected / 履歴トグル aria-pressed / Undo・Redo 有効状態の描画確認
    const renderedAudioHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio,
        activeStudioMode: "audio",
        onSelectStudioMode,
        historyPanelOpen: true,
        onToggleHistoryPanel,
        historyStepCount: 4,
        historyCanUndo: true,
        historyCanRedo: true,
        onHistoryUndo,
        onHistoryRedo,
        onOpenProjectSettings,
      }),
    );
    expect(renderedAudioHtml).toContain(
      'data-testid="workspace-tab-audio" data-tauri-drag-region="false" aria-selected="true"',
    );
    expect(renderedAudioHtml).toContain('data-testid="topbar-history-toggle"');
    expect(renderedAudioHtml).toContain('aria-pressed="true"');
    expect(renderedAudioHtml).toContain('data-testid="topbar-undo-btn"');
    expect(renderedAudioHtml).toContain('data-testid="topbar-redo-btn"');
    expect(renderedAudioHtml).not.toContain(
      'data-testid="topbar-undo-btn" data-tauri-drag-region="false" disabled',
    );
    expect(renderedAudioHtml).not.toContain(
      'data-testid="topbar-redo-btn" data-tauri-drag-region="false" disabled',
    );
  });

  it("シナリオ 2: App から Photo / Timeline / Audio (Fairlight) / 3D (Fusion 3D) の全 4 ワークスペースがエラーなく描画・連携できる", async () => {
    const client = createBrowserStudioClient();

    // 1. Photo ワークスペース（既定）
    const photoHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "photo" }),
    );
    expect(photoHtml).toContain("RGB ヒストグラム");
    expect(photoHtml).toContain('data-testid="workspace-tab-photo"');
    expect(photoHtml).toContain('data-testid="topbar-project-settings-btn"');

    // 2. Timeline ワークスペース
    const timelineHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "timeline" }),
    );
    expect(timelineHtml).toContain('data-testid="workspace-tab-timeline"');
    expect(timelineHtml).toContain("総尺:");

    // 3. Audio (Fairlight DSP) ワークスペース
    const audioHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(audioHtml).toContain('data-testid="audio-studio-workspace"');
    expect(audioHtml).toContain('data-testid="fairlight-rack-panel"');
    expect(audioHtml).toContain('data-testid="audio-studio-target-select"');
    expect(audioHtml).toContain("FAIRLIGHT DSP");
    expect(audioHtml).toContain("マスターバス (Master Bus)");
    expect(audioHtml).toContain("48.0 kHz");

    // 4. 3D ワークスペース
    const scene3dHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "scene3d" }),
    );
    expect(scene3dHtml).toContain('data-testid="scene3d-studio-workspace"');
    expect(scene3dHtml).toContain('data-scene3d-studio-panel="true"');
    expect(scene3dHtml).toContain("3Dスタジオ");
    expect(scene3dHtml).not.toContain("Fusion 3D");
    expect(scene3dHtml).toContain("出力解像度: 1920×1080 · 30fps");

    // 5. Audio ターゲット解決（選択クリップ・音声トラック・マスターバス）
    const project = await client.createProject({
      name: "Audio_Target_Project",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/voice_narration.wav", "/media/bgm_loop.wav"],
    });
    const tl = await client.appendMediaClips({
      projectId: project.id,
      trackId: "a_ambient",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 8000 }],
      placementMode: "append",
    });
    const voiceClip = tl.tracks.find((t) => t.id === "a_ambient")?.clips[0];
    expect(voiceClip).toBeDefined();
    const targets = resolveAudioStudioTargets(tl, "a_ambient", voiceClip?.id ?? null);
    expect(targets[0].id).toBe(`clip:${voiceClip?.id}`);
    expect(targets[0].label).toContain("voice_narration");
    expect(targets.some((t) => t.id === "track:a_bgm")).toBe(true);
    expect(targets.some((t) => t.id === "track:a_ambient")).toBe(true);
    expect(targets[targets.length - 1].id).toBe("master");

    // 6. 3D 背景プレビュー URL 解決（選択画像レイヤー優先 → メディアプール）
    const withLayer = await client.addLayer({
      projectId: project.id,
      name: "背景写真",
      kind: "image",
      sourcePath: "local://backdrop.png",
    });
    const thumbs = new Map<string, string>([
      ["local://backdrop.png", "data:image/png;base64,iVBORw0KGgo="],
    ]);
    const studioWithThumb = buildMockStudio(withLayer, tl, {
      selectedLayerId: withLayer.layers[0].id,
      mediaThumbUrls: thumbs,
    });
    expect(resolveScene3DBackgroundPreviewUrl(studioWithThumb)).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
  });

  it("シナリオ 3: Photoshop 式統合履歴ドロワーで Photo/Timeline/Audio/3D の記録・ジャンプ・スナップショット・Timeline Undo/Redo が機能する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "History_Flow_Project",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const media = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/intro.mp4", "/media/cut2.mp4"],
    });
    const tlBefore = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: media.addedAssets[0].id, durationMs: 5000 }],
      placementMode: "append",
    });
    const tlAfter = await client.setAudioMixPreset({
      projectId: project.id,
      preset: "voice_only",
    });
    const tlAfterCue = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: "sub_1",
      cue: {
        id: "cue_1",
        startMs: 500,
        endMs: 2500,
        text: "履歴テスト字幕",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });
    expect(computeTimelineHistoryFingerprint(tlBefore)).not.toBe(
      computeTimelineHistoryFingerprint(tlAfterCue),
    );

    // 1. HistoryStore へ 4 ワークスペース全ステップ＋名前付きスナップショットを投入し、App ドロワーへ描画
    const store = createHistoryStore<StudioHistorySnapshot>();
    const podcastChain = applyFairlightPreset("podcast_warm");

    const step1 = store.pushEntry({
      label: "Photo 色調補正",
      workspace: "photo",
      summary: "露出 +0.3",
      snapshot: { studioMode: "photo", projectRevision: 2 },
    });
    store.pushEntry({
      label: "タイムライン編集",
      workspace: "timeline",
      summary: "クリップ配置・字幕追加",
      snapshot: { studioMode: "timeline", projectRevision: 2, timeline: tlBefore },
    });
    store.pushEntry({
      label: "Fairlight プリセット: ポッドキャスト・配信声",
      workspace: "audio",
      summary: "マスターバス · 出力 +0.0dB",
      snapshot: {
        studioMode: "audio",
        projectRevision: 2,
        audioChains: { master: podcastChain },
        activeAudioTargetId: "master",
      },
    });
    const initial3dSlice = captureScene3DHistorySlice(getScene3DState());
    scene3dActions.updateCamera({ yawDeg: 85, distance: 9.5 });
    const moved3dSlice = captureScene3DHistorySlice(getScene3DState());
    store.pushEntry({
      label: "3D カメラ回転",
      workspace: "scene3d",
      summary: "Yaw 85°",
      snapshot: {
        studioMode: "scene3d",
        projectRevision: 2,
        scene3d: moved3dSlice,
      },
    });
    store.createNamedSnapshot("公開前マスター案");

    const drawerHtml = renderToStaticMarkup(
      createElement(App, {
        client,
        initialStudioMode: "audio",
        initialHistoryOpen: true,
        historyStore: store,
      }),
    );
    expect(drawerHtml).toContain('data-testid="history-studio-drawer"');
    expect(drawerHtml).toContain('data-testid="history-panel"');
    expect(drawerHtml).toContain("Photo 色調補正");
    expect(drawerHtml).toContain("タイムライン編集");
    expect(drawerHtml).toContain("Fairlight プリセット: ポッドキャスト・配信声");
    expect(drawerHtml).toContain("3D カメラ回転");
    expect(drawerHtml).toContain("公開前マスター案");
    expect(drawerHtml).toContain("4/4");

    // 2. 任意ステップジャンプと Undo/Redo
    const jumped = store.jumpToEntry(step1.id);
    expect(jumped?.id).toBe(step1.id);
    expect(store.getUndoStackSummary().currentIndex).toBe(0);
    expect(store.canRedo()).toBe(true);

    // 3. 3D シーンスナップショット復元
    restoreScene3DHistorySlice(initial3dSlice);
    expect(getScene3DState().camera.yawDeg).toBeCloseTo(initial3dSlice.camera.yawDeg, 2);
    restoreScene3DHistorySlice(moved3dSlice);
    expect(getScene3DState().camera.yawDeg).toBeCloseTo(85, 2);

    // 4. Timeline Undo/Redo 復元（ミックスプリセット・字幕・トラック状態を過去スナップショットへ戻す）
    const setAudioMixPreset = vi.fn().mockResolvedValue(undefined);
    const removeSubtitleCue = vi.fn().mockResolvedValue(undefined);
    const toggleTrackMute = vi.fn();
    const mockStudio = buildMockStudio(project, tlAfterCue, {
      setAudioMixPreset,
      removeSubtitleCue,
      toggleTrackMute,
    });
    const mutedCurrent: TimelineSnapshotDto_Serialize = {
      ...tlAfterCue,
      tracks: tlAfterCue.tracks.map((track) =>
        track.id === "a_bgm" ? { ...track, muted: true } : track,
      ),
    };
    expect(tlAfter.activeMixPreset).toBe("voice_only");
    await applyTimelineHistorySnapshot(mockStudio, mutedCurrent, tlBefore);
    expect(setAudioMixPreset).toHaveBeenCalledWith("full_mix");
    expect(removeSubtitleCue).toHaveBeenCalledWith("cue_1");
    expect(toggleTrackMute).toHaveBeenCalledWith("a_bgm");
  });

  it("シナリオ 4: 制作途中の作品設定モーダル (4K/9:16/FPS) と ExportModal (リアルタイム容量見積もり・I/O 範囲) が連携する", async () => {
    const client = createBrowserStudioClient();

    // 1. App 経由で ProjectSettingsModal が開けること
    const settingsOpenHtml = renderToStaticMarkup(
      createElement(App, {
        client,
        initialProjectSettingsOpen: true,
      }),
    );
    expect(settingsOpenHtml).toContain('data-testid="project-settings-modal"');
    expect(settingsOpenHtml).toContain("4K UHD");
    expect(settingsOpenHtml).toContain("Shorts・Reels 縦");
    expect(settingsOpenHtml).toContain("Rec.709");

    // 2. 作品設定を 4K 60fps へ変更 → buildExportStudioController 経由で ExportModal へ反映
    const project = await client.createProject({
      name: "Campaign_4K_Master",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const baseTl = await client.getTimeline(project.id);
    const timeline: TimelineSnapshotDto_Serialize = {
      ...baseTl,
      totalDurationMs: 60_000,
      fps: 30,
    };
    const baseStudio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      exportModalOpen: true,
    });

    const settings4k: ProjectSettingsDraft = {
      width: 3840,
      height: 2160,
      fps: 60,
      colorSpace: "rec709",
      audioSampleRateHz: 48000,
      resizePolicy: "contain",
    };
    const exportStudio4k = buildExportStudioController(baseStudio, settings4k, true);
    expect(exportStudio4k.project?.canvas.width).toBe(3840);
    expect(exportStudio4k.project?.canvas.height).toBe(2160);
    expect(exportStudio4k.timeline?.fps).toBe(60);
    expect(exportStudio4k.monitorAspectId).toBe("uhd_4k");

    // 3. I/O 範囲設定を ExportModal へ渡してリアルタイム容量見積もりと I/O 範囲選択・作品設定導線が描画されること
    timelineEditingStoreActions.setInOutRange({ inMs: 10_000, outMs: 25_000 });
    const ioSession = timelineEditingStoreActions.setOutPoint(25_000);
    expect(ioSession).toEqual({ inMs: 10_000, outMs: 25_000 });

    const onOpenProjectSettings = vi.fn();
    const exportModalElement = createElement(ExportModal, {
      studio: exportStudio4k,
      initialTarget: "video",
      initialRangeMode: "io_range",
      ioRangeMs: { inPointMs: ioSession.inMs, outPointMs: ioSession.outMs },
      onOpenProjectSettings,
    });
    const exportHtml = renderToStaticMarkup(exportModalElement);
    expect(exportHtml).toContain("書き出し設定");
    expect(exportHtml).toContain("推定ファイル容量");
    expect(exportHtml).toContain("15.0秒");
    expect(exportHtml).toContain('data-export-range="io_range"');
    expect(exportHtml).toContain("プロジェクト設定");

    // 4. 9:16 縦型設定へ切り替えた場合も ExportStudio が vertical_9_16 へ追従すること
    const settingsVertical: ProjectSettingsDraft = {
      width: 1080,
      height: 1920,
      fps: 30,
      colorSpace: "display_p3",
      audioSampleRateHz: 48000,
      resizePolicy: "cover",
    };
    const exportStudioVertical = buildExportStudioController(baseStudio, settingsVertical, true);
    expect(exportStudioVertical.monitorAspectId).toBe("vertical_9_16");
    expect(exportStudioVertical.project?.canvas.width).toBe(1080);
    expect(exportStudioVertical.project?.canvas.height).toBe(1920);

    // 5. 3D モード時の TopBar に 3D タブ選択状態・履歴トグル・作品設定ボタンが揃うこと
    const scene3dTopBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: baseStudio,
        activeStudioMode: "scene3d",
        projectSettings: settingsVertical,
        onOpenProjectSettings,
      }),
    );
    expect(scene3dTopBarHtml).toContain(
      'data-testid="workspace-tab-scene3d" data-tauri-drag-region="false" aria-selected="true"',
    );
    expect(scene3dTopBarHtml).toContain('data-testid="topbar-history-toggle"');
    expect(scene3dTopBarHtml).toContain('data-testid="topbar-project-settings-btn"');
    expect(scene3dTopBarHtml).toContain("1080×1920 · 30fps");
  });
});
