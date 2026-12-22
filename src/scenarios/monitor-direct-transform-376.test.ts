import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_CLIP_TRANSFORM, DEFAULT_SUBTITLE_STYLE } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import {
  createMonitorOverlayPointerController,
  MonitorTransformOverlay,
} from "../features/timeline/MonitorTransformOverlay";
import {
  buildResetClipTransform,
  computeBodyMoveDrag,
  computeClipScreenBoundingBox,
  computeCornerScaleDrag,
  computeLetterboxedCanvasRect,
  computeRotationHandleDrag,
  computeSubtitleScreenBox,
  computeSubtitleVerticalDrag,
  evaluateClipTransformAtPlayhead,
  formatMonitorTransformHud,
} from "../features/timeline/monitorTransformMath";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
import type {
  ClipTransformDto,
  ProjectSnapshotDto_Serialize,
  SubtitleCueDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function makeVisualClip(
  overrides: Partial<TimelineClipDto_Serialize> = {},
): TimelineClipDto_Serialize {
  return {
    id: "clip_v1_hero",
    name: "Hero_4K_Take01.mp4",
    sourcePath: "/studio/hero_4k.mp4",
    startMs: 1000,
    durationMs: 6000,
    sourceInMs: 0,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    adjustment: {
      exposure: 0,
      contrast: 0,
      highlights: 0,
      shadows: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
    },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    muted: false,
    ...overrides,
  };
}

function makeSubtitleCue(overrides: Partial<SubtitleCueDto> = {}): SubtitleCueDto {
  return {
    id: "sub_intro_01",
    startMs: 500,
    endMs: 5000,
    text: "モニター上で直接ドラッグ調整",
    style: { ...DEFAULT_SUBTITLE_STYLE },
    ...overrides,
  };
}

function buildMonitorStudioStub(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  options: {
    playheadMs?: number;
    selectedClipId?: string | null;
    selectedTrackId?: string | null;
    selectedSubtitleCueId?: string | null;
    updateSelectedClipTransform?: (next: ClipTransformDto) => Promise<void>;
    upsertSubtitleCue?: (cue: SubtitleCueDto) => Promise<void>;
  } = {},
): StudioStateController {
  return {
    appInfo: {
      name: "Shitateya",
      version: "0.0.17",
      platform: "macos",
      supportedFormats: ["png", "jpg", "mp4"],
    },
    clientMode: "browser",
    project,
    timeline,
    workspace: "timeline",
    viewportWidth: 1280,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    syncStatus: { mcpReady: true, cliReady: true, liveSyncEnabled: true, projectRevision: 1 },
    mediaAssets: [],
    loadedImages: new Map(),
    selectedLayerId: null,
    selectedTrackId: options.selectedTrackId ?? "v1",
    selectedClipId: options.selectedClipId ?? null,
    selectedSubtitleCueId: options.selectedSubtitleCueId ?? null,
    playheadMs: options.playheadMs ?? 1500,
    isPlaying: false,
    loopPlayback: false,
    previewScale: "full",
    monitorAspectId: "landscape_16_9",
    showSafeGuides: false,
    showBeforeSplit: false,
    timelineZoomPxPerSec: 80,
    snapEnabled: true,
    activeTool: "select",
    brushSizePx: 24,
    brushColorHex: "#38bdf8",
    brushHardness: 0.7,
    setWorkspace: () => {},
    setPlayheadMs: () => {},
    stepFrames: () => {},
    setIsPlaying: () => {},
    setLoopPlayback: () => {},
    setPreviewScale: () => {},
    setMonitorAspectId: () => {},
    setShowSafeGuides: () => {},
    setShowBeforeSplit: () => {},
    setTimelineZoomPxPerSec: () => {},
    setSnapEnabled: () => {},
    setActiveTool: () => {},
    setBrushSizePx: () => {},
    setBrushColorHex: () => {},
    setBrushHardness: () => {},
    setSelectedLayerId: () => {},
    selectTimelineClip: () => {},
    setSelectedTrackId: () => {},
    setSelectedSubtitleCueId: () => {},
    updateSelectedClipTransform: options.updateSelectedClipTransform ?? (async () => {}),
    upsertSubtitleCue: options.upsertSubtitleCue ?? (async () => {}),
  } as unknown as StudioStateController;
}

describe("Issue #376 Slice A: プログラムモニター直接変形ハンドル＆字幕上下ドラッグシナリオ", () => {
  it("シナリオ 1: クリップ本体ドラッグで位置(panX/panY)が正確に更新され、中央しきい値内では磁気スナップと中央ガイドが点灯する（キーフレーム評価にも対応）", () => {
    const canvasRect = { width: 800, height: 450 };

    // 1. 通常ドラッグ (+160px, -90px) -> panX = +0.2, panY = -0.2 (+384px, -216px in 1920x1080)
    const freeMove = computeBodyMoveDrag({
      startPanX: 0,
      startPanY: 0,
      deltaXPx: 160,
      deltaYPx: -90,
      canvasRect,
      frameWidth: 1920,
      frameHeight: 1080,
    });
    expect(freeMove.panX).toBeCloseTo(0.2, 4);
    expect(freeMove.panY).toBeCloseTo(-0.2, 4);
    expect(freeMove.snapX).toBe(false);
    expect(freeMove.snapY).toBe(false);
    expect(freeMove.offsetXPx).toBe(384);
    expect(freeMove.offsetYPx).toBe(-216);
    expect(
      formatMonitorTransformHud({
        kind: "move",
        offsetXPx: freeMove.offsetXPx,
        offsetYPx: freeMove.offsetYPx,
        snapX: false,
        snapY: false,
      }),
    ).toBe("位置 X: +384px, Y: -216px");

    // 2. 中央付近への引き戻し（しきい値 0.025 未満）で (0, 0) へ磁気スナップ＋ガイド点灯
    const snappedMove = computeBodyMoveDrag({
      startPanX: 0.2,
      startPanY: -0.2,
      deltaXPx: -152, // rawPanX = 0.2 - 0.19 = +0.01 < 0.025
      deltaYPx: 86, // rawPanY = -0.2 + 0.1911 = -0.0089 < 0.025
      canvasRect,
      frameWidth: 1920,
      frameHeight: 1080,
    });
    expect(snappedMove.panX).toBe(0);
    expect(snappedMove.panY).toBe(0);
    expect(snappedMove.snapX).toBe(true);
    expect(snappedMove.snapY).toBe(true);
    expect(snappedMove.offsetXPx).toBe(0);
    expect(snappedMove.offsetYPx).toBe(0);

    // 3. Alt キー相当（disableSnap: true）では中央付近でも微小位置を維持する
    const unsnappedMove = computeBodyMoveDrag({
      startPanX: 0,
      startPanY: 0,
      deltaXPx: 8,
      deltaYPx: -5,
      canvasRect,
      disableSnap: true,
    });
    expect(unsnappedMove.snapX).toBe(false);
    expect(unsnappedMove.snapY).toBe(false);
    expect(unsnappedMove.panX).toBeCloseTo(0.01, 4);

    // 4. キーフレーム付きクリップでは playheadMs の補間値を境界ボックス計算に反映する
    const keyframedClip = makeVisualClip({
      startMs: 1000,
      keyframes: [
        { id: "kf_1", property: "pan_x", timeMs: 0, value: 0, easing: "linear" },
        { id: "kf_2", property: "pan_x", timeMs: 2000, value: 0.4, easing: "linear" },
        { id: "kf_3", property: "zoom", timeMs: 0, value: 0.5, easing: "linear" },
        { id: "kf_4", property: "zoom", timeMs: 2000, value: 1.5, easing: "linear" },
      ],
    });
    const evaluatedMid = evaluateClipTransformAtPlayhead(keyframedClip, 2000);
    expect(evaluatedMid.panX).toBeCloseTo(0.2, 3);
    expect(evaluatedMid.zoom).toBeCloseTo(1.0, 3);
    expect(evaluatedMid.isKeyframed.panX).toBe(true);
    expect(evaluatedMid.isKeyframed.zoom).toBe(true);

    const midBox = computeClipScreenBoundingBox(canvasRect, evaluatedMid);
    expect(midBox.centerX).toBeCloseTo(400 + 800 * 0.2, 1);
    expect(midBox.centerY).toBeCloseTo(225, 1);

    // 5. ピラーボックス（横長ステージ内の 16:9 映像領域）でも映像実枠に一致する境界ボックスを算出する
    const pillarboxed = computeLetterboxedCanvasRect(724, 270, 1920, 1080);
    expect(pillarboxed.width).toBeCloseTo(480, 1);
    expect(pillarboxed.height).toBeCloseTo(270, 1);
    expect(pillarboxed.left).toBeCloseTo(122, 1);
    const letterBox = computeClipScreenBoundingBox(pillarboxed, {
      panX: 0,
      panY: 0,
      zoom: 1,
      rotationDeg: 0,
    });
    expect(letterBox.left).toBeCloseTo(122, 1);
    expect(letterBox.width).toBeCloseTo(480, 1);
  });

  it("シナリオ 2: 四隅ハンドル(NW/NE/SW/SE)ドラッグで中心位置をずらさず均等拡大縮小(1.0 -> ~1.5)し、安全範囲(0.1..5.0)に収める", () => {
    const canvasRect = { width: 800, height: 450 };
    const startBox = computeClipScreenBoundingBox(canvasRect, {
      panX: 0.1,
      panY: -0.05,
      zoom: 1.0,
      rotationDeg: 0,
    });
    const center = { x: startBox.centerX, y: startBox.centerY };

    // SE コーナーを中心から 1.5 倍の位置へ外向きドラッグ
    const startCorner = startBox.corners.se;
    const draggedCorner = {
      x: center.x + (startCorner.x - center.x) * 1.5,
      y: center.y + (startCorner.y - center.y) * 1.5,
    };
    const scaleUp = computeCornerScaleDrag({
      startZoom: 1.0,
      boxCenter: center,
      startPointer: startCorner,
      currentPointer: draggedCorner,
    });
    expect(scaleUp.zoom).toBeCloseTo(1.5, 2);
    expect(scaleUp.scalePercent).toBe(150);

    // 拡大後もボックス中心 (centerX, centerY) は一切ドリフトしない
    const scaledBox = computeClipScreenBoundingBox(canvasRect, {
      panX: 0.1,
      panY: -0.05,
      zoom: scaleUp.zoom,
      rotationDeg: 0,
    });
    expect(scaledBox.centerX).toBeCloseTo(startBox.centerX, 2);
    expect(scaledBox.centerY).toBeCloseTo(startBox.centerY, 2);

    // 極端な縮小・拡大も [0.1, 5.0] へ安全にクランプされる
    const minClamped = computeCornerScaleDrag({
      startZoom: 0.5,
      boxCenter: center,
      startPointer: startCorner,
      currentPointer: { x: center.x + 1, y: center.y + 1 },
    });
    expect(minClamped.zoom).toBe(0.1);

    const maxClamped = computeCornerScaleDrag({
      startZoom: 2.0,
      boxCenter: center,
      startPointer: startCorner,
      currentPointer: {
        x: center.x + (startCorner.x - center.x) * 10,
        y: center.y + (startCorner.y - center.y) * 10,
      },
    });
    expect(maxClamped.zoom).toBe(5.0);
  });

  it("シナリオ 3: 上部回転ハンドルドラッグで滑らかに回転し、Shift キー併用時は正確に 15° 刻みへスナップする", () => {
    const center = { x: 400, y: 225 };
    // 真上 (0° 位置: angle = -90°) から時計回りに約 23° 回転したポインタ座標
    const startPointer = { x: 400, y: 125 };
    const rad23 = ((23 - 90) * Math.PI) / 180;
    const pointerAt23 = {
      x: center.x + Math.cos(rad23) * 100,
      y: center.y + Math.sin(rad23) * 100,
    };

    const freeRotate = computeRotationHandleDrag({
      startRotationDeg: 0,
      boxCenter: center,
      startPointer,
      currentPointer: pointerAt23,
      shiftKey: false,
    });
    expect(freeRotate.snapped).toBe(false);
    expect(freeRotate.rotationDeg).toBeCloseTo(23, 0);

    // Shift 併用で 23° -> 最も近い 15° 刻み (30°) へ正確にスナップ
    const snapped30 = computeRotationHandleDrag({
      startRotationDeg: 0,
      boxCenter: center,
      startPointer,
      currentPointer: pointerAt23,
      shiftKey: true,
    });
    expect(snapped30.snapped).toBe(true);
    expect(snapped30.rotationDeg).toBe(30);

    // 反時計回り -11° は Shift 併用で -15° へスナップ
    const radNeg11 = ((-11 - 90) * Math.PI) / 180;
    const snappedNeg15 = computeRotationHandleDrag({
      startRotationDeg: 0,
      boxCenter: center,
      startPointer,
      currentPointer: {
        x: center.x + Math.cos(radNeg11) * 100,
        y: center.y + Math.sin(radNeg11) * 100,
      },
      shiftKey: true,
    });
    expect(snappedNeg15.snapped).toBe(true);
    expect(snappedNeg15.rotationDeg).toBe(-15);
    expect(
      formatMonitorTransformHud({
        kind: "rotate",
        rotationDeg: snappedNeg15.rotationDeg,
        snapped: true,
      }),
    ).toBe("回転: -15° (15°)");
  });

  it("シナリオ 4: モニター上の字幕オーバーレイを直接上下ドラッグすると offsetY が滑らかに更新され、中央(50%)スナップと安全範囲を維持する", async () => {
    const canvasRect = { width: 800, height: 450 };
    const cue = makeSubtitleCue({
      style: { ...DEFAULT_SUBTITLE_STYLE, position: "bottom", offsetY: 0 },
    });

    // 初期位置 (bottom: 92% 基準) のスクリーンボックス算出
    const initialBox = computeSubtitleScreenBox(cue, canvasRect, 1500);
    expect(initialBox.normalizedY).toBeGreaterThan(0.75);
    expect(initialBox.width).toBeGreaterThan(80);
    expect(initialBox.height).toBeGreaterThan(20);

    // 上へ 45px (-10%) ドラッグ -> offsetY = -0.10, normalizedY = 0.82 (Y 82%)
    const draggedUp = computeSubtitleVerticalDrag({
      cue,
      startOffsetY: 0,
      deltaYPx: -45,
      canvasRect,
    });
    expect(draggedUp.offsetY).toBeCloseTo(-0.1, 3);
    expect(draggedUp.verticalPercent).toBe(82);
    expect(draggedUp.snapCenterY).toBe(false);
    expect(
      formatMonitorTransformHud({
        kind: "subtitle",
        verticalPercent: draggedUp.verticalPercent,
        snapCenterY: false,
      }),
    ).toBe("字幕位置: Y 82%");

    // 画面中央付近 (50%) へドラッグすると中央スナップする
    const draggedCenter = computeSubtitleVerticalDrag({
      cue,
      startOffsetY: 0,
      deltaYPx: -186, // 0.92 - 186/450 = 0.5067 -> within 0.025 of 0.50
      canvasRect,
    });
    expect(draggedCenter.snapCenterY).toBe(true);
    expect(draggedCenter.verticalPercent).toBe(50);
    expect(draggedCenter.offsetY).toBeCloseTo(-0.42, 3);

    // 画面外へ大きくドラッグしても Rust 検証範囲 [-1.0, 1.0] の内側に収まる
    const clampedTop = computeSubtitleVerticalDrag({
      cue,
      startOffsetY: 0,
      deltaYPx: -900,
      canvasRect,
    });
    expect(clampedTop.offsetY).toBeGreaterThanOrEqual(-0.88);
    expect(clampedTop.offsetY).toBeLessThanOrEqual(0.88);

    // Browser Studio Client への永続化まで疎通確認
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Subtitle_Direct_Drag_376",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const baseTimeline = await client.getTimeline(project.id);
    const subtitleTrackId = baseTimeline.tracks.find((t) => t.kind === "subtitle")?.id ?? "sub1";
    const updatedCue: SubtitleCueDto = {
      ...cue,
      style: { ...cue.style, offsetY: draggedUp.offsetY },
    };
    const nextTimeline = await client.upsertSubtitleCue({
      projectId: project.id,
      trackId: subtitleTrackId,
      cue: updatedCue,
    });
    const persisted = nextTimeline.tracks
      .find((t) => t.kind === "subtitle")
      ?.subtitleCues.find((item) => item.id === cue.id);
    expect(persisted?.style.offsetY).toBeCloseTo(-0.1, 3);
  });

  it("シナリオ 5: MonitorTransformOverlay と ProgramMonitor が全ハンドル・トグルを描画し、pointerdown→pointermove→pointerup で変形と字幕位置をコールバックへ確定反映する", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "Monitor_Transform_Overlay_376",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: created.id,
      paths: ["/studio/hero_4k.mp4"],
    });
    let timeline = await client.appendMediaClips({
      projectId: created.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 5000 }],
      placementMode: "append",
    });
    const subtitleTrackId = timeline.tracks.find((t) => t.kind === "subtitle")?.id ?? "sub1";
    const subtitleCue = makeSubtitleCue({ startMs: 0, endMs: 4000 });
    timeline = await client.upsertSubtitleCue({
      projectId: created.id,
      trackId: subtitleTrackId,
      cue: subtitleCue,
    });

    const selectedClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(selectedClip).toBeDefined();
    if (!selectedClip) return;

    // 1. ProgramMonitor 描画に「画面上で直接変形」トグル・シアン枠・4隅ハンドル・回転ハンドル・字幕ドラッグ枠が含まれる
    const studio = buildMonitorStudioStub(added.project, timeline, {
      playheadMs: 1200,
      selectedClipId: selectedClip.id,
      selectedTrackId: "v1",
    });
    const monitorHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(monitorHtml).toContain('data-testid="monitor-direct-transform-toggle"');
    expect(monitorHtml).toContain("画面上で直接変形");
    expect(monitorHtml).toContain('data-testid="monitor-transform-overlay"');
    expect(monitorHtml).toContain('data-testid="monitor-transform-bbox"');
    expect(monitorHtml).toContain("#38bdf8");
    expect(monitorHtml).toContain('data-testid="monitor-transform-handle-nw"');
    expect(monitorHtml).toContain('data-testid="monitor-transform-handle-ne"');
    expect(monitorHtml).toContain('data-testid="monitor-transform-handle-sw"');
    expect(monitorHtml).toContain('data-testid="monitor-transform-handle-se"');
    expect(monitorHtml).toContain('data-testid="monitor-transform-handle-rotate"');
    expect(monitorHtml).toContain('data-testid="monitor-transform-pivot"');
    expect(monitorHtml).toContain('data-testid="monitor-subtitle-drag-handle"');

    // 2. MonitorTransformOverlay 単体マウント（disabled 時は描画しない）
    const disabledHtml = renderToStaticMarkup(
      createElement(MonitorTransformOverlay, {
        enabled: false,
        canvasRect: { width: 800, height: 450 },
        frameWidth: 1920,
        frameHeight: 1080,
        playheadMs: 1200,
        selectedClip,
        activeSubtitleCues: [subtitleCue],
        onCommitClipTransform: () => {},
        onCommitSubtitleCue: () => {},
      }),
    );
    expect(disabledHtml).toBe("");

    // 3. pointerdown -> pointermove -> pointerup ライフサイクルでクリップ移動・四隅リサイズ・Shift回転・字幕上下移動・ダブルクリックリセットを完走
    const committedTransforms: ClipTransformDto[] = [];
    const committedSubtitles: SubtitleCueDto[] = [];
    const onPreviewClipTransform = vi.fn();
    let currentClip = selectedClip;

    const controller = createMonitorOverlayPointerController({
      getContext: () => ({
        canvasRect: { width: 800, height: 450 },
        frameWidth: 1920,
        frameHeight: 1080,
        playheadMs: 1200,
        selectedClip: currentClip,
      }),
      onPreviewClipTransform,
      onCommitClipTransform: async (next) => {
        committedTransforms.push(next);
        timeline = await client.updateClipTransform({
          projectId: created.id,
          trackId: "v1",
          clipId: currentClip.id,
          transform: next,
        });
        currentClip = timeline.tracks.find((t) => t.id === "v1")?.clips[0] ?? currentClip;
      },
      onCommitSubtitleCue: async (nextCue) => {
        committedSubtitles.push(nextCue);
        timeline = await client.upsertSubtitleCue({
          projectId: created.id,
          trackId: subtitleTrackId,
          cue: nextCue,
        });
      },
      liveCommitIntervalMs: 10_000,
    });

    // Body drag move
    controller.startClipDrag("move", { x: 400, y: 225 });
    const movedSession = controller.moveDrag({ x: 480, y: 180 });
    expect(movedSession?.hudText).toContain("位置 X: +192px, Y: -108px");
    controller.endDrag();
    expect(committedTransforms.at(-1)?.panX).toBeCloseTo(0.1, 3);
    expect(committedTransforms.at(-1)?.panY).toBeCloseTo(-0.1, 3);
    expect(onPreviewClipTransform).toHaveBeenCalled();

    // Corner SE resize drag (1.0 -> ~1.5)
    const boxBeforeScale = computeClipScreenBoundingBox(
      { width: 800, height: 450 },
      evaluateClipTransformAtPlayhead(currentClip, 1200),
    );
    controller.startClipDrag("se", boxBeforeScale.corners.se);
    controller.moveDrag({
      x: boxBeforeScale.centerX + (boxBeforeScale.corners.se.x - boxBeforeScale.centerX) * 1.5,
      y: boxBeforeScale.centerY + (boxBeforeScale.corners.se.y - boxBeforeScale.centerY) * 1.5,
    });
    controller.endDrag();
    expect(committedTransforms.at(-1)?.zoom).toBeCloseTo(1.5, 2);

    // Rotation handle drag with Shift snap (+45°)
    const boxBeforeRot = computeClipScreenBoundingBox(
      { width: 800, height: 450 },
      evaluateClipTransformAtPlayhead(currentClip, 1200),
    );
    const startRotPtr = { x: boxBeforeRot.centerX, y: boxBeforeRot.centerY - 120 };
    const rad42 = ((42 - 90) * Math.PI) / 180;
    controller.startClipDrag("rotate", startRotPtr);
    const rotSession = controller.moveDrag(
      {
        x: boxBeforeRot.centerX + Math.cos(rad42) * 120,
        y: boxBeforeRot.centerY + Math.sin(rad42) * 120,
      },
      { shiftKey: true },
    );
    expect(rotSession?.hudText).toBe("回転: +45° (15°)");
    controller.endDrag();
    expect(committedTransforms.at(-1)?.rotationDeg).toBe(45);

    // Subtitle vertical drag
    controller.startSubtitleDrag(subtitleCue, { x: 400, y: 400 });
    const subSession = controller.moveDrag({ x: 400, y: 355 });
    expect(subSession?.hudText).toBe("字幕位置: Y 82%");
    controller.endDrag();
    expect(committedSubtitles.at(-1)?.style.offsetY).toBeCloseTo(-0.1, 3);

    // Double-click center pivot reset (0, 0, 100%, 0°), preserving opacity & crop
    const resetResult = controller.resetSelectedClip();
    expect(resetResult).toEqual(buildResetClipTransform(currentClip.transform));
    expect(resetResult?.panX).toBe(0);
    expect(resetResult?.panY).toBe(0);
    expect(resetResult?.zoom).toBe(1);
    expect(resetResult?.rotationDeg).toBe(0);
    expect(resetResult?.opacity).toBe(1);
  });

  it("シナリオ 6 (Issue #387): 回転・拡大・画面端へのはみ出し移動を行っても操作枠ポリゴンの4内角は常に 90.0° ± 0.1° の厳密な長方形を維持し、SVG が境界で自然クリップされる", () => {
    const computeInnerAnglesDeg = (pts: readonly { x: number; y: number }[]): number[] =>
      pts.map((curr, idx) => {
        const prev = pts[(idx + pts.length - 1) % pts.length];
        const next = pts[(idx + 1) % pts.length];
        const v1x = prev.x - curr.x;
        const v1y = prev.y - curr.y;
        const v2x = next.x - curr.x;
        const v2y = next.y - curr.y;
        const dot = v1x * v2x + v1y * v2y;
        const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
        const cos = Math.max(-1, Math.min(1, dot / Math.max(1e-9, mag)));
        return (Math.acos(cos) * 180) / Math.PI;
      });

    const cases = [
      // Issue #387 要件ケース: rotation = 25°, posX = +0.4, posY = -0.35 (1280x720 相当キャンバス)
      {
        label: "720p rotated off-edge",
        canvasRect: computeLetterboxedCanvasRect(680, 320, 1920, 1080),
        transform: { panX: 0.4, panY: -0.35, zoom: 1.0, rotationDeg: 25 },
      },
      // Issue #387 実測ケース: 1920x1080 / zoom 0.83 / pan (+0.07, +0.06) / rot +20°
      {
        label: "1080p rotated near-edge",
        canvasRect: computeLetterboxedCanvasRect(1120, 560, 1920, 1080),
        transform: { panX: 0.07, panY: 0.06, zoom: 0.83, rotationDeg: 20 },
      },
      // 縦長 9:16 キャンバス + 拡大 + 負回転
      {
        label: "9:16 portrait zoomed & rotated",
        canvasRect: computeLetterboxedCanvasRect(680, 360, 1080, 1920),
        transform: { panX: -0.28, panY: 0.32, zoom: 1.45, rotationDeg: -35 },
      },
    ];

    for (const tc of cases) {
      const box = computeClipScreenBoundingBox(tc.canvasRect, tc.transform);
      const mathAngles = computeInnerAnglesDeg([
        box.corners.nw,
        box.corners.ne,
        box.corners.se,
        box.corners.sw,
      ]);
      for (const angle of mathAngles) {
        expect(Math.abs(angle - 90)).toBeLessThanOrEqual(0.1);
      }

      // visualCorners も個別クランプせず剛体長方形を保持する
      expect(box.visualCorners).toEqual(box.corners);

      // 回転ハンドルは画面外へ飛ばず操作可能なステージ内に収まる
      const stageW = (tc.canvasRect.left ?? 0) * 2 + tc.canvasRect.width;
      const stageH = (tc.canvasRect.top ?? 0) * 2 + tc.canvasRect.height;
      expect(box.rotateHandle.x).toBeGreaterThanOrEqual(0);
      expect(box.rotateHandle.x).toBeLessThanOrEqual(stageW);
      expect(box.rotateHandle.y).toBeGreaterThanOrEqual(0);
      expect(box.rotateHandle.y).toBeLessThanOrEqual(stageH);

      // 実レンダリングされた SVG polygon の頂点座標でも4内角が 90.0° ± 0.1° かつ overflow="hidden"
      const clip = makeVisualClip({
        transform: { ...DEFAULT_CLIP_TRANSFORM, ...tc.transform },
      });
      const html = renderToStaticMarkup(
        createElement(MonitorTransformOverlay, {
          enabled: true,
          canvasRect: tc.canvasRect,
          frameWidth: 1920,
          frameHeight: 1080,
          playheadMs: 1500,
          selectedClip: clip,
          activeSubtitleCues: [],
          onCommitClipTransform: () => {},
          onCommitSubtitleCue: () => {},
        }),
      );
      expect(html).toContain('overflow="hidden"');
      const polyMatch = html.match(/data-testid="monitor-transform-bbox"[^>]*points="([^"]+)"/);
      expect(polyMatch).not.toBeNull();
      const domPoints = (polyMatch?.[1] ?? "")
        .trim()
        .split(/\s+/)
        .map((pair) => {
          const [xStr, yStr] = pair.split(",");
          return { x: Number(xStr), y: Number(yStr) };
        });
      expect(domPoints).toHaveLength(4);
      const domAngles = computeInnerAnglesDeg(domPoints);
      for (const angle of domAngles) {
        expect(Math.abs(angle - 90)).toBeLessThanOrEqual(0.1);
      }
    }
  });
});
