import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  computePreviewFrameThrottleMs,
  evaluateMonotonicPlaybackMs,
  quantizePreviewFrameTimeMs,
} from "../features/timeline/playbackEngine";
import {
  buildLocalPreviewCachePlan,
  computeVideoSyncCorrection,
  DEFAULT_PREVIEW_CACHE_SEGMENT_MS,
  formatPreviewCacheStatusLabel,
  PREVIEW_CACHE_AV_DRIFT_THRESHOLD_SEC,
  planDualBufferSegmentPlayback,
  previewCacheStoreActions,
} from "../features/timeline/previewCacheStore";

describe("Issue #416: Smart Render Cache & Seamless 30fps Dual-Buffered Playback", () => {
  beforeEach(() => {
    previewCacheStoreActions.reset();
  });

  it("シナリオ 1: 44秒タイムラインが等速44.0秒で完走し、15fps上限なしで毎秒28コマ以上の異なるフレームを刻む", () => {
    const totalDurationMs = 44_000;
    const fps = 30;
    const frameIntervalMs = computePreviewFrameThrottleMs(true, 1, fps);
    expect(frameIntervalMs).toBeLessThanOrEqual(34);

    // Simulate 60Hz rAF ticks from t=0 to t=44,000 ms using the monotonic clock
    const distinctFramesBySecond = new Map<number, Set<number>>();
    const anchorWallMs = 1_000;
    let finalMs = 0;
    let stoppedAtEnd = false;

    for (let elapsedMs = 0; elapsedMs <= totalDurationMs; elapsedMs += 16.6667) {
      const result = evaluateMonotonicPlaybackMs({
        anchorPlayheadMs: 0,
        anchorWallMs,
        nowWallMs: anchorWallMs + elapsedMs,
        rate: 1,
        totalDurationMs,
        loopPlayback: false,
      });
      finalMs = result.nextMs;
      if (result.shouldStop) {
        stoppedAtEnd = true;
      }
      if (result.nextMs < totalDurationMs) {
        const secBucket = Math.floor(result.nextMs / 1_000);
        const quantized = quantizePreviewFrameTimeMs(result.nextMs, fps, true, 1);
        let bucket = distinctFramesBySecond.get(secBucket);
        if (!bucket) {
          bucket = new Set<number>();
          distinctFramesBySecond.set(secBucket, bucket);
        }
        bucket.add(quantized);
      }
    }

    // Exact 44.0s completion (within 1 rAF tick)
    const exactEnd = evaluateMonotonicPlaybackMs({
      anchorPlayheadMs: 0,
      anchorWallMs,
      nowWallMs: anchorWallMs + totalDurationMs,
      rate: 1,
      totalDurationMs,
      loopPlayback: false,
    });
    expect(exactEnd.nextMs).toBe(44_000);
    expect(exactEnd.shouldStop).toBe(true);
    expect(finalMs).toBeGreaterThanOrEqual(43_980);
    expect(stoppedAtEnd || exactEnd.shouldStop).toBe(true);

    // Every single second across 0..43s produces >= 28 distinct quantized frames (close condition >= 24)
    expect(distinctFramesBySecond.size).toBe(44);
    for (let sec = 0; sec < 44; sec += 1) {
      const count = distinctFramesBySecond.get(sec)?.size ?? 0;
      expect(count, `second ${sec} distinct frame count`).toBeGreaterThanOrEqual(28);
    }
  });

  it("シナリオ 2: A/B ダブルバッファ区間切替が k+1 を先読みし、A-V ずれを 0.06s (< 0.1s) 以内に補正する", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "DualBuffer_44s",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/scene_a.mp4"],
    });
    const asset = added.addedAssets[0];
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: Array.from({ length: 22 }, () => ({ assetId: asset.id, durationMs: 2_000 })),
      placementMode: "append",
    });

    const initial = buildLocalPreviewCachePlan({ timeline, scale: "full" });
    expect(initial.totalCount).toBe(22);
    expect(initial.segmentDurationMs).toBe(DEFAULT_PREVIEW_CACHE_SEGMENT_MS);
    expect(initial.width).toBe(540);
    expect(initial.height).toBe(960);

    const allReadyHashes = new Set(initial.segments.map((s) => s.hash));
    const readyPlan = buildLocalPreviewCachePlan({
      timeline,
      scale: "full",
      readyHashes: allReadyHashes,
    });
    expect(readyPlan.readyCount).toBe(22);
    expect(formatPreviewCacheStatusLabel(readyPlan)).toBe("再生準備完了 (30fps)");

    // Playing inside segment #0 (t=1,850 ms): active on slot "a", preloading segment #1 on slot "b"
    const beforeBoundary = planDualBufferSegmentPlayback({
      plan: readyPlan,
      playheadMs: 1_850,
      isPlaying: true,
      rate: 1,
      currentActiveSlot: "a",
      currentSlotHash: readyPlan.segments[0].hash,
      preloadSlotHash: readyPlan.segments[1].hash,
    });
    expect(beforeBoundary.shouldUseVideoPlayback).toBe(true);
    expect(beforeBoundary.activeSlot).toBe("a");
    expect(beforeBoundary.preloadSlot).toBe("b");
    expect(beforeBoundary.activeSegment?.index).toBe(0);
    expect(beforeBoundary.nextSegment?.index).toBe(1);
    expect(beforeBoundary.localOffsetSec).toBeCloseTo(1.85, 3);

    // Crossing boundary into segment #1 (t=2,020 ms): instantaneous A->B swap to preloaded slot "b"!
    const afterBoundary = planDualBufferSegmentPlayback({
      plan: readyPlan,
      playheadMs: 2_020,
      isPlaying: true,
      rate: 1,
      currentActiveSlot: "a",
      currentSlotHash: readyPlan.segments[0].hash,
      preloadSlotHash: readyPlan.segments[1].hash,
    });
    expect(afterBoundary.shouldUseVideoPlayback).toBe(true);
    expect(afterBoundary.activeSlot).toBe("b");
    expect(afterBoundary.preloadSlot).toBe("a");
    expect(afterBoundary.activeSegment?.index).toBe(1);
    expect(afterBoundary.nextSegment?.index).toBe(2);
    expect(afterBoundary.localOffsetSec).toBeCloseTo(0.02, 3);

    // Continuous A-V sync check: drift <= 0.06s does NOT micro-seek; drift > 0.06s snaps within < 0.1s
    expect(PREVIEW_CACHE_AV_DRIFT_THRESHOLD_SEC).toBeLessThan(0.1);
    const inSync = computeVideoSyncCorrection({
      videoCurrentTimeSec: 1.03,
      targetLocalSec: 1.0,
    });
    expect(inSync.needsSeek).toBe(false);
    expect(inSync.driftSec).toBeLessThanOrEqual(0.06);

    const drifted = computeVideoSyncCorrection({
      videoCurrentTimeSec: 1.085,
      targetLocalSec: 1.0,
    });
    expect(drifted.needsSeek).toBe(true);
    expect(drifted.targetSec).toBe(1.0);
  });

  it("シナリオ 3: 準備中ステータス・残り区間数ラベル・一部編集時の部分無効化をストアで追跡できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Incremental_Edit_Cache",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/clip_main.mp4"],
    });
    const asset = added.addedAssets[0];
    let timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: Array.from({ length: 22 }, () => ({ assetId: asset.id, durationMs: 2_000 })),
      placementMode: "append",
    });

    // Partially cached state: 14 ready, 8 remaining
    const basePlan = buildLocalPreviewCachePlan({ timeline, scale: "full" });
    expect(basePlan.width).toBe(960);
    expect(basePlan.height).toBe(540);
    const partialReady = new Set(basePlan.segments.slice(0, 14).map((s) => s.hash));
    const partialRendering = new Set([basePlan.segments[14].hash]);
    const partialPlan = buildLocalPreviewCachePlan({
      timeline,
      scale: "full",
      readyHashes: partialReady,
      renderingHashes: partialRendering,
    });

    previewCacheStoreActions.setPlan(partialPlan);
    expect(previewCacheStoreActions.getPlan(project.id)?.readyCount).toBe(14);
    expect(partialPlan.segments[14].state).toBe("rendering");
    expect(partialPlan.segments[15].state).toBe("pending");
    expect(formatPreviewCacheStatusLabel(partialPlan)).toBe(
      "再生キャッシュ準備中 14/22 (残り8区間)",
    );

    // Fully cached -> edit 1 clip at t=20s..22s (index 10) -> ONLY segment #10 invalidated!
    const allReady = new Set(basePlan.segments.map((s) => s.hash));
    const clipAt20s = timeline.tracks
      .find((t) => t.id === "v1")
      ?.clips.find((c) => c.startMs === 20_000);
    expect(clipAt20s).toBeDefined();
    if (!clipAt20s) throw new Error("expected clip at 20s");

    timeline = await client.updateClipAdjustment({
      projectId: project.id,
      trackId: "v1",
      clipId: clipAt20s.id,
      adjustment: {
        exposure: 0.6,
        contrast: 0.15,
        highlights: 0,
        shadows: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
      },
    });

    const afterEdit = buildLocalPreviewCachePlan({
      timeline,
      scale: "full",
      readyHashes: allReady,
    });
    expect(afterEdit.totalCount).toBe(22);
    expect(afterEdit.readyCount).toBe(21);
    expect(afterEdit.segments[10].state).toBe("pending");
    expect(afterEdit.segments[9].state).toBe("ready");
    expect(afterEdit.segments[11].state).toBe("ready");
    expect(formatPreviewCacheStatusLabel(afterEdit)).toBe("再生キャッシュ準備中 21/22 (残り1区間)");
  });
});
