import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriProEditsIpcBridge } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  applyAdjustmentClipToRgbaBuffer,
  applyVignetteCos4ToRgba,
  resolveAdjustmentTrackPlacement,
  vignetteAngleForIntensity,
} from "../features/timeline/adjustmentClipPreview";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { ProEditsInspectorTab } from "../features/timeline/ProEditsInspectorTab";
import {
  BEAT_DOWNBEAT_COLOR,
  BEAT_OFFBEAT_COLOR,
  collectTimelineSnapPoints,
  computeSpeedRampSummary,
  getProEditsState,
  MANUAL_MARKER_COLOR,
  mapTransitionStyleToLegacyKind,
  proEditsStoreActions,
  resetProEditsState,
  resolveAdjustmentScopeMode,
  resolveAudioSplitWindow,
  snapPlayheadToMarkersAndPoints,
  summarizeAdjustmentEffects,
  TRANSITION_STYLE_CATALOG,
} from "../features/timeline/proEditsStore";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import type {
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
      version: "0.0.3",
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
    playheadMs: 3000,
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

async function createSampleTimelineFixtures() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Ceiling UI Scenario",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });

  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: ["/media/scene_a.mp4", "/media/scene_b.mp4", "/media/bgm_drive.wav"],
  });

  const videoA = added.addedAssets.find((m) => m.path === "/media/scene_a.mp4");
  const videoB = added.addedAssets.find((m) => m.path === "/media/scene_b.mp4");
  const bgm = added.addedAssets.find((m) => m.path === "/media/bgm_drive.wav");
  expect(videoA).toBeDefined();
  expect(videoB).toBeDefined();
  expect(bgm).toBeDefined();

  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [
      { assetId: videoA?.id ?? "", durationMs: 4000 },
      { assetId: videoB?.id ?? "", durationMs: 4000 },
    ],
    placementMode: "append",
  });
  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ assetId: bgm?.id ?? "", durationMs: 8000 }],
    placementMode: "append",
  });

  const v1Clips = timeline.tracks.find((t) => t.id === "v1")?.clips ?? [];
  const clipA = v1Clips[0];
  const clipB = v1Clips[1];
  expect(clipA).toBeDefined();
  expect(clipB).toBeDefined();

  return { project: added.project, timeline, clipA, clipB };
}

describe("Timeline プロ演出 UI 利用者シナリオ (Issue #29)", () => {
  afterEach(() => {
    resetProEditsState();
  });

  it("シナリオ 1: 11 種トランジション選択＆チューナー・調整クリップ・J/L カット・スピードランプを適用し実 UI に描画する", async () => {
    const { project, timeline, clipB } = await createSampleTimelineFixtures();

    // 11 種の定番トランジションが過不足なく定義されている
    expect(TRANSITION_STYLE_CATALOG).toHaveLength(11);
    const styleIds = TRANSITION_STYLE_CATALOG.map((item) => item.id);
    expect(styleIds).toEqual([
      "cross_dissolve",
      "dip_black",
      "white_flash",
      "whip_zoom_in",
      "whip_zoom_out",
      "spin",
      "blur_dissolve",
      "light_leak",
      "glitch_rgb",
      "film_burn",
      "angled_wipe",
    ]);

    // クリップ B へ 角度ワイプを設定し、レガシー種別マッピングとクランプを確認
    proEditsStoreActions.setStyledTransition(clipB.id, {
      clipId: clipB.id,
      style: "angled_wipe",
      durationMs: 450,
      intensity: 0.85,
      colorHex: null,
      angleDeg: 45,
    });
    expect(mapTransitionStyleToLegacyKind("angled_wipe")).toBe("slide");
    expect(getProEditsState().styledTransitions[clipB.id]).toMatchObject({
      style: "angled_wipe",
      durationMs: 450,
      intensity: 0.85,
      angleDeg: 45,
    });

    // カット境界 (4000ms) をまたぐ調整クリップを作成し、フラッシュ・ブラー・光漏れ・グリッチ・ズーム・色調を調整
    const adj = proEditsStoreActions.addAdjustmentClip(3200, 1600, "境界フラッシュ調整");
    proEditsStoreActions.updateAdjustmentClip(adj.id, {
      flashIntensity: 0.75,
      gaussianBlurSigma: 6.5,
      lightLeakIntensity: 0.5,
      rgbGlitchPx: 8,
      zoom: 1.18,
      vignetteIntensity: 0.45,
      targetTrackIds: ["v1"],
      applyBelowTrackId: null,
      colorAdjustment: {
        exposure: 0.35,
        contrast: 0.2,
        saturation: 0.15,
        temperature: 0.1,
      },
    });
    const storedAdj = getProEditsState().adjustmentClips[0];
    expect(storedAdj.startMs).toBe(3200);
    expect(storedAdj.durationMs).toBe(1600);
    expect(storedAdj.flashIntensity).toBe(0.75);
    expect(storedAdj.vignetteIntensity).toBe(0.45);
    expect(storedAdj.targetTrackIds).toEqual(["v1"]);
    expect(storedAdj.applyBelowTrackId).toBeNull();
    expect(storedAdj.gaussianBlurSigma).toBe(6.5);
    expect(storedAdj.rgbGlitchPx).toBe(8);
    expect(storedAdj.zoom).toBe(1.18);

    // J/L カット: クリップ B (start=4000ms, dur=4000ms) に先行音 600ms・残響音 800ms を設定
    proEditsStoreActions.setAudioSplitEdit({
      clipId: clipB.id,
      audioLeadInMs: 600,
      audioTrailOutMs: 800,
      detached: false,
      detachedStartMs: null,
      detachedDurationMs: null,
      audioGainDb: 0,
      muted: false,
    });
    const resolvedWindow = resolveAudioSplitWindow(
      getProEditsState().audioSplitEdits[clipB.id],
      clipB,
    );
    expect(resolvedWindow).toEqual({
      startMs: 3400,
      durationMs: 5400,
      endMs: 8800,
      leadInMs: 600,
      trailOutMs: 800,
    });

    // スピードランプ: 加速→スロー プリセット適用後に区間速度を 0.25x〜4.0x の範囲で編集
    const ramp = proEditsStoreActions.applySpeedRampPreset(clipB.id, 4000, "fast_to_slow");
    expect(ramp.segments).toHaveLength(3);
    proEditsStoreActions.updateSpeedRampSegment(clipB.id, ramp.segments[0].id, {
      speed: 3.0,
    });
    proEditsStoreActions.updateSpeedRampSegment(clipB.id, ramp.segments[1].id, {
      speed: 0.1, // 0.25x にクランプされること
    });
    const updatedRamp = getProEditsState().speedRamps[clipB.id];
    expect(updatedRamp.segments[0].speed).toBe(3.0);
    expect(updatedRamp.segments[1].speed).toBe(0.25);
    const rampSummary = computeSpeedRampSummary(updatedRamp);
    expect(rampSummary.minSpeed).toBe(0.25);
    expect(rampSummary.maxSpeed).toBe(3.0);
    expect(rampSummary.outputDurationMs).toBeGreaterThan(4000);

    // 実 UI コンポーネント（MultiTrackTimeline / TimelineInspector 演出タブ＆クリップタブ）描画検証
    const studio = buildMockStudio(project, timeline, {
      selectedTrackId: "v1",
      selectedClipId: clipB.id,
      playheadMs: 4000,
    });

    const timelineHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(timelineHtml).toContain("+ マーカー (M)");
    expect(timelineHtml).toContain("ビート検出");
    expect(timelineHtml).toContain("+ 調整クリップ");
    expect(timelineHtml).toContain("ADJ 調整");
    expect(timelineHtml).toContain("境界フラッシュ調整");
    expect(timelineHtml).toContain(`jl-cut-bar-${clipB.id}`);
    expect(timelineHtml).toContain("J -600ms");
    expect(timelineHtml).toContain("L +800ms");
    expect(timelineHtml).toContain(`clip-speed-ramp-badge-${clipB.id}`);
    expect(timelineHtml).toContain("0.3–3.0x");
    expect(timelineHtml).toContain("角度ワイプ");

    const proTabHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio, initialTab: "pro" }),
    );
    expect(proTabHtml).toContain("pro-edits-inspector");
    expect(proTabHtml).toContain("11 種トランジション");
    expect(proTabHtml).toContain("ホイップズームイン");
    expect(proTabHtml).toContain("RGB グリッチ");
    expect(proTabHtml).toContain("フィルムバーン");
    expect(proTabHtml).toContain("角度ワイプ");
    expect(proTabHtml).toContain("境界フラッシュ調整");
    expect(proTabHtml).toContain("先行音 (J カット)");
    expect(proTabHtml).toContain("残響音 (L カット)");
    expect(proTabHtml).toContain("音声リンク解除（独立配置）");
    expect(proTabHtml).toContain("スピードランプ速度カーブ");
    expect(proTabHtml).toContain("加速→スロー");
    expect(proTabHtml).toContain("ハイパーラプス");

    // 既存クリップタブのトランジション選択肢も 11 種すべて対応していること
    const clipTabHtml = renderToStaticMarkup(
      createElement(TimelineInspector, { studio, initialTab: "clip" }),
    );
    for (const style of TRANSITION_STYLE_CATALOG) {
      expect(clipTabHtml).toContain(style.label);
    }
  });

  it("シナリオ 2: BGM ビート自動マーカー検出（BPM 推定・IPC 連携口・手動マーカー保持）とルーラースナップ", async () => {
    const { project, timeline } = await createSampleTimelineFixtures();

    // 手動マーカー（青）を 1250ms に追加
    const manual = proEditsStoreActions.addManualMarker(1250, "タイトル出現");
    expect(manual.kind).toBe("manual");
    expect(manual.colorHex).toBe(MANUAL_MARKER_COLOR);

    // 1. ローカル BPM グリッドフォールバックで 120 BPM（500ms 間隔）のビートマーカーを生成
    const gridSummary = await proEditsStoreActions.detectBeatsToMarkers({
      sourceName: "BGM Drive 120",
      durationMs: 4000,
      targetBpm: 120,
      replaceExistingBeats: true,
    });
    expect(gridSummary.mode).toBe("bpm_grid");
    expect(gridSummary.estimatedBpm).toBe(120);
    expect(gridSummary.beatCount).toBe(9); // 0, 500, 1000, ..., 4000

    const stateAfterGrid = getProEditsState();
    // 手動マーカーは消えずに保持され、ビートは 4 拍ごとに琥珀 / シアンで色分けされる
    expect(stateAfterGrid.markers.some((m) => m.id === manual.id)).toBe(true);
    const beatMarkers = stateAfterGrid.markers.filter((m) => m.kind === "beat");
    expect(beatMarkers[0].colorHex).toBe(BEAT_DOWNBEAT_COLOR);
    expect(beatMarkers[1].colorHex).toBe(BEAT_OFFBEAT_COLOR);
    expect(beatMarkers[4].colorHex).toBe(BEAT_DOWNBEAT_COLOR);

    // 2. Tauri IPC ブリッジ経由の detect_audio_beats_to_markers 接続口が優先されること
    let ipcCalled = false;
    proEditsStoreActions.setIpcBridge({
      async detectAudioBeatsToMarkers(req) {
        ipcCalled = true;
        expect(req.sourcePath).toBe("/media/bgm_drive.wav");
        return {
          estimatedBpm: 128.0,
          beatTimesMs: [0, 469, 938, 1406, 1875, 2344],
        };
      },
    });
    const ipcSummary = await proEditsStoreActions.detectBeatsToMarkers({
      projectId: project.id,
      sourcePath: "/media/bgm_drive.wav",
      sourceName: "BGM Drive 128",
      durationMs: 8000,
      replaceExistingBeats: true,
    });
    expect(ipcCalled).toBe(true);
    expect(ipcSummary.mode).toBe("tauri_ipc");
    expect(ipcSummary.estimatedBpm).toBe(128);
    expect(ipcSummary.beatCount).toBe(6);

    // 3. マーカーおよび調整クリップ端がマグネティックスナップ候補へ統合され、プレイヘッドが吸着すること
    proEditsStoreActions.addAdjustmentClip(2000, 1500, "サビ強調");
    const snapPoints = collectTimelineSnapPoints(
      timeline,
      0,
      getProEditsState().markers,
      getProEditsState().adjustmentClips,
    );
    expect(snapPoints).toContain(1250); // manual marker
    expect(snapPoints).toContain(1406); // detected beat marker
    expect(snapPoints).toContain(2000); // adjustment clip start
    expect(snapPoints).toContain(3500); // adjustment clip end

    const snappedToBeat = snapPlayheadToMarkersAndPoints(1380, snapPoints, 80, true);
    expect(snappedToBeat).toEqual({ snappedMs: 1406, guideMs: 1406 });

    const snappedDisabled = snapPlayheadToMarkersAndPoints(1380, snapPoints, 80, false);
    expect(snappedDisabled).toEqual({ snappedMs: 1380, guideMs: null });

    // 4. ルーラー上のマーカーピン・縦ガイドおよびインスペクタ BPM 表示の描画を確認
    const studio = buildMockStudio(project, timeline, { playheadMs: 1406 });
    const timelineHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(timelineHtml).toContain('data-marker-kind="manual"');
    expect(timelineHtml).toContain('data-marker-kind="beat"');
    expect(timelineHtml).toContain('data-marker-guide="beat"');
    expect(timelineHtml).toContain("タイトル出現");

    const inspectorHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, {
        studio,
        selectedClip: timeline.tracks[0].clips[0],
      }),
    );
    expect(inspectorHtml).toContain("128.0 BPM · 6 拍");
    expect(inspectorHtml).toContain("小節1 (1拍目)");
    expect(inspectorHtml).toContain("タイトル出現");
  });

  it("シナリオ 3: J/L カットの音声リンク解除（独立配置）とスピードランププリセット切替", () => {
    proEditsStoreActions.setAudioSplitEdit({
      clipId: "clip_detached",
      audioLeadInMs: 400,
      audioTrailOutMs: 500,
      detached: true,
      detachedStartMs: 2200,
      detachedDurationMs: 3600,
      audioGainDb: -3.5,
      muted: false,
    });
    const resolved = resolveAudioSplitWindow(getProEditsState().audioSplitEdits.clip_detached, {
      startMs: 4000,
      durationMs: 3000,
    });
    expect(resolved.startMs).toBe(2200);
    expect(resolved.durationMs).toBe(3600);
    expect(resolved.endMs).toBe(5800);

    const slowPreset = proEditsStoreActions.applySpeedRampPreset(
      "clip_detached",
      3000,
      "slow_to_normal",
    );
    expect(slowPreset.segments).toHaveLength(2);
    expect(slowPreset.segments[0].speed).toBe(0.5);

    const hyperPreset = proEditsStoreActions.applySpeedRampPreset(
      "clip_detached",
      3000,
      "hyperlapse",
    );
    expect(hyperPreset.segments).toHaveLength(3);
    expect(hyperPreset.segments[1].speed).toBe(3.5);

    proEditsStoreActions.addSpeedRampSegment("clip_detached", 3000);
    expect(getProEditsState().speedRamps.clip_detached.segments).toHaveLength(4);
  });

  it("シナリオ 4: 調整クリップの周辺減光(cos^4)・露出補正・対象トラック絞り込みがプレビュー画素とタイムライン同期へ反映され、表記も純日本語で統一される (Issue #424 / #427)", async () => {
    const { project, timeline } = await createSampleTimelineFixtures();

    // 1. 調整クリップを追加し、周辺減光 100% + 露出 +2.0 + V1 のみ対象に設定
    const adj = proEditsStoreActions.addAdjustmentClip(0, 2000, "全体ビネット調整");
    proEditsStoreActions.updateAdjustmentClip(adj.id, {
      vignetteIntensity: 1.0,
      colorAdjustment: {
        exposure: 2.0,
        contrast: 0,
        saturation: 0,
        temperature: 0,
      },
      targetTrackIds: ["v1"],
      applyBelowTrackId: null,
    });
    const stored = getProEditsState().adjustmentClips[0];

    // 2. cos^4 周辺減光の数式一致（中心=ほぼ100%、四隅=1 - 0.85 * 1.0 = 15% 近傍）
    const angle100 = vignetteAngleForIntensity(1.0);
    expect(Math.cos(angle100) ** 4).toBeCloseTo(0.15, 2);

    const w = 16;
    const h = 16;
    const uniformVignette = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < uniformVignette.length; i += 4) {
      uniformVignette[i] = 200;
      uniformVignette[i + 1] = 200;
      uniformVignette[i + 2] = 200;
      uniformVignette[i + 3] = 255;
    }
    applyVignetteCos4ToRgba(uniformVignette, w, h, 1.0);
    const centerIdx = (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4;
    const cornerIdx = 0;
    expect(uniformVignette[centerIdx]).toBeGreaterThanOrEqual(195);
    expect(uniformVignette[cornerIdx]).toBeLessThanOrEqual(40);
    expect(uniformVignette[cornerIdx]).toBeGreaterThanOrEqual(24);

    // 3. 露出 +2.0 + 周辺減光 100% 適用で画素が即座に変化すること
    const gradedBuf = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < gradedBuf.length; i += 4) {
      gradedBuf[i] = 120;
      gradedBuf[i + 1] = 120;
      gradedBuf[i + 2] = 120;
      gradedBuf[i + 3] = 255;
    }
    const beforeSnapshot = new Uint8ClampedArray(gradedBuf);
    const changed = applyAdjustmentClipToRgbaBuffer(gradedBuf, w, h, stored, 1.0);
    expect(changed).toBe(true);
    expect(gradedBuf).not.toEqual(beforeSnapshot);
    expect(gradedBuf[centerIdx]).toBeGreaterThan(150);

    // 4. トラック絞り込み評価: V1 のみ / V2 より下 / V2 のみ（V1 のみのときは未適用）
    expect(resolveAdjustmentTrackPlacement(stored, ["v1", "v2"], ["v1", "v2"])).toEqual({
      kind: "after_order",
      order: 0,
    });
    expect(
      resolveAdjustmentTrackPlacement(
        { targetTrackIds: [], applyBelowTrackId: "v2" },
        ["v1", "v2"],
        ["v1", "v2"],
      ),
    ).toEqual({ kind: "after_order", order: 0 });
    expect(
      resolveAdjustmentTrackPlacement(
        { targetTrackIds: ["v2"], applyBelowTrackId: null },
        ["v1", "v2"],
        ["v1"],
      ),
    ).toEqual({ kind: "none" });
    expect(
      resolveAdjustmentTrackPlacement(
        { targetTrackIds: ["v2"], applyBelowTrackId: null },
        ["v1", "v2"],
        ["v1", "v2"],
      ),
    ).toEqual({ kind: "isolated_orders", orders: [1] });

    // 5. Tauri IPC ブリッジが upsert / remove の返却タイムラインをコールバックへ即時同期する
    const syncedTimelines: TimelineSnapshotDto_Serialize[] = [];
    const updatedTimeline: TimelineSnapshotDto_Serialize = {
      ...timeline,
      revision: timeline.revision + 1,
    };
    const mockBackend = {
      upsertAdjustmentClip: vi.fn().mockResolvedValue(updatedTimeline),
      removeAdjustmentClip: vi.fn().mockResolvedValue({
        ...updatedTimeline,
        revision: updatedTimeline.revision + 1,
      }),
      setAudioSplitEdit: vi.fn(),
      removeAudioSplitEdit: vi.fn(),
      setClipSpeedRamp: vi.fn(),
      removeClipSpeedRamp: vi.fn(),
      setStyledTransition: vi.fn(),
      removeStyledTransition: vi.fn(),
      addTimelineMarker: vi.fn(),
      removeTimelineMarker: vi.fn(),
      detectAudioBeatsToMarkers: vi.fn(),
    };
    const bridge = createTauriProEditsIpcBridge(
      () => project.id,
      mockBackend,
      (tl) => syncedTimelines.push(tl),
    );
    await bridge.upsertAdjustmentClip?.(stored);
    await bridge.removeAdjustmentClip?.(stored.id);
    expect(syncedTimelines).toHaveLength(2);
    expect(syncedTimelines[0].revision).toBe(timeline.revision + 1);
    expect(syncedTimelines[1].revision).toBe(timeline.revision + 2);

    // 6. 表記統一 (Issue #427): タイムライン左側と同じ日本語トラック名＆日本語効果タグ
    const tags = summarizeAdjustmentEffects(stored, timeline.tracks);
    expect(tags).toContain("V1 メイン映像 のみ");
    expect(tags).toContain("周辺減光 100%");
    expect(tags).toContain("色調補正");
    expect(tags.join(" ")).not.toMatch(/Vignette|Grade|v1のみ/);

    const studio = buildMockStudio(project, timeline, { playheadMs: 500 });
    const inspectorHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, {
        studio,
        selectedClip: timeline.tracks[0].clips[0],
      }),
    );
    expect(inspectorHtml).toContain("V1 メイン映像");
    expect(inspectorHtml).toContain("V2 オーバーレイ");
    expect(inspectorHtml).not.toContain("Video 1 (Main)");
    expect(inspectorHtml).not.toContain("Video 2 (Overlay / PiP)");

    const timelineHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(timelineHtml).toContain("V1 メイン映像 のみ");
    expect(timelineHtml).toContain("周辺減光 100%");
    expect(timelineHtml).not.toContain("Vignette 100%");
    expect(timelineHtml).not.toContain("v1のみ");

    // 除外開始トラック（より下のみ）モードでも英語トラック名が露出しない
    proEditsStoreActions.updateAdjustmentClip(adj.id, {
      scopeMode: "below",
      targetTrackIds: [],
      applyBelowTrackId: "v2",
    });
    const belowHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, {
        studio,
        selectedClip: timeline.tracks[0].clips[0],
      }),
    );
    expect(belowHtml).toContain("V2 オーバーレイ より下");
    expect(belowHtml).not.toContain("Video 2 (Overlay / PiP)");

    // 7. Issue #437: 「指定トラックのみ」で V1 のチェックを先に外しても「すべての映像トラック」に戻らず、
    //    チェックボックスと案内を維持したまま V2 オーバーレイだけを選び直せること
    proEditsStoreActions.updateAdjustmentClip(adj.id, {
      scopeMode: "selected",
      targetTrackIds: ["v1"],
      applyBelowTrackId: null,
    });
    proEditsStoreActions.updateAdjustmentClip(adj.id, {
      scopeMode: "selected",
      targetTrackIds: [],
      applyBelowTrackId: null,
    });
    const clearedSpecific = getProEditsState().adjustmentClips[0];
    expect(resolveAdjustmentScopeMode(clearedSpecific)).toBe("selected");
    expect(clearedSpecific.targetTrackIds).toEqual([]);
    // 0 件選択の過渡状態で全トラック適用へ勝手に切り替わらず、プレビュー上は未適用（none）に留まる
    expect(resolveAdjustmentTrackPlacement(clearedSpecific, ["v1", "v2"], ["v1", "v2"])).toEqual({
      kind: "none",
    });
    expect(summarizeAdjustmentEffects(clearedSpecific, timeline.tracks)).toContain(
      "対象トラック未選択",
    );

    const clearedHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, {
        studio,
        selectedClip: timeline.tracks[0].clips[0],
      }),
    );
    expect(clearedHtml).toContain('<option value="selected" selected="">');
    expect(clearedHtml).toContain('aria-label="調整対象 V1 メイン映像"');
    expect(clearedHtml).toContain('aria-label="調整対象 V2 オーバーレイ"');
    expect(clearedHtml).toContain("適用する映像トラックを1つ以上選んでください");

    // そのまま V2 オーバーレイだけをチェックし直すと、V1 には掛からず V2 だけが対象になる
    proEditsStoreActions.updateAdjustmentClip(adj.id, {
      scopeMode: "selected",
      targetTrackIds: ["v2"],
      applyBelowTrackId: null,
    });
    const reselectedV2 = getProEditsState().adjustmentClips[0];
    expect(resolveAdjustmentScopeMode(reselectedV2)).toBe("selected");
    expect(resolveAdjustmentTrackPlacement(reselectedV2, ["v1", "v2"], ["v1"])).toEqual({
      kind: "none",
    });
    expect(resolveAdjustmentTrackPlacement(reselectedV2, ["v1", "v2"], ["v1", "v2"])).toEqual({
      kind: "isolated_orders",
      orders: [1],
    });
    const reselectedHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, {
        studio,
        selectedClip: timeline.tracks[0].clips[0],
      }),
    );
    expect(reselectedHtml).toContain('<option value="selected" selected="">');
    expect(reselectedHtml).not.toContain("適用する映像トラックを1つ以上選んでください");
    expect(summarizeAdjustmentEffects(reselectedV2, timeline.tracks)).toContain(
      "V2 オーバーレイ のみ",
    );

    // 明示的に「すべての映像トラック」へ戻した場合のみ after_all へ戻る
    proEditsStoreActions.updateAdjustmentClip(adj.id, {
      scopeMode: "all",
      targetTrackIds: [],
      applyBelowTrackId: null,
    });
    const allAgain = getProEditsState().adjustmentClips[0];
    expect(resolveAdjustmentScopeMode(allAgain)).toBe("all");
    expect(resolveAdjustmentTrackPlacement(allAgain, ["v1", "v2"], ["v1", "v2"])).toEqual({
      kind: "after_all",
    });
  });
});
