import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient, createTauriStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import {
  evaluateTimelineAudioMixAtMs,
  INITIAL_AUDIO_MIXER_STATE,
  resetAudioMixerState,
} from "../features/timeline/playbackEngine";
import { proEditsStoreActions, resetProEditsState } from "../features/timeline/proEditsStore";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
import type {
  commands,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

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
      version: "0.0.7",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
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

async function createAgentMutedProjectFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Agent_Clip_Mute_Review",
    canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
  });

  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: ["/media/clip_a_noisy.mp4", "/media/clip_b_talk.mp4", "/media/bgm_loop.wav"],
  });
  const [videoA, videoB, bgm] = added.addedAssets;

  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [
      { assetId: videoA.id, durationMs: 3000 },
      { assetId: videoB.id, durationMs: 3000 },
    ],
    placementMode: "append",
  });

  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ assetId: bgm.id, durationMs: 6000 }],
    placementMode: "append",
  });

  const v1Clips = timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
  const bgmClip = timeline.tracks.find((t) => t.id === "a_bgm")?.clips[0];
  expect(v1Clips).toHaveLength(2);
  expect(bgmClip).toBeDefined();

  // AI エージェントが動画 A だけ音量を -3dB / フェード 400ms にした上で消音（muted: true）した状態を再現
  if (!client.setClipAudioMix || !client.setClipMuted) {
    throw new Error("Expected browser client to implement setClipAudioMix and setClipMuted");
  }
  timeline = await client.setClipAudioMix({
    projectId: project.id,
    clipId: v1Clips[0].id,
    audioGainDb: -3,
    fadeInMs: 400,
    fadeOutMs: 200,
  });
  timeline = await client.setClipMuted({
    projectId: project.id,
    trackId: "v1",
    clipId: v1Clips[0].id,
    muted: true,
  });

  return {
    client,
    setClipMuted: client.setClipMuted,
    project: added.project,
    timeline,
    videoAClipId: v1Clips[0].id,
    videoBClipId: v1Clips[1].id,
    bgmClipId: (bgmClip as NonNullable<typeof bgmClip>).id,
  };
}

describe("クリップ音声ミュート可視化・切替 UX シナリオ (Issue #77)", () => {
  afterEach(() => {
    timelineEditingStoreActions.resetTimelineEditingSession();
    resetAudioMixerState();
    resetProEditsState();
  });

  it("シナリオ 1: エージェントが音だけ消したクリップを編集画面で開くと、タイムライン上の消音バッジと波形薄色表示でひと目で見分けられる", async () => {
    const { setClipMuted, project, videoAClipId, videoBClipId, bgmClipId } =
      await createAgentMutedProjectFixture();

    // 音声クリップの BGM も消音した場合の波形薄色表示を併せて確認する
    const bgmMutedTimeline = await setClipMuted({
      projectId: project.id,
      trackId: "a_bgm",
      clipId: bgmClipId,
      muted: true,
    });

    // J/L カット音声分離を持つ消音クリップも視覚的に分かること
    proEditsStoreActions.setAudioSplitEdit({
      clipId: videoAClipId,
      audioLeadInMs: 300,
      audioTrailOutMs: 0,
      detached: false,
      detachedStartMs: null,
      detachedDurationMs: null,
      audioGainDb: 0,
      muted: false,
    });

    const studio = buildMockStudio(project, bgmMutedTimeline, {
      selectedTrackId: "v1",
      selectedClipId: videoAClipId,
    });
    const html = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));

    // 消音済み動画クリップ A: 消音バッジとスピーカー斜線アイコン、data-clip-muted="true" が付く
    expect(html).toContain(`data-clip-id="${videoAClipId}" data-clip-muted="true"`);
    expect(html).toContain(`data-testid="clip-mute-badge-${videoAClipId}"`);
    expect(html).toContain("音声のみ消音中（映像は維持）");
    expect(html).toContain(">消音<");
    expect(html).toContain("クリップ消音により無音");

    // 消音していない動画クリップ B: 消音バッジは出ず、通常トグルボタンと data-clip-muted="false"
    expect(html).toContain(`data-clip-id="${videoBClipId}" data-clip-muted="false"`);
    expect(html).not.toContain(`data-testid="clip-mute-badge-${videoBClipId}"`);
    expect(html).toContain(`data-testid="clip-mute-toggle-${videoBClipId}"`);

    // 消音済み音声クリップ (BGM): 消音バッジ＋波形の薄色表示 (data-waveform-muted="true", fill-opacity="0.24")
    expect(html).toContain(`data-testid="clip-mute-badge-${bgmClipId}"`);
    expect(html).toContain(`data-testid="audio-waveform-svg-${bgmClipId}"`);
    expect(html).toContain('data-waveform-muted="true"');
    expect(html).toContain('fill-opacity="0.24"');

    // 既存のフェードハンドルは維持されている
    expect(html).toContain(`data-testid="clip-fade-in-handle-${bgmClipId}"`);
    expect(html).toContain(`data-testid="clip-fade-out-handle-${bgmClipId}"`);
  });

  it("シナリオ 2: インスペクタから消音状態を確認し、その場で音を戻す・再び消すと表示・確認再生・保存再読込が一貫して更新される", async () => {
    const { client, setClipMuted, project, timeline, videoAClipId, bgmClipId } =
      await createAgentMutedProjectFixture();

    // 1. 消音済みクリップを選択してインスペクタを開くと、明確な消音状態と「消音を解除して音を戻す」ボタンが出る
    const mutedInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: videoAClipId,
        }),
      }),
    );
    expect(mutedInspectorHtml).toContain('data-testid="inspector-clip-audio-mute-section"');
    expect(mutedInspectorHtml).toContain('data-testid="inspector-clip-mute-status"');
    expect(mutedInspectorHtml).toContain('data-clip-muted="true"');
    expect(mutedInspectorHtml).toContain("音声のみ消音中");
    expect(mutedInspectorHtml).toContain('data-testid="inspector-clip-mute-toggle"');
    expect(mutedInspectorHtml).toContain('aria-pressed="true"');
    expect(mutedInspectorHtml).toContain("消音を解除して音を戻す");
    expect(mutedInspectorHtml).toContain("映像はそのまま映り、このクリップの音だけが無音");

    // 2. 編集画面から消音を解除（muted: false）すると、音量・フェード等を壊さずに音が戻り、表示も消える
    const unmutedTimeline = await setClipMuted({
      projectId: project.id,
      trackId: "v1",
      clipId: videoAClipId,
      muted: false,
    });
    const restoredVideoA = unmutedTimeline.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === videoAClipId);
    expect(restoredVideoA?.muted).toBe(false);
    expect(restoredVideoA?.audioGainDb).toBe(-3);
    expect(restoredVideoA?.fadeInMs).toBe(400);
    expect(restoredVideoA?.fadeOutMs).toBe(200);

    const unmutedTimelineHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: buildMockStudio(project, unmutedTimeline, {
          selectedTrackId: "v1",
          selectedClipId: videoAClipId,
        }),
      }),
    );
    expect(unmutedTimelineHtml).not.toContain(`data-testid="clip-mute-badge-${videoAClipId}"`);
    expect(unmutedTimelineHtml).toContain(`data-clip-id="${videoAClipId}" data-clip-muted="false"`);

    const unmutedInspectorHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio: buildMockStudio(project, unmutedTimeline, {
          selectedTrackId: "v1",
          selectedClipId: videoAClipId,
        }),
      }),
    );
    expect(unmutedInspectorHtml).toContain('data-clip-muted="false"');
    expect(unmutedInspectorHtml).toContain("音声あり");
    expect(unmutedInspectorHtml).toContain('aria-pressed="false"');
    expect(unmutedInspectorHtml).toContain("クリップの音を消す（映像は維持）");

    // 3. 音声トラックのクリップで消音→解除を切り替え、確認再生評価（evaluateTimelineAudioMixAtMs）の無音化・復帰を確かめる
    const bgmMuted = await setClipMuted({
      projectId: project.id,
      trackId: "a_bgm",
      clipId: bgmClipId,
      muted: true,
    });
    const evalMuted = evaluateTimelineAudioMixAtMs({
      timeline: bgmMuted,
      playheadMs: 1500,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(evalMuted.tracks.a_bgm.activeClipId).toBeNull();
    expect(evalMuted.tracks.a_bgm.effectiveLinearGain).toBe(0);

    const bgmRestored = await setClipMuted({
      projectId: project.id,
      trackId: "a_bgm",
      clipId: bgmClipId,
      muted: false,
    });
    const evalRestored = evaluateTimelineAudioMixAtMs({
      timeline: bgmRestored,
      playheadMs: 1500,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
    });
    expect(evalRestored.tracks.a_bgm.activeClipId).toBe(bgmClipId);
    expect(evalRestored.tracks.a_bgm.effectiveLinearGain).toBeGreaterThan(0);

    // 4. もう一度動画 A を消音して保存→開き直し、同じ消音状態が永続化されていることを確認
    const reMuted = await setClipMuted({
      projectId: project.id,
      trackId: "v1",
      clipId: videoAClipId,
      muted: true,
    });
    expect(reMuted.tracks.find((t) => t.id === "v1")?.clips[0]?.muted).toBe(true);

    const savePath = "/projects/clip_mute_roundtrip.sht";
    await client.saveProject({ projectId: project.id, path: savePath });
    const reopened = await client.openProject({ path: savePath });
    const reopenedTimeline = await client.getTimeline(reopened.id);
    expect(
      reopenedTimeline.tracks.find((t) => t.id === "v1")?.clips.find((c) => c.id === videoAClipId)
        ?.muted,
    ).toBe(true);
    expect(
      reopenedTimeline.tracks.find((t) => t.id === "a_bgm")?.clips.find((c) => c.id === bgmClipId)
        ?.muted,
    ).toBe(false);
  });

  it("シナリオ 3: デスクトップ (Tauri) モードでも既存 IPC 経由で clip.muted を切り替えられ、J/L カット・スピードランプ・トランジションを保持する", async () => {
    const { project, timeline, videoAClipId } = await createAgentMutedProjectFixture();

    const richTimeline: TimelineSnapshotDto_Serialize = {
      ...timeline,
      audioSplitEdits: [
        {
          clipId: videoAClipId,
          audioLeadInMs: 250,
          audioTrailOutMs: 150,
          detached: false,
          detachedStartMs: null,
          muted: false,
        },
      ],
      speedRamps: [
        {
          clipId: videoAClipId,
          segments: [{ startMs: 0, endMs: 3000, speed: 1.5 }],
        },
      ],
      styledTransitions: [
        {
          clipId: videoAClipId,
          style: "cross_dissolve",
          durationMs: 500,
          intensity: 1,
          colorHex: null,
          angleDeg: null,
        },
      ],
    };

    let currentState = structuredClone(richTimeline);
    const callOrder: string[] = [];

    const mockCommands = {
      getTimeline: vi.fn(async () => structuredClone(currentState)),
      removeTimelineClip: vi.fn(async (input: { trackId: string; clipId: string }) => {
        callOrder.push("removeTimelineClip");
        currentState = {
          ...currentState,
          tracks: currentState.tracks.map((track) =>
            track.id === input.trackId
              ? { ...track, clips: track.clips.filter((c) => c.id !== input.clipId) }
              : track,
          ),
          audioSplitEdits: currentState.audioSplitEdits?.filter((e) => e.clipId !== input.clipId),
          speedRamps: currentState.speedRamps?.filter((r) => r.clipId !== input.clipId),
          styledTransitions: currentState.styledTransitions?.filter(
            (t) => t.clipId !== input.clipId,
          ),
        };
        return structuredClone(currentState);
      }),
      addTimelineClip: vi.fn(
        async (input: {
          trackId: string;
          clip: TimelineSnapshotDto_Serialize["tracks"][number]["clips"][number];
          placementMode?: string;
        }) => {
          callOrder.push(`addTimelineClip:${input.placementMode}:${String(input.clip.muted)}`);
          currentState = {
            ...currentState,
            tracks: currentState.tracks.map((track) =>
              track.id === input.trackId
                ? { ...track, clips: [...track.clips, structuredClone(input.clip)] }
                : track,
            ),
            revision: currentState.revision + 1,
          };
          return structuredClone(currentState);
        },
      ),
      setAudioSplitEdit: vi.fn(
        async (input: {
          edit: NonNullable<TimelineSnapshotDto_Serialize["audioSplitEdits"]>[number];
        }) => {
          callOrder.push("setAudioSplitEdit");
          currentState = {
            ...currentState,
            audioSplitEdits: [...(currentState.audioSplitEdits ?? []), input.edit],
          };
          return structuredClone(currentState);
        },
      ),
      setClipSpeedRamp: vi.fn(
        async (input: {
          ramp: NonNullable<TimelineSnapshotDto_Serialize["speedRamps"]>[number];
        }) => {
          callOrder.push("setClipSpeedRamp");
          currentState = {
            ...currentState,
            speedRamps: [...(currentState.speedRamps ?? []), input.ramp],
          };
          return structuredClone(currentState);
        },
      ),
      setStyledTransition: vi.fn(
        async (input: {
          transition: NonNullable<TimelineSnapshotDto_Serialize["styledTransitions"]>[number];
        }) => {
          callOrder.push("setStyledTransition");
          currentState = {
            ...currentState,
            styledTransitions: [...(currentState.styledTransitions ?? []), input.transition],
          };
          return structuredClone(currentState);
        },
      ),
    } as unknown as typeof commands;

    const tauriClient = createTauriStudioClient(mockCommands);
    if (!tauriClient.setClipMuted) {
      throw new Error("Expected Tauri client to implement setClipMuted");
    }
    const updated = await tauriClient.setClipMuted({
      projectId: project.id,
      trackId: "v1",
      clipId: videoAClipId,
      muted: false,
    });

    expect(callOrder).toEqual([
      "removeTimelineClip",
      "addTimelineClip:exact:false",
      "setAudioSplitEdit",
      "setClipSpeedRamp",
      "setStyledTransition",
    ]);

    const updatedClip = updated.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === videoAClipId);
    expect(updatedClip?.muted).toBe(false);
    expect(updatedClip?.audioGainDb).toBe(-3);
    expect(updatedClip?.fadeInMs).toBe(400);
    expect(updated.audioSplitEdits).toHaveLength(1);
    expect(updated.speedRamps).toHaveLength(1);
    expect(updated.styledTransitions).toHaveLength(1);

    // 同じ状態への再指定は不要な IPC を呼ばない（冪等）
    callOrder.length = 0;
    await tauriClient.setClipMuted({
      projectId: project.id,
      trackId: "v1",
      clipId: videoAClipId,
      muted: false,
    });
    expect(callOrder).toEqual([]);
  });
});
