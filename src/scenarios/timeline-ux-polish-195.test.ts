import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { MediaPoolItem } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { MediaPool } from "../features/timeline/MediaPool";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { resetProEditsState } from "../features/timeline/proEditsStore";
import { SafeZoneOverlay } from "../features/timeline/SafeZoneOverlay";
import { computeBroadcastSafeZones, computeSnsSafeZone } from "../features/timeline/safeZoneGuides";
import { TimelineInspector } from "../features/timeline/TimelineInspector";
import { timelineMarkersStoreActions } from "../features/timeline/timelineMarkersStore";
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
      version: "0.0.10",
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
    exportModalOpen: false,
    setExportModalOpen: noop,
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    applyCreativePreset: asyncNoop,
    setTrackAudioMix: asyncNoop,
    setClipAudioMix: asyncNoop,
    setClipMuted: asyncNoop,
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
    playheadMs: 1500,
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

async function createTimelinePolishFixture() {
  const client = createBrowserStudioClient();
  const project = await client.createProject({
    name: "Timeline UX Polish 195",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const added = await client.addMediaAssets({
    projectId: project.id,
    paths: ["/media/opening.mp4", "/media/key_visual.png", "/media/bgm.wav"],
  });
  const [videoAsset, photoAsset, bgmAsset] = added.addedAssets;

  let timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "v1",
    items: [
      { assetId: videoAsset.id, durationMs: 4000 },
      { assetId: photoAsset.id, durationMs: 3000 },
    ],
    placementMode: "append",
  });
  timeline = await client.appendMediaClips({
    projectId: project.id,
    trackId: "a_bgm",
    items: [{ assetId: bgmAsset.id, durationMs: 7000 }],
    placementMode: "append",
  });

  const mediaPool: MediaPoolItem[] = [
    {
      id: "asset_vid",
      name: "opening.mp4",
      kind: "video",
      sourcePath: "/media/opening.mp4",
      durationMs: 4000,
      resolution: "1920×1080",
      suggestedTrackKind: "video",
      accentHex: "#3b82c4",
    },
    {
      id: "asset_missing",
      name: "offline_clip.mov",
      kind: "video",
      sourcePath: "/media/offline_clip.mov",
      durationMs: 5000,
      resolution: "1920×1080",
      suggestedTrackKind: "video",
      accentHex: "#3b82c4",
      isMissing: true,
    },
  ];

  return { project: added.project, timeline, mediaPool };
}

function extractSvgTextAttrs(
  html: string,
  testId: string,
): { x: number; y: number; textAnchor: string; fontSize: number } {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tagMatch = html.match(new RegExp(`<text[^>]*data-testid="${escaped}"[^>]*>`));
  expect(tagMatch).not.toBeNull();
  const tag = tagMatch?.[0] ?? "";
  const x = Number.parseFloat(tag.match(/\bx="([^"]+)"/)?.[1] ?? "NaN");
  const y = Number.parseFloat(tag.match(/\by="([^"]+)"/)?.[1] ?? "NaN");
  const fontSize = Number.parseFloat(tag.match(/\bfont-size="([^"]+)"/)?.[1] ?? "NaN");
  const textAnchor = tag.match(/\btext-anchor="([^"]+)"/)?.[1] ?? "start";
  return { x, y, textAnchor, fontSize };
}

describe("Issue #195: タイムライン UX 仕上げ（下部ツールバー非見切れ・スマートビン非省略・安全域ラベル非重なり・インスペクタ整理）利用者シナリオ", () => {
  afterEach(() => {
    resetProEditsState();
    timelineMarkersStoreActions.reset({ clearStorage: true });
  });

  it("シナリオ 1: 1280×720 ノートPC画面でタイムライン下部操作バーが横見切れせず全ボタン（+ 調整クリップ含む）とマーカー一覧が破綻なく表示される", async () => {
    const { project, timeline } = await createTimelinePolishFixture();

    const laptopStudio = buildMockStudio(project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
    });
    const laptopHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: laptopStudio,
        initialMarkersPanelOpen: true,
      }),
    );

    // ツールバーが横スクロール切断 (overflow-x-auto) に頼らず flex-wrap のレスポンシブ構成になっている
    const toolbarActionsTag =
      laptopHtml.match(/<div[^>]*data-testid="timeline-toolbar-actions"[^>]*>/)?.[0] ?? "";
    expect(toolbarActionsTag).toContain("flex-wrap");
    expect(toolbarActionsTag).not.toContain("overflow-x-auto");
    expect(laptopHtml).toContain('data-testid="timeline-toolbar" data-toolbar-density="compact"');

    // ノートPC幅では主要アクションを簡潔化し、トラック追加・マーカー操作をピル統合しつつ + 調整クリップまで全て視認可能
    expect(laptopHtml).toContain('data-testid="timeline-add-track-group"');
    expect(laptopHtml).toContain('data-testid="timeline-marker-action-group"');
    expect(laptopHtml).toContain('data-testid="add-adjustment-clip-btn"');
    expect(laptopHtml).toContain("+ 調整クリップ");
    expect(laptopHtml).toContain("ビート検出");
    expect(laptopHtml).toContain("+ マーカー");
    expect(laptopHtml).toContain('data-testid="markers-beat-drawer"');
    expect(laptopHtml).toContain('data-testid="markers-beat-panel"');

    // 1920×1080 デスクトップ幅ではフル表記を維持する
    const desktopStudio = buildMockStudio(project, timeline, {
      density: "desktop",
      viewportWidth: 1920,
    });
    const desktopHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, { studio: desktopStudio }),
    );
    expect(desktopHtml).toContain('data-testid="timeline-toolbar" data-toolbar-density="desktop"');
    expect(desktopHtml).toContain("現在位置で分割");
    expect(desktopHtml).toContain("リップル削除");
    expect(desktopHtml).toContain("+ マーカー (M)");
    expect(desktopHtml).toContain("+ 調整クリップ");
  });

  it("シナリオ 2: メディアプールのスマートビンが 1280×720・1920×1080 の両方で「リンク切れ」「切替効果」を省略せず表示し、検索・並び替え帯を圧縮する", async () => {
    const { project, timeline, mediaPool } = await createTimelinePolishFixture();

    for (const [density, viewportWidth] of [
      ["laptop", 1280],
      ["desktop", 1920],
    ] as const) {
      const studio = buildMockStudio(project, timeline, {
        density,
        viewportWidth,
        mediaPool,
      });
      const html = renderToStaticMarkup(createElement(MediaPool, { studio }));

      // 4 列固定グリッドを廃止し、flex-wrap ピルで全ラベルを whitespace-nowrap 表示する
      const smartBinsTag = html.match(/<div[^>]*data-testid="media-smart-bins"[^>]*>/)?.[0] ?? "";
      expect(smartBinsTag).toContain("flex-wrap");
      expect(smartBinsTag).not.toContain("grid-cols-4");

      // 「リンク切れ」「切替効果」のボタンおよびテキストが truncate 省略されないこと
      expect(html).toContain('<span class="whitespace-nowrap">リンク切れ</span>');
      expect(html).toContain('<span class="whitespace-nowrap">切替効果</span>');
      expect(html).not.toContain('<span class="truncate">リンク切れ</span>');
      expect(html).not.toContain('<span class="truncate">切替効果</span>');

      // 検索欄と並び替えが 1 行の media-pool-sort-bar へ統合され、素材一覧の縦幅を確保している
      const sortBarSection =
        html.match(
          /data-testid="media-pool-sort-bar"[\s\S]*?data-testid="media-color-filter-bar"/,
        )?.[0] ?? "";
      expect(sortBarSection).toContain('data-testid="media-pool-search"');
      expect(sortBarSection).toContain('data-testid="media-sort-select"');
      expect(sortBarSection).toContain('data-testid="media-sort-dir-toggle"');
    }
  });

  it("シナリオ 3: SafeZoneOverlay で放送安全域と YouTube/TikTok SNS 安全域を同時表示しても案内ラベルと点線枠が一切重ならない", () => {
    // 1. 1920×1080 横型: broadcast_safe + youtube_16_9 同時表示
    const landscapeHtml = renderToStaticMarkup(
      createElement(SafeZoneOverlay, {
        width: 1920,
        height: 1080,
        activeGuides: ["broadcast_safe", "youtube_16_9"],
      }),
    );

    const broadcast = computeBroadcastSafeZones(1920, 1080);
    const youtube = computeSnsSafeZone("youtube_16_9", 1920, 1080);

    const actionLabel = extractSvgTextAttrs(landscapeHtml, "safe-zone-label-action");
    const titleLabel = extractSvgTextAttrs(landscapeHtml, "safe-zone-label-title");
    const youtubeLabel = extractSvgTextAttrs(landscapeHtml, "safe-zone-label-sns-youtube_16_9");
    const topDangerLabel = extractSvgTextAttrs(
      landscapeHtml,
      "safe-zone-danger-label-youtube_top_title",
    );

    // 放送安全域は左寄せ (start)、YouTube 安全域は右寄せ (end) へ明確分離し、横方向に 800px 以上離れている
    expect(actionLabel.textAnchor).toBe("start");
    expect(titleLabel.textAnchor).toBe("start");
    expect(youtubeLabel.textAnchor).toBe("end");
    expect(youtubeLabel.x - titleLabel.x).toBeGreaterThan(800);
    expect(youtubeLabel.x).toBeLessThanOrEqual(youtube.safeRect.x + youtube.safeRect.width);

    // 上部タイトル注意表示は ACTION 90% の上部点線 (y=54) より上段レーンに配置され線と潰れない
    expect(topDangerLabel.y).toBeLessThan(broadcast.actionSafe.rect.y - 10);

    // 2. 1080×1920 縦型: broadcast_safe + tiktok_9_16 同時表示でも重なりなし
    const portraitHtml = renderToStaticMarkup(
      createElement(SafeZoneOverlay, {
        width: 1080,
        height: 1920,
        activeGuides: ["broadcast_safe", "tiktok_9_16"],
      }),
    );
    const portraitBroadcast = computeBroadcastSafeZones(1080, 1920);
    const portraitTitle = extractSvgTextAttrs(portraitHtml, "safe-zone-label-title");
    const tiktokLabel = extractSvgTextAttrs(portraitHtml, "safe-zone-label-sns-tiktok_9_16");
    const tiktokTopDanger = extractSvgTextAttrs(
      portraitHtml,
      "safe-zone-danger-label-tiktok_top_tabs",
    );

    expect(portraitTitle.textAnchor).toBe("start");
    expect(tiktokLabel.textAnchor).toBe("end");
    expect(tiktokLabel.x - portraitTitle.x).toBeGreaterThan(500);
    expect(tiktokLabel.y).toBeGreaterThan(portraitTitle.y);
    expect(tiktokTopDanger.y).toBeLessThan(portraitBroadcast.actionSafe.rect.y - 20);
  });

  it("シナリオ 4: TimelineInspector の 6 タブ名が日本語に統一され、非音声タブではオーディオミックス帯が 1 行要約へ折りたたまれ縦幅を圧迫しない", async () => {
    const { project, timeline } = await createTimelinePolishFixture();
    const studio = buildMockStudio(project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
    });

    // 色調・字幕・演出タブを開いた既定状態では、オーディオミックス帯は 1 行要約に収まりプリセット群が常時固定されない
    for (const tab of ["color", "subtitle", "pro", "keyframe", "effects"] as const) {
      const html = renderToStaticMarkup(
        createElement(TimelineInspector, { studio, initialTab: tab }),
      );
      expect(html).toContain('data-testid="inspector-header-bar"');
      expect(html).toContain('data-testid="inspector-audio-mix-toggle"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain('data-testid="inspector-audio-mix-summary"');
      expect(html).not.toContain('data-testid="inspector-audio-mix-presets"');

      // 6 タブすべてが分かりやすい日本語表記に統一され、KF / FX の 2 文字英略称が混在しない
      const tablistSection =
        html.match(/data-testid="timeline-inspector-tablist"[\s\S]*?<\/div>/)?.[0] ?? "";
      expect(tablistSection).toContain(">クリップ<");
      expect(tablistSection).toContain(">演出<");
      expect(tablistSection).toContain(">色調<");
      expect(tablistSection).toContain(">字幕<");
      expect(tablistSection).toContain(">動き<");
      expect(tablistSection).toContain(">効果<");
      expect(tablistSection).not.toContain(">KF<");
      expect(tablistSection).not.toContain(">FX<");
      expect(tablistSection).toContain('data-tab="keyframe"');
      expect(tablistSection).toContain('data-tab="effects"');
    }

    // オーディオミックス要約バーを展開したときのみ 3 種のプリセット選択が即座に使える
    const expandedAudioHtml = renderToStaticMarkup(
      createElement(TimelineInspector, {
        studio,
        initialTab: "clip",
        initialAudioMixOpen: true,
      }),
    );
    expect(expandedAudioHtml).toContain('aria-expanded="true"');
    expect(expandedAudioHtml).toContain('data-testid="inspector-audio-mix-presets"');
    expect(expandedAudioHtml).toContain('aria-label="オーディオミックスプリセット"');
  });
});
