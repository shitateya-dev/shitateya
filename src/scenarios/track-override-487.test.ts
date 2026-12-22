import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { hydrateAdvancedEffectsFromTimeline } from "../features/timeline/advancedEffectsSync";
import { EffectsInspectorTab } from "../features/timeline/EffectsInspectorTab";
import {
  clipMotionTrackingActions,
  clipMotionTrackingStateToDto,
} from "../features/tracking/clipMotionTrackingStore";
import { MotionTrackingPanel } from "../features/tracking/MotionTrackingPanel";
import {
  applyManualOverridesToTrackPoints,
  buildSampleTrackingSequence,
  createDefaultFollowAttachment,
  evaluateTrackedPositionWithOverrides,
  type MotionTrackManualOverride,
  normalizeManualOverride,
  trackPathToKeyframes,
  trackRegionAcrossFrames,
} from "../features/tracking/motionTrackingMath";

afterEach(() => {
  clipMotionTrackingActions.resetAll();
});

describe("Issue #487: モーショントラッキングの部分区間手動補正（非破壊レイヤー・前後維持・元軌跡復帰・UI 統合）シナリオ", () => {
  it("シナリオ 1: 部分区間 [1000ms, 2000ms] の手動補正は前後を 100% 変えず区間内だけ位置を補正し、無効化・解除で原軌跡へ即復帰する", () => {
    const { frames, initialRegion } = buildSampleTrackingSequence({
      frameCount: 31,
      width: 320,
      height: 180,
      boxWidth: 24,
      boxHeight: 24,
      startX: 20,
      startY: 70,
      stepX: 6,
      stepY: 0,
      fps: 10,
    });
    const tracked = trackRegionAcrossFrames(frames, initialRegion, {
      direction: "forward",
      searchRadius: 20,
      fps: 10,
    });
    const originalSnapshot = tracked.points.map((pt) => ({ ...pt }));

    const midOverride = normalizeManualOverride({
      id: "ov_occluded_mid",
      startMs: 1000,
      endMs: 2000,
      offsetX: 34,
      offsetY: -26,
      mode: "relative_offset",
      keyframes: [],
      featherMs: 0,
      enabled: true,
      label: "隠れ区間補正",
    });

    const baseBefore = evaluateTrackedPositionWithOverrides(tracked.points, [], 300);
    const baseMid = evaluateTrackedPositionWithOverrides(tracked.points, [], 1500);
    const baseAfter = evaluateTrackedPositionWithOverrides(tracked.points, [], 2700);
    expect(baseBefore).not.toBeNull();
    expect(baseMid).not.toBeNull();
    expect(baseAfter).not.toBeNull();
    if (!baseBefore || !baseMid || !baseAfter) return;

    const ovBefore = evaluateTrackedPositionWithOverrides(tracked.points, [midOverride], 300);
    const ovMid = evaluateTrackedPositionWithOverrides(tracked.points, [midOverride], 1500);
    const ovAfter = evaluateTrackedPositionWithOverrides(tracked.points, [midOverride], 2700);
    expect(ovBefore).not.toBeNull();
    expect(ovMid).not.toBeNull();
    expect(ovAfter).not.toBeNull();
    if (!ovBefore || !ovMid || !ovAfter) return;

    // 補正区間より前 (0.3s) と後 (2.7s) は元の自動追跡と差分 0
    expect(ovBefore.dx).toBe(baseBefore.dx);
    expect(ovBefore.dy).toBe(baseBefore.dy);
    expect(ovAfter.dx).toBe(baseAfter.dx);
    expect(ovAfter.dy).toBe(baseAfter.dy);

    // 補正区間内 (1.5s) のみ指定オフセット (+34, -26) だけ移動
    expect(ovMid.dx).toBeCloseTo(baseMid.dx + 34, 6);
    expect(ovMid.dy).toBeCloseTo(baseMid.dy - 26, 6);
    expect(ovMid.centerX).toBeCloseTo(baseMid.centerX + 34, 6);
    expect(ovMid.centerY).toBeCloseTo(baseMid.centerY - 26, 6);

    // 非破壊: 元の points 配列は 1 要素も書き換わらない
    const evaluatedPoints = applyManualOverridesToTrackPoints(tracked.points, [midOverride]);
    expect(tracked.points).toEqual(originalSnapshot);
    expect(evaluatedPoints[15].dx).toBeCloseTo(originalSnapshot[15].dx + 34, 6);
    expect(evaluatedPoints[3].dx).toBe(originalSnapshot[3].dx);
    expect(evaluatedPoints[27].dx).toBe(originalSnapshot[27].dx);

    // 無効化 (enabled: false) すると再追跡なしで原軌跡へ完全復帰
    const disabledOverride: MotionTrackManualOverride = { ...midOverride, enabled: false };
    const disabledMid = evaluateTrackedPositionWithOverrides(
      tracked.points,
      [disabledOverride],
      1500,
    );
    expect(disabledMid?.dx).toBe(baseMid.dx);
    expect(disabledMid?.dy).toBe(baseMid.dy);

    // 絶対変位指定 + 区間内キーフレーム + フェザー境界（区間外は厳密に 0）
    const kfOverride = normalizeManualOverride({
      id: "ov_kf_abs",
      startMs: 1000,
      endMs: 2000,
      offsetX: 0,
      offsetY: 0,
      mode: "absolute_offset",
      keyframes: [
        { timeMs: 1000, offsetX: 60, offsetY: 0 },
        { timeMs: 1500, offsetX: 110, offsetY: -30 },
        { timeMs: 2000, offsetX: 140, offsetY: 0 },
      ],
      featherMs: 100,
      enabled: true,
      label: "キーフレーム絶対補正",
    });
    const justOutside = evaluateTrackedPositionWithOverrides(tracked.points, [kfOverride], 999);
    const baseJustOutside = evaluateTrackedPositionWithOverrides(tracked.points, [], 999);
    const kfMid = evaluateTrackedPositionWithOverrides(tracked.points, [kfOverride], 1500);
    expect(justOutside?.dx).toBe(baseJustOutside?.dx);
    expect(kfMid?.dx).toBeCloseTo(110, 6);
    expect(kfMid?.dy).toBeCloseTo(-30, 6);

    // キーフレーム焼き付けにも手動補正が反映される
    const baked = trackPathToKeyframes(tracked.points, {
      frameWidth: 320,
      frameHeight: 180,
      attachment: createDefaultFollowAttachment("caption"),
      regionSize: { width: 24, height: 24 },
      manualOverrides: [midOverride],
    });
    const bakedAt1500 = baked.positionX.find((kf) => kf.timeMs === 1500);
    expect(bakedAt1500?.pixelValue).toBeCloseTo(baseMid.dx + 34, 2);
  });

  it("シナリオ 2: ストア操作（追加・有効/無効・個別削除・全解除）とブラウザクライアント永続化・再水和で原軌跡と手動補正が独立往復できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Track_Override_Persistence_487",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#101114" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/moving_runner.mp4", "/media/heading_badge.png", "/media/arrow_pointer.png"],
    });

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "Runner V1", durationMs: 3000 }],
    });
    const tl = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v2",
      items: [{ assetId: added.addedAssets[1].id, name: "Heading V2", durationMs: 3000 }],
    });
    const v1Clip = tl.tracks.find((t) => t.id === "v1")?.clips[0];
    const v2Clip = tl.tracks.find((t) => t.id === "v2")?.clips[0];
    expect(v1Clip).toBeDefined();
    expect(v2Clip).toBeDefined();
    if (!v1Clip || !v2Clip) return;

    const trackedTl = await client.analyzeClipMotionTrack?.({
      projectId: project.id,
      clipId: v1Clip.id,
      region: { x: 100, y: 120, width: 80, height: 80 },
      refWidth: 1280,
      refHeight: 720,
      searchRadius: 24,
      attachment: {
        targetKind: "caption",
        targetClipId: v2Clip.id,
        offsetX: 0,
        offsetY: -40,
        scaleMultiplier: 1,
        blurRadiusPx: 0,
        mosaicBlockPx: 12,
        lockX: false,
        lockY: false,
      },
    });
    expect(trackedTl).toBeDefined();
    if (!trackedTl) return;

    hydrateAdvancedEffectsFromTimeline(trackedTl);
    const originalPoints = [
      ...(clipMotionTrackingActions.getClipState(v1Clip.id).lastTrackResult?.points ?? []),
    ];
    expect(originalPoints.length).toBeGreaterThan(5);

    // 手動補正区間を 2 件追加
    clipMotionTrackingActions.upsertClipManualOverride(v1Clip.id, {
      id: "ov_1",
      startMs: 1000,
      endMs: 2000,
      offsetX: 42,
      offsetY: -18,
      mode: "relative_offset",
      enabled: true,
    });
    const withOverrides = clipMotionTrackingActions.upsertClipManualOverride(v1Clip.id, {
      id: "ov_2",
      startMs: 2200,
      endMs: 2600,
      offsetX: -12,
      offsetY: 8,
      mode: "relative_offset",
      enabled: true,
    });
    expect(withOverrides.manualOverrides).toHaveLength(2);
    expect(withOverrides.lastTrackResult?.points).toEqual(originalPoints);

    // DTO 経由で永続化 → ストア初期化 → 再水和
    const dto = clipMotionTrackingStateToDto(withOverrides, { width: 1280, height: 720 });
    expect(dto?.motionTrack?.manualOverrides).toHaveLength(2);
    const savedTl = await client.setClipMotionTracking?.({
      projectId: project.id,
      clipId: v1Clip.id,
      motionTracking: dto,
    });
    expect(savedTl).toBeDefined();
    if (!savedTl) return;

    clipMotionTrackingActions.resetAll();
    hydrateAdvancedEffectsFromTimeline(savedTl);
    const hydrated = clipMotionTrackingActions.getClipState(v1Clip.id);
    expect(hydrated.lastTrackResult?.points).toEqual(originalPoints);
    expect(hydrated.manualOverrides).toHaveLength(2);
    expect(hydrated.manualOverrides[0].id).toBe("ov_1");
    expect(hydrated.manualOverrides[0].offsetX).toBe(42);

    // 無効化 → 個別削除 → 全解除しても原軌跡はそのまま残る
    clipMotionTrackingActions.toggleClipManualOverride(v1Clip.id, "ov_1", false);
    expect(clipMotionTrackingActions.getClipState(v1Clip.id).manualOverrides[0].enabled).toBe(
      false,
    );
    clipMotionTrackingActions.removeClipManualOverride(v1Clip.id, "ov_1");
    expect(clipMotionTrackingActions.getClipState(v1Clip.id).manualOverrides).toHaveLength(1);
    clipMotionTrackingActions.clearClipManualOverrides(v1Clip.id);
    const cleared = clipMotionTrackingActions.getClipState(v1Clip.id);
    expect(cleared.manualOverrides).toHaveLength(0);
    expect(cleared.lastTrackResult?.points).toEqual(originalPoints);
  });

  it("シナリオ 3: MotionTrackingPanel と EffectsInspectorTab が部分区間手動補正 UI・区間ハイライト帯・全解除ボタンを描画する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Track_Override_UI_487",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#101114" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/runner.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "Runner Clip", durationMs: 3000 }],
    });
    const v1Clip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(v1Clip).toBeDefined();
    if (!v1Clip) return;

    clipMotionTrackingActions.upsertClipManualOverride(v1Clip.id, {
      id: "ov_occluded",
      startMs: 1000,
      endMs: 2000,
      offsetX: 34,
      offsetY: -26,
      mode: "relative_offset",
      enabled: true,
    });

    const mockStudio = {
      project,
      timeline,
      playheadMs: 1500,
      analyzeClipStabilization: async () => timeline,
      analyzeClipMotionTrack: async () => timeline,
      setClipMotionTracking: async () => {},
      addClipEffect: async () => {},
      removeClipEffect: async () => {},
      upsertClipKeyframe: async () => {},
      updateSelectedClipTransform: async () => {},
    } as unknown as Parameters<typeof EffectsInspectorTab>[0]["studio"];

    const html = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: mockStudio,
        selectedClip: v1Clip,
        initialMotionTrackingOpen: true,
        initialMotionTrackingTab: "tracking",
      }),
    );

    expect(html).toContain('data-testid="tracking-manual-overrides-section"');
    expect(html).toContain("部分区間の手動補正");
    expect(html).toContain('data-testid="tracking-override-start-input"');
    expect(html).toContain('data-testid="tracking-override-end-input"');
    expect(html).toContain('data-override-mode="relative_offset"');
    expect(html).toContain('data-override-mode="absolute_offset"');
    expect(html).toContain('data-testid="tracking-add-override-button"');
    expect(html).toContain('data-testid="tracking-override-list"');
    expect(html).toContain('data-override-id="ov_occluded"');
    expect(html).toContain('data-testid="tracking-override-toggle-ov_occluded"');
    expect(html).toContain('data-testid="tracking-override-delete-ov_occluded"');
    expect(html).toContain('data-testid="tracking-clear-overrides-button"');
    expect(html).toContain("補正をすべて解除（元の追跡軌跡へ戻す）");
    expect(html).toContain('data-testid="tracking-override-band"');
    expect(html).toContain("手動補正 1区間");

    // 独立コンポーネント描画でも安全に空状態を表示する
    const emptyPanelHtml = renderToStaticMarkup(
      createElement(MotionTrackingPanel, {
        tab: "tracking",
        manualOverrides: [],
        clipDurationMs: 3000,
      }),
    );
    expect(emptyPanelHtml).toContain('data-testid="tracking-manual-overrides-section"');
    expect(emptyPanelHtml).toContain("0 / 0 区間有効");
    expect(emptyPanelHtml).not.toContain('data-testid="tracking-clear-overrides-button"');
  });
});
