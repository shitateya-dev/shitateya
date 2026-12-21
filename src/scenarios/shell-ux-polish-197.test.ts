import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  handleStudioShortcutKeyDown,
  type ShortcutKeyboardEventLike,
} from "../app/useStudioShortcuts";
import {
  handleStudioStateCaptureKeyDown,
  type StudioCaptureShortcutEventLike,
  type StudioStateController,
} from "../app/useStudioState";
import { handlePhotoToolBarKeyDown } from "../features/photo/PhotoToolBar";
import {
  type ExtendedPhotoToolId,
  getPhotoProState,
  photoProActions,
} from "../features/photo/photoProStore";
import {
  BEZIER_EASE_IN_OUT,
  BezierCurveEditor,
  evaluatePresetWorkspaceCompatibility,
  findBuiltinPreset,
  PresetsStudioPanel,
  presetStoreActions,
} from "../features/presets";
import {
  recoveryStoreActions,
  resetRecoveryStore,
  STUDIO_SHORTCUT_GROUPS,
} from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import { ExportModal } from "../features/topbar/ExportModal";
import { TopBar } from "../features/topbar/TopBar";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = vi.fn();
  const asyncNoop = vi.fn(async () => {});
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.8",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "photo",
    activeStudioMode: overrides.activeStudioMode ?? overrides.workspace ?? "photo",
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
    ...overrides,
  };
}

function createKeyEvent(
  overrides: Partial<ShortcutKeyboardEventLike> = {},
): ShortcutKeyboardEventLike & StudioCaptureShortcutEventLike {
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  presetStoreActions.resetPresetStore();
  photoProActions.resetPhotoProState();
  resetRecoveryStore(null);
});

describe("共通スタジオシェル UX 改善（プリセット数値見切れ・書き出し容量常時表示・ショートカット整合）シナリオ (Issue #197)", () => {
  it("シナリオ 1: プリセット調整のベジェ座標入力が 2 列ワイド幅で小数点末尾まで読め、Audio / 3D 画面では動画トランジション適用が安全に無効化・案内される", () => {
    // 1. BezierCurveEditor: 2 列グリッド + tabular-nums + 十分な入力幅で 0.42 / 0.58 / -0.25 等の小数が途切れない
    const bezierHtml = renderToStaticMarkup(
      createElement(BezierCurveEditor, {
        curve: { ...BEZIER_EASE_IN_OUT, x1: 0.42, y1: -0.25, x2: 0.58, y2: 1.56 },
        durationMs: 500,
        onChange: () => {},
      }),
    );
    expect(bezierHtml).toContain('data-testid="bezier-coord-grid"');
    expect(bezierHtml).toContain("grid-cols-2");
    expect(bezierHtml).not.toContain("grid-cols-4");
    expect(bezierHtml).not.toContain("w-10 ");
    expect(bezierHtml).toContain("tabular-nums");
    expect(bezierHtml).toContain("min-w-[68px]");
    expect(bezierHtml).toContain('value="0.42"');
    expect(bezierHtml).toContain('value="-0.25"');
    expect(bezierHtml).toContain('value="0.58"');
    expect(bezierHtml).toContain('value="1.56"');

    // 2. ワークスペース適合性判定: 動画トランジションは Timeline のみ適用可能、音響は Audio / Timeline で適用可能、3D はすべて直接適用不可
    const transitionPreset = findBuiltinPreset("builtin_transition_cross_dissolve");
    const audioPreset = findBuiltinPreset("builtin_audio_voice_ducking");
    const lookPreset = findBuiltinPreset("builtin_look_cinematic_warm");
    expect(transitionPreset).not.toBeNull();
    expect(audioPreset).not.toBeNull();
    expect(lookPreset).not.toBeNull();
    if (!transitionPreset || !audioPreset || !lookPreset) return;

    expect(evaluatePresetWorkspaceCompatibility(transitionPreset, "timeline").applicable).toBe(
      true,
    );
    expect(evaluatePresetWorkspaceCompatibility(transitionPreset, "audio")).toMatchObject({
      applicable: false,
      reasonJa: "タイムライン画面で適用できます",
    });
    expect(evaluatePresetWorkspaceCompatibility(transitionPreset, "scene3d")).toMatchObject({
      applicable: false,
      reasonJa: "タイムライン画面で適用できます",
    });
    expect(evaluatePresetWorkspaceCompatibility(transitionPreset, "photo").applicable).toBe(false);
    expect(evaluatePresetWorkspaceCompatibility(audioPreset, "audio").applicable).toBe(true);
    expect(evaluatePresetWorkspaceCompatibility(audioPreset, "scene3d").applicable).toBe(false);
    expect(evaluatePresetWorkspaceCompatibility(lookPreset, "photo").applicable).toBe(true);
    expect(evaluatePresetWorkspaceCompatibility(lookPreset, "audio").applicable).toBe(false);
    expect(evaluatePresetWorkspaceCompatibility(lookPreset, "scene3d").applicable).toBe(false);

    // 3. Audio 画面での PresetsStudioPanel 描画: トランジションは disabled + 日本語案内、音響プリセットは有効
    presetStoreActions.selectPreset("builtin_transition_cross_dissolve");
    const audioPresetsHtml = renderToStaticMarkup(
      createElement(PresetsStudioPanel, { activeStudioMode: "audio" }),
    );
    expect(audioPresetsHtml).toContain('data-testid="presets-workspace-context-banner"');
    expect(audioPresetsHtml).toContain('data-testid="presets-applicable-only-toggle"');
    expect(audioPresetsHtml).toContain("タイムライン画面で適用できます");
    expect(audioPresetsHtml).toMatch(
      /data-apply-preset="builtin_transition_cross_dissolve"[^>]*disabled=""/,
    );
    expect(audioPresetsHtml).toMatch(/data-testid="tuner-apply-button"[^>]*disabled=""/);
    expect(audioPresetsHtml).toContain('data-testid="tuner-workspace-guard-hint"');

    // 音響プリセット自体の適用ボタンは Audio 画面で有効のまま
    const audioApplyMatch = audioPresetsHtml.match(
      /<button[^>]*data-apply-preset="builtin_audio_voice_ducking"[^>]*>/,
    );
    expect(audioApplyMatch?.[0]).toBeDefined();
    expect(audioApplyMatch?.[0]).not.toContain("disabled=");

    // 4. 3D 画面での PresetsStudioPanel 描画: 動画トランジション・音響とも適用ボタン無効化＋日本語ヒント表示
    const scene3dPresetsHtml = renderToStaticMarkup(
      createElement(PresetsStudioPanel, { activeStudioMode: "scene3d" }),
    );
    expect(scene3dPresetsHtml).toContain('data-testid="presets-workspace-context-banner"');
    expect(scene3dPresetsHtml).toMatch(
      /data-apply-preset="builtin_transition_cross_dissolve"[^>]*disabled=""/,
    );
    expect(scene3dPresetsHtml).toMatch(
      /data-apply-preset="builtin_audio_voice_ducking"[^>]*disabled=""/,
    );
    expect(scene3dPresetsHtml).toMatch(/data-testid="tuner-apply-button"[^>]*disabled=""/);
  });

  it("シナリオ 2: 1280×720 ノート PC 画面の動画書き出しモーダルで、推定ファイル容量・ビットレート・SNS 上限判定がスクロール領域外の常時表示帯に固定され下部ボタン裏に隠れない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "LaptopExportCheck",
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
      activeStudioMode: "timeline",
      density: "laptop",
      viewportWidth: 1280,
      exportModalOpen: true,
    });

    const videoModalHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        studio,
        initialTarget: "video",
        initialSnsPresetId: "youtube_1080p",
      }),
    );

    // 1. 720px 高さに収まる max-h-[85vh] flex-col overflow-hidden シェル + min-h-0 flex-1 overflow-y-auto 本文
    expect(videoModalHtml).toContain('data-testid="export-modal-dialog"');
    expect(videoModalHtml).toContain("max-h-[85vh]");
    expect(videoModalHtml).toContain("overflow-hidden");
    expect(videoModalHtml).toContain('data-testid="export-modal-body"');
    expect(videoModalHtml).toContain("min-h-0 flex-1");
    expect(videoModalHtml).toContain("overflow-y-auto");

    // 2. 推定ファイル容量・ビットレート・SNS 適合バッジがスクロール本文の「外」、フッターボタンの直上に独立した shrink-0 帯として配置される
    const bodyIdx = videoModalHtml.indexOf('data-testid="export-modal-body"');
    const summaryIdx = videoModalHtml.indexOf('data-testid="export-estimate-summary"');
    const footerIdx = videoModalHtml.indexOf('data-testid="export-modal-footer"');
    expect(bodyIdx).toBeGreaterThan(-1);
    expect(summaryIdx).toBeGreaterThan(bodyIdx);
    expect(footerIdx).toBeGreaterThan(summaryIdx);

    // summary 要素自身が shrink-0 を持ち、直前のスクロール本文終了後に並んでいること
    const summaryOpenTag = videoModalHtml.slice(summaryIdx - 60, summaryIdx + 180);
    expect(summaryOpenTag).toContain("shrink-0");

    // スクロール本文の末尾マーカー（ラウドネス基準/サンプルレート）より後ろ・フッターより前に推定容量と SNS 判定があること
    const summarySlice = videoModalHtml.slice(summaryIdx, footerIdx);
    expect(summarySlice).toContain("推定ファイル容量");
    expect(summarySlice).toContain('data-testid="export-estimated-size"');
    expect(summarySlice).toContain("Mbps");
    expect(summarySlice).toContain("60.0秒");
    expect(summarySlice).toContain('data-compliance-platform="youtube_1080p"');
    expect(summarySlice).toContain('data-compliance-platform="x_post"');
  });

  it("シナリオ 3: ショートカット一覧 (?) の案内と実キー動作が Photo / Timeline 全般で完全一致し、S(コピースタンプ)・R(範囲選択)・L(なげなわ)・J(スポット修復)・P(ペン) vs Shift+P(プリセット) の衝突がない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "ShortcutsReconcileTest",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);

    const togglePresetsPanel = vi.fn();
    const selectedTools: ExtendedPhotoToolId[] = [];
    const selectTool = (tool: ExtendedPhotoToolId) => {
      selectedTools.push(tool);
      photoProActions.setExtendedTool(
        tool === "select" ||
          tool === "move" ||
          tool === "crop" ||
          tool === "text" ||
          tool === "eyedropper" ||
          tool === "hand" ||
          tool === "zoom"
          ? null
          : tool,
      );
    };

    const photoStudio = buildMockStudio(project, timeline, {
      workspace: "photo",
      activeStudioMode: "photo",
      togglePresetsPanel,
    });

    const photoCaptureCtx = {
      activeStudioMode: "photo" as const,
      presetsPanelOpen: false,
      exportModalOpen: false,
      modalOpen: false,
      selectedClipId: null,
      playheadMs: 0,
      timeline,
      togglePresetsPanel,
      setPresetsPanelOpen: vi.fn(),
      saveProjectAs: vi.fn(),
      openProject: vi.fn(),
      removeSelectedTimelineClip: vi.fn(),
      splitClipAtPlayhead: vi.fn(),
    };

    // 1. Photo で単体 P → プリセット引き出しに横取りされずペンツールを選択
    const plainP = createKeyEvent({ key: "p", code: "KeyP", shiftKey: false });
    expect(handleStudioStateCaptureKeyDown(plainP, photoCaptureCtx)).toBe(false);
    expect(togglePresetsPanel).not.toHaveBeenCalled();
    expect(handlePhotoToolBarKeyDown(plainP, photoStudio, selectTool)).toBe(true);
    expect(selectedTools.at(-1)).toBe("pen");

    // 2. Shift+P → Photo を含む全ワークスペースでプリセット引き出しを開閉し、ペンツールは誤爆しない
    for (const mode of ["photo", "timeline", "audio", "scene3d"] as const) {
      const shiftP = createKeyEvent({ key: "P", code: "KeyP", shiftKey: true });
      expect(
        handleStudioStateCaptureKeyDown(shiftP, { ...photoCaptureCtx, activeStudioMode: mode }),
      ).toBe(true);
      expect(
        handlePhotoToolBarKeyDown(
          createKeyEvent({ key: "P", code: "KeyP", shiftKey: true }),
          photoStudio,
          selectTool,
        ),
      ).toBe(false);
    }
    expect(togglePresetsPanel).toHaveBeenCalledTimes(4);
    expect(selectedTools).toEqual(["pen"]);

    // 3. Photo で S → コピースタンプ、R → 範囲選択、Shift+R → 楕円/矩形切替、L / Shift+L → 自由/多角形なげなわ、J → スポット修復ブラシ
    expect(
      handlePhotoToolBarKeyDown(
        createKeyEvent({ key: "s", code: "KeyS" }),
        photoStudio,
        selectTool,
      ),
    ).toBe(true);
    expect(selectedTools.at(-1)).toBe("clone");

    expect(
      handlePhotoToolBarKeyDown(
        createKeyEvent({ key: "r", code: "KeyR" }),
        photoStudio,
        selectTool,
      ),
    ).toBe(true);
    expect(selectedTools.at(-1)).toBe("marquee");
    expect(getPhotoProState().marqueeShape).toBe("rect");

    expect(
      handlePhotoToolBarKeyDown(
        createKeyEvent({ key: "R", code: "KeyR", shiftKey: true }),
        photoStudio,
        selectTool,
      ),
    ).toBe(true);
    expect(getPhotoProState().marqueeShape).toBe("ellipse");

    expect(
      handlePhotoToolBarKeyDown(
        createKeyEvent({ key: "l", code: "KeyL" }),
        photoStudio,
        selectTool,
      ),
    ).toBe(true);
    expect(selectedTools.at(-1)).toBe("lasso");

    expect(
      handlePhotoToolBarKeyDown(
        createKeyEvent({ key: "L", code: "KeyL", shiftKey: true }),
        photoStudio,
        selectTool,
      ),
    ).toBe(true);
    expect(selectedTools.at(-1)).toBe("polygonal_lasso");

    expect(
      handlePhotoToolBarKeyDown(
        createKeyEvent({ key: "j", code: "KeyJ" }),
        photoStudio,
        selectTool,
      ),
    ).toBe(true);
    expect(selectedTools.at(-1)).toBe("healing");

    // 4. Timeline で S → スナップ切替、B → ブレードツール、V → 選択ツール
    const setSnapEnabled = vi.fn();
    const setTimelineTool = vi.fn();
    const timelineStudio = buildMockStudio(project, timeline, {
      workspace: "timeline",
      activeStudioMode: "timeline",
      snapEnabled: true,
      setSnapEnabled,
      setTimelineTool,
    });
    expect(
      handleStudioShortcutKeyDown(createKeyEvent({ key: "s", code: "KeyS" }), timelineStudio, {
        activeStudioMode: "timeline",
      }),
    ).toBe(true);
    expect(setSnapEnabled).toHaveBeenCalledWith(false);
    expect(
      handleStudioShortcutKeyDown(createKeyEvent({ key: "b", code: "KeyB" }), timelineStudio, {
        activeStudioMode: "timeline",
      }),
    ).toBe(true);
    expect(setTimelineTool).toHaveBeenCalledWith("blade");

    // 5. STUDIO_SHORTCUT_GROUPS と ? モーダル・TopBar の記載が実キーバインドと 100% 一致し、単一キー衝突がゼロ
    const generalEntries = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "general")?.entries ?? [];
    const photoEntries = STUDIO_SHORTCUT_GROUPS.find((g) => g.id === "photo")?.entries ?? [];

    // 共通側: プリセット開閉は Shift+P（単体 P は存在しない）
    expect(
      generalEntries.some(
        (e) => e.keys.join("+") === "Shift+P" && e.description.includes("プリセット"),
      ),
    ).toBe(true);
    expect(generalEntries.some((e) => e.keys.join("+") === "P")).toBe(false);

    // Photo 側: S=コピースタンプ、R=範囲選択、L=なげなわ、J=スポット修復、P=ペンツール、Cmd/Ctrl+D・Cmd/Ctrl+Shift+I
    expect(
      photoEntries.some(
        (e) => e.keys.join("+") === "S" && e.description.includes("コピースタンプ"),
      ),
    ).toBe(true);
    expect(
      photoEntries.some((e) => e.keys.join("+") === "S" && e.description.includes("範囲選択")),
    ).toBe(false);
    expect(
      photoEntries.some((e) => e.keys.join("+") === "R" && e.description.includes("範囲選択")),
    ).toBe(true);
    expect(
      photoEntries.some((e) => e.keys.join("+") === "L" && e.description.includes("なげなわ")),
    ).toBe(true);
    expect(
      photoEntries.some((e) => e.keys.join("+") === "J" && e.description.includes("スポット修復")),
    ).toBe(true);
    expect(
      photoEntries.some((e) => e.keys.join("+") === "P" && e.description.includes("ペンツール")),
    ).toBe(true);
    expect(
      photoEntries.some(
        (e) => e.keys.join("+") === "Cmd/Ctrl+D" && e.description.includes("選択範囲を解除"),
      ),
    ).toBe(true);
    expect(
      photoEntries.some(
        (e) => e.keys.join("+") === "Cmd/Ctrl+Shift+I" && e.description.includes("選択範囲を反転"),
      ),
    ).toBe(true);

    // 共通と Photo の間で同一キー衝突がないこと
    const generalKeys = new Set(generalEntries.map((e) => e.keys.join("+")));
    for (const entry of photoEntries) {
      expect(generalKeys.has(entry.keys.join("+"))).toBe(false);
    }

    // ? モーダルと TopBar に Shift+P / ペンツール / コピースタンプ / 範囲選択(R) が実描画される
    recoveryStoreActions.setShortcutsModalOpen(true);
    const overlaysHtml = renderToStaticMarkup(
      createElement(StudioOverlays, { studio: photoStudio }),
    );
    expect(overlaysHtml).toContain('data-testid="shortcuts-help-modal"');
    expect(overlaysHtml).toContain("コピースタンプツール");
    expect(overlaysHtml).toContain("スポット修復ブラシ");
    expect(overlaysHtml).toContain("自由なげなわツール");
    expect(overlaysHtml).toContain("ペンツール（ベジェパス作成・Enter で確定）");
    expect(overlaysHtml).toContain("範囲選択（Shift+R で矩形 / 楕円切替）");

    const topBarHtml = renderToStaticMarkup(createElement(TopBar, { studio: photoStudio }));
    expect(topBarHtml).toContain('title="プリセット / マクロ (Shift+P)"');
  });
});
