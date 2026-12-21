import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { focusAndSelectNumericInput, PrecisionSlider } from "../app/PrecisionSlider";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  PROJECT_ASPECT_PRESETS,
  ZERO_CLIP_ADJUSTMENT,
  ZERO_COLOR_ADJUSTMENT,
} from "../app/studioTypes";
import {
  handleStudioShortcutKeyDown,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import type { StudioStateController } from "../app/useStudioState";
import {
  AUTOSAVE_STORAGE_KEY,
  getRecoveryState,
  handleStudioBeforeUnload,
  recoveryStoreActions,
  resetRecoveryStore,
  restoreDraftIntoStudio,
  runWithUnsavedGuard,
  STUDIO_SHORTCUT_GROUPS,
  type StorageLike,
  summarizeRecoveryDraft,
} from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import { TopBar } from "../features/topbar/TopBar";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

class InMemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }
}

function createKeyEvent(
  overrides: Partial<ShortcutKeyboardEventLike> & { key: string; code?: string },
) {
  return {
    key: overrides.key,
    code: overrides.code ?? (overrides.key === " " ? "Space" : `Key${overrides.key.toUpperCase()}`),
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    altKey: overrides.altKey ?? false,
    repeat: overrides.repeat ?? false,
    defaultPrevented: overrides.defaultPrevented ?? false,
    target: overrides.target ?? null,
    preventDefault: vi.fn<() => void>(),
    stopImmediatePropagation: vi.fn<() => void>(),
  };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = vi.fn();
  const asyncNoop = vi.fn(async () => {});
  const firstVideoTrack = timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0);

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.6",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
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
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    setTrackAudioMix: asyncNoop,
    setClipAudioMix: asyncNoop,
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
    setPlayheadMs: vi.fn(),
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
    createNewProject: vi.fn(async () => {}),
    openProject: vi.fn(async () => {}),
    openExistingProject: vi.fn(async () => {}),
    saveProject: vi.fn(async () => {}),
    saveProjectAs: vi.fn(async () => {}),
    saveCurrentProject: vi.fn(async () => {}),
    switchWorkspace: vi.fn(async () => {}),
    addMediaAssetsViaDialog: vi.fn(async () => {}),
    addMediaAssetsFromPaths: vi.fn(async () => {}),
    addMediaAssetsFromFiles: vi.fn(async () => {}),
    removeMediaAsset: vi.fn(async () => {}),
    addImageFromFile: vi.fn(async () => {}),
    addImageViaDialog: vi.fn(async () => {}),
    addLayerOfKind: vi.fn(async () => {}),
    importPsdViaDialog: vi.fn(async () => {}),
    importPsdFromFile: vi.fn(async () => {}),
    updateLayer: vi.fn(async () => {}),
    moveLayerOrder: vi.fn(async () => {}),
    applyMasterAdjustment: vi.fn(async () => {}),
    applyCrop: vi.fn(async () => {}),
    undo: vi.fn(async () => {}),
    redo: vi.fn(async () => {}),
    exportPhotoImage: vi.fn(async () => null),
    exportPhotoPsd: vi.fn(async () => null),
    addMediaItemToTimeline: vi.fn(async () => {}),
    appendMediaClipsToTimeline: vi.fn(async () => {}),
    addTrack: vi.fn(async () => {}),
    toggleTrackMute: vi.fn(),
    toggleTrackSolo: vi.fn(),
    toggleTrackVisible: vi.fn(async () => {}),
    moveTimelineClip: vi.fn(async () => {}),
    trimTimelineClip: vi.fn(async () => {}),
    splitTimelineClip: vi.fn(async () => {}),
    splitClipAtPlayhead: vi.fn(async () => {}),
    removeTimelineClip: vi.fn(async () => {}),
    removeSelectedTimelineClip: vi.fn(async () => {}),
    updateSelectedClipTransform: vi.fn(async () => {}),
    updateSelectedClipAdjustment: vi.fn(async () => {}),
    setSelectedClipTransition: vi.fn(async () => {}),
    upsertClipKeyframe: vi.fn(async () => {}),
    removeClipKeyframe: vi.fn(async () => {}),
    addClipEffect: vi.fn(async () => {}),
    removeClipEffect: vi.fn(async () => {}),
    upsertDuckingRule: vi.fn(async () => {}),
    setAudioMixPreset: vi.fn(async () => {}),
    upsertSubtitleCue: vi.fn(async () => {}),
    removeSubtitleCue: vi.fn(async () => {}),
    importSubtitlesSrt: vi.fn(async () => {}),
    exportSubtitlesSrt: vi.fn(async () => null),
    exportTimelineVideo: vi.fn(async () => null),
    ...overrides,
  };
}

afterEach(() => {
  resetRecoveryStore(null);
});

describe("未保存破棄防止・自動保存ドラフト復旧・GUI 操作ポリッシュ 利用者シナリオ (Issue #91)", () => {
  it("シナリオ 1: 未保存変更がある状態での新規作成・開く・閉じる操作は確認ダイアログで保護され、キャンセル/保存して続行/破棄して続行が正確に動く", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "AutumnPoster",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const callOrder: string[] = [];
    const saveCurrentProject = vi.fn(async () => {
      callOrder.push("save");
    });
    const createNewProject = vi.fn(async () => {
      callOrder.push("create_new");
    });
    const openExistingProject = vi.fn(async () => {
      callOrder.push("open_existing");
    });

    const dirtyStudio = buildMockStudio(project, timeline, {
      isDirty: true,
      saveCurrentProject,
      createNewProject,
      openExistingProject,
    });

    // 1. 未保存で新規作成を要求 → 即破棄されず確認モーダルが開く
    const guardStatus = runWithUnsavedGuard({
      isDirty: dirtyStudio.isDirty,
      kind: "new_project",
      projectName: dirtyStudio.project?.name,
      onSave: () => dirtyStudio.saveCurrentProject(),
      onProceed: () => dirtyStudio.createNewProject(PROJECT_ASPECT_PRESETS[1]),
    });
    expect(guardStatus).toBe("guarded");
    expect(createNewProject).not.toHaveBeenCalled();
    expect(getRecoveryState().pendingGuard?.kind).toBe("new_project");

    // 確認モーダルが 3 つの選択肢（保存して続行 / 破棄して続行 / キャンセル）を実描画する
    const modalHtml = renderToStaticMarkup(createElement(StudioOverlays, { studio: dirtyStudio }));
    expect(modalHtml).toContain('data-testid="unsaved-guard-modal"');
    expect(modalHtml).toContain("未保存の変更があります");
    expect(modalHtml).toContain("AutumnPoster");
    expect(modalHtml).toContain("保存して続行");
    expect(modalHtml).toContain("破棄して続行");
    expect(modalHtml).toContain("キャンセル");

    // 2. キャンセルを選ぶと編集内容は破棄されずそのまま残る
    recoveryStoreActions.cancelUnsavedGuard();
    expect(getRecoveryState().pendingGuard).toBeNull();
    expect(createNewProject).not.toHaveBeenCalled();
    expect(saveCurrentProject).not.toHaveBeenCalled();

    // 3. 保存して続行を選ぶと、先に保存が完了してから新規作成が実行される
    runWithUnsavedGuard({
      isDirty: true,
      kind: "new_project",
      projectName: "AutumnPoster",
      onSave: () => dirtyStudio.saveCurrentProject(),
      onProceed: () => dirtyStudio.createNewProject(PROJECT_ASPECT_PRESETS[1]),
    });
    await recoveryStoreActions.confirmSaveAndContinue();
    expect(callOrder).toEqual(["save", "create_new"]);
    expect(getRecoveryState().pendingGuard).toBeNull();

    // 4. 破棄して続行を選ぶと保存せず別プロジェクトを開く操作へ進む
    callOrder.length = 0;
    runWithUnsavedGuard({
      isDirty: true,
      kind: "open_project",
      projectName: "AutumnPoster",
      onSave: () => dirtyStudio.saveCurrentProject(),
      onProceed: () => dirtyStudio.openExistingProject(),
    });
    await recoveryStoreActions.confirmDiscardAndContinue();
    expect(callOrder).toEqual(["open_existing"]);

    // 5. 未保存変更がない（isDirty: false）場合は確認画面を出さず即座に実行される
    callOrder.length = 0;
    const cleanStatus = runWithUnsavedGuard({
      isDirty: false,
      kind: "open_project",
      projectName: "AutumnPoster",
      onSave: () => dirtyStudio.saveCurrentProject(),
      onProceed: () => dirtyStudio.openExistingProject(),
    });
    expect(cleanStatus).toBe("executed");
    expect(getRecoveryState().pendingGuard).toBeNull();
    expect(callOrder).toEqual(["open_existing"]);
  });

  it("シナリオ 2: 自動保存ドラフトの定期スナップショット・強制終了後の起動時復旧バナー・写真レイヤー＆タイムライン編集の復元・通常保存後のクリーン起動", async () => {
    const storage = new InMemoryStorage();
    const client = createBrowserStudioClient();

    // 制作中のプロジェクトを作成し、写真レイヤー・色調補正・クロップ・タイムラインクリップ・字幕・ダッキングを編集
    let project = await client.createProject({
      name: "TokyoNightReel",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
    });
    project = (
      await client.addMediaAssets({
        projectId: project.id,
        paths: ["/media/shibuya_rain.mp4", "/media/city_bgm.wav"],
      })
    ).project;
    project = await client.addLayer({
      projectId: project.id,
      name: "主役写真レイヤー",
      kind: "image",
      sourcePath: "/media/portrait.png",
    });
    project = await client.addLayer({
      projectId: project.id,
      name: "タイトル文字",
      kind: "text",
      sourcePath: null,
    });
    project = await client.applyMasterAdjustment({
      projectId: project.id,
      adjustment: { ...ZERO_COLOR_ADJUSTMENT, exposure: 0.45, contrast: 0.2, saturation: 0.15 },
    });
    project = await client.applyCrop({
      projectId: project.id,
      crop: { x: 40, y: 80, width: 1000, height: 1760, rotationDeg: 0 },
    });

    let timeline = await client.addTimelineClip({
      projectId: project.id,
      trackId: "v1",
      clip: {
        id: "clip_shibuya_1",
        name: "渋谷ナイト",
        sourcePath: "/media/shibuya_rain.mp4",
        startMs: 0,
        durationMs: 4500,
        sourceInMs: 0,
        transform: DEFAULT_CLIP_TRANSFORM,
        adjustment: ZERO_CLIP_ADJUSTMENT,
        volumeDb: 0,
        muted: false,
      },
    });
    const subtitleTrack = timeline.tracks.find((track) => track.kind === "subtitle");
    if (!subtitleTrack) {
      throw new Error("Expected default subtitle track");
    }
    timeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: subtitleTrack.id,
      cue: {
        id: "cue_1",
        startMs: 500,
        endMs: 3200,
        text: "夜の東京を歩く",
        style: {
          fontFamily: "Sans",
          fontSize: 44,
          fontWeight: 700,
          colorHex: "#ffffff",
          outlineColorHex: "#000000",
          outlineWidth: 2,
          backgroundHex: "#000000",
          backgroundOpacity: 0.5,
          position: "bottom",
          offsetX: 0,
          offsetY: 0,
          letterSpacing: 0,
          animation: "fade",
        },
      },
    });
    timeline = await client.setAudioMixPreset({
      projectId: project.id,
      preset: "voice_only",
    });
    timeline = await client.upsertDuckingRule({
      projectId: project.id,
      rule: {
        id: "duck_bgm_on_voice",
        triggerTrackId: "a_ambient",
        targetTrackId: "a_bgm",
        attenuationDb: -14,
        attackMs: 100,
        releaseMs: 350,
        enabled: true,
      },
    });

    // 1. 未保存状態で beforeunload が発火 → 警告ガード発動＋ドラフト即時フラッシュ
    const unloadEvent = { preventDefault: vi.fn(), returnValue: undefined as string | undefined };
    const prevented = handleStudioBeforeUnload(
      unloadEvent,
      { isDirty: true, project, timeline, workspace: "timeline", playheadMs: 1850 },
      storage,
    );
    expect(prevented).toBe(true);
    expect(unloadEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(unloadEvent.returnValue).toBe("");
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).not.toBeNull();

    // 2. クリーン状態 (isDirty: false) の beforeunload はブロックしない
    const cleanUnloadEvent = {
      preventDefault: vi.fn(),
      returnValue: undefined as string | undefined,
    };
    expect(
      handleStudioBeforeUnload(
        cleanUnloadEvent,
        { isDirty: false, project, timeline, workspace: "timeline", playheadMs: 0 },
        storage,
      ),
    ).toBe(false);
    expect(cleanUnloadEvent.preventDefault).not.toHaveBeenCalled();

    // 3. 強制終了後の再起動をシミュレーション → 起動時ハイドレートで復旧バナー表示
    resetRecoveryStore(storage, { clearStorage: false });
    const detected = recoveryStoreActions.hydratePendingRecoveryDraft(storage);
    expect(detected).not.toBeNull();
    if (!detected) {
      throw new Error("Expected autosave draft to be detected");
    }
    expect(detected.project.name).toBe("TokyoNightReel");
    expect(summarizeRecoveryDraft(detected)).toEqual({
      layerCount: 2,
      clipCount: 1,
      subtitleCount: 1,
    });

    const freshProject = await client.createProject({
      name: "Untitled",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const freshTimeline = await client.getTimeline(freshProject.id);

    const restoreStudio = buildMockStudio(freshProject, freshTimeline, {
      workspace: "photo",
    });

    const bannerHtml = renderToStaticMarkup(
      createElement(StudioOverlays, { studio: restoreStudio }),
    );
    expect(bannerHtml).toContain('data-testid="recovery-draft-banner"');
    expect(bannerHtml).toContain("TokyoNightReel");
    expect(bannerHtml).toContain("前回の作業を復元");
    expect(bannerHtml).toContain("破棄");

    // 4. 復元実行 → 写真レイヤー・色調・クロップ・タイムラインクリップ・字幕・ダッキング・ワークスペースが戻る
    const summary = await restoreDraftIntoStudio(detected, restoreStudio, storage);
    expect(summary).toEqual({
      projectName: "TokyoNightReel",
      restoredLayers: 2,
      restoredClips: 1,
      restoredSubtitles: 1,
      restoredWorkspace: "timeline",
    });
    expect(restoreStudio.createNewProject).toHaveBeenCalledTimes(1);
    expect(restoreStudio.addLayerOfKind).toHaveBeenCalledTimes(2);
    expect(restoreStudio.applyMasterAdjustment).toHaveBeenCalledWith(project.masterAdjustment);
    expect(restoreStudio.applyCrop).toHaveBeenCalledWith(project.crop);
    expect(restoreStudio.addMediaItemToTimeline).toHaveBeenCalledTimes(1);
    expect(restoreStudio.upsertSubtitleCue).toHaveBeenCalledTimes(1);
    expect(restoreStudio.setAudioMixPreset).toHaveBeenCalledWith("voice_only");
    expect(restoreStudio.upsertDuckingRule).toHaveBeenCalledTimes(1);
    expect(restoreStudio.setPlayheadMs).toHaveBeenCalledWith(1850);
    expect(restoreStudio.switchWorkspace).toHaveBeenCalledWith("timeline");
    expect(getRecoveryState().pendingRecoveryDraft).toBeNull();
    expect(getRecoveryState().toasts.some((t) => t.severity === "success")).toBe(true);

    // 5. 通常保存後のクリーン終了 → 次回起動で不要な復元案内は一切出ない
    recoveryStoreActions.saveAutosaveDraft(
      { project, timeline, workspace: "photo", playheadMs: 0 },
      storage,
    );
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).not.toBeNull();
    recoveryStoreActions.clearAutosaveDraft(storage);
    expect(storage.getItem(AUTOSAVE_STORAGE_KEY)).toBeNull();

    resetRecoveryStore(storage, { clearStorage: false });
    expect(recoveryStoreActions.hydratePendingRecoveryDraft(storage)).toBeNull();
    const cleanStartupHtml = renderToStaticMarkup(
      createElement(StudioOverlays, { studio: restoreStudio }),
    );
    expect(cleanStartupHtml).not.toContain('data-testid="recovery-draft-banner"');
  });

  it("シナリオ 3: エラートーストが全文省略なしで画面右上へ表示され、ショートカット一覧モーダル (?) と共に実描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "ToastDemo",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const studio = buildMockStudio(project, timeline);

    const longError =
      "FFmpeg の動画書き出しに失敗しました: 出力先ディレクトリ /Users/creator/Desktop/missing_folder/final_cut.mp4 に書き込み権限がありません。別の保存先を選択してください。";
    const toastId = recoveryStoreActions.pushToast({
      severity: "error",
      title: "操作エラー",
      message: longError,
      autoDismissMs: null,
    });
    recoveryStoreActions.setShortcutsModalOpen(true);

    const overlayHtml = renderToStaticMarkup(createElement(StudioOverlays, { studio }));
    expect(overlayHtml).toContain('data-testid="studio-toast-stack"');
    expect(overlayHtml).toContain('role="alert"');
    expect(overlayHtml).toContain(longError);
    expect(overlayHtml).toContain("whitespace-pre-wrap break-words");
    expect(overlayHtml).toContain('data-testid="studio-toast-close"');

    // ショートカット一覧モーダルに共通・Photo・Timeline 全カテゴリが描画される
    expect(overlayHtml).toContain('data-testid="shortcuts-help-modal"');
    expect(overlayHtml).toContain("キーボードショートカット一覧");
    for (const group of STUDIO_SHORTCUT_GROUPS) {
      expect(overlayHtml).toContain(group.label);
    }

    // 閉じる操作でトーストが消える
    recoveryStoreActions.dismissToast(toastId);
    expect(getRecoveryState().toasts).toHaveLength(0);
  });

  it("シナリオ 4: Cmd/Ctrl+O の安全ガード・? のショートカット一覧開閉・Photo Space 押下時の手のひらツール非固定化を検証", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "ShortcutProject",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const setActiveTool = vi.fn();
    const togglePlayback = vi.fn();
    const openExistingProject = vi.fn(async () => {});

    const photoStudio = buildMockStudio(project, timeline, {
      workspace: "photo",
      activeTool: "select",
      isDirty: true,
      setActiveTool,
      togglePlayback,
      openExistingProject,
    });

    // 1. Photo ワークスペースで Space 押下 → preventDefault は行うが studio.activeTool を "hand" へ固定化しない
    const spacePhoto = createKeyEvent({ key: " ", code: "Space" });
    expect(handleStudioShortcutKeyDown(spacePhoto, photoStudio)).toBe(true);
    expect(spacePhoto.preventDefault).toHaveBeenCalledTimes(1);
    expect(setActiveTool).not.toHaveBeenCalled();

    // 2. Timeline ワークスペースで Space 押下 → 再生トグル（repeat 連打は無視）
    const timelineStudio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      togglePlayback,
      openExistingProject,
    });
    const spaceTimeline = createKeyEvent({ key: " ", code: "Space", repeat: false });
    expect(handleStudioShortcutKeyDown(spaceTimeline, timelineStudio)).toBe(true);
    expect(togglePlayback).toHaveBeenCalledTimes(1);

    const spaceRepeat = createKeyEvent({ key: " ", code: "Space", repeat: true });
    expect(handleStudioShortcutKeyDown(spaceRepeat, timelineStudio)).toBe(true);
    expect(togglePlayback).toHaveBeenCalledTimes(1);

    // 3. `?` でショートカット一覧を開き、`Escape` で閉じる
    const questionKey = createKeyEvent({ key: "?", code: "Slash", shiftKey: true });
    expect(handleStudioShortcutKeyDown(questionKey, photoStudio)).toBe(true);
    expect(getRecoveryState().shortcutsModalOpen).toBe(true);

    const escKey = createKeyEvent({ key: "Escape", code: "Escape" });
    expect(handleStudioShortcutKeyDown(escKey, photoStudio)).toBe(true);
    expect(getRecoveryState().shortcutsModalOpen).toBe(false);

    // 4. 未保存状態で Cmd/Ctrl+O → 即 openExistingProject せず未保存ガードを発動
    const openDirty = createKeyEvent({ key: "o", code: "KeyO", metaKey: true });
    expect(handleStudioShortcutKeyDown(openDirty, photoStudio)).toBe(true);
    expect(openExistingProject).not.toHaveBeenCalled();
    expect(getRecoveryState().pendingGuard?.kind).toBe("open_project");

    // Escape で未保存ガードをキャンセル
    const escGuard = createKeyEvent({ key: "Escape", code: "Escape" });
    expect(handleStudioShortcutKeyDown(escGuard, photoStudio)).toBe(true);
    expect(getRecoveryState().pendingGuard).toBeNull();

    // 5. クリーン状態 (isDirty: false) で Ctrl+O → 即 openExistingProject を実行
    const cleanStudio = buildMockStudio(project, timeline, {
      isDirty: false,
      openExistingProject,
    });
    const openClean = createKeyEvent({ key: "o", code: "KeyO", ctrlKey: true });
    expect(handleStudioShortcutKeyDown(openClean, cleanStudio)).toBe(true);
    expect(openExistingProject).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 5: TopBar (? ボタン / PSD ツールチップ整理)・PrecisionSlider (自動フォーカス＆全選択)・TimelineInspector (1440x900 6タブ非見切れ)・App 統合描画", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "PolishCheck",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    // 1. TopBar: `?` ボタン追加 & PSD 読込ツールチップから競合キー表記を除去
    const studioLaptop = buildMockStudio(project, timeline, {
      density: "laptop",
      viewportWidth: 1440,
      isDirty: true,
    });
    const topBarHtml = renderToStaticMarkup(createElement(TopBar, { studio: studioLaptop }));
    expect(topBarHtml).toContain('data-testid="topbar-shortcuts-btn"');
    expect(topBarHtml).toContain('title="キーボードショートカット一覧 (?)"');
    expect(topBarHtml).toContain('title="PSD ファイルをレイヤー分解して読み込む"');
    expect(topBarHtml).not.toContain("Cmd/Ctrl+Shift+I");

    // 2. PrecisionSlider: 数値直接入力時の自動フォーカス＋全選択ヘルパーと実描画
    const mockInput = { focus: vi.fn(), select: vi.fn() };
    expect(focusAndSelectNumericInput(mockInput)).toBe(true);
    expect(mockInput.focus).toHaveBeenCalledTimes(1);
    expect(mockInput.select).toHaveBeenCalledTimes(1);
    expect(focusAndSelectNumericInput(null)).toBe(false);

    const sliderHtml = renderToStaticMarkup(
      createElement(PrecisionSlider, {
        label: "露出",
        value: 0.25,
        min: -3,
        max: 3,
        step: 0.05,
        bipolar: true,
        onChange: () => {},
      }),
    );
    expect(sliderHtml).toContain("露出");
    expect(sliderHtml).toContain("+0.25");

    // 3. TimelineInspector (1440x900 laptop = w-[284px] / compact = w-[260px]): 6 タブが `クリ...` 見切れしない横スクロール構造＋全タブツールチップ
    const inspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio: studioLaptop }),
    );
    expect(inspectorHtml).toContain('data-testid="timeline-inspector-tablist"');
    expect(inspectorHtml).toContain("overflow-x-auto");
    expect(inspectorHtml).toContain('data-testid="inspector-tab-clip"');
    expect(inspectorHtml).toContain('data-testid="inspector-tab-pro"');
    expect(inspectorHtml).toContain('data-testid="inspector-tab-color"');
    expect(inspectorHtml).toContain('data-testid="inspector-tab-subtitle"');
    expect(inspectorHtml).toContain('data-testid="inspector-tab-keyframe"');
    expect(inspectorHtml).toContain('data-testid="inspector-tab-effects"');
    expect(inspectorHtml).toContain('title="クリップ変形・クロップ・色調補正・BGM ダッキング"');
    expect(inspectorHtml).toContain('title="演出・トランジション・調整クリップ・スピードランプ"');
    expect(inspectorHtml).toContain("whitespace-nowrap");
    // タブ見出しの <span> に truncate を当てて `クリ...` 見切れさせないこと
    expect(inspectorHtml).not.toContain('<span class="truncate">クリップ</span>');

    // 4. App 全体が StudioOverlays を含めて安全に描画できること
    recoveryStoreActions.pushToast({
      severity: "warning",
      title: "自動保存テスト",
      message: "App 統合描画でオーバーレイが表示されます",
    });
    const appHtml = renderToStaticMarkup(createElement(App, { client }));
    expect(appHtml).toContain('data-testid="studio-toast-stack"');
    expect(appHtml).toContain("App 統合描画でオーバーレイが表示されます");
  });
});
