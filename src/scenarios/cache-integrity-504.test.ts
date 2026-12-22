import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  buildObservedMetricsRows,
  PreviewCacheDiagnosticsPanel,
} from "../features/timeline/PreviewCacheDiagnosticsPanel";
import {
  analyzeCacheInvalidation,
  buildLocalPreviewCachePlan,
  collectSegmentSourceDependencies,
  DEFAULT_LONG_FORM_CACHE_BUDGET,
  DEFAULT_SHORT_FORM_CACHE_BUDGET,
  evaluateCacheBenchmarkReport,
  formatSourceDisplayLabel,
  previewCacheStoreActions,
  verifyNoStaleCacheSegments,
} from "../features/timeline/previewCacheStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

describe("Issue #504: 長尺キャッシュ整合・素材修正後の古い絵ゼロ＆性能比較評価", () => {
  beforeEach(() => {
    previewCacheStoreActions.reset();
  });

  it("シナリオ 1: 60秒長尺タイムライン（冒頭・複合クリップ内境界跨ぎ・終盤の共有素材）で内容指紋変更時に対象4区間のみ選択的無効化され、無関係26区間はヒットを維持する", () => {
    const sharedPath = "/assets/shared_hero.png";
    const bgPath = "/assets/bg_plate.png";

    const bgClips = Array.from({ length: 30 }, (_, idx) => ({
      id: `bg_${idx}`,
      name: `背景 ${idx}`,
      sourcePath: bgPath,
      startMs: idx * 2_000,
      durationMs: 2_000,
      sourceInMs: 0,
      transform: {
        cropX: 0,
        cropY: 0,
        cropWidth: 1,
        cropHeight: 1,
        zoom: 1,
        panX: 0,
        panY: 0,
        rotationDeg: 0,
        opacity: 1,
      },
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
      audioGainDb: 0,
      fadeInMs: 0,
      fadeOutMs: 0,
      muted: false,
    }));

    const baseClipTemplate = bgClips[0];
    const timeline: TimelineSnapshotDto_Serialize = {
      projectId: "proj_long_504",
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs: 60_000,
      activeMixPreset: "full_mix",
      audibleTrackIds: [],
      duckingRules: [],
      tracks: [
        {
          id: "v1",
          name: "背景",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: bgClips,
          subtitleCues: [],
        },
        {
          id: "v2",
          name: "前景共有",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [
            {
              ...baseClipTemplate,
              id: "shared_open",
              name: "冒頭共有絵",
              sourcePath: sharedPath,
              startMs: 0,
              durationMs: 2_000,
            },
            {
              ...baseClipTemplate,
              id: "shared_mid_cmp_proxy",
              name: "中間共有場面",
              sourcePath: "compound://cmp_mid_shared",
              startMs: 29_500,
              durationMs: 1_000,
            },
            {
              ...baseClipTemplate,
              id: "shared_end",
              name: "終盤共有絵",
              sourcePath: sharedPath,
              startMs: 58_000,
              durationMs: 2_000,
            },
          ],
          subtitleCues: [],
        },
      ],
      compoundDefinitions: {
        cmp_mid_shared: {
          id: "cmp_mid_shared",
          name: "中間共有場面",
          durationMs: 1_000,
          revision: 1,
          tracks: [
            {
              id: "v_inner",
              name: "内側映像",
              kind: "video",
              muted: false,
              solo: false,
              visible: true,
              volumeDb: 0,
              clips: [
                {
                  ...baseClipTemplate,
                  id: "leaf_shared",
                  name: "複合内共有絵",
                  sourcePath: sharedPath,
                  startMs: 0,
                  durationMs: 1_000,
                },
              ],
              subtitleCues: [],
            },
          ],
        },
      },
      revision: 1,
    };

    // Initial full cache with fingerprint v1 (same timeline revision!)
    const fpV1 = { [sharedPath]: "sha_ver_a_red", [bgPath]: "sha_bg_v1" };
    const planInit = buildLocalPreviewCachePlan({
      timeline,
      scale: "full",
      sourceFingerprints: fpV1,
    });
    expect(planInit.totalCount).toBe(30);
    const readyV1 = new Set(planInit.segments.map((s) => s.hash));
    const planCachedV1 = buildLocalPreviewCachePlan({
      timeline,
      scale: "full",
      readyHashes: readyV1,
      sourceFingerprints: fpV1,
    });
    expect(planCachedV1.readyCount).toBe(30);

    // Collect segment dependencies: compound clip at 29.5s..30.5s covers BOTH segment #14 and #15!
    const deps = collectSegmentSourceDependencies(timeline);
    expect(deps).toHaveLength(30);
    expect(deps[14].includesCompoundClip).toBe(true);
    expect(deps[15].includesCompoundClip).toBe(true);
    expect(deps[14].sourcePaths).toContain(sharedPath);
    expect(deps[15].sourcePaths).toContain(sharedPath);

    // Same-name overwrite without changing timeline.revision: only fingerprint changes!
    const fpV2 = { [sharedPath]: "sha_ver_b_blue", [bgPath]: "sha_bg_v1" };
    const planAfterOverwrite = buildLocalPreviewCachePlan({
      timeline,
      scale: "full",
      readyHashes: readyV1,
      sourceFingerprints: fpV2,
    });

    const invalidation = analyzeCacheInvalidation({
      before: planCachedV1,
      after: planAfterOverwrite,
      timelineAfter: timeline,
      changedSourcePaths: [sharedPath],
    });
    expect(invalidation.invalidatedIndices).toEqual([0, 14, 15, 29]);
    expect(invalidation.reusedIndices).toHaveLength(26);
    expect(invalidation.staleHashCount).toBe(0);
    expect(invalidation.cacheHitRatio).toBeCloseTo(26 / 30, 4);
    expect(invalidation.impactedBySource[sharedPath]).toEqual([0, 14, 15, 29]);

    // After rebuilding dirty 4 segments, staleness verification reports 0 stale frames.
    const readyV2 = new Set(planAfterOverwrite.segments.map((s) => s.hash));
    const planRebuiltV2 = buildLocalPreviewCachePlan({
      timeline,
      scale: "full",
      readyHashes: readyV2,
      sourceFingerprints: fpV2,
    });
    const observedHashes: Record<number, string> = {};
    for (const seg of planRebuiltV2.segments) {
      observedHashes[seg.index] = seg.hash;
    }
    const staleness = verifyNoStaleCacheSegments({
      expectedPlan: planRebuiltV2,
      observedSegmentHashes: observedHashes,
      framesPerSegment: 60,
    });
    expect(staleness.isClean).toBe(true);
    expect(staleness.staleFrameCount).toBe(0);

    // If a stale hash from v1 were served at segment #14, verifier catches it immediately!
    const staleObserved = { ...observedHashes, 14: planCachedV1.segments[14].hash };
    const staleCheck = verifyNoStaleCacheSegments({
      expectedPlan: planRebuiltV2,
      observedSegmentHashes: staleObserved,
      framesPerSegment: 60,
    });
    expect(staleCheck.isClean).toBe(false);
    expect(staleCheck.staleSegmentIndices).toEqual([14]);
    expect(staleCheck.staleFrameCount).toBe(60);
  });

  it("シナリオ 2: ブラウザクライアントで timelineRevision 非変化の外部上書き（sourceFingerprint更新）を検知しキャッシュ無効化できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "External_Overwrite_Check",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/logo_shared.png", "/media/bg_static.png"],
    });
    const logoAsset = added.addedAssets[0];
    const bgAsset = added.addedAssets[1];
    await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [
        { assetId: logoAsset.id, durationMs: 2_000 },
        { assetId: bgAsset.id, durationMs: 4_000 },
        { assetId: logoAsset.id, durationMs: 2_000 },
      ],
      placementMode: "append",
    });

    previewCacheStoreActions.bumpSourceFingerprint(project.id, logoAsset.path, "hash_v1");
    const planBefore = await client.inspectPreviewCache?.({
      projectId: project.id,
      previewScale: "full",
    });
    expect(planBefore?.totalCount).toBe(4);
    const hashSeg0Before = planBefore?.segments[0].hash;
    const hashSeg1Before = planBefore?.segments[1].hash;
    const hashSeg3Before = planBefore?.segments[3].hash;

    // External overwrite updates ONLY logo_shared.png fingerprint (no timeline revision bump)
    previewCacheStoreActions.bumpSourceFingerprint(project.id, logoAsset.path, "hash_v2");
    const planAfter = await client.inspectPreviewCache?.({
      projectId: project.id,
      previewScale: "full",
    });
    expect(planAfter?.segments[0].hash).not.toBe(hashSeg0Before);
    expect(planAfter?.segments[3].hash).not.toBe(hashSeg3Before);
    expect(planAfter?.segments[1].hash).toBe(hashSeg1Before);
  });

  it("シナリオ 3: 短尺・長尺の事前許容範囲評価と UI 診断パネル描画（生 ID 非露出・超過警告表示）", () => {
    const shortPass = evaluateCacheBenchmarkReport({
      profile: "short_form",
      timelineDurationMs: 10_000,
      width: 960,
      height: 540,
      fps: 30,
      before: {
        label: "修正前（初回フル生成）",
        displayWaitMs: 1_200,
        droppedFrames: 0,
        peakMemoryMb: 280,
        exportDurationMs: 2_400,
        cachedSegmentHits: 0,
        renderedSegmentCount: 5,
        totalSegmentCount: 5,
      },
      after: {
        label: "修正後（部分無効化・再利用）",
        displayWaitMs: 320,
        droppedFrames: 0,
        peakMemoryMb: 285,
        exportDurationMs: 2_350,
        cachedSegmentHits: 3,
        renderedSegmentCount: 2,
        totalSegmentCount: 5,
      },
      budgets: DEFAULT_SHORT_FORM_CACHE_BUDGET,
      staleFrameCount: 0,
    });
    expect(shortPass.passed).toBe(true);
    expect(shortPass.staleFrameCount).toBe(0);

    const longOverrun = evaluateCacheBenchmarkReport({
      profile: "long_form",
      timelineDurationMs: 60_000,
      width: 960,
      height: 540,
      fps: 30,
      before: {
        label: "修正前（初回フル生成）",
        displayWaitMs: 4_500,
        droppedFrames: 0,
        peakMemoryMb: 420,
        exportDurationMs: 11_000,
        cachedSegmentHits: 0,
        renderedSegmentCount: 30,
        totalSegmentCount: 30,
      },
      after: {
        label: "修正後（部分無効化・再利用）",
        displayWaitMs: 7_200,
        droppedFrames: 3,
        peakMemoryMb: 440,
        exportDurationMs: 11_200,
        cachedSegmentHits: 26,
        renderedSegmentCount: 4,
        totalSegmentCount: 30,
      },
      budgets: DEFAULT_LONG_FORM_CACHE_BUDGET,
      staleFrameCount: 2,
    });
    expect(longOverrun.passed).toBe(false);
    expect(longOverrun.summaryJa).toContain("古い絵 2 コマ");
    expect(longOverrun.summaryJa).toContain("表示待ち時間");
    expect(longOverrun.summaryJa).toContain("飛んだコマ数");

    // Verify source display label strips internal paths & compound prefixes
    expect(formatSourceDisplayLabel("/Users/alice/assets/hero_v2.png")).toBe("hero_v2.png");
    expect(formatSourceDisplayLabel("compound://cmp_internal_01", "共通オープニング")).toBe(
      "共通オープニング",
    );

    // Render PreviewCacheDiagnosticsPanel with real plan & verify Japanese labels and zero raw IDs
    const sampleTimeline: TimelineSnapshotDto_Serialize = {
      projectId: "proj_secret_internal_id_999",
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs: 10_000,
      activeMixPreset: "full_mix",
      audibleTrackIds: [],
      duckingRules: [],
      tracks: [
        {
          id: "track_internal_v1",
          name: "メイン映像",
          kind: "video",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          clips: [
            {
              id: "clip_internal_abc123",
              name: "タイトル画面",
              sourcePath: "/private/tmp/title_card.png",
              startMs: 0,
              durationMs: 10_000,
              sourceInMs: 0,
              transform: {
                cropX: 0,
                cropY: 0,
                cropWidth: 1,
                cropHeight: 1,
                zoom: 1,
                panX: 0,
                panY: 0,
                rotationDeg: 0,
                opacity: 1,
              },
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
              audioGainDb: 0,
              fadeInMs: 0,
              fadeOutMs: 0,
              muted: false,
            },
          ],
          subtitleCues: [],
        },
      ],
      revision: 1,
    };
    const plan = buildLocalPreviewCachePlan({
      timeline: sampleTimeline,
      scale: "full",
    });
    const readyPlan = buildLocalPreviewCachePlan({
      timeline: sampleTimeline,
      scale: "full",
      readyHashes: new Set(plan.segments.map((s) => s.hash)),
    });
    // Verify honest live-observation mode: unmeasured metrics stay "未計測" (never fabricated!)
    const liveRows = buildObservedMetricsRows({
      benchmarkReport: null,
      plan: readyPlan,
      lastInvalidation: null,
      budgets: DEFAULT_SHORT_FORM_CACHE_BUDGET,
      liveBaselineWaitMs: 310,
      liveLatestWaitMs: null,
      liveDroppedFrames: 0,
      liveExportDurationMs: null,
      liveMemoryMb: null,
    });
    expect(liveRows.find((r) => r.metricKey === "display_wait_ms")?.beforeDisplay).toBe("310.0ms");
    expect(liveRows.find((r) => r.metricKey === "display_wait_ms")?.afterDisplay).toBe("未計測");
    expect(liveRows.find((r) => r.metricKey === "export_duration_ms")?.status).toBe("unmeasured");
    expect(liveRows.find((r) => r.metricKey === "cache_hit_ratio")?.status).toBe("pass");

    // Without observedSegmentHashes or benchmarkReport, stale badge must NOT self-compare to 0
    const unobservedHtml = renderToStaticMarkup(
      createElement(PreviewCacheDiagnosticsPanel, {
        open: true,
        onClose: () => {},
        timeline: sampleTimeline,
        plan: readyPlan,
      }),
    );
    expect(unobservedHtml).toContain("未観測（再生で検証）");
    expect(unobservedHtml).toContain("未計測");

    // With real observedSegmentHashes mismatch, UI panel MUST flag stale frames!
    const staleHtml = renderToStaticMarkup(
      createElement(PreviewCacheDiagnosticsPanel, {
        open: true,
        onClose: () => {},
        timeline: sampleTimeline,
        plan: readyPlan,
        observedSegmentHashes: { 0: "outdated_hash_from_old_art" },
      }),
    );
    expect(staleHtml).toContain("古い絵 60 コマ検出");
    expect(staleHtml).toContain("要確認（超過あり）");

    // With verified benchmarkReport, full 4-metric table & pass verdict render cleanly with zero raw IDs
    const html = renderToStaticMarkup(
      createElement(PreviewCacheDiagnosticsPanel, {
        open: true,
        onClose: () => {},
        timeline: sampleTimeline,
        plan: readyPlan,
        benchmarkReport: shortPass,
      }),
    );
    expect(html).toContain("プレビューキャッシュ整合・性能比較");
    expect(html).toContain("古い絵 0 コマ");
    expect(html).toContain("表示待ち時間");
    expect(html).toContain("飛んだコマ数");
    expect(html).toContain("最大使用メモリ");
    expect(html).toContain("納品映像書き出し時間");
    expect(html).toContain("title_card.png");
    expect(html).toContain("合格（許容範囲内）");
    // Raw internal IDs & paths must NOT leak into the rendered UI!
    expect(html).not.toContain("proj_secret_internal_id_999");
    expect(html).not.toContain("clip_internal_abc123");
    expect(html).not.toContain("/private/tmp/");
  });
});
