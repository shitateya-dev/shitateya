import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ExportModal, executeRenderQueueJobWithStudio } from "../features/topbar/ExportModal";
import { formatByteSize } from "../features/topbar/exportEstimator";
import {
  createRenderQueuePanelActions,
  RenderQueuePanel,
} from "../features/topbar/RenderQueuePanel";
import {
  clearCompletedJobs,
  computeQueueTotals,
  createCustomRenderJob,
  createPresetRenderJob,
  DELIVER_PRESETS,
  detectDuplicateOutputPaths,
  loadRenderQueueFromStorage,
  moveRenderJob,
  RENDER_QUEUE_STORAGE_KEY,
  type RenderQueueJob,
  removeRenderJob,
  renderQueueActions,
  retryFailedJobs,
  runRenderQueueSequential,
  type StorageLike,
  saveRenderQueueToStorage,
  updateRenderJobOutputPath,
} from "../features/topbar/renderQueueEngine";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.12",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
    density: "laptop",
    viewportWidth: 1280,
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
    exportModalOpen: true,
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
    selectedTrackId: null,
    selectedClipId: null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: [],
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

describe("Issue #220: Deliver レンダーキュー（複数形式の一括書き出し・重複チェック・失敗分再実行）利用者シナリオ", () => {
  beforeEach(() => {
    renderQueueActions.reset();
  });

  it("シナリオ 1: 6 種の納品プリセット追加・出力ファイル名重複警告・並び替え・削除・合計見積もり容量算出・localStorage 永続化", () => {
    // 1. スタジオ納品プリセット 6 種が正しい仕様で揃っていること
    expect(DELIVER_PRESETS.map((preset) => preset.id)).toEqual([
      "youtube_1080p",
      "youtube_4k",
      "tiktok_shorts_9x16",
      "client_review_light",
      "thumbnail_png",
      "podcast_audio_only",
    ]);

    // 2. YouTube 16:9 + TikTok 9:16 + サムネイル PNG をキューへ追加
    const ytJob = createPresetRenderJob({
      presetId: "youtube_1080p",
      projectId: "proj_deliver_01",
      baseFileName: "Spring_Campaign",
      durationMs: 60_000,
    });
    const shortsJob = createPresetRenderJob({
      presetId: "tiktok_shorts_9x16",
      projectId: "proj_deliver_01",
      baseFileName: "Spring_Campaign",
      durationMs: 60_000,
    });
    const thumbJob = createPresetRenderJob({
      presetId: "thumbnail_png",
      projectId: "proj_deliver_01",
      baseFileName: "Spring_Campaign",
      durationMs: 60_000,
    });

    expect(ytJob).toMatchObject({
      presetId: "youtube_1080p",
      format: "mp4_h264",
      width: 1920,
      height: 1080,
      fps: 30,
      loudnessLufs: -14,
      outputPath: "Spring_Campaign_youtube_1080p.mp4",
      status: "queued",
    });
    expect(shortsJob).toMatchObject({
      presetId: "tiktok_shorts_9x16",
      format: "mp4_h264",
      width: 1080,
      height: 1920,
      fps: 30,
      loudnessLufs: -14,
      outputPath: "Spring_Campaign_shorts_9x16.mp4",
      status: "queued",
    });
    expect(thumbJob).toMatchObject({
      presetId: "thumbnail_png",
      format: "png",
      width: 1920,
      height: 1080,
      fps: 0,
      loudnessLufs: null,
      outputPath: "Spring_Campaign_thumbnail.png",
      status: "queued",
    });

    let queue: RenderQueueJob[] = [ytJob, shortsJob, thumbJob];

    // 異なる出力名なら重複警告なし
    expect(detectDuplicateOutputPaths(queue)).toEqual([]);

    // 合計見積もり容量は 3 ジョブの正確な合算になる
    const totalsBefore = computeQueueTotals(queue);
    expect(totalsBefore.totalJobs).toBe(3);
    expect(totalsBefore.queuedCount).toBe(3);
    expect(totalsBefore.completedCount).toBe(0);
    expect(totalsBefore.failedCount).toBe(0);
    expect(totalsBefore.totalEstimatedBytes).toBe(
      ytJob.estimatedBytes + shortsJob.estimatedBytes + thumbJob.estimatedBytes,
    );
    expect(totalsBefore.formattedTotalSize).toBe(formatByteSize(totalsBefore.totalEstimatedBytes));
    expect(totalsBefore.totalEstimatedRenderSeconds).toBeGreaterThan(0);

    // 3. 出力ファイル名を故意に重複させると日本語で上書き警告が出る（大文字小文字差も安全検知）
    const duplicatedQueue = updateRenderJobOutputPath(
      queue,
      shortsJob.id,
      "spring_campaign_youtube_1080p.mp4",
    );
    const warnings = detectDuplicateOutputPaths(duplicatedQueue);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].jobIds).toEqual([ytJob.id, shortsJob.id]);
    expect(warnings[0].message).toContain("重複");
    expect(warnings[0].message).toContain("上書き");

    // 4. 並び替え（サムネイルを先頭へ移動）と不要ジョブ削除
    queue = moveRenderJob(queue, thumbJob.id, "up");
    queue = moveRenderJob(queue, thumbJob.id, "up");
    expect(queue.map((job) => job.id)).toEqual([thumbJob.id, ytJob.id, shortsJob.id]);

    queue = moveRenderJob(queue, thumbJob.id, "down");
    expect(queue.map((job) => job.id)).toEqual([ytJob.id, thumbJob.id, shortsJob.id]);

    queue = removeRenderJob(queue, thumbJob.id);
    expect(queue.map((job) => job.id)).toEqual([ytJob.id, shortsJob.id]);
    expect(computeQueueTotals(queue).totalEstimatedBytes).toBe(
      ytJob.estimatedBytes + shortsJob.estimatedBytes,
    );

    // 5. localStorage 永続化 (`shitateya:renderQueue:v1`) とリロード時の実行中ジョブ安全復旧
    const storage = createMemoryStorage();
    const withStaleRunning: RenderQueueJob[] = [
      { ...ytJob, status: "running", progressPct: 55 },
      shortsJob,
    ];
    saveRenderQueueToStorage(withStaleRunning, storage);
    expect(storage.store.has(RENDER_QUEUE_STORAGE_KEY)).toBe(true);

    const restored = loadRenderQueueFromStorage(storage);
    expect(restored).toHaveLength(2);
    expect(restored[0].status).toBe("queued");
    expect(restored[0].progressPct).toBe(0);
    expect(restored[1].id).toBe(shortsJob.id);
  });

  it("シナリオ 2: 順次一括実行でジョブ 2 が失敗しても後続ジョブ 3 を継続完了し、「失敗分を再実行」でジョブ 2 だけを再処理・完了できる", async () => {
    const job1 = createPresetRenderJob({
      presetId: "youtube_1080p",
      projectId: "proj_batch_01",
      baseFileName: "Episode_12",
      durationMs: 45_000,
    });
    const job2 = createPresetRenderJob({
      presetId: "tiktok_shorts_9x16",
      projectId: "proj_batch_01",
      baseFileName: "Episode_12",
      durationMs: 45_000,
    });
    const job3 = createPresetRenderJob({
      presetId: "thumbnail_png",
      projectId: "proj_batch_01",
      baseFileName: "Episode_12",
      durationMs: 45_000,
    });

    const executedOrder: string[] = [];
    const progressTransitions: Array<{ id: string; status: string; pct: number }> = [];
    let shouldFailJob2 = true;

    const executor = vi.fn(
      async (
        job: RenderQueueJob,
        ctx: { readonly reportProgress: (pct: number) => void },
      ): Promise<void> => {
        executedOrder.push(job.id);
        ctx.reportProgress(50);
        if (job.id === job2.id && shouldFailJob2) {
          throw new Error("出力先ディスクの空き容量が不足しています");
        }
        ctx.reportProgress(95);
      },
    );

    // 1 回目のバッチ実行: Job 1 完了 → Job 2 失敗 → Job 3 継続完了
    const firstRun = await runRenderQueueSequential([job1, job2, job3], executor, (updated) => {
      progressTransitions.push({
        id: updated.id,
        status: updated.status,
        pct: updated.progressPct,
      });
    });

    expect(executedOrder).toEqual([job1.id, job2.id, job3.id]);
    expect(firstRun.aborted).toBe(false);
    expect(firstRun.completedIds).toEqual([job1.id, job3.id]);
    expect(firstRun.failedIds).toEqual([job2.id]);
    expect(firstRun.jobs[0].status).toBe("completed");
    expect(firstRun.jobs[0].progressPct).toBe(100);
    expect(firstRun.jobs[0].completedAt).toBeTruthy();
    expect(firstRun.jobs[1].status).toBe("failed");
    expect(firstRun.jobs[1].errorMessage).toContain("空き容量が不足");
    expect(firstRun.jobs[2].status).toBe("completed");
    expect(firstRun.jobs[2].progressPct).toBe(100);

    // 進行中遷移が記録されていること
    expect(
      progressTransitions.some((entry) => entry.id === job1.id && entry.status === "running"),
    ).toBe(true);

    const midTotals = computeQueueTotals(firstRun.jobs);
    expect(midTotals.completedCount).toBe(2);
    expect(midTotals.failedCount).toBe(1);
    expect(midTotals.queuedCount).toBe(0);
    expect(midTotals.overallProgressPct).toBe(67);

    // 「失敗分を再実行」: Job 2 のみを queued へ戻し、Job 1 / Job 3 は完了のまま維持
    const requeued = retryFailedJobs(firstRun.jobs);
    expect(requeued[0].status).toBe("completed");
    expect(requeued[1].status).toBe("queued");
    expect(requeued[1].progressPct).toBe(0);
    expect(requeued[1].errorMessage).toBeUndefined();
    expect(requeued[2].status).toBe("completed");

    // 2 回目のバッチ実行: Job 2 だけが再実行されて完了する（Job 1 / Job 3 は再実行されない）
    executedOrder.length = 0;
    shouldFailJob2 = false;
    const secondRun = await runRenderQueueSequential(requeued, executor);

    expect(executedOrder).toEqual([job2.id]);
    expect(secondRun.completedIds).toEqual([job2.id]);
    expect(secondRun.failedIds).toEqual([]);
    expect(secondRun.jobs.every((job) => job.status === "completed")).toBe(true);
    expect(computeQueueTotals(secondRun.jobs).overallProgressPct).toBe(100);

    // 「完了を消去」で完了済みジョブがすべてクリーンに除去される
    expect(clearCompletedJobs(secondRun.jobs)).toEqual([]);

    // AbortSignal による途中中止で後続ジョブが cancelled 扱いになること
    const abortController = new AbortController();
    const cancelQueue = [
      createPresetRenderJob({
        presetId: "youtube_1080p",
        projectId: "proj_batch_01",
        baseFileName: "AbortTest",
        durationMs: 30_000,
      }),
      createPresetRenderJob({
        presetId: "client_review_light",
        projectId: "proj_batch_01",
        baseFileName: "AbortTest",
        durationMs: 30_000,
      }),
    ];
    const cancelRun = await runRenderQueueSequential(
      cancelQueue,
      async (job) => {
        if (job.id === cancelQueue[0].id) {
          abortController.abort();
        }
      },
      undefined,
      abortController.signal,
    );
    expect(cancelRun.aborted).toBe(true);
    expect(cancelRun.jobs[0].status).toBe("cancelled");
    expect(cancelRun.jobs[1].status).toBe("cancelled");
  });

  it("シナリオ 3: ExportModal の「レンダーキュー」タブ切替・現在設定のキュー追加・パネル操作・既存エクスポートハンドラ連携と 1280×720 レイアウト維持", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Deliver_Studio_2026",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const baseTimeline = await client.getTimeline(project.id);
    const timeline: TimelineSnapshotDto_Serialize = {
      ...baseTimeline,
      totalDurationMs: 60_000,
      fps: 30,
    };

    const exportedVideos: Array<{
      outputName: string;
      presetId: string;
      fps: number;
      mixPreset: string;
      includeSubtitles: boolean;
    }> = [];
    const exportedPhotos: Array<{ format: string; outputName: string }> = [];

    const studio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      exportModalOpen: true,
      exportTimelineVideo: vi.fn(async (options) => {
        exportedVideos.push(options);
        return {
          outputPath: `${options.outputName}.mp4`,
          mixPreset: options.mixPreset,
          durationMs: 60_000,
          audibleTrackIds: ["a1"],
          ffmpegFilterSummary: "h264",
        };
      }),
      exportPhotoImage: vi.fn(async (format, outputName) => {
        exportedPhotos.push({ format, outputName });
        return {
          outputPath: `${outputName}.${format}`,
          format,
          width: 1920,
          height: 1080,
          byteSize: 245_000,
        };
      }),
    });

    // 1. 動画タブ初期表示: 「レンダーキュー (0)」タブと「キューへ追加」ボタンが存在し、PR #203 の 1280×720 構造を保持
    const videoTabHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
        initialSnsPresetId: "youtube_1080p",
      }),
    );
    expect(videoTabHtml).toContain('data-testid="export-tab-queue"');
    expect(videoTabHtml).toContain("レンダーキュー (0)");
    expect(videoTabHtml).toContain('data-testid="export-add-to-queue-btn"');
    expect(videoTabHtml).toContain("キューへ追加");
    expect(videoTabHtml).toContain("max-h-[85vh]");
    const bodyIdx = videoTabHtml.indexOf('data-testid="export-modal-body"');
    const summaryIdx = videoTabHtml.indexOf('data-testid="export-estimate-summary"');
    const footerIdx = videoTabHtml.indexOf('data-testid="export-modal-footer"');
    expect(summaryIdx).toBeGreaterThan(bodyIdx);
    expect(footerIdx).toBeGreaterThan(summaryIdx);

    // 2. 現在のカスタム設定をキューへ追加 + RenderQueuePanel のアクションで 3 種の納品プリセットを追加
    const customStaged = createCustomRenderJob({
      projectId: project.id,
      label: "カスタム 16:9 WebM",
      format: "webm_vp9",
      outputName: "Deliver_Studio_2026_web",
      width: 1920,
      height: 1080,
      fps: 30,
      qualityPreset: "sns_standard",
      loudnessLufs: -14,
      durationMs: 60_000,
    });
    renderQueueActions.enqueue(customStaged);

    const panelActions = createRenderQueuePanelActions({
      jobs: [...renderQueueActions.setJobs([customStaged])],
      projectId: project.id,
      baseFileName: project.name,
      durationMs: timeline.totalDurationMs,
      layerCount: project.layers.length,
      onChangeJobs: (next) => {
        renderQueueActions.setJobs(next);
      },
    });
    const afterAdd1 = panelActions.addPreset("tiktok_shorts_9x16");
    const panelActions2 = createRenderQueuePanelActions({
      jobs: afterAdd1,
      projectId: project.id,
      baseFileName: project.name,
      durationMs: timeline.totalDurationMs,
      layerCount: project.layers.length,
      onChangeJobs: (next) => {
        renderQueueActions.setJobs(next);
      },
    });
    const afterAdd2 = panelActions2.addPreset("thumbnail_png");
    const panelActions3 = createRenderQueuePanelActions({
      jobs: afterAdd2,
      projectId: project.id,
      baseFileName: project.name,
      durationMs: timeline.totalDurationMs,
      layerCount: project.layers.length,
      onChangeJobs: (next) => {
        renderQueueActions.setJobs(next);
      },
    });
    const queuedJobs = panelActions3.addPreset("podcast_audio_only");

    // 3. ExportModal の「レンダーキュー」タブを開いた描画確認
    const queueTabHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "queue",
      }),
    );
    expect(queueTabHtml).toContain("レンダーキュー (4)");
    expect(queueTabHtml).toContain('data-testid="render-queue-panel"');
    expect(queueTabHtml).toContain('data-deliver-preset="youtube_1080p"');
    expect(queueTabHtml).toContain('data-deliver-preset="tiktok_shorts_9x16"');
    expect(queueTabHtml).toContain('data-deliver-preset="client_review_light"');
    expect(queueTabHtml).toContain('data-deliver-preset="thumbnail_png"');
    expect(queueTabHtml).toContain('data-deliver-preset="podcast_audio_only"');
    expect(queueTabHtml).toContain("Deliver_Studio_2026_web.webm");
    expect(queueTabHtml).toContain("Deliver_Studio_2026_shorts_9x16.mp4");
    expect(queueTabHtml).toContain("Deliver_Studio_2026_thumbnail.png");
    expect(queueTabHtml).toContain("Deliver_Studio_2026_audio.m4a");
    expect(queueTabHtml).toContain("計 4 件");
    expect(queueTabHtml).toContain("合計見積もり");
    expect(queueTabHtml).toContain("すべて書き出し開始");
    expect(queueTabHtml).toContain("完了を消去");

    // 4. 重複ファイル名と失敗状態の UI レンダリング（警告バナー・失敗バッジ・失敗分を再実行ボタン）
    const duplicateAndFailedJobs: RenderQueueJob[] = [
      { ...queuedJobs[0], outputPath: "shared_output.mp4", status: "queued" },
      {
        ...queuedJobs[1],
        outputPath: "shared_output.mp4",
        status: "failed",
        progressPct: 40,
        errorMessage: "エンコーダ初期化エラー",
      },
    ];
    const alertPanelHtml = renderToStaticMarkup(
      createElement(RenderQueuePanel, {
        jobs: duplicateAndFailedJobs,
        projectId: project.id,
        baseFileName: project.name,
        durationMs: timeline.totalDurationMs,
        isRunning: false,
        onChangeJobs: () => {},
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );
    expect(alertPanelHtml).toContain('data-testid="render-queue-duplicate-warning"');
    expect(alertPanelHtml).toContain("出力ファイル名の重複を検出しました");
    expect(alertPanelHtml).toContain("エンコーダ初期化エラー");
    expect(alertPanelHtml).toContain('data-testid="render-queue-retry-failed-btn"');
    expect(alertPanelHtml).toContain("失敗分を再実行");

    // 5. executeRenderQueueJobWithStudio による実スタジオ書き出しハンドラ一括実行
    const batchResult = await runRenderQueueSequential(
      queuedJobs,
      async (job, ctx) => {
        await executeRenderQueueJobWithStudio(studio, job, ctx);
      },
      (_updated, allJobs) => {
        renderQueueActions.setJobs(allJobs);
      },
    );

    expect(batchResult.failedIds).toEqual([]);
    expect(batchResult.completedIds).toHaveLength(4);

    // 動画・音声ジョブは拡張子を重複させず適切なプリセット・寸法・画質・ラウドネスで exportTimelineVideo へ渡される
    expect(exportedVideos).toEqual([
      {
        outputName: "Deliver_Studio_2026_web",
        presetId: "landscape_16_9",
        width: 1920,
        height: 1080,
        fps: 30,
        mixPreset: "full_mix",
        includeSubtitles: true,
        qualityPreset: "sns_standard",
        loudnessTargetLufs: -14,
      },
      {
        outputName: "Deliver_Studio_2026_shorts_9x16",
        presetId: "vertical_9_16",
        width: 1080,
        height: 1920,
        fps: 30,
        mixPreset: "full_mix",
        includeSubtitles: true,
        qualityPreset: "sns_standard",
        videoBitrateKbps: 8000,
        loudnessTargetLufs: -14,
      },
      {
        outputName: "Deliver_Studio_2026_audio",
        presetId: "landscape_16_9",
        fps: 30,
        mixPreset: "voice_only",
        includeSubtitles: false,
        qualityPreset: "sns_standard",
        loudnessTargetLufs: -16,
      },
    ]);

    // サムネイル PNG ジョブは exportPhotoImage へ正しく渡される
    expect(exportedPhotos).toEqual([
      {
        format: "png",
        outputName: "Deliver_Studio_2026_thumbnail",
      },
    ]);
  });

  it("シナリオ 4 (Issue #235): ExportModal レンダーキューで主ボタン「すべて書き出し開始」と合計見積もりサマリーが 1 か所に統一され、重複警告＋4 ジョブでも副操作が固定フッターから迷わず使える", async () => {
    const countOccurrences = (haystack: string, needle: string): number =>
      haystack.split(needle).length - 1;

    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Campaign_Batch_235",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const baseTimeline = await client.getTimeline(project.id);
    const timeline: TimelineSnapshotDto_Serialize = {
      ...baseTimeline,
      totalDurationMs: 60_000,
      fps: 30,
    };
    const studio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      exportModalOpen: true,
    });

    // 1. 4 件の納品プリセット（うち 2 件は出力ファイル名重複）をキューへ登録
    const ytJob = createPresetRenderJob({
      presetId: "youtube_1080p",
      projectId: project.id,
      baseFileName: "Campaign_235",
      durationMs: 60_000,
    });
    const shortsJob = {
      ...createPresetRenderJob({
        presetId: "tiktok_shorts_9x16",
        projectId: project.id,
        baseFileName: "Campaign_235",
        durationMs: 60_000,
      }),
      outputPath: ytJob.outputPath,
    };
    const thumbJob = createPresetRenderJob({
      presetId: "thumbnail_png",
      projectId: project.id,
      baseFileName: "Campaign_235",
      durationMs: 60_000,
    });
    const audioJob = createPresetRenderJob({
      presetId: "podcast_audio_only",
      projectId: project.id,
      baseFileName: "Campaign_235",
      durationMs: 60_000,
    });

    renderQueueActions.setJobs([ytJob, shortsJob, thumbJob, audioJob]);
    const totals = computeQueueTotals([ytJob, shortsJob, thumbJob, audioJob]);

    const modalHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "queue",
      }),
    );

    // 2. 重複ファイル名警告バナーと 4 ジョブがすべて表示されている
    expect(modalHtml).toContain('data-testid="render-queue-duplicate-warning"');
    expect(modalHtml).toContain("出力ファイル名の重複を検出しました");
    expect(countOccurrences(modalHtml, 'data-job-status="queued"')).toBe(4);

    // 3. 主ボタン「すべて書き出し開始」は 1 か所（固定フッター内）のみに統一されている
    expect(countOccurrences(modalHtml, "すべて書き出し開始")).toBe(1);
    expect(countOccurrences(modalHtml, 'data-testid="render-queue-start-btn"')).toBe(1);

    // 4. 合計件数・合計見積もり・所要目安は固定サマリー（export-estimate-summary）の 1 か所のみ（三重重複なし）
    expect(countOccurrences(modalHtml, 'data-testid="export-estimate-summary"')).toBe(1);
    expect(countOccurrences(modalHtml, "計 4 件")).toBe(1);
    expect(countOccurrences(modalHtml, "合計見積もり")).toBe(1);
    expect(countOccurrences(modalHtml, totals.formattedTotalSize)).toBe(1);
    expect(countOccurrences(modalHtml, "所要目安")).toBe(1);
    expect(modalHtml).not.toContain('data-testid="render-queue-summary-text"');
    expect(modalHtml).not.toContain('data-testid="render-queue-controls"');

    // 5. 720p レイアウト維持: 本文 → 固定サマリー → 固定フッター（完了を消去 + すべて書き出し開始）の順
    const bodyIdx = modalHtml.indexOf('data-testid="export-modal-body"');
    const summaryIdx = modalHtml.indexOf('data-testid="export-estimate-summary"');
    const footerIdx = modalHtml.indexOf('data-testid="export-modal-footer"');
    const clearBtnIdx = modalHtml.indexOf('data-testid="render-queue-clear-completed-btn"');
    const startBtnIdx = modalHtml.indexOf('data-testid="render-queue-start-btn"');
    expect(summaryIdx).toBeGreaterThan(bodyIdx);
    expect(footerIdx).toBeGreaterThan(summaryIdx);
    expect(clearBtnIdx).toBeGreaterThan(footerIdx);
    expect(startBtnIdx).toBeGreaterThan(footerIdx);

    // 6. 完了・失敗が混在する状態でも固定フッターに「失敗分を再実行」「完了を消去」が各 1 つずつ揃い操作できる
    renderQueueActions.setJobs([
      { ...ytJob, status: "completed", progressPct: 100 },
      {
        ...shortsJob,
        status: "failed",
        progressPct: 45,
        errorMessage: "ディスク容量不足",
      },
      thumbJob,
      audioJob,
    ]);
    const mixedHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "queue",
      }),
    );
    expect(countOccurrences(mixedHtml, 'data-testid="render-queue-retry-failed-btn"')).toBe(1);
    expect(countOccurrences(mixedHtml, 'data-testid="render-queue-clear-completed-btn"')).toBe(1);
    expect(countOccurrences(mixedHtml, "すべて書き出し開始")).toBe(1);
    const retryBtnIdx = mixedHtml.indexOf('data-testid="render-queue-retry-failed-btn"');
    expect(retryBtnIdx).toBeGreaterThan(mixedHtml.indexOf('data-testid="export-modal-footer"'));

    // 失敗分再実行 & 完了消去アクションの動作確認
    const afterRetry = renderQueueActions.retryFailed();
    expect(afterRetry.find((j) => j.id === shortsJob.id)?.status).toBe("queued");
    expect(afterRetry.find((j) => j.id === ytJob.id)?.status).toBe("completed");
    const afterClear = renderQueueActions.clearCompleted();
    expect(afterClear).toHaveLength(3);
    expect(afterClear.some((j) => j.id === ytJob.id)).toBe(false);

    // 7. RenderQueuePanel 単体利用時は既定で主ボタンを表示し、hidePrimaryStartButton 指定時のみ主ボタンを省略できる
    const standaloneDefaultHtml = renderToStaticMarkup(
      createElement(RenderQueuePanel, {
        jobs: [ytJob, thumbJob],
        projectId: project.id,
        baseFileName: project.name,
        durationMs: timeline.totalDurationMs,
        isRunning: false,
        onChangeJobs: () => {},
        onStartBatch: () => {},
        onCancelBatch: () => {},
      }),
    );
    expect(standaloneDefaultHtml).toContain('data-testid="render-queue-start-btn"');
    expect(standaloneDefaultHtml).toContain('data-testid="render-queue-summary-text"');

    const standaloneNoPrimaryHtml = renderToStaticMarkup(
      createElement(RenderQueuePanel, {
        jobs: [ytJob, thumbJob],
        projectId: project.id,
        baseFileName: project.name,
        durationMs: timeline.totalDurationMs,
        isRunning: false,
        onChangeJobs: () => {},
        onStartBatch: () => {},
        onCancelBatch: () => {},
        hidePrimaryStartButton: true,
      }),
    );
    expect(standaloneNoPrimaryHtml).not.toContain('data-testid="render-queue-start-btn"');
    expect(standaloneNoPrimaryHtml).toContain('data-testid="render-queue-clear-completed-btn"');
  });
});
