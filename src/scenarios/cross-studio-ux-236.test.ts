import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { photoProActions } from "../features/photo/photoProStore";
import {
  formatPhotoStatusBarToolLabel,
  PHOTO_TOOL_LABEL_MAP,
} from "../features/photo/photoToolLabels";
import {
  BEZIER_EASE_IN_OUT,
  BEZIER_OVERSHOOT_POP,
  BEZIER_WHIP_SNAP,
  BezierCurveEditor,
  formatHumanReadableBezierSummary,
  getBuiltinPresets,
  PresetTunerPanel,
  presetStoreActions,
} from "../features/presets";
import {
  recoveryStoreActions,
  resetRecoveryStore,
  STUDIO_SHORTCUT_GROUPS,
} from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import { handleScene3DStudioKeyDown } from "../features/scene3d/Scene3DStudioPanel";
import { getScene3DState, scene3dActions } from "../features/scene3d/scene3dStore";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
): StudioStateController {
  const noop = vi.fn();
  const asyncNoop = vi.fn(async () => {});
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.13",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline", "audio", "scene3d"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: "photo",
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
    loopPlayback: false,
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
    exportPhotoImage: vi.fn(async () => null),
    exportPhotoPsd: vi.fn(async () => null),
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
    exportSubtitlesSrt: vi.fn(async () => null),
    exportTimelineVideo: vi.fn(async () => null),
  };
}

describe("全スタジオ横断 UX 統一（ショートカット一覧・プリセット表記・Photo ステータスバー）シナリオ (Issue #236)", () => {
  beforeEach(() => {
    resetRecoveryStore(null);
    presetStoreActions.resetPresetStore();
    photoProActions.resetPhotoProState();
    scene3dActions.reset();
  });

  it("シナリオ 1: ショートカット一覧 (?) に全 4 スタジオ分類（Photo / Timeline / 音声 / 3D）と v0.0.13 新機能操作が競合なく掲載され、1280×720 でもスクロール閲覧できる", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "CrossStudioShortcuts236",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const studio = createMockStudio(project, timeline);

    // 1. 全 5 カテゴリ（共通・Photo・Timeline・音声・3D）が揃い、各グループ内でキー重複がない
    const groupIds = STUDIO_SHORTCUT_GROUPS.map((g) => g.id);
    expect(groupIds).toEqual(["general", "photo", "timeline", "audio", "scene3d"]);

    const generalKeys = new Set(
      (STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "general")?.entries ?? []).map((e) =>
        e.keys.join("+"),
      ),
    );
    for (const group of STUDIO_SHORTCUT_GROUPS) {
      const seen = new Set<string>();
      for (const entry of group.entries) {
        const combo = entry.keys.join("+");
        expect(seen.has(combo)).toBe(false);
        seen.add(combo);
        if (group.id !== "general") {
          expect(generalKeys.has(combo)).toBe(false);
        }
      }
    }

    // 2. ショートカット一覧モーダルを開いた実描画を検証
    recoveryStoreActions.setShortcutsModalOpen(true);
    const html = renderToStaticMarkup(createElement(StudioOverlays, { studio }));

    expect(html).toContain('data-testid="shortcuts-help-modal"');
    expect(html).toContain("max-h-[85vh]");
    expect(html).toContain("overflow-y-auto");

    // 4 スタジオタブ＋見出し
    expect(html).toContain('data-shortcut-tab="photo"');
    expect(html).toContain('data-shortcut-tab="timeline"');
    expect(html).toContain('data-shortcut-tab="audio"');
    expect(html).toContain('data-shortcut-tab="scene3d"');
    expect(html).toContain("音声 (Fairlight)");
    expect(html).toContain("3D スタジオ");

    // v0.0.13 新機能操作（マルチカム 1〜4・マジックワンド W / Shift+クリック / Esc・レンダーキュー・ラウドネス・3D 再生/リセット）
    expect(html).toContain("マルチカム 2×2 ライブ切替");
    expect(html).toContain("カメラ 1〜4");
    expect(html).toContain("マジックワンド");
    expect(html).toContain("Shift");
    expect(html).toContain("クリック");
    expect(html).toContain("Esc (指定中)");
    expect(html).toContain("レンダーキュー");
    expect(html).toContain("ラウドネス");
    expect(html).toContain("3D アニメーションを再生 / 一時停止");
    expect(html).toContain("3D カメラ視点を初期位置へリセット");

    // 3. 3D スタジオの Space（再生切替）と R（カメラリセット）実キーバインドも動作する
    recoveryStoreActions.setShortcutsModalOpen(false);
    scene3dActions.orbitCamera(40, 20);
    expect(getScene3DState().isPlaying).toBe(false);
    const spacePrevent = vi.fn();
    expect(
      handleScene3DStudioKeyDown({
        key: " ",
        code: "Space",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: spacePrevent,
      }),
    ).toBe(true);
    expect(spacePrevent).toHaveBeenCalledTimes(1);
    expect(getScene3DState().isPlaying).toBe(true);

    const resetPrevent = vi.fn();
    expect(
      handleScene3DStudioKeyDown({
        key: "r",
        code: "KeyR",
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: null,
        preventDefault: resetPrevent,
      }),
    ).toBe(true);
    expect(resetPrevent).toHaveBeenCalledTimes(1);
  });

  it("シナリオ 2: PresetTunerPanel と BezierCurveEditor から生の内部 ID（builtin_*）と CSS/数式表記（cubic-bezier / t=→y=）が完全に排除される", () => {
    // 1. 全ビルトインプリセットを選択して描画しても、builtin_ 内部 ID・cubic-bezier(・t=0.50 → y= が一切露出しない
    const builtins = getBuiltinPresets();
    expect(builtins.length).toBeGreaterThan(0);

    for (const preset of builtins) {
      presetStoreActions.selectPreset(preset.id);
      const tunerHtml = renderToStaticMarkup(
        createElement(PresetTunerPanel, { activeStudioMode: "timeline" }),
      );
      expect(tunerHtml).toContain(preset.name);
      expect(tunerHtml).toContain('data-testid="preset-tuner-category-badge"');
      expect(tunerHtml).not.toContain("builtin_");
      expect(tunerHtml).not.toContain("cubic-bezier(");
      expect(tunerHtml).not.toContain("t=0.50");
    }

    // 2. ホイップズームイン選択時の人間向けイージング表記と進捗表記を具体的に検証
    presetStoreActions.selectPreset("builtin_transition_whip_zoom_in");
    const whipHtml = renderToStaticMarkup(
      createElement(PresetTunerPanel, { activeStudioMode: "timeline" }),
    );
    expect(whipHtml).toContain("トランジション");
    expect(whipHtml).toContain("中央で急加速（ホイップ） (P1: 0.85, 0.00 / P2: 0.15, 1.00)");
    expect(whipHtml).toContain("時間 50% → 変化");
    expect(whipHtml).not.toContain("builtin_transition_whip_zoom_in");
    expect(whipHtml).not.toContain("cubic-bezier(");
    expect(whipHtml).not.toContain("(gaussian_blur)");
    expect(whipHtml).not.toContain("(rgb_split)");

    // 3. BezierCurveEditor 単体でも主要カーブが自然な日本語＋制御点表示になる
    expect(formatHumanReadableBezierSummary(BEZIER_EASE_IN_OUT)).toBe(
      "なめらか加速・減速 (P1: 0.42, 0.00 / P2: 0.58, 1.00)",
    );
    expect(formatHumanReadableBezierSummary(BEZIER_WHIP_SNAP)).toBe(
      "中央で急加速（ホイップ） (P1: 0.85, 0.00 / P2: 0.15, 1.00)",
    );
    expect(formatHumanReadableBezierSummary(BEZIER_OVERSHOOT_POP)).toBe(
      "弾み付き（オーバーシュート） (P1: 0.34, 1.56 / P2: 0.64, 1.00)",
    );

    const customCurveHtml = renderToStaticMarkup(
      createElement(BezierCurveEditor, {
        curve: { x1: 0.22, y1: 1.0, x2: 0.36, y2: 1.0 },
        durationMs: 400,
        onChange: () => {},
      }),
    );
    expect(customCurveHtml).toContain("なめらか加速・減速 (P1: 0.22, 1.00 / P2: 0.36, 1.00)");
    expect(customCurveHtml).not.toContain("cubic-bezier(");
    expect(customCurveHtml).not.toContain("t=0.50");
  });

  it("シナリオ 3: Photo 下部ステータスバーが全 Photo ツール ID を日本語名へ統一表示し、生の英語ツールキーや Linear f32 を露出しない", async () => {
    // 1. すべての Photo ツールキーが日本語ラベルへマップされ、生の英語キーが漏れない
    const expectedToolKeys = [
      "select",
      "move",
      "brush",
      "crop",
      "text",
      "shape",
      "eyedropper",
      "heal",
      "healing",
      "clone",
      "pen",
      "lasso",
      "polygonal_lasso",
      "marquee",
      "mask",
      "hand",
      "zoom",
      "magic_wand",
    ] as const;

    for (const key of expectedToolKeys) {
      expect(PHOTO_TOOL_LABEL_MAP[key]).toBeTruthy();
      const label = formatPhotoStatusBarToolLabel(key);
      expect(label).not.toBe(key);
      expect(label).toMatch(/[\u3040-\u30ff\u4e00-\u9faf]/);
    }

    // 未知キーが渡っても生の英語 ID はそのまま露出しない
    expect(formatPhotoStatusBarToolLabel("unknown_internal_tool")).toBe("選択 (V)");

    // 2. App の Photo ステータスバー実描画で「ツール: 選択 (V)」と「32bit 高精度」が表示される
    const client = createBrowserStudioClient();
    const appHtml = renderToStaticMarkup(createElement(App, { client }));
    expect(appHtml).toContain('data-testid="photo-statusbar-tool"');
    expect(appHtml).toContain("選択 (V)");
    expect(appHtml).not.toContain("ツール: select");
    expect(appHtml).not.toContain("Linear f32");
  });
});
