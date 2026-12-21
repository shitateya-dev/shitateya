import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { EffectsInspectorTab } from "../features/timeline/EffectsInspectorTab";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import {
  applyBakedTrackingKeyframesToClip,
  applyClipStabilizationToTimeline,
  clipMotionTrackingActions,
} from "../features/tracking/clipMotionTrackingStore";
import {
  buildSampleCameraShakePath,
  buildSampleTrackingSequence,
  computeStabilizationPath,
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  trackPathToKeyframes,
  trackRegionAcrossFrames,
} from "../features/tracking/motionTrackingMath";
import type {
  ClipTransformDto,
  KeyframeSpecDto,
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
      version: "0.0.10",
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

async function createTwoClipTimelineFixture() {
  const client = createBrowserStudioClient();
  const baseProject = await client.createProject({
    name: "Motion_Tracking_Wire_Project",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: baseProject.id,
    paths: ["/media/street_walk_handheld.mp4", "/media/car_plate_closeup.mp4"],
  });
  const timeline = await client.appendMediaClips({
    projectId: baseProject.id,
    trackId: "v1",
    items: added.addedAssets.map((asset, index) => ({
      assetId: asset.id,
      name: asset.name,
      durationMs: index === 0 ? 5000 : 4000,
    })),
  });
  const v1Track = timeline.tracks.find((t) => t.id === "v1");
  const clipA = v1Track?.clips[0];
  const clipB = v1Track?.clips[1];
  if (!clipA || !clipB) {
    throw new Error("Expected two video clips in v1 track");
  }
  return { client, project: added.project, timeline, clipA, clipB };
}

afterEach(() => {
  clipMotionTrackingActions.resetAll();
});

describe("Issue #155 Part 2: Timeline エフェクト画面 (EffectsInspectorTab) への MotionTrackingPanel ライブ統合シナリオ", () => {
  it("シナリオ 1: TimelineInspector の FX タブでクリップを選択すると、既存のクロマキー・エフェクト群と共存してモーショントラッキング＆手ブレ補正パネルが開閉でき、未選択時は安全に案内文のみ描画する", async () => {
    const { project, timeline, clipA } = await createTwoClipTimelineFixture();
    const studio = buildMockStudio(project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });

    // 1. TimelineInspector「FX」タブ経由で MotionTrackingPanel が展開描画され、既存 UI も維持される
    const fxTabHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio, initialTab: "effects" }),
    );
    expect(fxTabHtml).toContain('data-testid="effects-chroma-key-section"');
    expect(fxTabHtml).toContain('data-testid="effects-motion-tracking-section"');
    expect(fxTabHtml).toContain('data-testid="effects-motion-tracking-toggle"');
    expect(fxTabHtml).toContain("モーショントラッキング / 手ブレ補正");
    expect(fxTabHtml).toContain('data-testid="motion-tracking-panel"');
    expect(fxTabHtml).toContain(`対象クリップ: ${clipA.name}`);
    expect(fxTabHtml).toContain('data-tracking-tab="tracking"');
    expect(fxTabHtml).toContain('data-tracking-tab="stabilization"');
    expect(fxTabHtml).toContain('data-testid="tracking-region-controls"');
    expect(fxTabHtml).toContain('data-testid="tracking-bake-keyframes-button"');
    expect(fxTabHtml).toContain("エフェクトスタックを追加");

    // 2. 手ブレ補正タブ指定時は平滑化・自動クロップ・クリップ適用 CTA が露出する
    const stabTabHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio,
        selectedClip: clipA,
        initialMotionTrackingTab: "stabilization",
      }),
    );
    expect(stabTabHtml).toContain('data-testid="stabilization-tab-content"');
    expect(stabTabHtml).toContain('data-testid="stab-auto-crop-toggle"');
    expect(stabTabHtml).toContain('data-testid="stab-camera-lock-toggle"');
    expect(stabTabHtml).toContain('data-testid="effects-stabilization-apply-button"');
    expect(stabTabHtml).toContain("手ブレ補正をクリップへ適用");

    // 3. セクション折りたたみ時はヘッダのみ残り、パネル本体は非表示になる
    const collapsedHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio,
        selectedClip: clipA,
        initialMotionTrackingOpen: false,
      }),
    );
    expect(collapsedHtml).toContain('data-testid="effects-motion-tracking-section"');
    expect(collapsedHtml).toMatch(
      /data-testid="effects-motion-tracking-toggle"[^>]*aria-expanded="false"/,
    );
    expect(collapsedHtml).not.toContain('data-testid="motion-tracking-panel"');
    expect(collapsedHtml).toContain('data-testid="chroma-key-panel"');

    // 4. クリップ未選択時はパネルを描画せず案内メッセージを表示する
    const emptyHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, { studio, selectedClip: null }),
    );
    expect(emptyHtml).toContain("エフェクトを追加するクリップをタイムラインから選択してください。");
    expect(emptyHtml).not.toContain('data-testid="effects-motion-tracking-section"');
    expect(emptyHtml).not.toContain('data-testid="motion-tracking-panel"');
  });

  it("シナリオ 2: クリップごとに追跡領域・追従対象・手ブレ補正設定（強度/平滑化/クロップ）を編集し、別クリップへ切り替えて戻しても各クリップの設定が独立して保持される", async () => {
    const { project, timeline, clipA, clipB } = await createTwoClipTimelineFixture();
    const canvas = { width: project.canvas.width, height: project.canvas.height };

    // クリップ A: 手ブレ補正タブで強めの移動平均 + カメラロック + 上限ズーム 1.45x + 独自追跡領域を設定
    clipMotionTrackingActions.setClipTab(clipA.id, "stabilization", canvas);
    clipMotionTrackingActions.setClipRegion(
      clipA.id,
      { x: 24, y: 18, width: 22, height: 16 },
      canvas,
    );
    clipMotionTrackingActions.setClipAttachment(
      clipA.id,
      {
        ...createDefaultFollowAttachment("caption"),
        offsetX: 14,
        offsetY: -52,
      },
      canvas,
    );
    clipMotionTrackingActions.setClipStabilization(
      clipA.id,
      {
        ...createDefaultStabilizationConfig(),
        mode: "camera_lock",
        smoothingKernel: "moving_average",
        strength: 88,
        cameraLock: true,
        autoCrop: true,
        maxZoom: 1.45,
        frameWidth: 1920,
        frameHeight: 1080,
      },
      undefined,
      false,
      canvas,
    );

    // クリップ B へ切り替え: トラッキングタブのまま別の追跡領域とモザイク追従、手ブレ補正は弱め + 自動クロップ OFF
    clipMotionTrackingActions.setClipTab(clipB.id, "tracking", canvas);
    clipMotionTrackingActions.setClipRegion(
      clipB.id,
      { x: 40, y: 20, width: 18, height: 12 },
      canvas,
    );
    clipMotionTrackingActions.setClipAttachment(
      clipB.id,
      {
        ...createDefaultFollowAttachment("mosaic_blur"),
        mosaicBlockPx: 20,
      },
      canvas,
    );
    clipMotionTrackingActions.setClipStabilization(
      clipB.id,
      {
        ...createDefaultStabilizationConfig(),
        mode: "translation",
        smoothingKernel: "gaussian",
        strength: 32,
        cameraLock: false,
        autoCrop: false,
        maxZoom: 1.12,
        frameWidth: 1920,
        frameHeight: 1080,
      },
      undefined,
      false,
      canvas,
    );

    // クリップ B 選択時の描画検証（クリップ A の設定が漏れない）
    const clipBHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: buildMockStudio(project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: clipB.id,
        }),
        selectedClip: clipB,
      }),
    );
    expect(clipBHtml).toContain(`対象クリップ: ${clipB.name}`);
    expect(clipBHtml).toContain('data-testid="tracking-tab-content"');
    expect(clipBHtml).toContain("40,20 · 18×12px");
    expect(clipBHtml).toContain("20px");

    // クリップ A へ戻すと、クリップ A の手ブレ補正設定（強度 88%・移動平均・カメラロック・1.45x）がそのまま復元される
    const clipARestoredHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: buildMockStudio(project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: clipA.id,
        }),
        selectedClip: clipA,
      }),
    );
    expect(clipARestoredHtml).toContain(`対象クリップ: ${clipA.name}`);
    expect(clipARestoredHtml).toContain('data-testid="stabilization-tab-content"');
    expect(clipARestoredHtml).toMatch(/data-stab-mode="camera_lock"[^>]*aria-pressed="true"/);
    expect(clipARestoredHtml).toMatch(/data-stab-kernel="moving_average"[^>]*aria-pressed="true"/);
    expect(clipARestoredHtml).toContain("88%");
    expect(clipARestoredHtml).toContain("1.45x");
    expect(clipARestoredHtml).toContain("tripod=1");

    // クリップ A のトラッキングタブへ戻しても追跡領域・テロップ追従設定が保持されている
    clipMotionTrackingActions.setClipTab(clipA.id, "tracking", canvas);
    const clipATrackingHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: buildMockStudio(project, timeline, {
          selectedTrackId: "v1",
          selectedClipId: clipA.id,
        }),
        selectedClip: clipA,
      }),
    );
    expect(clipATrackingHtml).toContain("24,18 · 22×16px");
    expect(clipATrackingHtml).toMatch(/data-follow-target="caption"[^>]*aria-pressed="true"/);

    // ストア直接確認: クリップ A と B の設定値が独立して保存されている
    const storedA = clipMotionTrackingActions.getClipState(clipA.id, canvas);
    const storedB = clipMotionTrackingActions.getClipState(clipB.id, canvas);
    expect(storedA.stabilization.strength).toBe(88);
    expect(storedA.stabilization.autoCrop).toBe(true);
    expect(storedB.stabilization.strength).toBe(32);
    expect(storedB.stabilization.autoCrop).toBe(false);
    expect(storedA.region).toEqual({ x: 24, y: 18, width: 22, height: 16 });
    expect(storedB.region).toEqual({ x: 40, y: 20, width: 18, height: 12 });
  });

  it("シナリオ 3: トラッキングキーフレーム焼き付けと手ブレ補正の適用がタイムライン更新ハンドラを呼び出し、クリップのキーフレーム軌跡と自動クロップズームへ反映される", async () => {
    const {
      client,
      project,
      timeline: initialTimeline,
      clipA,
      clipB,
    } = await createTwoClipTimelineFixture();
    let liveTimeline = initialTimeline;

    // クリップ A に既存のパン・回転を設定しておき、手ブレ補正適用時に他属性が壊れないことも検証
    liveTimeline = await client.updateClipTransform({
      projectId: project.id,
      trackId: "v1",
      clipId: clipA.id,
      transform: {
        ...clipA.transform,
        panX: 0.12,
        rotationDeg: 3,
        opacity: 0.9,
      },
    });
    const preparedClipA = liveTimeline.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.id === clipA.id);
    expect(preparedClipA).toBeDefined();
    if (!preparedClipA) return;

    const upsertedKeyframes: KeyframeSpecDto[] = [];
    const updatedTransforms: ClipTransformDto[] = [];

    const upsertClipKeyframeSpy = vi.fn(async (keyframe: KeyframeSpecDto) => {
      upsertedKeyframes.push(keyframe);
      liveTimeline = await client.upsertClipKeyframe({
        projectId: project.id,
        trackId: "v1",
        clipId: clipA.id,
        keyframe,
      });
    });

    const updateSelectedClipTransformSpy = vi.fn(async (transform: ClipTransformDto) => {
      updatedTransforms.push(transform);
      liveTimeline = await client.updateClipTransform({
        projectId: project.id,
        trackId: "v1",
        clipId: clipA.id,
        transform,
      });
    });

    const studio = buildMockStudio(project, liveTimeline, {
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
      upsertClipKeyframe: upsertClipKeyframeSpy,
      updateSelectedClipTransform: updateSelectedClipTransformSpy,
    });

    // 1. 被写体を追跡してタイムラインキーフレームへ焼き付ける
    const seq = buildSampleTrackingSequence({ frameCount: 8, fps: 30 });
    const trackResult = trackRegionAcrossFrames(seq.frames, seq.initialRegion, {
      direction: "forward",
      searchRadius: 12,
    });
    const baked = trackPathToKeyframes(trackResult.points, {
      frameWidth: seq.frames[0].width,
      frameHeight: seq.frames[0].height,
      attachment: createDefaultFollowAttachment("mosaic_blur"),
      regionSize: { width: seq.initialRegion.width, height: seq.initialRegion.height },
    });

    const appliedKeyframes = await applyBakedTrackingKeyframesToClip(
      studio,
      preparedClipA,
      baked,
      project.canvas,
    );

    expect(upsertClipKeyframeSpy).toHaveBeenCalledTimes(baked.keyframes.length);
    expect(appliedKeyframes).toHaveLength(16); // 8 frames * (pan_x + pan_y)
    expect(upsertedKeyframes.some((kf) => kf.property === "pan_x")).toBe(true);
    expect(upsertedKeyframes.some((kf) => kf.property === "pan_y")).toBe(true);

    // 2. 手ブレ補正（平滑化強度 82%・黒縁自動クロップ ON）をクリップへ適用する
    const stabConfig = {
      ...createDefaultStabilizationConfig(),
      enabled: true,
      mode: "perspective" as const,
      smoothingKernel: "gaussian" as const,
      strength: 82,
      autoCrop: true,
      maxZoom: 1.35,
      frameWidth: project.canvas.width,
      frameHeight: project.canvas.height,
    };
    const stabResult = computeStabilizationPath(buildSampleCameraShakePath(24, 30), stabConfig);
    expect(stabResult.appliedZoom).toBeGreaterThan(1.0);

    const stabilized = await applyClipStabilizationToTimeline(
      studio,
      preparedClipA,
      stabConfig,
      stabResult,
      project.canvas,
    );

    expect(updateSelectedClipTransformSpy).toHaveBeenCalledTimes(1);
    expect(updatedTransforms).toHaveLength(1);
    expect(stabilized.transform.zoom).toBeCloseTo(stabResult.appliedZoom, 3);
    // 既存の変形属性は維持される
    expect(stabilized.transform.panX).toBe(0.12);
    expect(stabilized.transform.rotationDeg).toBe(3);
    expect(stabilized.transform.opacity).toBe(0.9);

    // 3. 実際のタイムライン状態にキーフレームとズーム補正が永続化され、別クリップ B には影響しない
    const finalV1 = liveTimeline.tracks.find((t) => t.id === "v1");
    const finalClipA = finalV1?.clips.find((c) => c.id === clipA.id);
    const finalClipB = finalV1?.clips.find((c) => c.id === clipB.id);
    expect(finalClipA).toBeDefined();
    expect(finalClipB).toBeDefined();
    if (!finalClipA || !finalClipB) return;

    expect(finalClipA.keyframes).toHaveLength(16);
    expect(finalClipA.transform.zoom).toBeCloseTo(stabResult.appliedZoom, 3);
    expect(finalClipB.keyframes).toHaveLength(0);
    expect(finalClipB.transform.zoom ?? 1).toBe(1);

    // 4. EffectsInspectorTab の表示にも適用済ドットとステータスが反映される
    const updatedHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: buildMockStudio(project, liveTimeline, {
          selectedTrackId: "v1",
          selectedClipId: finalClipA.id,
        }),
        selectedClip: finalClipA,
      }),
    );
    expect(updatedHtml).toContain('data-testid="effects-motion-tracking-active-dot"');
    expect(updatedHtml).toContain("KF+補正");
    expect(updatedHtml).toContain("追跡KF 16点適用済");
  });
});
