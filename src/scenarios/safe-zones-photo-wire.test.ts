import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import { photoProActions } from "../features/photo/photoProStore";
import {
  getPhotoSafeZoneState,
  PHOTO_SAFE_ZONE_STORAGE_KEY,
  photoSafeZoneActions,
} from "../features/photo/photoSafeZoneStore";
import { SAFE_ZONE_GUIDE_OPTIONS } from "../features/timeline/safeZoneGuides";
import type { ProjectSnapshotDto_Serialize } from "../generated/bindings";

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
}

function buildPhotoStudioStub(
  project: ProjectSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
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

let memoryStorage: MemoryStorage;

beforeEach(() => {
  memoryStorage = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", {
    value: memoryStorage,
    configurable: true,
    writable: true,
  });
  photoProActions.resetPhotoProState();
  photoSafeZoneActions.resetPhotoSafeZoneState({ clearStorage: true });
});

afterEach(() => {
  photoProActions.resetPhotoProState();
  photoSafeZoneActions.resetPhotoSafeZoneState({ clearStorage: true });
});

describe("Photo キャンバス上の構図ガイド・放送安全域・SNS UI被り禁止領域オーバーレイ統合シナリオ (Issue #159 Part 3)", () => {
  it("シナリオ 1: PhotoViewport を開くと折りたたみ式の構図・安全枠切替ボタンが表示され、既存のズーム・ルーラー・変形ハンドル・エラー診断を妨げずにツールバーを開閉できる", async () => {
    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "YouTubeThumbnail_16x9",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: base.id,
      name: "サムネイル見出し",
      kind: "text",
      sourcePath: null,
    });

    const studio = buildPhotoStudioStub(project);

    // 初期状態はコンパクトな折りたたみ表示で、キャンバス操作・ズーム・ルーラー・変形ハンドルを阻害しない
    const initialHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(initialHtml).toContain('data-testid="photo-safe-zone-toggle"');
    expect(initialHtml).toContain('aria-expanded="false"');
    expect(initialHtml).not.toContain('data-testid="photo-safe-zone-popover"');
    expect(initialHtml).not.toContain('data-testid="safe-zone-overlay-svg"');
    expect(initialHtml).toContain('data-testid="photo-ruler-horizontal"');
    expect(initialHtml).toContain('data-testid="layer-transform-overlay"');
    expect(initialHtml).toContain('aria-label="ズーム倍率"');

    // ポップオーバーを開くと全 8 ガイド切替と不透明度調整を備えた SafeZoneToolbar が表示される
    photoSafeZoneActions.toggleToolbar();
    const openHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(openHtml).toContain('data-testid="photo-safe-zone-popover"');
    expect(openHtml).toContain('data-testid="safe-zone-toolbar"');
    expect(openHtml).toContain('data-testid="safe-zone-opacity-slider"');
    expect(openHtml).toContain('aria-expanded="true"');
    for (const option of SAFE_ZONE_GUIDE_OPTIONS) {
      expect(openHtml).toContain(`data-testid="safe-zone-toggle-${option.id}"`);
    }

    // プレビューエラー診断が出ている状態でも診断カード・再読み込みボタン・ガイド切替ボタンが共存する
    const diagnosticHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio,
        previewDiagnostic: {
          operation: "preview",
          category: "missing_font",
          title: "文字を描く書体が見つかりません",
          reason: "日本語フォントが未導入です。",
          remediation: "fonts-noto-cjk を導入して再読み込みしてください。",
          rawMessage: "missing font",
          canRetry: true,
        },
      }),
    );
    expect(diagnosticHtml).toContain('data-testid="photo-preview-error-diagnostic"');
    expect(diagnosticHtml).toContain('data-testid="photo-preview-retry-btn"');
    expect(diagnosticHtml).toContain('data-testid="photo-safe-zone-toggle"');
  });

  it("シナリオ 2: 三分割構図・黄金比・放送安全域・YouTube 16:9 / TikTok 9:16 を切り替えると、キャンバス寸法に一致した pointer-events-none の SafeZoneOverlay が重ねて描画される", async () => {
    const client = createBrowserStudioClient();
    const baseThumb = await client.createProject({
      name: "Thumb_1280x720",
      canvas: { width: 1280, height: 720, fps: 30, backgroundHex: "#141518" },
    });
    const thumbProject = await client.addLayer({
      projectId: baseThumb.id,
      name: "タイトル文字",
      kind: "text",
      sourcePath: null,
    });

    photoSafeZoneActions.setToolbarOpen(true);
    photoSafeZoneActions.toggleGuide("rule_of_thirds");
    photoSafeZoneActions.toggleGuide("golden_ratio");
    photoSafeZoneActions.toggleGuide("broadcast_safe");
    photoSafeZoneActions.toggleGuide("youtube_16_9");

    const thumbHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: buildPhotoStudioStub(thumbProject) }),
    );

    // ステージ解像度 1280×720 に完全一致し、pointer-events-none で既存ツール操作を透過する
    expect(thumbHtml).toContain('data-testid="photo-canvas-stage" data-frame-size="1280x720"');
    expect(thumbHtml).toContain(
      'data-testid="safe-zone-overlay" data-visible="true" data-active-guides="rule_of_thirds,golden_ratio,broadcast_safe,youtube_16_9" data-frame-size="1280x720"',
    );
    expect(thumbHtml).toContain('data-testid="safe-zone-overlay-svg"');
    expect(thumbHtml).toContain('viewBox="0 0 1280 720"');
    expect(thumbHtml).toContain('data-testid="safe-zone-layer-rule_of_thirds"');
    expect(thumbHtml).toContain('data-testid="safe-zone-layer-golden_ratio"');
    expect(thumbHtml).toContain('data-testid="safe-zone-layer-broadcast_safe"');
    expect(thumbHtml).toContain('data-testid="safe-zone-layer-youtube_16_9"');
    expect(thumbHtml).toContain('data-testid="photo-safe-zone-count"');

    // SafeZoneOverlay 要素自体は pointer-events-none であり、内部に pointer-events-auto を持たない
    const overlayStart = thumbHtml.indexOf('data-testid="safe-zone-overlay"');
    const overlaySlice = thumbHtml.slice(overlayStart, overlayStart + 900);
    expect(overlaySlice).toContain("pointer-events-none");
    expect(overlaySlice).not.toContain("pointer-events-auto");

    // 変形ハンドル・ブラシ等の既存キャンバス操作 UI も引き続き描画される
    expect(thumbHtml).toContain('data-testid="layer-transform-overlay"');

    // 9:16 縦型カバーアートへ切り替えて TikTok プリセットを選ぶと排他切替され 1080×1920 へ追従する
    const baseCover = await client.createProject({
      name: "TikTokCover_1080x1920",
      canvas: { width: 1080, height: 1920, fps: 30, backgroundHex: "#141518" },
    });
    const coverProject = await client.addLayer({
      projectId: baseCover.id,
      name: "縦型カバー見出し",
      kind: "text",
      sourcePath: null,
    });

    photoSafeZoneActions.toggleGuide("tiktok_9_16");
    const coverHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: buildPhotoStudioStub(coverProject) }),
    );
    expect(coverHtml).toContain('data-frame-size="1080x1920"');
    expect(coverHtml).toContain('viewBox="0 0 1080 1920"');
    expect(coverHtml).toContain('data-testid="safe-zone-layer-tiktok_9_16"');
    expect(coverHtml).not.toContain('data-testid="safe-zone-layer-youtube_16_9"');
  });

  it("シナリオ 3: 不透明度変更・一時非表示・全解除が即座に反映され、設定が localStorage (shitateya:photo-safe-zones) へ永続化・復元される", async () => {
    const client = createBrowserStudioClient();
    const base = await client.createProject({
      name: "Banner_1920x1080",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const project = await client.addLayer({
      projectId: base.id,
      name: "バナー背景",
      kind: "solid_fill",
      sourcePath: null,
    });
    const studio = buildPhotoStudioStub(project);

    photoSafeZoneActions.setToolbarOpen(true);
    photoSafeZoneActions.toggleGuide("rule_of_thirds");
    photoSafeZoneActions.toggleGuide("youtube_16_9");
    photoSafeZoneActions.setOpacity(0.45);

    const opacityHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(opacityHtml).toContain('style="opacity:0.45"');
    expect(opacityHtml).toContain("45%");

    // localStorage への永続化と再起動後の復元（ツールバー自体は折りたたみで復元）
    const persistedRaw = memoryStorage.getItem(PHOTO_SAFE_ZONE_STORAGE_KEY);
    expect(persistedRaw).not.toBeNull();
    const persisted = JSON.parse(persistedRaw ?? "{}");
    expect(persisted.activeGuides).toEqual(["rule_of_thirds", "youtube_16_9"]);
    expect(persisted.opacity).toBe(0.45);
    expect(persisted.visible).toBe(true);

    photoSafeZoneActions.resetPhotoSafeZoneState({ clearStorage: false });
    expect(getPhotoSafeZoneState().activeGuides).toEqual([]);
    const restored = photoSafeZoneActions.reloadFromStorage();
    expect(restored.toolbarOpen).toBe(false);
    expect(restored.activeGuides).toEqual(["rule_of_thirds", "youtube_16_9"]);
    expect(restored.opacity).toBe(0.45);

    // 一時非表示（目アイコン）で選択ガイドを保持したまま SVG 描画だけを消せる
    photoSafeZoneActions.toggleVisible();
    const hiddenHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(hiddenHtml).toContain('data-testid="safe-zone-overlay" data-visible="false"');
    expect(hiddenHtml).not.toContain('data-testid="safe-zone-overlay-svg"');
    expect(hiddenHtml).toContain('data-testid="photo-safe-zone-visibility-toggle"');

    // 再表示すると元のガイドが復帰する
    photoSafeZoneActions.toggleVisible();
    const shownAgainHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(shownAgainHtml).toContain('data-testid="safe-zone-overlay-svg"');
    expect(shownAgainHtml).toContain('data-testid="safe-zone-layer-rule_of_thirds"');

    // 全解除するとガイド一覧が空になり、オーバーレイ SVG も消える
    photoSafeZoneActions.clearAllGuides();
    const clearedHtml = renderToStaticMarkup(createElement(PhotoViewport, { studio }));
    expect(clearedHtml).toContain('data-active-guides=""');
    expect(clearedHtml).not.toContain('data-testid="safe-zone-overlay-svg"');
    expect(clearedHtml).not.toContain('data-testid="photo-safe-zone-count"');

    // 上部バーの既存 studio.showSafeGuides フラグ経由でも三分割＋放送安全域が即時表示される
    const legacyFlagHtml = renderToStaticMarkup(
      createElement(PhotoViewport, {
        studio: buildPhotoStudioStub(project, { showSafeGuides: true }),
      }),
    );
    expect(legacyFlagHtml).toContain('data-testid="safe-zone-overlay-svg"');
    expect(legacyFlagHtml).toContain('data-testid="safe-zone-layer-rule_of_thirds"');
    expect(legacyFlagHtml).toContain('data-testid="safe-zone-layer-broadcast_safe"');
  });
});
