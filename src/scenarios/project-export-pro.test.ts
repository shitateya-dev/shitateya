import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { ExportModal, executePhotoExportAction } from "../features/topbar/ExportModal";
import {
  estimateExportSize,
  formatByteSize,
  getSnsDeliveryPreset,
  recommendVideoBitrateKbps,
  resolveExportRange,
  SNS_DELIVERY_PRESETS,
} from "../features/topbar/exportEstimator";
import {
  applyProjectSizePreset,
  buildInitialProjectSettings,
  computeAspectLockedDimensions,
  formatAspectRatioLabel,
  PROJECT_SIZE_PRESETS,
  ProjectSettingsModal,
  swapProjectDimensions,
} from "../features/topbar/ProjectSettingsModal";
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

describe("制作途中のプロジェクト解像度・FPS変更＆プロ向け書き出し見積もり・I/O範囲・進行バー UI 利用者シナリオ (Issue #94)", () => {
  it("シナリオ 1: SNS プリセット選択時の解像度・推奨ビットレート・推定ファイル容量・プラットフォーム規格適合チェック", () => {
    expect(SNS_DELIVERY_PRESETS.map((p) => p.id)).toEqual([
      "youtube_4k",
      "youtube_1080p",
      "tiktok_reels",
      "x_video",
    ]);

    const yt4kPreset = getSnsDeliveryPreset("youtube_4k");
    const yt1080Preset = getSnsDeliveryPreset("youtube_1080p");
    const tiktokPreset = getSnsDeliveryPreset("tiktok_reels");
    const xPreset = getSnsDeliveryPreset("x_video");

    // 1. YouTube 4K (3840x2160 60fps 高画質) は 1080p より推奨ビットレート・容量が大幅に大きく、YouTube 4K 規格に適合する
    const est4k = estimateExportSize({
      format: yt4kPreset.format,
      width: yt4kPreset.width,
      height: yt4kPreset.height,
      fps: yt4kPreset.fps,
      durationSec: 60,
      qualityPreset: yt4kPreset.qualityPreset,
      audioSampleRateHz: yt4kPreset.audioSampleRateHz,
    });
    const est1080 = estimateExportSize({
      format: yt1080Preset.format,
      width: yt1080Preset.width,
      height: yt1080Preset.height,
      fps: yt1080Preset.fps,
      durationSec: 60,
      qualityPreset: yt1080Preset.qualityPreset,
      audioSampleRateHz: yt1080Preset.audioSampleRateHz,
    });

    expect(est4k.recommendedVideoBitrateKbps).toBeGreaterThan(
      est1080.recommendedVideoBitrateKbps * 3,
    );
    expect(est4k.estimatedBytes).toBeGreaterThan(est1080.estimatedBytes * 3);
    expect(est4k.formattedSize).toMatch(/MB$/);
    expect(est4k.platformChecks.find((c) => c.platformId === "youtube_4k")?.status).toBe("pass");
    expect(est1080.platformChecks.find((c) => c.platformId === "youtube_1080p")?.status).toBe(
      "pass",
    );

    // 2. TikTok / Reels 縦型 (1080x1920 9:16) は TikTok・Reels 規格に適合し、横型 1080p は縦型規格で fail になる
    const estTikTok = estimateExportSize({
      format: tiktokPreset.format,
      width: tiktokPreset.width,
      height: tiktokPreset.height,
      fps: tiktokPreset.fps,
      durationSec: 30,
      qualityPreset: tiktokPreset.qualityPreset,
      audioSampleRateHz: tiktokPreset.audioSampleRateHz,
    });
    expect(estTikTok.platformChecks.find((c) => c.platformId === "tiktok_reels")?.status).toBe(
      "pass",
    );
    expect(est1080.platformChecks.find((c) => c.platformId === "tiktok_reels")?.status).toBe(
      "fail",
    );

    // 3. X 投稿向け軽量プリセットは 60 秒でも 512MB 上限に余裕で収まり、180 秒動画は X の 140 秒上限超過で fail になる
    const estXOk = estimateExportSize({
      format: xPreset.format,
      width: xPreset.width,
      height: xPreset.height,
      fps: xPreset.fps,
      durationSec: 60,
      qualityPreset: xPreset.qualityPreset,
      audioSampleRateHz: xPreset.audioSampleRateHz,
    });
    const estXTooLong = estimateExportSize({
      format: xPreset.format,
      width: xPreset.width,
      height: xPreset.height,
      fps: xPreset.fps,
      durationSec: 180,
      qualityPreset: xPreset.qualityPreset,
      audioSampleRateHz: xPreset.audioSampleRateHz,
    });
    expect(estXOk.platformChecks.find((c) => c.platformId === "x_post")?.status).toBe("pass");
    expect(estXTooLong.platformChecks.find((c) => c.platformId === "x_post")?.status).toBe("fail");

    // 4. WebM VP9 は同解像度・同品質の MP4 H.264 より推奨ビットレートが低く省容量になる
    const mp4Bitrate = recommendVideoBitrateKbps({
      width: 1920,
      height: 1080,
      fps: 30,
      format: "mp4_h264",
      qualityPreset: "sns_standard",
    });
    const webmBitrate = recommendVideoBitrateKbps({
      width: 1920,
      height: 1080,
      fps: 30,
      format: "webm_vp9",
      qualityPreset: "sns_standard",
    });
    expect(webmBitrate).toBeLessThan(mp4Bitrate);

    // 5. 静止画 (PNG / JPEG / WebP / PSD) の推定容量順と KB/MB 人間可読表記
    const estWebp = estimateExportSize({
      format: "webp",
      width: 1920,
      height: 1080,
      qualityPreset: "sns_standard",
      imageQuality: 85,
    });
    const estJpeg = estimateExportSize({
      format: "jpeg",
      width: 1920,
      height: 1080,
      qualityPreset: "sns_standard",
      imageQuality: 85,
    });
    const estPng = estimateExportSize({
      format: "png",
      width: 1920,
      height: 1080,
      qualityPreset: "sns_standard",
    });
    const estPsd = estimateExportSize({
      format: "psd",
      width: 1920,
      height: 1080,
      qualityPreset: "master",
      layerCount: 6,
    });
    expect(estWebp.estimatedBytes).toBeLessThan(estJpeg.estimatedBytes);
    expect(estJpeg.estimatedBytes).toBeLessThan(estPng.estimatedBytes);
    expect(estPng.estimatedBytes).toBeLessThan(estPsd.estimatedBytes);
    expect(estWebp.formattedSize).toMatch(/KB$|MB$/);
    expect(formatByteSize(512)).toBe("512 B");
    expect(formatByteSize(240 * 1024)).toBe("240 KB");
    expect(formatByteSize(18.5 * 1024 * 1024)).toBe("18.50 MB");
  });

  it("シナリオ 2: タイムライン全体から I/O 範囲へ切り替えると書き出し秒数と推定容量が正確に短縮される", () => {
    const totalDurationMs = 60_000; // 60 秒のタイムライン

    const fullEstimate = estimateExportSize({
      format: "mp4_h264",
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs,
      rangeMode: "full",
      qualityPreset: "sns_standard",
      audioSampleRateHz: 48000,
    });

    const ioEstimate = estimateExportSize({
      format: "mp4_h264",
      width: 1920,
      height: 1080,
      fps: 30,
      totalDurationMs,
      rangeMode: "io_range",
      inPointMs: 10_000,
      outPointMs: 25_000,
      qualityPreset: "sns_standard",
      audioSampleRateHz: 48000,
    });

    expect(fullEstimate.effectiveDurationSec).toBe(60);
    expect(fullEstimate.isIoRangeApplied).toBe(false);
    expect(ioEstimate.effectiveDurationSec).toBe(15);
    expect(ioEstimate.isIoRangeApplied).toBe(true);
    expect(ioEstimate.rangeStartMs).toBe(10_000);
    expect(ioEstimate.rangeEndMs).toBe(25_000);

    // 15 秒 / 60 秒 = 0.25 倍に容量が短縮される
    expect(ioEstimate.estimatedBytes / fullEstimate.estimatedBytes).toBeCloseTo(0.25, 2);

    // 逆転した I/O 範囲（In >= Out）は安全に全体へフォールバックする
    const fallbackRange = resolveExportRange({
      totalDurationMs,
      rangeMode: "io_range",
      inPointMs: 40_000,
      outPointMs: 20_000,
    });
    expect(fallbackRange.isIoActive).toBe(false);
    expect(fallbackRange.durationSec).toBe(60);
  });

  it("シナリオ 3: 制作途中の横型→縦型 9:16 プロジェクト設定切替・縦横入替・縦横比ロック計算", () => {
    expect(PROJECT_SIZE_PRESETS.map((p) => p.id)).toEqual([
      "uhd_4k",
      "hd_1080p",
      "shorts_reels_9_16",
      "square_1_1",
    ]);

    // 1. 初期 1080p 横型 (1920x1080, 30fps, Rec.709, 48kHz, Contain)
    const initial = buildInitialProjectSettings(undefined, {
      width: 1920,
      height: 1080,
      fps: 30,
      colorSpace: "rec709",
      audioSampleRateHz: 48000,
      resizePolicy: "contain",
    });
    expect(formatAspectRatioLabel(initial.width, initial.height)).toBe("16:9");

    // 2. 縦横入替で 1080x1920 (9:16) へ即座に変換
    const swapped = swapProjectDimensions(initial.width, initial.height);
    expect(swapped).toEqual({ width: 1080, height: 1920 });
    expect(formatAspectRatioLabel(swapped.width, swapped.height)).toBe("9:16");

    // 3. Shorts・Reels 縦型プリセット適用後も FPS・カラースペース・音声・リサイズ方針を保持
    const verticalDraft = applyProjectSizePreset(
      { ...initial, fps: 60, colorSpace: "display_p3", resizePolicy: "cover" },
      "shorts_reels_9_16",
    );
    expect(verticalDraft).toEqual({
      width: 1080,
      height: 1920,
      fps: 60,
      colorSpace: "display_p3",
      audioSampleRateHz: 48000,
      resizePolicy: "cover",
    });

    // 4. 縦横比ロック計算: 9:16 で高さを 1280 に変更すると幅は 720 になる
    const locked9x16 = computeAspectLockedDimensions({
      changedAxis: "height",
      nextValue: 1280,
      aspectRatio: 1080 / 1920,
    });
    expect(locked9x16).toEqual({ width: 720, height: 1280 });

    // 5. 縦横比ロック計算: 16:9 で幅を 3840 (4K) に変更すると高さは 2160 になる
    const locked16x9 = computeAspectLockedDimensions({
      changedAxis: "width",
      nextValue: 3840,
      aspectRatio: 1920 / 1080,
    });
    expect(locked16x9).toEqual({ width: 3840, height: 2160 });
  });

  it("シナリオ 4: ExportModal（後方互換＋プロ拡張）と ProjectSettingsModal の SSR 描画確認", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Launch_Promo_2026",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const baseTimeline = await client.getTimeline(project.id);
    const timeline: TimelineSnapshotDto_Serialize = {
      ...baseTimeline,
      totalDurationMs: 45_000,
      fps: 30,
    };

    const studio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      exportModalOpen: true,
    });

    // 1. ExportModal (動画モード + SNS プリセット + I/O 範囲 + 進行バー)
    const videoModalHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
        initialSnsPresetId: "tiktok_reels",
        initialRangeMode: "io_range",
        ioRangeMs: { inPointMs: 5_000, outPointMs: 20_000 },
        exportProgress: {
          status: "running",
          percent: 64,
          stageLabel: "H.264 フレームをエンコード中...",
          etaSeconds: 9,
        },
        onCancelExport: () => {},
      }),
    );

    expect(videoModalHtml).toContain("書き出し設定");
    expect(videoModalHtml).toContain('data-sns-preset="youtube_4k"');
    expect(videoModalHtml).toContain('data-sns-preset="tiktok_reels"');
    expect(videoModalHtml).toContain('data-quality-preset="sns_standard"');
    expect(videoModalHtml).toContain('data-quality-preset="master"');
    expect(videoModalHtml).toContain('data-export-range="full"');
    expect(videoModalHtml).toContain('data-export-range="io_range"');
    expect(videoModalHtml).toContain('data-loudness-target="lufs_14"');
    expect(videoModalHtml).toContain('data-loudness-target="lufs_16"');
    expect(videoModalHtml).toContain("推定ファイル容量");
    expect(videoModalHtml).toContain("15.0秒");
    expect(videoModalHtml).toContain('data-compliance-platform="tiktok_reels"');
    expect(videoModalHtml).toContain('role="progressbar"');
    expect(videoModalHtml).toContain("64%");
    expect(videoModalHtml).toContain("残り約 9 秒");
    expect(videoModalHtml).toContain("書き出しを中止");

    // 2. ExportModal の既存後方互換（studio のみ渡す App.tsx 呼び出し）でも正常描画される
    const compatModalHtml = renderToStaticMarkup(createElement(ExportModal, { studio }));
    expect(compatModalHtml).toContain("Launch_Promo_2026");
    expect(compatModalHtml).toContain("推定ファイル容量");

    // 3. ProjectSettingsModal の SSR 描画確認（4K/1080p/縦型/正方形・入替・ロック・色域・音声・リサイズ方針）
    const settingsModalHtml = renderToStaticMarkup(
      createElement(ProjectSettingsModal, {
        open: true,
        studio,
        initialSettings: {
          width: 1080,
          height: 1920,
          fps: 60,
          colorSpace: "display_p3",
          audioSampleRateHz: 48000,
          resizePolicy: "cover",
        },
        onClose: () => {},
      }),
    );

    expect(settingsModalHtml).toContain("プロジェクト設定");
    expect(settingsModalHtml).toContain('data-project-preset="uhd_4k"');
    expect(settingsModalHtml).toContain('data-project-preset="hd_1080p"');
    expect(settingsModalHtml).toContain('data-project-preset="shorts_reels_9_16"');
    expect(settingsModalHtml).toContain('data-project-preset="square_1_1"');
    expect(settingsModalHtml).toContain('data-testid="project-swap-dimensions"');
    expect(settingsModalHtml).toContain('data-testid="project-aspect-lock"');
    expect(settingsModalHtml).toContain("9:16");
    expect(settingsModalHtml).toContain("Display P3");
    expect(settingsModalHtml).toContain("48 kHz");
    expect(settingsModalHtml).toContain('data-resize-policy="contain"');
    expect(settingsModalHtml).toContain('data-resize-policy="cover"');
    expect(settingsModalHtml).toContain('data-resize-policy="expand_canvas"');
  });

  it("シナリオ 5: updateProjectSettings・Photo品質/倍率・Video I/O範囲＆進捗購読の実バックエンド配線確認 (Issue #94)", async () => {
    const client = createBrowserStudioClient();
    const created = await client.createProject({
      name: "MidEdit_Resize_Wiring",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });

    // 1. 制作途中で 1200×900 @ 60fps へリサイズ → Photo と Timeline の両方が更新され revision が進む
    const resized = await client.updateProjectSettings?.({
      projectId: created.id,
      width: 1200,
      height: 900,
      fps: 60,
    });
    expect(resized).toBeDefined();
    if (!resized) {
      throw new Error("Expected updateProjectSettings result");
    }
    expect(resized.project.canvas.width).toBe(1200);
    expect(resized.project.canvas.height).toBe(900);
    expect(resized.project.canvas.fps).toBe(60);
    expect(resized.project.revision).toBeGreaterThan(created.revision);
    expect(resized.timeline.width).toBe(1200);
    expect(resized.timeline.height).toBe(900);
    expect(resized.timeline.fps).toBe(60);

    // 2. カスタムサイズ (1200×900) が ExportModal の解像度選択肢に反映され、単一サマリー帯が維持される
    const customStudio = buildMockStudio(resized.project, resized.timeline, {
      workspace: "timeline",
      exportModalOpen: true,
    });
    const customHtml = renderToStaticMarkup(
      createElement(ExportModal, { studio: customStudio, initialTarget: "video" }),
    );
    expect(customHtml).toContain("作品サイズ (1200×900)");
    expect(customHtml.split('data-testid="export-estimate-summary"').length - 1).toBe(1);

    // 3. Photo 書き出しで品質・倍率・出力寸法が IPC へ正しく転送され、quality=95 > quality=40 となる
    const capturedPhotoArgs: Array<{
      format: string;
      name: string;
      options?: { quality?: number; scale?: number; outputWidth?: number; outputHeight?: number };
    }> = [];
    const photoMockStudio = buildMockStudio(resized.project, resized.timeline, {
      exportPhotoImage: async (format, outputName, options) => {
        capturedPhotoArgs.push({ format, name: outputName, options });
        return client.exportImage({
          projectId: resized.project.id,
          outputPath: `${outputName}.${format}`,
          format,
          quality: options?.quality ?? null,
          scale: options?.scale ?? null,
          outputWidth: options?.outputWidth ?? null,
          outputHeight: options?.outputHeight ?? null,
        });
      },
    });
    const ok = await executePhotoExportAction(photoMockStudio, "jpeg", "banner_half", {
      quality: 85,
      scale: 0.5,
      outputWidth: 600,
      outputHeight: 450,
    });
    expect(ok).toBe(true);
    expect(capturedPhotoArgs).toEqual([
      {
        format: "jpeg",
        name: "banner_half",
        options: { quality: 85, scale: 0.5, outputWidth: 600, outputHeight: 450 },
      },
    ]);
    const lowJpg = await client.exportImage({
      projectId: resized.project.id,
      outputPath: "q40.jpg",
      format: "jpeg",
      quality: 40,
      scale: 0.5,
    });
    const highJpg = await client.exportImage({
      projectId: resized.project.id,
      outputPath: "q95.jpg",
      format: "jpeg",
      quality: 95,
      scale: 0.5,
    });
    expect(lowJpg.width).toBe(600);
    expect(lowJpg.height).toBe(450);
    expect(highJpg.byteSize).toBeGreaterThan(lowJpg.byteSize);

    // 4. Video I/O 範囲 (1000..2500ms) + 画質プリセット + 進捗イベント購読が単調増加で届く
    const progressEvents: number[] = [];
    const unlisten = await client.subscribeExportProgress?.((ev) => {
      progressEvents.push(ev.percent);
    });
    const videoRes = await client.exportVideo({
      projectId: resized.project.id,
      outputPath: "trimmed.mp4",
      width: 1200,
      height: 900,
      fps: 60,
      mixPreset: "full_mix",
      includeSubtitles: true,
      rangeStartMs: 1000,
      rangeEndMs: 2500,
      qualityPreset: "high",
      loudnessTargetLufs: -14,
    });
    unlisten?.();

    expect(videoRes.durationMs).toBe(1500);
    expect(videoRes.ffmpegFilterSummary).toContain("range=1000..2500ms");
    expect(videoRes.ffmpegFilterSummary).toContain("quality=high");
    expect(progressEvents[0]).toBe(0);
    expect(progressEvents[progressEvents.length - 1]).toBe(100);
    for (let i = 1; i < progressEvents.length; i += 1) {
      expect(progressEvents[i]).toBeGreaterThanOrEqual(progressEvents[i - 1]);
    }
  });
});
