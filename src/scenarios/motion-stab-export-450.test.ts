import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { hydrateAdvancedEffectsFromTimeline } from "../features/timeline/advancedEffectsSync";
import { EffectsInspectorTab } from "../features/timeline/EffectsInspectorTab";
import { auditExportEffectParity } from "../features/topbar/exportParityAudit";
import {
  clipMotionTrackingActions,
  getClipMotionTrackingStoreSnapshot,
} from "../features/tracking/clipMotionTrackingStore";

describe("Issue #450: 手ブレ補正・被写体追従（モザイク・オーバーレイピン留め）の永続化・書き出しパリティ・UI 同期シナリオ", () => {
  beforeEach(() => {
    clipMotionTrackingActions.resetAll();
  });

  it("シナリオ 1: 実映像解析 IPC (手ブレ補正 / 被写体追従) とピン留め設定がブラウザクライアント永続化・再水和で完全往復できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Motion_Stab_Persistence_450",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#101114" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/shaky_handheld.mp4", "/media/v2_badge.png"],
    });

    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "Shaky Clip V1", durationMs: 1500 }],
    });
    const tlWithV2 = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v2",
      items: [{ assetId: added.addedAssets[1].id, name: "Badge Overlay V2", durationMs: 1500 }],
    });

    const v1Clip = tlWithV2.tracks.find((t) => t.id === "v1")?.clips[0];
    const v2Clip = tlWithV2.tracks.find((t) => t.id === "v2")?.clips[0];
    expect(v1Clip).toBeDefined();
    expect(v2Clip).toBeDefined();
    if (!v1Clip || !v2Clip) return;

    const stabTl = await client.analyzeClipStabilization?.({
      projectId: project.id,
      clipId: v1Clip.id,
      mode: "perspective",
      smoothingKernel: "gaussian",
      strength: 80,
      cameraLock: false,
      autoCrop: true,
      maxZoom: 1.4,
    });
    expect(stabTl).toBeDefined();
    if (!stabTl) return;

    const trackedTl = await client.analyzeClipMotionTrack?.({
      projectId: project.id,
      clipId: v1Clip.id,
      region: { x: 120, y: 180, width: 96, height: 96 },
      refWidth: 1280,
      refHeight: 720,
      searchRadius: 24,
      attachment: {
        targetKind: "sticker_image",
        targetClipId: v2Clip.id,
        offsetX: 12,
        offsetY: -8,
        scaleMultiplier: 1.15,
        blurRadiusPx: 14,
        mosaicBlockPx: 12,
        lockX: false,
        lockY: false,
      },
    });
    expect(trackedTl).toBeDefined();
    if (!trackedTl) return;

    const pinnedTl = await client.setClipMotionTracking?.({
      projectId: project.id,
      clipId: v2Clip.id,
      motionTracking: {
        stabilization: null,
        motionTrack: null,
        pin: {
          sourceClipId: v1Clip.id,
          offsetX: 12,
          offsetY: -8,
          lockX: false,
          lockY: false,
        },
      },
    });
    expect(pinnedTl).toBeDefined();
    if (!pinnedTl) return;

    // ストアをリセットしてからタイムラインスナップショットから再水和
    clipMotionTrackingActions.resetAll();
    expect(clipMotionTrackingActions.hasClipState(v1Clip.id)).toBe(false);

    hydrateAdvancedEffectsFromTimeline(pinnedTl);
    const hydratedV1 = clipMotionTrackingActions.getClipState(v1Clip.id);
    const hydratedV2 = clipMotionTrackingActions.getClipState(v2Clip.id);

    expect(hydratedV1.stabilizationApplied).toBe(true);
    expect(hydratedV1.stabilization.strength).toBe(80);
    expect(hydratedV1.cameraSamples.length).toBeGreaterThan(10);
    expect(hydratedV1.lastStabilizationResult?.appliedZoom).toBeGreaterThan(1);
    expect(hydratedV1.lastTrackResult?.points.length).toBeGreaterThan(5);
    expect(hydratedV1.attachment.targetKind).toBe("sticker_image");
    expect(hydratedV1.attachment.targetClipId).toBe(v2Clip.id);
    expect(hydratedV2.pin?.sourceClipId).toBe(v1Clip.id);
    expect(hydratedV2.pin?.offsetX).toBe(12);
  });

  it("シナリオ 2: ExportModal のパリティ監査が手ブレ補正・被写体追従を書き出し反映済と報告し未反映警告を出さない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Motion_Stab_Parity_Audit_450",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#101114" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/handheld_v1.mp4"],
    });
    const tl = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "Handheld V1", durationMs: 2000 }],
    });
    const clip = tl.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(clip).toBeDefined();
    if (!clip) return;

    const updatedTl = await client.analyzeClipStabilization?.({
      projectId: project.id,
      clipId: clip.id,
      strength: 75,
      autoCrop: true,
      maxZoom: 1.35,
    });
    expect(updatedTl).toBeDefined();
    if (!updatedTl) return;

    hydrateAdvancedEffectsFromTimeline(updatedTl);
    const report = auditExportEffectParity({
      projectId: project.id,
      timeline: updatedTl,
      clipMotionTrackingSnapshot: getClipMotionTrackingStoreSnapshot(),
    });

    expect(report.hasUnexportedEffects).toBe(false);
    expect(report.summaryJa).toContain("使用中の演出はすべて書き出し動画に反映されます");
    const item = report.activeBackedItems.find((e) => e.id === "motion_tracking_stabilization");
    expect(item).toBeDefined();
    expect(item?.backendExportSupported).toBe(true);
    expect(item?.detailJa).toBe("書き出し反映済");
    expect(item?.affectedCount).toBe(1);
  });

  it("シナリオ 3: EffectsInspectorTab が実映像解析ボタンと追従オーバーレイクリップ選択 UI を表示する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Motion_Stab_UI_450",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#101114" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/v1_subject.mp4", "/media/v2_sticker.png"],
    });
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "Main Subject", durationMs: 1500 }],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v2",
      items: [{ assetId: added.addedAssets[1].id, name: "Sticker Badge", durationMs: 1500 }],
    });
    const v1Clip = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(v1Clip).toBeDefined();
    if (!v1Clip) return;

    clipMotionTrackingActions.setClipAttachment(v1Clip.id, {
      targetKind: "sticker_image",
      targetClipId: null,
      offsetX: 0,
      offsetY: 0,
      scaleMultiplier: 1,
      blurRadiusPx: 14,
      mosaicBlockPx: 12,
      lockX: false,
      lockY: false,
    });

    const mockStudio = {
      project,
      timeline,
      analyzeClipStabilization: async () => timeline,
      analyzeClipMotionTrack: async () => timeline,
      setClipMotionTracking: async () => {},
      addClipEffect: async () => {},
      removeClipEffect: async () => {},
      upsertClipKeyframe: async () => {},
      updateSelectedClipTransform: async () => {},
    } as unknown as Parameters<typeof EffectsInspectorTab>[0]["studio"];

    const trackingMarkup = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: mockStudio,
        selectedClip: v1Clip,
        initialMotionTrackingOpen: true,
        initialMotionTrackingTab: "tracking",
      }),
    );
    expect(trackingMarkup).toContain("実映像から被写体追従を解析");
    expect(trackingMarkup).toContain("tracking-target-clip-select");
    expect(trackingMarkup).toContain("Sticker Badge");

    clipMotionTrackingActions.setClipTab(v1Clip.id, "stabilization");
    const stabMarkup = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: mockStudio,
        selectedClip: v1Clip,
        initialMotionTrackingOpen: true,
        initialMotionTrackingTab: "stabilization",
      }),
    );
    expect(stabMarkup).toContain("実映像を解析して手ブレ補正");
    expect(stabMarkup).toContain("手ブレ補正をクリップへ適用");
  });
});
