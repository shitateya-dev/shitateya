import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  DELIVER_SOCIAL_PRESETS,
  estimateExportFileSize,
  evaluateDeliverCompliance,
  getDeliverSocialPreset,
  mapDeliverPresetToSummaryPlatformId,
  resolveDeliverPresetForCanvas,
} from "../features/topbar/deliverPresetsEngine";
import { ExportModal } from "../features/topbar/ExportModal";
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
      version: "0.0.16",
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

describe("ワンクリック配信プリセット・予想ファイル容量見積もり・プラットフォーム適合事前チェック 利用者シナリオ (Issue #333)", () => {
  it("シナリオ 1: 6種の配信プリセットが推奨解像度・画質・ビットレート・音量基準へ正しく解決され、原寸保存や縦型プレビューも追従する", () => {
    expect(DELIVER_SOCIAL_PRESETS.map((preset) => preset.id)).toEqual([
      "youtube_1080p",
      "shorts_tiktok_reels",
      "instagram_feed",
      "x_twitter",
      "archive_master",
      "quick_preview",
    ]);

    const landscapeCanvas = { width: 1920, height: 1080, fps: 30 };
    const yt = resolveDeliverPresetForCanvas("youtube_1080p", landscapeCanvas);
    expect(yt).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 30,
      qualityPreset: "high",
      targetVideoBitrateKbps: 12000,
      audioBitrateKbps: 192,
      loudnessTarget: "lufs_14",
    });

    const shorts = resolveDeliverPresetForCanvas("shorts_tiktok_reels", landscapeCanvas);
    expect(shorts).toMatchObject({
      width: 1080,
      height: 1920,
      fps: 30,
      qualityPreset: "sns_standard",
      targetVideoBitrateKbps: 10000,
      loudnessTarget: "lufs_14",
    });
    expect(shorts.preset.maxDurationMs).toBe(180_000);

    const insta = resolveDeliverPresetForCanvas("instagram_feed", landscapeCanvas);
    expect(insta).toMatchObject({
      width: 1080,
      height: 1350,
      resolutionOptionId: "instagram_4_5",
      targetVideoBitrateKbps: 8000,
      loudnessTarget: "lufs_14",
    });

    const xPreset = resolveDeliverPresetForCanvas("x_twitter", landscapeCanvas);
    expect(xPreset).toMatchObject({
      width: 1920,
      height: 1080,
      targetVideoBitrateKbps: 6000,
      loudnessTarget: "lufs_14",
    });
    expect(xPreset.preset.maxDurationMs).toBe(140_000);

    // マスター高画質保存は作品キャンバスの原寸解像度と FPS を引き継ぎ -16 LUFS / 24 Mbps / 320 kbps 音声となる
    const customCanvas = { width: 2560, height: 1440, fps: 60 };
    const master = resolveDeliverPresetForCanvas("archive_master", customCanvas);
    expect(master).toMatchObject({
      width: 2560,
      height: 1440,
      fps: 60,
      resolutionOptionId: "project_current",
      qualityPreset: "master",
      targetVideoBitrateKbps: 24000,
      audioBitrateKbps: 320,
      loudnessTarget: "lufs_16",
    });

    // 軽量確認共有は横型キャンバスでは 1280×720、縦型キャンバスでは 720×1280 へ自動追従する
    const quickLandscape = resolveDeliverPresetForCanvas("quick_preview", landscapeCanvas);
    const quickPortrait = resolveDeliverPresetForCanvas("quick_preview", {
      width: 1080,
      height: 1920,
      fps: 30,
    });
    expect(quickLandscape).toMatchObject({
      width: 1280,
      height: 720,
      resolutionOptionId: "hd_720p",
      targetVideoBitrateKbps: 3500,
    });
    expect(quickPortrait).toMatchObject({
      width: 720,
      height: 1280,
      resolutionOptionId: "vertical_720p",
      targetVideoBitrateKbps: 3500,
    });
  });

  it("シナリオ 2: 尺・品質・I/O範囲・音声ビットレートに応じた予想ファイル容量とビットレート計算", () => {
    // 1. 尺が 4 倍になると予想ファイル容量も正確に 4 倍になる
    const shortEst = estimateExportFileSize({
      width: 1080,
      height: 1920,
      fps: 30,
      qualityPreset: "sns_standard",
      targetVideoBitrateKbps: 10000,
      audioBitrateKbps: 192,
      durationMs: 15_000,
    });
    const longEst = estimateExportFileSize({
      width: 1080,
      height: 1920,
      fps: 30,
      qualityPreset: "sns_standard",
      targetVideoBitrateKbps: 10000,
      audioBitrateKbps: 192,
      durationMs: 60_000,
    });
    expect(shortEst.videoMbps).toBe(10.0);
    expect(shortEst.audioKbps).toBe(192);
    expect(shortEst.effectiveDurationSec).toBe(15);
    expect(longEst.estimatedBytes / shortEst.estimatedBytes).toBeCloseTo(4, 2);
    expect(shortEst.formattedSize).toMatch(/MB$/);

    // 2. 軽量確認共有 (3.5 Mbps) < Shorts標準 (10 Mbps) < マスター保存 (24 Mbps / 320 kbps音声)
    const draftEst = estimateExportFileSize({
      width: 1280,
      height: 720,
      fps: 30,
      qualityPreset: "lightweight",
      targetVideoBitrateKbps: 3500,
      audioBitrateKbps: 192,
      durationMs: 60_000,
    });
    const masterEst = estimateExportFileSize({
      width: 1920,
      height: 1080,
      fps: 30,
      qualityPreset: "master",
      targetVideoBitrateKbps: 24000,
      audioBitrateKbps: 320,
      durationMs: 60_000,
    });
    expect(draftEst.estimatedBytes).toBeLessThan(longEst.estimatedBytes);
    expect(longEst.estimatedBytes).toBeLessThan(masterEst.estimatedBytes);
    expect(masterEst.videoMbps).toBe(24.0);
    expect(masterEst.audioKbps).toBe(320);

    // 3. I/O 範囲指定（60秒作品のうち 10秒〜25秒の 15秒間のみ書き出し）で予想容量が 1/4 に短縮される
    const fullRangeEst = estimateExportFileSize({
      width: 1920,
      height: 1080,
      fps: 30,
      qualityPreset: "high",
      totalDurationMs: 60_000,
      rangeMode: "full",
    });
    const ioTrimmedEst = estimateExportFileSize({
      width: 1920,
      height: 1080,
      fps: 30,
      qualityPreset: "high",
      totalDurationMs: 60_000,
      rangeMode: "io_range",
      inPointMs: 10_000,
      outPointMs: 25_000,
    });
    expect(ioTrimmedEst.isIoRangeApplied).toBe(true);
    expect(ioTrimmedEst.effectiveDurationSec).toBe(15);
    expect(ioTrimmedEst.estimatedBytes / fullRangeEst.estimatedBytes).toBeCloseTo(0.25, 2);
  });

  it("シナリオ 3: 縦横比不一致・尺上限超過・音量基準ズレ・拡大書き出しのプラットフォーム事前適合チェック", () => {
    const landscapeCanvas = { width: 1920, height: 1080, fps: 30 };
    const portraitCanvas = { width: 1080, height: 1920, fps: 30 };

    // 1. 横型 1920×1080 キャンバスで縦型 Shorts プリセットを選ぶと縦横比・解像度で警告が出る
    const shortsOnLandscape = evaluateDeliverCompliance(
      getDeliverSocialPreset("shorts_tiktok_reels"),
      landscapeCanvas,
      45_000,
      "lufs_14",
    );
    expect(shortsOnLandscape.overallStatus).toBe("warn");
    expect(shortsOnLandscape.checks.find((c) => c.id === "aspect")?.status).toBe("warn");
    expect(shortsOnLandscape.checks.find((c) => c.id === "aspect")?.suggestedAction?.type).toBe(
      "open_project_settings",
    );
    expect(shortsOnLandscape.checks.find((c) => c.id === "loudness")?.status).toBe("ok");

    // 縦型 1080×1920 キャンバスで 45秒・-14 LUFS なら全項目「適合」
    const shortsOnPortrait = evaluateDeliverCompliance(
      "shorts_tiktok_reels",
      portraitCanvas,
      45_000,
      "lufs_14",
    );
    expect(shortsOnPortrait.overallStatus).toBe("ok");
    expect(shortsOnPortrait.warningCount).toBe(0);

    // Shorts で 90 秒は 3 分上限以内で適合しつつ 60 秒目安の補足が付き、210 秒は上限超過警告になる
    const shorts90s = evaluateDeliverCompliance(
      "shorts_tiktok_reels",
      portraitCanvas,
      90_000,
      "lufs_14",
    );
    expect(shorts90s.checks.find((c) => c.id === "duration")?.status).toBe("ok");
    expect(shorts90s.checks.find((c) => c.id === "duration")?.message).toContain("60 秒");

    const shortsTooLong = evaluateDeliverCompliance(
      "shorts_tiktok_reels",
      portraitCanvas,
      210_000,
      "lufs_14",
    );
    expect(shortsTooLong.checks.find((c) => c.id === "duration")?.status).toBe("warn");
    expect(
      shortsTooLong.checks.find((c) => c.id === "duration")?.suggestedAction?.targetMaxDurationMs,
    ).toBe(180_000);

    // 2. X（旧Twitter）で 180 秒（2分20秒超過）かつラウドネスオフ → 尺上限・音量基準が両方 warn
    const xOverLimit = evaluateDeliverCompliance("x_twitter", landscapeCanvas, 180_000, "off");
    expect(xOverLimit.overallStatus).toBe("warn");
    expect(xOverLimit.checks.find((c) => c.id === "duration")?.status).toBe("warn");
    expect(xOverLimit.checks.find((c) => c.id === "duration")?.message).toContain("2分20秒");
    expect(xOverLimit.checks.find((c) => c.id === "loudness")?.status).toBe("warn");
    expect(
      xOverLimit.checks.find((c) => c.id === "loudness")?.suggestedAction?.targetLoudness,
    ).toBe("lufs_14");

    // 3. 720p キャンバスから 1080p YouTube 書き出しを選ぶと拡大書き出し（解像度）警告が出る
    const upscaleWarn = evaluateDeliverCompliance(
      "youtube_1080p",
      { width: 1280, height: 720, fps: 30 },
      60_000,
      "lufs_14",
    );
    expect(upscaleWarn.checks.find((c) => c.id === "aspect")?.status).toBe("ok");
    expect(upscaleWarn.checks.find((c) => c.id === "resolution")?.status).toBe("warn");
    expect(upscaleWarn.checks.find((c) => c.id === "resolution")?.suggestedAction?.type).toBe(
      "match_canvas_resolution",
    );
  });

  it("シナリオ 4: ExportModal 動画タブに 6 種の配信プリセット・予想容量/ビットレート・適合チェックが描画され、プリセット切替で表示が更新される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Social_Deliver_Demo",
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

    // 1. Shorts / TikTok / Reels 縦型プリセットを横型プロジェクトで開いた場合:
    //    6 種のプリセットボタン + 10.0 Mbps / 192 kbps + 縦横比/解像度の要確認バッジと改善アクションが表示される
    const shortsHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
        initialDeliverPresetId: "shorts_tiktok_reels",
        onOpenProjectSettings: () => {},
      }),
    );

    expect(shortsHtml).toContain('data-testid="deliver-presets-strip"');
    expect(shortsHtml).toContain("grid-cols-2 gap-1.5 sm:grid-cols-3");
    for (const preset of DELIVER_SOCIAL_PRESETS) {
      expect(shortsHtml).toContain(`data-deliver-social-preset="${preset.id}"`);
    }
    expect(shortsHtml).toContain('data-testid="deliver-compliance-checklist"');
    expect(shortsHtml).toContain('data-compliance-overall="warn"');
    expect(shortsHtml).toContain('data-deliver-warning="aspect"');
    expect(shortsHtml).toContain("作品比率を維持");
    expect(shortsHtml).toContain("キャンバス比率を変更");
    expect(shortsHtml).toContain("映像 10.0 Mbps / 音声 192 kbps");
    expect(shortsHtml).toContain("約 ");

    // 2. マスター高画質保存プリセットへ切り替えた場合:
    //    24.0 Mbps / 320 kbps へ上がり、作品原寸・-16 LUFS により全項目「適合」へ更新される
    const masterHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
        initialDeliverPresetId: "archive_master",
      }),
    );
    expect(masterHtml).toContain('data-compliance-overall="ok"');
    expect(masterHtml).toContain("映像 24.0 Mbps / 音声 320 kbps");
    expect(masterHtml).toContain(
      "縦横比・尺上限・音量基準・解像度のすべてが配信推奨条件に適合しています",
    );

    // 3. シングル CTA・720p レイアウト構造（export-modal-body → export-estimate-summary → export-modal-footer）を維持
    expect(masterHtml.split('data-testid="export-estimate-summary"').length - 1).toBe(1);
    const bodyIdx = masterHtml.indexOf('data-testid="export-modal-body"');
    const summaryIdx = masterHtml.indexOf('data-testid="export-estimate-summary"');
    const footerIdx = masterHtml.indexOf('data-testid="export-modal-footer"');
    expect(bodyIdx).toBeGreaterThan(-1);
    expect(summaryIdx).toBeGreaterThan(bodyIdx);
    expect(footerIdx).toBeGreaterThan(summaryIdx);
  });

  it("シナリオ 5 (Issue #358): 縦型プリセットに対する横型出力の誤適合を防ぎ、下部サマリー行の重複・相反バッジを解消する", async () => {
    const landscapeCanvas = { width: 1920, height: 1080, fps: 30 };

    // 1. 縦型 Shorts プリセットに対して横型 1920×1080 出力を指定しても、絶対に「適合」と誤判定されない
    const mismatchedHorizontalOnShorts = evaluateDeliverCompliance(
      "shorts_tiktok_reels",
      landscapeCanvas,
      45_000,
      "lufs_14",
      { width: 1920, height: 1080 },
    );
    expect(mismatchedHorizontalOnShorts.overallStatus).toBe("warn");
    expect(mismatchedHorizontalOnShorts.warningCount).toBeGreaterThanOrEqual(1);
    const aspectCheck = mismatchedHorizontalOnShorts.checks.find((c) => c.id === "aspect");
    expect(aspectCheck?.status).toBe("warn");
    expect(aspectCheck?.message).toContain("9:16 縦型");
    expect(aspectCheck?.suggestedAction?.type).toBe("match_preset_resolution");

    // 2. 配信プリセットと旧プラットフォームバッジの対応マッピングが一貫している
    expect(mapDeliverPresetToSummaryPlatformId("youtube_1080p")).toBe("youtube_1080p");
    expect(mapDeliverPresetToSummaryPlatformId("shorts_tiktok_reels")).toBe("tiktok_reels");
    expect(mapDeliverPresetToSummaryPlatformId("x_twitter")).toBe("x_post");
    expect(mapDeliverPresetToSummaryPlatformId("archive_master")).toBeNull();

    // 3. ExportModal の下部サマリー行で Shorts 選択時に「要確認」と緑の「TikTok・Reels 縦型」が同時出現しない
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Compliance_Consistency_358",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const baseTimeline = await client.getTimeline(project.id);
    const timeline: TimelineSnapshotDto_Serialize = {
      ...baseTimeline,
      totalDurationMs: 18_000,
      fps: 30,
    };
    const studio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      exportModalOpen: true,
    });

    const shortsHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
        initialDeliverPresetId: "shorts_tiktok_reels",
        onOpenProjectSettings: () => {},
      }),
    );
    const shortsSummarySlice = shortsHtml.slice(
      shortsHtml.indexOf('data-testid="export-estimate-summary"'),
      shortsHtml.indexOf('data-testid="export-modal-footer"'),
    );
    // tiktok_reels 判定は1件のみで、中央チェックと同じ warn（要確認）のみ表示され、緑の旧バッジと矛盾しない
    expect(shortsSummarySlice.match(/data-compliance-platform="tiktok_reels"/g)).toHaveLength(1);
    expect(shortsSummarySlice).toContain(
      'data-compliance-platform="tiktok_reels" data-compliance-status="warn"',
    );
    expect(shortsSummarySlice).not.toContain("TikTok・Reels 縦型");

    // 4. 初期 16:9 / YouTube 1080p 時も下部サマリー行に YouTube 1080p バッジが重複表示されない
    const ytHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
        initialDeliverPresetId: "youtube_1080p",
      }),
    );
    const ytSummarySlice = ytHtml.slice(
      ytHtml.indexOf('data-testid="export-estimate-summary"'),
      ytHtml.indexOf('data-testid="export-modal-footer"'),
    );
    expect(ytSummarySlice.match(/data-compliance-platform="youtube_1080p"/g)).toHaveLength(1);
    expect(ytSummarySlice).not.toContain(">YouTube 1080p<");
  });
});
