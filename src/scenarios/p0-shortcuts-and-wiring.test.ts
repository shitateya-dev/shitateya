import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  App,
  createTauriProEditsIpcBridge,
  materializeCaptured3DCompositeFrame,
  type ProEditsCommandsBackend,
} from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import type { MediaPoolItem } from "../app/studioTypes";
import {
  handleStudioShortcutKeyDown,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import {
  handleStudioStateCaptureKeyDown,
  type StudioCaptureShortcutEventLike,
  type StudioStateController,
  type StudioWorkspaceMode,
} from "../app/useStudioState";
import type { WindowChromeController } from "../app/WindowChrome";
import {
  getRecoveryState,
  recoveryStoreActions,
  resetRecoveryStore,
  STUDIO_SHORTCUT_GROUPS,
} from "../features/recovery/recoveryStore";
import {
  getProEditsState,
  proEditsStoreActions,
  resetProEditsState,
} from "../features/timeline/proEditsStore";
import { TopBar } from "../features/topbar/TopBar";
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
    activeStudioMode: overrides.activeStudioMode ?? overrides.workspace ?? "photo",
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
    playheadMs: 1500,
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
    addImageFromDataUrl: vi.fn(),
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

function createKeyEvent(
  overrides: Partial<ShortcutKeyboardEventLike> = {},
): ShortcutKeyboardEventLike & StudioCaptureShortcutEventLike {
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  resetRecoveryStore(null);
  resetProEditsState();
});

describe("P0 キーボード安全ガード・実 IPC 接続・3D 合成取込・TopBar 1280px 最適化 (Issues #124・#125・#29・#89)", () => {
  it("シナリオ 1 (#124): Audio / 3D ワークスペース表示中は裏の Timeline クリップ削除・分割・裏再生や Photo ツール切替が一切誤爆せず、Alt+1〜4 で全 4 画面を切替できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "WorkspaceGuardTest",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const media = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/scene_cut.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: media.addedAssets[0].id, durationMs: 5000 }],
      placementMode: "append",
    });
    const clipId = timeline.tracks.find((t) => t.id === "v1")?.clips[0]?.id ?? "clip_1";

    const removeSelectedTimelineClip = vi.fn();
    const splitClipAtPlayhead = vi.fn();
    const togglePlayback = vi.fn();
    const setActiveTool = vi.fn();
    const setTimelineTool = vi.fn();
    const zoomIn = vi.fn();
    const zoomOut = vi.fn();
    const setTimelineZoom = vi.fn();
    const setCompareBefore = vi.fn();
    const setDocksHidden = vi.fn();
    const stepFrames = vi.fn();
    const setPlayheadMs = vi.fn();

    // Timeline に選択クリップを残したまま Audio または 3D へ切り替えた状態を再現
    for (const activeStudioMode of ["audio", "scene3d"] as const) {
      const studio = buildMockStudio(project, timeline, {
        workspace: "timeline", // 裏側の workspace は timeline のまま
        activeStudioMode,
        selectedTrackId: "v1",
        selectedClipId: clipId,
        playheadMs: 2500,
        removeSelectedTimelineClip,
        splitClipAtPlayhead,
        togglePlayback,
        setActiveTool,
        setTimelineTool,
        zoomIn,
        zoomOut,
        setTimelineZoom,
        setCompareBefore,
        setDocksHidden,
        stepFrames,
        setPlayheadMs,
      });

      const captureCtx = {
        activeStudioMode,
        presetsPanelOpen: false,
        exportModalOpen: false,
        modalOpen: false,
        selectedClipId: clipId,
        playheadMs: 2500,
        timeline,
        togglePresetsPanel: vi.fn(),
        setPresetsPanelOpen: vi.fn(),
        saveProjectAs: vi.fn(),
        openProject: vi.fn(),
        removeSelectedTimelineClip,
        splitClipAtPlayhead,
      };

      // 1. Delete / Backspace / B / Cmd+B が裏のクリップを削除・分割しない
      for (const ev of [
        createKeyEvent({ key: "Delete", code: "Delete" }),
        createKeyEvent({ key: "Backspace", code: "Backspace" }),
        createKeyEvent({ key: "b", code: "KeyB" }),
        createKeyEvent({ key: "b", code: "KeyB", metaKey: true }),
      ]) {
        expect(handleStudioStateCaptureKeyDown(ev, captureCtx)).toBe(false);
        expect(ev.preventDefault).not.toHaveBeenCalled();
      }

      // 2. Space / V / B / S / C / + / - / \ / Tab / Arrow / Home / End が裏の再生やツール切替を発火しない
      for (const ev of [
        createKeyEvent({ key: " ", code: "Space" }),
        createKeyEvent({ key: "v", code: "KeyV" }),
        createKeyEvent({ key: "b", code: "KeyB" }),
        createKeyEvent({ key: "s", code: "KeyS" }),
        createKeyEvent({ key: "c", code: "KeyC" }),
        createKeyEvent({ key: "+", code: "Equal" }),
        createKeyEvent({ key: "-", code: "Minus" }),
        createKeyEvent({ key: "\\", code: "Backslash" }),
        createKeyEvent({ key: "Tab", code: "Tab" }),
        createKeyEvent({ key: "ArrowRight", code: "ArrowRight" }),
        createKeyEvent({ key: "Home", code: "Home" }),
        createKeyEvent({ key: "End", code: "End" }),
        createKeyEvent({ key: "0", code: "Digit0", ctrlKey: true }),
        createKeyEvent({ key: "1", code: "Digit1", ctrlKey: true }),
      ]) {
        expect(handleStudioShortcutKeyDown(ev, studio, { activeStudioMode })).toBe(false);
      }
    }

    expect(removeSelectedTimelineClip).not.toHaveBeenCalled();
    expect(splitClipAtPlayhead).not.toHaveBeenCalled();
    expect(togglePlayback).not.toHaveBeenCalled();
    expect(setActiveTool).not.toHaveBeenCalled();
    expect(setTimelineTool).not.toHaveBeenCalled();
    expect(zoomIn).not.toHaveBeenCalled();
    expect(zoomOut).not.toHaveBeenCalled();
    expect(setTimelineZoom).not.toHaveBeenCalled();
    expect(setCompareBefore).not.toHaveBeenCalled();
    expect(setDocksHidden).not.toHaveBeenCalled();
    expect(stepFrames).not.toHaveBeenCalled();
    expect(setPlayheadMs).not.toHaveBeenCalled();

    // 3. Alt+1〜4 で全 4 ワークスペースへ競合なく切替可能（macOS Option 記号文字 + Digit* 含む）
    const selectedModes: StudioWorkspaceMode[] = [];
    const baseStudio = buildMockStudio(project, timeline);
    const onSelectStudioMode = (mode: StudioWorkspaceMode) => selectedModes.push(mode);

    expect(
      handleStudioShortcutKeyDown(
        createKeyEvent({ key: "¡", code: "Digit1", altKey: true }),
        baseStudio,
        { activeStudioMode: "scene3d", onSelectStudioMode },
      ),
    ).toBe(true);
    expect(
      handleStudioShortcutKeyDown(
        createKeyEvent({ key: "2", code: "Digit2", altKey: true }),
        baseStudio,
        { activeStudioMode: "photo", onSelectStudioMode },
      ),
    ).toBe(true);
    expect(
      handleStudioShortcutKeyDown(
        createKeyEvent({ key: "3", code: "Digit3", altKey: true }),
        baseStudio,
        { activeStudioMode: "timeline", onSelectStudioMode },
      ),
    ).toBe(true);
    expect(
      handleStudioShortcutKeyDown(
        createKeyEvent({ key: "4", code: "Digit4", altKey: true }),
        baseStudio,
        { activeStudioMode: "audio", onSelectStudioMode },
      ),
    ).toBe(true);

    expect(selectedModes).toEqual(["photo", "timeline", "audio", "scene3d"]);
  });

  it("シナリオ 2 (#124): Timeline で Shift+Delete / Shift+Backspace は capture 層で横取りされずリップル削除へ到達し、単体 Delete は通常削除を実行する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "RippleDeleteShortcutTest",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const media = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/a.mp4", "/media/b.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [
        { assetId: media.addedAssets[0].id, durationMs: 3000 },
        { assetId: media.addedAssets[1].id, durationMs: 3000 },
      ],
      placementMode: "append",
    });
    const firstClipId = timeline.tracks.find((t) => t.id === "v1")?.clips[0]?.id ?? "clip_a";
    const removeSelectedTimelineClip = vi.fn();

    const ctx = {
      activeStudioMode: "timeline" as const,
      presetsPanelOpen: false,
      exportModalOpen: false,
      modalOpen: false,
      selectedClipId: firstClipId,
      playheadMs: 1000,
      timeline,
      togglePresetsPanel: vi.fn(),
      setPresetsPanelOpen: vi.fn(),
      saveProjectAs: vi.fn(),
      openProject: vi.fn(),
      removeSelectedTimelineClip,
      splitClipAtPlayhead: vi.fn(),
    };

    // Shift+Delete / Shift+Backspace は capture 層を素通りし MultiTrackTimeline へ届く
    const shiftDel = createKeyEvent({ key: "Delete", code: "Delete", shiftKey: true });
    expect(handleStudioStateCaptureKeyDown(shiftDel, ctx)).toBe(false);
    expect(shiftDel.preventDefault).not.toHaveBeenCalled();
    expect(shiftDel.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(removeSelectedTimelineClip).not.toHaveBeenCalled();

    const shiftBs = createKeyEvent({ key: "Backspace", code: "Backspace", shiftKey: true });
    expect(handleStudioStateCaptureKeyDown(shiftBs, ctx)).toBe(false);
    expect(shiftBs.preventDefault).not.toHaveBeenCalled();
    expect(removeSelectedTimelineClip).not.toHaveBeenCalled();

    // 単体 Delete は通常削除を実行する
    const plainDel = createKeyEvent({ key: "Delete", code: "Delete", shiftKey: false });
    expect(handleStudioStateCaptureKeyDown(plainDel, ctx)).toBe(true);
    expect(plainDel.preventDefault).toHaveBeenCalledTimes(1);
    expect(plainDel.stopImmediatePropagation).toHaveBeenCalledTimes(1);
    expect(removeSelectedTimelineClip).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 3 (#124): モーダル表示中は P キー等のグローバルショートカットが貫通せず、Ctrl+1 競合解消と ? ショートカット一覧が整合している", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "ModalAndConflictGuard",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const togglePresetsPanel = vi.fn();
    const setExportModalOpen = vi.fn();
    const zoomActual = vi.fn();
    const switchWorkspace = vi.fn();
    const onSelectStudioMode = vi.fn();

    const baseCaptureCtx = {
      activeStudioMode: "timeline" as const,
      presetsPanelOpen: false,
      exportModalOpen: false,
      modalOpen: false,
      selectedClipId: "clip_1",
      playheadMs: 1000,
      timeline,
      togglePresetsPanel,
      setPresetsPanelOpen: vi.fn(),
      saveProjectAs: vi.fn(),
      openProject: vi.fn(),
      removeSelectedTimelineClip: vi.fn(),
      splitClipAtPlayhead: vi.fn(),
    };

    // 1. pendingGuard 表示中は Shift+P キーが貫通しない
    recoveryStoreActions.requestUnsavedGuard({
      kind: "open_project",
      title: "未保存の変更があります",
      description: "保存しますか？",
      confirmDiscardLabel: "破棄して開く",
      onSaveAndContinue: () => {},
      onDiscardAndContinue: () => {},
    });
    expect(
      handleStudioStateCaptureKeyDown(
        createKeyEvent({ key: "P", code: "KeyP", shiftKey: true }),
        baseCaptureCtx,
      ),
    ).toBe(false);
    expect(togglePresetsPanel).not.toHaveBeenCalled();
    recoveryStoreActions.cancelUnsavedGuard();

    // 2. shortcutsModalOpen 表示中は Shift+P キーが貫通しない
    recoveryStoreActions.setShortcutsModalOpen(true);
    expect(
      handleStudioStateCaptureKeyDown(
        createKeyEvent({ key: "P", code: "KeyP", shiftKey: true }),
        baseCaptureCtx,
      ),
    ).toBe(false);
    expect(togglePresetsPanel).not.toHaveBeenCalled();
    recoveryStoreActions.setShortcutsModalOpen(false);

    // 3. projectSettingsOpen (modalOpen: true) 表示中は Shift+P キーも Alt+2 も貫通せず、Escape で閉じる
    const onCloseModal = vi.fn(() => true);
    const studio = buildMockStudio(project, timeline, {
      workspace: "photo",
      zoomActual,
      switchWorkspace,
      setExportModalOpen,
    });
    expect(
      handleStudioStateCaptureKeyDown(createKeyEvent({ key: "P", code: "KeyP", shiftKey: true }), {
        ...baseCaptureCtx,
        modalOpen: true,
      }),
    ).toBe(false);
    expect(
      handleStudioShortcutKeyDown(
        createKeyEvent({ key: "2", code: "Digit2", altKey: true }),
        studio,
        { modalOpen: true, onSelectStudioMode },
      ),
    ).toBe(false);
    expect(onSelectStudioMode).not.toHaveBeenCalled();
    expect(
      handleStudioShortcutKeyDown(createKeyEvent({ key: "Escape", code: "Escape" }), studio, {
        modalOpen: true,
        onCloseModal,
      }),
    ).toBe(true);
    expect(onCloseModal).toHaveBeenCalledTimes(1);

    // 4. exportModalOpen 表示中は Shift+P キーもグローバル保存も貫通せず、Escape で閉じる
    const exportOpenStudio = buildMockStudio(project, timeline, {
      exportModalOpen: true,
      setExportModalOpen,
    });
    expect(
      handleStudioStateCaptureKeyDown(createKeyEvent({ key: "P", code: "KeyP", shiftKey: true }), {
        ...baseCaptureCtx,
        exportModalOpen: true,
      }),
    ).toBe(false);
    expect(
      handleStudioShortcutKeyDown(
        createKeyEvent({ key: "Escape", code: "Escape" }),
        exportOpenStudio,
      ),
    ).toBe(true);
    expect(setExportModalOpen).toHaveBeenCalledWith(false);
    expect(togglePresetsPanel).not.toHaveBeenCalled();

    // 5. Linux/Windows の Ctrl+1 が Photo ワークスペースで 100% ズームに到達し、ワークスペース切替と競合しない
    const ctrl1 = createKeyEvent({ key: "1", code: "Digit1", ctrlKey: true, metaKey: false });
    expect(handleStudioShortcutKeyDown(ctrl1, studio, { activeStudioMode: "photo" })).toBe(true);
    expect(zoomActual).toHaveBeenCalledTimes(1);
    expect(switchWorkspace).not.toHaveBeenCalled();

    // 6. ? ショートカット一覧が Audio / 3D 切替・Shift+Delete・I/O 範囲指定・競合なしキーを正確に掲載
    const generalEntries = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "general")?.entries ?? [];
    const timelineEntries = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "timeline")?.entries ?? [];
    const photoEntries = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "photo")?.entries ?? [];

    expect(generalEntries.some((e) => e.keys.join("+") === "Alt+1")).toBe(true);
    expect(generalEntries.some((e) => e.keys.join("+") === "Alt+2")).toBe(true);
    expect(
      generalEntries.some((e) => e.keys.join("+") === "Alt+3" && e.description.includes("Audio")),
    ).toBe(true);
    expect(
      generalEntries.some((e) => e.keys.join("+") === "Alt+4" && e.description.includes("3D")),
    ).toBe(true);
    // Ctrl+1 は一般ワークスペース切替から除去され Photo の Cmd/Ctrl+1 (100% 表示) と競合しない
    expect(generalEntries.some((e) => e.keys.join("+") === "Ctrl+1")).toBe(false);
    expect(
      photoEntries.some((e) => e.keys.join("+") === "Cmd/Ctrl+1" && e.description.includes("100%")),
    ).toBe(true);
    expect(
      timelineEntries.some(
        (e) => e.keys.join("+") === "Shift+Delete" && e.description.includes("リップル削除"),
      ),
    ).toBe(true);
    expect(
      timelineEntries.some((e) => e.keys.join("+") === "I+O" && e.description.includes("イン点")),
    ).toBe(true);
  });

  it("シナリオ 4 (#29): proEditsStoreActions.setIpcBridge が実 Tauri IPC コマンド（調整クリップ・J/Lカット・スピードランプ・11種トランジション・マーカー・ビート検出）へ接続される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "ProEditsIpcWiring",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const backend: ProEditsCommandsBackend = {
      upsertAdjustmentClip: vi.fn().mockResolvedValue(timeline),
      removeAdjustmentClip: vi.fn().mockResolvedValue(timeline),
      setAudioSplitEdit: vi.fn().mockResolvedValue(timeline),
      removeAudioSplitEdit: vi.fn().mockResolvedValue(timeline),
      setClipSpeedRamp: vi.fn().mockResolvedValue(timeline),
      removeClipSpeedRamp: vi.fn().mockResolvedValue(timeline),
      setStyledTransition: vi.fn().mockResolvedValue(timeline),
      removeStyledTransition: vi.fn().mockResolvedValue(timeline),
      addTimelineMarker: vi.fn().mockResolvedValue(timeline),
      removeTimelineMarker: vi.fn().mockResolvedValue(timeline),
      detectAudioBeatsToMarkers: vi.fn().mockResolvedValue({
        sourcePath: "/audio/theme_128bpm.wav",
        estimatedBpm: 128,
        beatTimesMs: [0, 469, 938, 1406],
        analyzedDurationMs: 2000,
        timeline,
      }),
    };

    const bridge = createTauriProEditsIpcBridge(() => project.id, backend);
    proEditsStoreActions.setIpcBridge(bridge);

    // 1. 調整クリップ追加・削除
    const adj = proEditsStoreActions.addAdjustmentClip(1000, 2500, "シネマティック調整");
    expect(backend.upsertAdjustmentClip).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: project.id,
        adjustment: expect.objectContaining({
          id: adj.id,
          name: "シネマティック調整",
          startMs: 1000,
          durationMs: 2500,
        }),
      }),
    );
    proEditsStoreActions.removeAdjustmentClip(adj.id);
    expect(backend.removeAdjustmentClip).toHaveBeenCalledWith({
      projectId: project.id,
      adjustmentId: adj.id,
    });

    // 2. J/L カット設定・解除
    proEditsStoreActions.setAudioSplitEdit({
      clipId: "clip_v1",
      audioLeadInMs: 400,
      audioTrailOutMs: 650,
      detached: false,
      detachedStartMs: null,
      detachedDurationMs: null,
      audioGainDb: -1.5,
      muted: false,
    });
    expect(backend.setAudioSplitEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: project.id,
        edit: expect.objectContaining({
          clipId: "clip_v1",
          audioLeadInMs: 400,
          audioTrailOutMs: 650,
          audioGainDb: -1.5,
        }),
      }),
    );
    proEditsStoreActions.removeAudioSplitEdit("clip_v1");
    expect(backend.removeAudioSplitEdit).toHaveBeenCalledWith({
      projectId: project.id,
      clipId: "clip_v1",
    });

    // 3. スピードランプ設定・解除
    proEditsStoreActions.applySpeedRampPreset("clip_v1", 4000, "fast_to_slow");
    expect(backend.setClipSpeedRamp).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: project.id,
        ramp: expect.objectContaining({
          clipId: "clip_v1",
          segments: expect.arrayContaining([
            expect.objectContaining({ speed: 2.5 }),
            expect.objectContaining({ speed: 0.4 }),
          ]),
        }),
      }),
    );
    proEditsStoreActions.removeSpeedRamp("clip_v1");
    expect(backend.removeClipSpeedRamp).toHaveBeenCalledWith({
      projectId: project.id,
      clipId: "clip_v1",
    });

    // 4. 11 種トランジション設定・解除
    proEditsStoreActions.setStyledTransition("clip_v1", {
      clipId: "clip_v1",
      style: "glitch_rgb",
      durationMs: 320,
      intensity: 0.8,
      colorHex: null,
      angleDeg: null,
    });
    expect(backend.setStyledTransition).toHaveBeenCalledWith({
      projectId: project.id,
      transition: {
        clipId: "clip_v1",
        style: "glitch_rgb",
        durationMs: 320,
        intensity: 0.8,
        colorHex: null,
        angleDeg: null,
      },
    });
    proEditsStoreActions.setStyledTransition("clip_v1", null);
    expect(backend.removeStyledTransition).toHaveBeenCalledWith({
      projectId: project.id,
      clipId: "clip_v1",
    });

    // 5. 手動マーカー追加・削除
    const marker = proEditsStoreActions.addManualMarker(3200, "サビ頭");
    expect(backend.addTimelineMarker).toHaveBeenCalledWith({
      projectId: project.id,
      marker: expect.objectContaining({
        id: marker.id,
        timeMs: 3200,
        label: "サビ頭",
        kind: "manual",
      }),
    });
    proEditsStoreActions.removeMarker(marker.id);
    expect(backend.removeTimelineMarker).toHaveBeenCalledWith({
      projectId: project.id,
      markerId: marker.id,
    });

    // 6. BGM ビート自動検出
    const summary = await proEditsStoreActions.detectBeatsToMarkers({
      sourcePath: "/audio/theme_128bpm.wav",
      sourceName: "theme_128bpm.wav",
      durationMs: 4000,
      sensitivity: 1.8,
    });
    expect(backend.detectAudioBeatsToMarkers).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: project.id,
        sourcePath: "/audio/theme_128bpm.wav",
        maxDurationMs: 4000,
        sensitivity: 1.8,
      }),
    );
    expect(summary.mode).toBe("tauri_ipc");
    expect(summary.estimatedBpm).toBe(128);
    expect(summary.beatCount).toBe(4);
    expect(getProEditsState().markers.filter((m) => m.kind === "beat")).toHaveLength(4);
  });

  it("シナリオ 5 (#89・#125): 3D 合成フレーム取得が dataUrl を Photo レイヤー＆保持アセットとして取り込み、3D ワークスペースの重複上部ヘッダーが 1 段へ整理されている", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Scene3DCaptureTest",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const addImageFromDataUrl = vi.fn(async () => {});
    const studio = buildMockStudio(project, timeline, { addImageFromDataUrl });

    const samplePng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    // 1. 有効な dataUrl が破棄されず Photo レイヤー追加へ実接続される
    const captured = await materializeCaptured3DCompositeFrame({
      dataUrl: samplePng,
      width: 1920,
      height: 1080,
      sequenceNumber: 1,
      studio,
    });
    expect(captured).not.toBeNull();
    expect(captured?.name).toBe("3D合成_1920x1080_1");
    expect(captured?.dataUrl).toBe(samplePng);
    expect(addImageFromDataUrl).toHaveBeenCalledWith("3D合成_1920x1080_1", samplePng);

    // 2. 空/不正な dataUrl は安全に拒否される
    const invalid = await materializeCaptured3DCompositeFrame({
      dataUrl: "not-an-image",
      width: 1920,
      height: 1080,
      sequenceNumber: 2,
      studio,
    });
    expect(invalid).toBeNull();
    expect(addImageFromDataUrl).toHaveBeenCalledTimes(1);

    // 3. 3D ワークスペースの重複上部ヘッダーが撤去され 1 段のクリーンな構成になっている
    const scene3dHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "scene3d" }),
    );
    const workspaceStart = scene3dHtml.indexOf('data-testid="scene3d-studio-workspace"');
    const footerStart = scene3dHtml.indexOf("<footer");
    expect(workspaceStart).toBeGreaterThan(-1);
    expect(footerStart).toBeGreaterThan(workspaceStart);

    const workspaceMarkup = scene3dHtml.slice(workspaceStart, footerStart);
    const headerMatches = workspaceMarkup.match(/<header\b/g) ?? [];
    expect(headerMatches).toHaveLength(1);
    // 重複していた 30px 上部ヘッダー内の「作品設定」ボタンが 3D ワークスペース直下に存在しないこと
    expect(workspaceMarkup).not.toContain("<span>作品設定</span>");
    // 出力解像度は下部ステータスバーへ統合されていること
    const footerMarkup = scene3dHtml.slice(footerStart);
    expect(footerMarkup).toContain("出力解像度: 1920×1080 · 30fps");
  });

  it("シナリオ 6 (#125): 1280px ノート PC 幅 (macOS pl-[76px] 含む) の TopBar がレスポンシブ圧縮で見切れず、右端ボタンすべてへ到達できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "VeryLongLaptopProjectTitle_2026_Final",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const macChrome: WindowChromeController = {
      config: {
        platform: "macos",
        useMacOverlayPadding: true,
        showCustomWindowControls: false,
        showCustomResizeHandles: false,
        showOuterFrameBorder: false,
      },
      isMaximized: false,
      minimizeWindow: vi.fn(),
      toggleMaximizeWindow: vi.fn(),
      closeWindow: vi.fn(),
      startResize: vi.fn(),
    };

    const laptopStudio = buildMockStudio(project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      isDirty: true,
    });

    const laptopHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: laptopStudio,
        windowChrome: macChrome,
        activeStudioMode: "photo",
        historyStepCount: 5,
      }),
    );

    // macOS 信号機パディング + min-w-0 + レスポンシブ xl:inline / 2xl:inline + コンパクトパディング
    expect(laptopHtml).toContain("pl-[76px]");
    expect(laptopHtml).toContain("min-w-0");
    expect(laptopHtml).toContain("hidden xl:inline");
    expect(laptopHtml).toContain("hidden 2xl:inline");
    expect(laptopHtml).toContain("px-1.5");

    // ノート PC 幅でワークスペースタブが短縮ラベルになり、ツールチップも Alt+1〜4 へ更新されている
    expect(laptopHtml).toContain('title="Photo / Composite ワークスペース (Alt+1)"');
    expect(laptopHtml).toContain('title="Timeline / Edit ワークスペース (Alt+2)"');
    expect(laptopHtml).toContain('title="Audio / Fairlight 音響スタジオ (Alt+3)"');
    expect(laptopHtml).toContain('title="3D / Fusion 空間スタジオ (Alt+4)"');
    expect(laptopHtml).not.toContain(">Photo / Composite<");
    expect(laptopHtml).not.toContain(">Timeline / Edit<");
    expect(laptopHtml).toContain(">Photo<");
    expect(laptopHtml).toContain(">Timeline<");
    expect(laptopHtml).toContain(">Audio<");
    expect(laptopHtml).toContain(">3D<");

    // 右端の書き出し・履歴・作品設定・AI Sync (短縮 rev.N)・? ボタンがすべて到達可能
    expect(laptopHtml).toContain('aria-label="書き出し"');
    expect(laptopHtml).toContain('data-testid="topbar-history-toggle"');
    expect(laptopHtml).toContain('data-testid="topbar-project-settings-btn"');
    expect(laptopHtml).toContain("1920×1080");
    expect(laptopHtml).toContain(">rev.1<");
    expect(laptopHtml).toContain('data-testid="topbar-shortcuts-btn"');
    expect(getRecoveryState().shortcutsModalOpen).toBe(false);
  });
});
