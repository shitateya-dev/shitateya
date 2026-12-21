import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { convertPhotoHistogramDto, RgbHistogram } from "../features/inspector/RgbHistogram";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import {
  classifyPhotoError,
  extractBackendErrorMessage,
  formatPhotoDiagnosticSummary,
} from "../features/photo/photoErrorDiagnostics";
import {
  executeSamplePhotoPixelWithDiagnostic,
  fetchTauriPhotoHistogramWithDiagnostic,
  type PhotoDiagnosticsBackend,
  probeTauriPhotoPreview,
  retryTauriPhotoPreview,
} from "../features/photo/photoLayerCommands";
import { getPhotoProState, photoProActions } from "../features/photo/photoProStore";
import {
  getRecoveryState,
  recoveryStoreActions,
  resetRecoveryStore,
} from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import { ExportModal } from "../features/topbar/ExportModal";
import type {
  PhotoHistogramDto,
  PreviewMetaDto,
  ProjectSnapshotDto_Serialize,
  SampledPixelDto,
} from "../generated/bindings";

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "tauri",
    appInfo: {
      name: "Shitateya",
      version: "0.0.10",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline: null,
    workspace: "photo",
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
    exportPhotoPsd: async () => null,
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

function makeSampleHistogramDto(): PhotoHistogramDto {
  const bins = Array.from({ length: 256 }, (_, idx) => (idx === 128 ? 1024 : 0));
  return {
    r: bins,
    g: bins,
    b: bins,
    luma: bins,
    pixelCount: 1024,
    meanLuminance: 0.5,
  };
}

const MISSING_FONT_TAURI_ERROR = {
  code: "render_error",
  message:
    "文字を描くための書体が見つかりません（探した場所: SHITATEYA_FONT_DIRS で指定された場所（/tmp/shitateya_empty_fonts））。日本語の書体を導入してください（Ubuntu: sudo apt install fonts-noto-cjk）。",
};

afterEach(() => {
  photoProActions.resetPhotoProState();
  resetRecoveryStore(null);
});

describe("Photo 確認用表示・ヒストグラム・スポイト・書き出しのエラー診断と再起動なし復旧シナリオ (Issue #109)", () => {
  it("シナリオ 1: 日本語書体が無い端末で文字レイヤー作品を開いたとき、確認用表示・ヒストグラム・スポイト・書き出しの全てに書体不足の理由と導入方法および再読み込み導線が表示される", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "AutumnPoster_Text",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "見出しタイトル",
      kind: "text",
      sourcePath: null,
    });

    // Tauri AppError オブジェクト ({ code, message }) を汎用文言へ潰さず実メッセージを取り出せる
    expect(extractBackendErrorMessage(MISSING_FONT_TAURI_ERROR)).toContain("fonts-noto-cjk");
    expect(extractBackendErrorMessage(MISSING_FONT_TAURI_ERROR)).not.toBe("操作に失敗しました");

    const missingFontBackend: PhotoDiagnosticsBackend = {
      getPreviewMeta: vi.fn(async () => {
        throw MISSING_FONT_TAURI_ERROR;
      }),
      getPhotoHistogram: vi.fn(async () => {
        throw MISSING_FONT_TAURI_ERROR;
      }),
      samplePhotoPixel: vi.fn(async () => {
        throw MISSING_FONT_TAURI_ERROR;
      }),
    };

    // 1. 確認用表示（プレビュー）の診断
    const previewRes = await probeTauriPhotoPreview(project.id, missingFontBackend);
    expect(previewRes.ok).toBe(false);
    if (!previewRes.ok) {
      expect(previewRes.diagnostic.category).toBe("missing_font");
      expect(previewRes.diagnostic.title).toContain("書体");
      expect(previewRes.diagnostic.reason).toContain("/tmp/shitateya_empty_fonts");
      expect(previewRes.diagnostic.remediation).toContain("sudo apt install fonts-noto-cjk");
      expect(previewRes.diagnostic.remediation).toContain("再起動せずに");
      expect(previewRes.diagnostic.canRetry).toBe(true);
    }

    const studio = buildMockStudio(project);
    const viewportHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(viewportHtml).toContain('data-testid="photo-preview-error-diagnostic"');
    expect(viewportHtml).toContain('data-diagnostic-category="missing_font"');
    expect(viewportHtml).toContain('role="alert"');
    expect(viewportHtml).toContain("sudo apt install fonts-noto-cjk");
    expect(viewportHtml).toContain('data-testid="photo-preview-retry-btn"');
    expect(viewportHtml).toContain("再読み込み");

    // 2. 色の分布（ヒストグラム）の診断
    const histRes = await fetchTauriPhotoHistogramWithDiagnostic(project.id, missingFontBackend);
    expect(histRes.ok).toBe(false);
    const histDiag = getPhotoProState().histogramDiagnostic;
    expect(histDiag?.category).toBe("missing_font");

    const histogramHtml = renderToStaticMarkup(
      createElement(RgbHistogram, {
        histogram: null,
        diagnostic: histDiag,
        onRetry: () => {},
      }),
    );
    expect(histogramHtml).toContain('data-testid="histogram-error-diagnostic"');
    expect(histogramHtml).toContain('data-diagnostic-category="missing_font"');
    expect(histogramHtml).toContain("sudo apt install fonts-noto-cjk");
    expect(histogramHtml).toContain('data-testid="histogram-retry-btn"');

    // 3. スポイトの色取得エラー診断（トースト + ツール使用時のインライン通知）
    const sampleRes = await executeSamplePhotoPixelWithDiagnostic(
      project.id,
      320,
      180,
      missingFontBackend,
    );
    expect(sampleRes.ok).toBe(false);
    expect(getPhotoProState().eyedropperDiagnostic?.category).toBe("missing_font");
    expect(getRecoveryState().toasts.some((t) => t.message.includes("fonts-noto-cjk"))).toBe(true);

    const eyedropperViewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudio(project, { activeTool: "eyedropper" }),
        previewDiagnostic: null,
      }),
    );
    expect(eyedropperViewportHtml).toContain('data-testid="photo-eyedropper-error-diagnostic"');
    expect(eyedropperViewportHtml).toContain("sudo apt install fonts-noto-cjk");

    // 4. 書き出し失敗時の診断カードとトースト（汎用エラーや進行中フリーズにしない）
    const exportDiag = classifyPhotoError(MISSING_FONT_TAURI_ERROR, "export");
    expect(exportDiag.category).toBe("missing_font");
    expect(exportDiag.title).toContain("書体");
    expect(exportDiag.remediation).toContain("sudo apt install fonts-noto-cjk");
    photoProActions.setExportDiagnostic(exportDiag);

    const exportModalHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: buildMockStudio(project, { exportModalOpen: true }),
        initialTarget: "photo",
      }),
    );
    expect(exportModalHtml).toContain('data-testid="export-error-diagnostic"');
    expect(exportModalHtml).toContain('data-diagnostic-category="missing_font"');
    expect(exportModalHtml).toContain("sudo apt install fonts-noto-cjk");
    expect(exportModalHtml).toContain('data-testid="export-retry-btn"');
    expect(exportModalHtml).toContain("再試行");

    recoveryStoreActions.pushToast({
      severity: "error",
      title: exportDiag.title,
      message: formatPhotoDiagnosticSummary(exportDiag),
      autoDismissMs: null,
    });
    const overlaysHtml = renderToStaticMarkup(createElement(StudioOverlays, { studio }));
    expect(overlaysHtml).toContain(exportDiag.title);
    expect(overlaysHtml).toContain("sudo apt install fonts-noto-cjk");
  });

  it("シナリオ 2: 壊れた画像・欠損素材・保存先権限エラー・キャンバス外スポイト座標で原因と対象パスを具体的に案内する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "BrokenAssetCase",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "主役写真",
      kind: "image",
      sourcePath: "/projects/poster/broken_hero.png",
    });

    const corruptImageError = {
      code: "render_error",
      message:
        "Failed to decode layer image '/projects/poster/broken_hero.png': decoding error: corrupt PNG chunk",
    };

    // 1. プレビュー・書き出し・ヒストグラム・スポイトすべてでファイル名と原因が伝わる
    const previewDiag = classifyPhotoError(corruptImageError, "preview");
    expect(previewDiag.category).toBe("corrupt_or_missing_asset");
    expect(previewDiag.assetPath).toBe("/projects/poster/broken_hero.png");
    expect(previewDiag.reason).toContain("/projects/poster/broken_hero.png");
    expect(previewDiag.title).not.toBe("操作に失敗しました");
    expect(previewDiag.canRetry).toBe(true);

    const exportDiag = classifyPhotoError(corruptImageError, "export");
    expect(exportDiag.category).toBe("corrupt_or_missing_asset");
    expect(exportDiag.reason).toContain("/projects/poster/broken_hero.png");

    const histDiag = classifyPhotoError(corruptImageError, "histogram");
    expect(histDiag.category).toBe("corrupt_or_missing_asset");
    expect(histDiag.reason).toContain("/projects/poster/broken_hero.png");

    const viewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudio(project),
        previewDiagnostic: previewDiag,
      }),
    );
    expect(viewportHtml).toContain('data-testid="photo-preview-error-diagnostic"');
    expect(viewportHtml).toContain('data-diagnostic-category="corrupt_or_missing_asset"');
    expect(viewportHtml).toContain("/projects/poster/broken_hero.png");

    // 2. 存在しない素材ファイルエラー
    const missingAssetDiag = classifyPhotoError(
      {
        code: "not_found",
        message: "open failed: No such file or directory '/projects/poster/missing_bg.webp'",
      },
      "preview",
    );
    expect(missingAssetDiag.category).toBe("corrupt_or_missing_asset");
    expect(missingAssetDiag.assetPath).toBe("/projects/poster/missing_bg.webp");
    expect(missingAssetDiag.reason).toContain("見つかりません");

    // 3. 保存先の書き込み権限エラー (I/O)
    const ioDiag = classifyPhotoError(
      {
        code: "io_error",
        message: "Write image failed: Permission denied (os error 13)",
      },
      "export",
    );
    expect(ioDiag.category).toBe("permission_or_io");
    expect(ioDiag.remediation).toContain("書き込み権限");

    const exportModalHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio: buildMockStudio(project, { exportModalOpen: true }),
        initialTarget: "photo",
        exportDiagnostic: ioDiag,
      }),
    );
    expect(exportModalHtml).toContain('data-testid="export-error-diagnostic"');
    expect(exportModalHtml).toContain('data-diagnostic-category="permission_or_io"');
    expect(exportModalHtml).toContain("書き込み権限");

    // 4. スポイトのキャンバス外座標エラー (invalid_parameters)
    const outOfBoundsDiag = classifyPhotoError(
      {
        code: "invalid_input",
        message: "Sample coordinate (2400, 1200) is outside rendered canvas 1920x1080",
      },
      "eyedropper",
    );
    expect(outOfBoundsDiag.category).toBe("invalid_parameters");
    expect(outOfBoundsDiag.title).toContain("キャンバス外");
    expect(outOfBoundsDiag.remediation).toContain("キャンバス内");
  });

  it("シナリオ 3: 書体を導入した後に再読み込みを実行すると、アプリを再起動せずに診断表示が消え、確認用表示・ヒストグラム・スポイトが復旧する", async () => {
    const client = createBrowserStudioClient();
    const baseProject = await client.createProject({
      name: "RecoverWithoutRestart",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: baseProject.id,
      name: "日本語見出し",
      kind: "text",
      sourcePath: null,
    });

    let fontInstalled = false;
    const backend: PhotoDiagnosticsBackend = {
      getPreviewMeta: vi.fn(async (projectId: string): Promise<PreviewMetaDto> => {
        if (!fontInstalled) {
          throw MISSING_FONT_TAURI_ERROR;
        }
        return {
          mediaUri: `shitateya-media://localhost/preview/${projectId}/${project.revision}`,
          projectId,
          revision: project.revision,
          width: 1280,
          height: 720,
          mimeType: "image/png",
          byteSize: 48_120,
        };
      }),
      getPhotoHistogram: vi.fn(async (): Promise<PhotoHistogramDto> => {
        if (!fontInstalled) {
          throw MISSING_FONT_TAURI_ERROR;
        }
        return makeSampleHistogramDto();
      }),
      samplePhotoPixel: vi.fn(async (input): Promise<SampledPixelDto> => {
        if (!fontInstalled) {
          throw MISSING_FONT_TAURI_ERROR;
        }
        return {
          x: input.x,
          y: input.y,
          r: 255,
          g: 255,
          b: 255,
          a: 255,
          hex: "#ffffff",
        };
      }),
    };

    // 1. 書体未導入の状態で失敗し、診断オーバーレイが表示される
    const failedPreview = await probeTauriPhotoPreview(project.id, backend);
    const failedHist = await fetchTauriPhotoHistogramWithDiagnostic(project.id, backend);
    const failedSample = await executeSamplePhotoPixelWithDiagnostic(project.id, 64, 64, backend);
    expect(failedPreview.ok).toBe(false);
    expect(failedHist.ok).toBe(false);
    expect(failedSample.ok).toBe(false);
    expect(getPhotoProState().previewDiagnostic?.category).toBe("missing_font");
    expect(getPhotoProState().histogramDiagnostic?.category).toBe("missing_font");
    expect(getPhotoProState().eyedropperDiagnostic?.category).toBe("missing_font");

    const beforeRecoveryHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: buildMockStudio(project) }),
    );
    expect(beforeRecoveryHtml).toContain('data-testid="photo-preview-error-diagnostic"');

    // 2. ユーザーが書体を導入し、アプリを再起動せず「再読み込み」を実行
    fontInstalled = true;
    const retryResult = await retryTauriPhotoPreview(project.id, backend);
    expect(retryResult.ok).toBe(true);
    expect(getPhotoProState().previewDiagnostic).toBeNull();
    expect(getPhotoProState().histogramDiagnostic).toBeNull();
    expect(getPhotoProState().eyedropperDiagnostic).toBeNull();
    expect(getPhotoProState().previewReloadNonce).toBe(1);

    // 3. ヒストグラムとスポイトも同じプロセス内のまま再取得できて正常復帰する
    const recoveredHist = await fetchTauriPhotoHistogramWithDiagnostic(project.id, backend);
    expect(recoveredHist.ok).toBe(true);
    const histogramBuckets = recoveredHist.ok
      ? convertPhotoHistogramDto(recoveredHist.histogram)
      : null;
    expect(histogramBuckets?.meanRgb).toEqual([128, 128, 128]);

    const recoveredSample = await executeSamplePhotoPixelWithDiagnostic(
      project.id,
      64,
      64,
      backend,
    );
    expect(recoveredSample.ok).toBe(true);
    if (recoveredSample.ok) {
      expect(recoveredSample.color.hex).toBe("#FFFFFF");
    }

    // 4. 復旧後の PhotoViewport / RgbHistogram からエラーカードが消え、再読み込み用 URI で描画される
    const afterRecoveryViewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildMockStudio(project, { histogram: histogramBuckets }),
      }),
    );
    expect(afterRecoveryViewportHtml).not.toContain('data-testid="photo-preview-error-diagnostic"');
    expect(afterRecoveryViewportHtml).toContain("reload=1");

    const afterRecoveryHistHtml = renderToStaticMarkup(
      createElement(RgbHistogram, {
        histogram: histogramBuckets,
        diagnostic: getPhotoProState().histogramDiagnostic,
        onRetry: () => {},
      }),
    );
    expect(afterRecoveryHistHtml).not.toContain('data-testid="histogram-error-diagnostic"');
  });
});
