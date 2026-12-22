import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import { ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { clipLutActions } from "../features/color/clipLutStore";
import { getStudioLutById } from "../features/color/lutCubeEngine";
import { ColorNodeGraphPanel } from "../features/timeline/ColorNodeGraphPanel";
import { ColorWheelsPanel } from "../features/timeline/ColorWheelsPanel";
import {
  addSerialNode,
  applyNodeTreeTemplate,
  COLOR_NODE_TEMPLATES,
  computeColorNodeGraphLayout,
  createDefaultColorNodeGraph,
  evaluateEffectiveGradeWithNodeGraph,
  removeNode,
  resetNode,
  setGraphTopology,
  summarizeColorNodePipeline,
  toggleNodeBypass,
  updateSerialNodeGrade,
} from "../features/timeline/colorNodeGraphEngine";
import {
  buildColorNodeGraphKey,
  colorNodeGraphActions,
  DEFAULT_COLOR_NODE_GRAPH,
  getColorNodeGraphStoreSnapshot,
  resolveClipColorNodeGraph,
} from "../features/timeline/colorNodeGraphStore";
import {
  applyClipLutPostProcessToCanvas,
  applyColorGradePostProcessToCanvas,
  ProgramMonitor,
} from "../features/timeline/ProgramMonitor";
import { proEditsStoreActions, resetProEditsState } from "../features/timeline/proEditsStore";
import type {
  ClipColorAdjustmentDto,
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function createMockCanvasFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): HTMLCanvasElement {
  const imageData = { width, height, data: rgba };
  const ctx = {
    getImageData: () => imageData,
    putImageData: (next: { data: Uint8ClampedArray }) => {
      if (next.data !== rgba) {
        rgba.set(next.data);
      }
    },
  };
  return {
    width,
    height,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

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
      version: "0.0.16",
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
    playheadMs: 1000,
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
    selectedTrackId: firstVideoTrack?.id ?? "v1",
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

describe("Issue #344: DaVinci カラーノードグラフ（直列／並列・バイパス・テンプレート・ライブ連動）利用者シナリオ", () => {
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    colorNodeGraphActions.resetAll({ clearStorage: true });
    resetProEditsState({ clearStorage: true });
    clipLutActions.resetClipLutState({ clearStorage: true });
  });

  afterEach(() => {
    colorNodeGraphActions.resetAll({ clearStorage: true });
    resetProEditsState({ clearStorage: true });
    clipLutActions.resetClipLutState({ clearStorage: true });
    Object.defineProperty(globalThis, "localStorage", {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it("シナリオ 1: 直列レイアウトと並列ミキサーレイアウトで正確な座標・三次ベジェ接続線が生成され、特定色キーと部分補正が並列分岐して合流する", () => {
    // 1. 既定の標準4ノード直列構成
    const serialGraph = createDefaultColorNodeGraph();
    expect(serialGraph.topology).toBe("serial");
    expect(serialGraph.nodes.map((n) => n.kind)).toEqual([
      "primary",
      "hsl_qualifier",
      "power_window",
      "lut_film",
    ]);

    const serialLayout = computeColorNodeGraphLayout(serialGraph);
    expect(serialLayout.mixerNode).toBeNull();
    expect(serialLayout.cards).toHaveLength(4);
    expect(serialLayout.inputPort.label).toBe("入力");
    expect(serialLayout.outputPort.label).toBe("出力");

    // 直列モードでは全ノードが同一水平レーン上に左から右へ並ぶ
    const firstCy = serialLayout.cards[0].cy;
    for (let i = 0; i < serialLayout.cards.length; i += 1) {
      expect(serialLayout.cards[i].cy).toBe(firstCy);
      expect(serialLayout.cards[i].lane).toBe("main");
      if (i > 0) {
        expect(serialLayout.cards[i].x).toBeGreaterThan(serialLayout.cards[i - 1].x);
      }
    }
    expect(serialLayout.edges).toHaveLength(5);
    expect(serialLayout.edges.map((e) => `${e.fromId}->${e.toId}`)).toEqual([
      "input->node_primary",
      "node_primary->node_hsl",
      "node_hsl->node_window",
      "node_window->node_lut",
      "node_lut->output",
    ]);
    for (const edge of serialLayout.edges) {
      expect(edge.pathD).toMatch(/^M [\d.]+ [\d.]+ C /);
      expect(edge.state).toBe("active");
    }

    // 2. 並列モード（ポートレート肌補正）へ切替：特定色キー（上段）と部分補正（下段）が並列ミキサーへ合流する
    const parallelGraph = applyNodeTreeTemplate("portrait_skin_parallel");
    expect(parallelGraph.topology).toBe("parallel");
    const parallelLayout = computeColorNodeGraphLayout(parallelGraph);
    expect(parallelLayout.mixerNode).not.toBeNull();
    expect(parallelLayout.mixerNode?.label).toBe("並列");

    const primaryCard = parallelLayout.cards.find((c) => c.node.kind === "primary");
    const hslCard = parallelLayout.cards.find((c) => c.node.kind === "hsl_qualifier");
    const windowCard = parallelLayout.cards.find((c) => c.node.kind === "power_window");
    const lutCard = parallelLayout.cards.find((c) => c.node.kind === "lut_film");
    expect(primaryCard).toBeDefined();
    expect(hslCard).toBeDefined();
    expect(windowCard).toBeDefined();
    expect(lutCard).toBeDefined();
    if (!primaryCard || !hslCard || !windowCard || !lutCard || !parallelLayout.mixerNode) return;

    expect(hslCard.lane).toBe("parallel_top");
    expect(windowCard.lane).toBe("parallel_bottom");
    expect(hslCard.x).toBe(windowCard.x);
    expect(hslCard.cy).toBeLessThan(primaryCard.cy);
    expect(windowCard.cy).toBeGreaterThan(primaryCard.cy);
    expect(parallelLayout.mixerNode.x).toBeGreaterThan(hslCard.x);
    expect(lutCard.x).toBeGreaterThan(parallelLayout.mixerNode.x);

    expect(parallelLayout.edges.map((e) => `${e.fromId}->${e.toId}`)).toEqual([
      "input->node_primary",
      "node_primary->node_hsl",
      "node_primary->node_window",
      "node_hsl->parallel_mixer",
      "node_window->parallel_mixer",
      "parallel_mixer->node_lut",
      "node_lut->output",
    ]);

    // バイパスされた分岐ノードの接続線は bypassed 状態へ変化する
    const bypassedParallel = toggleNodeBypass(parallelGraph, "node_hsl");
    const bypassedLayout = computeColorNodeGraphLayout(bypassedParallel);
    const hslEdge = bypassedLayout.edges.find((e) => e.toId === "node_hsl");
    const windowEdge = bypassedLayout.edges.find((e) => e.toId === "node_window");
    expect(hslEdge?.state).toBe("bypassed");
    expect(windowEdge?.state).toBe("parallel");
  });

  it("シナリオ 2: ノード個別バイパス・追加シリアル補正・削除・初期化・4種テンプレートが実効色調パラメータへ正確に反映される", () => {
    const baseGrade: ClipColorAdjustmentDto = {
      ...ZERO_CLIP_ADJUSTMENT,
      exposure: 0.4,
      contrast: 0.2,
      highlights: 0.15,
      shadows: -0.1,
      saturation: 0.25,
      temperature: 0.18,
      tint: -0.05,
    };

    // 1. 既定では基本色調がそのまま通る
    let graph = createDefaultColorNodeGraph();
    expect(evaluateEffectiveGradeWithNodeGraph(baseGrade, graph)).toEqual(baseGrade);

    // 2. プライマリノードをバイパスすると、ホイール値を壊さず実効値のみニュートラルへ戻る
    graph = toggleNodeBypass(graph, "node_primary");
    expect(evaluateEffectiveGradeWithNodeGraph(baseGrade, graph)).toEqual(ZERO_CLIP_ADJUSTMENT);

    // 3. 追加シリアル補正を LUT の手前に挿入して値を入れると、プライマリ停止中でも追加段のみ効く
    graph = addSerialNode(graph, "暖色コントラスト");
    const addedNode = graph.nodes.find((n) => n.kind === "serial_custom");
    expect(addedNode).toBeDefined();
    expect(addedNode?.removable).toBe(true);
    if (!addedNode) return;

    // 追加シリアルは LUT の直前へ配置される
    const lutIndex = graph.nodes.findIndex((n) => n.kind === "lut_film");
    const addedIndex = graph.nodes.findIndex((n) => n.id === addedNode.id);
    expect(addedIndex).toBe(lutIndex - 1);

    graph = updateSerialNodeGrade(graph, addedNode.id, {
      contrast: 0.25,
      temperature: 0.2,
      saturation: 0.1,
    });
    const serialOnlyGrade = evaluateEffectiveGradeWithNodeGraph(baseGrade, graph);
    expect(serialOnlyGrade.exposure).toBe(0);
    expect(serialOnlyGrade.contrast).toBeCloseTo(0.25, 3);
    expect(serialOnlyGrade.temperature).toBeCloseTo(0.2, 3);
    expect(serialOnlyGrade.saturation).toBeCloseTo(0.1, 3);

    // 4. プライマリを再有効化すると基本色調＋追加シリアルが合算される
    graph = toggleNodeBypass(graph, "node_primary");
    const combinedGrade = evaluateEffectiveGradeWithNodeGraph(baseGrade, graph);
    expect(combinedGrade.exposure).toBeCloseTo(0.4, 3);
    expect(combinedGrade.contrast).toBeCloseTo(0.45, 3);
    expect(combinedGrade.temperature).toBeCloseTo(0.38, 3);
    expect(combinedGrade.saturation).toBeCloseTo(0.35, 3);

    // 5. 追加シリアルノードを初期化すると差分がゼロへ戻り、削除するとノード数が戻る（基本ノードは削除不可）
    graph = resetNode(graph, addedNode.id);
    expect(evaluateEffectiveGradeWithNodeGraph(baseGrade, graph)).toEqual(baseGrade);

    const protectedAttempt = removeNode(graph, "node_primary");
    expect(protectedAttempt.nodes).toHaveLength(graph.nodes.length);

    graph = removeNode(graph, addedNode.id);
    expect(graph.nodes.some((n) => n.id === addedNode.id)).toBe(false);
    expect(graph.nodes).toHaveLength(4);

    // 6. 4種類の定番ノード構成テンプレートを検証
    expect(COLOR_NODE_TEMPLATES.map((t) => t.id)).toEqual([
      "standard_4node",
      "portrait_skin_parallel",
      "cinema_teal_orange",
      "minimal_clean",
    ]);

    const cinemaGraph = applyNodeTreeTemplate("cinema_teal_orange");
    expect(cinemaGraph.topology).toBe("serial");
    expect(cinemaGraph.nodes.some((n) => n.kind === "serial_custom")).toBe(true);
    const cinemaEffective = evaluateEffectiveGradeWithNodeGraph(ZERO_CLIP_ADJUSTMENT, cinemaGraph);
    expect(cinemaEffective.contrast).toBeGreaterThan(0.15);
    expect(cinemaEffective.temperature).toBeGreaterThan(0.1);

    const minimalGraph = applyNodeTreeTemplate("minimal_clean");
    expect(minimalGraph.nodes.map((n) => n.kind)).toEqual(["primary", "lut_film"]);
    const toggledTopology = setGraphTopology(minimalGraph, "parallel");
    expect(toggledTopology.topology).toBe("parallel");
    expect(computeColorNodeGraphLayout(toggledTopology).mixerNode).not.toBeNull();
  });

  it("シナリオ 3: colorNodeGraphStore は参照安定性を保ちつつ projectId + clipId 単位で localStorage 永続化・復元する", () => {
    const snapBefore = getColorNodeGraphStoreSnapshot();
    const snapAgain = getColorNodeGraphStoreSnapshot();
    expect(Object.is(snapBefore, snapAgain)).toBe(true);

    // 未保存クリップは常に参照同一な既定グラフを返す
    const defaultA = resolveClipColorNodeGraph(snapBefore, "proj_1", "clip_a");
    const defaultB = resolveClipColorNodeGraph(snapBefore, "proj_1", "clip_b");
    expect(Object.is(defaultA, DEFAULT_COLOR_NODE_GRAPH)).toBe(true);
    expect(Object.is(defaultB, DEFAULT_COLOR_NODE_GRAPH)).toBe(true);

    // プロジェクト・クリップごとに独立保存
    colorNodeGraphActions.applyTemplate("proj_1", "clip_a", "portrait_skin_parallel");
    colorNodeGraphActions.toggleNodeBypass("proj_1", "clip_a", "node_hsl");
    colorNodeGraphActions.addSerialNode("proj_2", "clip_a", "ハイライト調整", { exposure: 0.3 });

    expect(buildColorNodeGraphKey("proj_1", "clip_a")).toBe("proj_1::clip_a");
    expect(buildColorNodeGraphKey("proj_2", "clip_a")).toBe("proj_2::clip_a");

    const proj1ClipA = colorNodeGraphActions.getClipGraph("proj_1", "clip_a");
    const proj2ClipA = colorNodeGraphActions.getClipGraph("proj_2", "clip_a");
    expect(proj1ClipA.topology).toBe("parallel");
    expect(summarizeColorNodePipeline(proj1ClipA).hslBypassed).toBe(true);
    expect(proj2ClipA.topology).toBe("serial");
    expect(proj2ClipA.nodes.some((n) => n.label === "ハイライト調整")).toBe(true);

    // 再読込シミュレーション（ストレージ保持のままメモリ初期化→再水和）
    colorNodeGraphActions.resetAll({ clearStorage: false });
    expect(
      Object.is(colorNodeGraphActions.getClipGraph("proj_1", "clip_a"), DEFAULT_COLOR_NODE_GRAPH),
    ).toBe(true);

    colorNodeGraphActions.hydrateFromStorage();
    const restoredProj1 = colorNodeGraphActions.getClipGraph("proj_1", "clip_a");
    const restoredProj2 = colorNodeGraphActions.getClipGraph("proj_2", "clip_a");
    expect(restoredProj1.topology).toBe("parallel");
    expect(summarizeColorNodePipeline(restoredProj1).hslBypassed).toBe(true);
    expect(restoredProj2.nodes.some((n) => n.label === "ハイライト調整")).toBe(true);
  });

  it("シナリオ 4: ColorWheelsPanel で既定折りたたみ・純日本語 UI を保ち、ノードグラフのバイパスとテンプレートが ProgramMonitor へライブ反映される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "カラーノードグラフ検証プロジェクト",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/interview_take1.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, name: "人物インタビュー", durationMs: 4000 }],
    });

    const clipA = timeline.tracks.find((t) => t.id === "v1")?.clips[0];
    expect(clipA).toBeDefined();
    if (!clipA) return;

    const laptopStudio = buildMockStudio(added.project, timeline, {
      density: "laptop",
      viewportWidth: 1280,
      playheadMs: 1000,
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });
    const desktopStudio = buildMockStudio(added.project, timeline, {
      density: "desktop",
      viewportWidth: 1920,
      playheadMs: 1000,
      selectedTrackId: "v1",
      selectedClipId: clipA.id,
    });

    // 1. 1280×720 と 1920×1080 の両方で既定は折りたたみ（既存カラーホイールを圧迫しない）
    for (const studioVariant of [laptopStudio, desktopStudio]) {
      const collapsedHtml = renderToStaticMarkup(
        createElement(ColorWheelsPanel, {
          studio: studioVariant,
          selectedClip: clipA,
        }),
      );
      const nodeGraphDetailsTag =
        collapsedHtml.match(
          /<details[^>]*data-testid="timeline-color-node-graph-section"[^>]*>/,
        )?.[0] ?? "";
      expect(nodeGraphDetailsTag).not.toBe("");
      expect(nodeGraphDetailsTag).not.toContain(" open");
      expect(collapsedHtml).toContain("カラーノードグラフ");
    }

    // 2. 展開時は SVG ノードカード・ベジェ接続線・全操作ボタン・4テンプレートが純日本語＋whitespace-nowrap で描画される
    const parallelGraph = colorNodeGraphActions.applyTemplate(
      added.project.id,
      clipA.id,
      "portrait_skin_parallel",
    );
    const expandedHtml = renderToStaticMarkup(
      createElement(ColorWheelsPanel, {
        studio: laptopStudio,
        selectedClip: clipA,
        initialNodeGraphOpen: true,
      }),
    );
    expect(expandedHtml).toContain('data-testid="color-node-graph-panel"');
    expect(expandedHtml).toContain('data-testid="color-node-graph-svg"');
    expect(expandedHtml).toContain('data-testid="color-node-parallel-mixer"');
    expect(expandedHtml).toContain("入力");
    expect(expandedHtml).toContain("出力");
    expect(expandedHtml).toContain("バイパス切替");
    expect(expandedHtml).toContain("このノードを初期化");
    expect(expandedHtml).toContain("直列ノード追加");
    expect(expandedHtml).toContain("削除");
    expect(expandedHtml).toContain("標準4ノード構成");
    expect(expandedHtml).toContain("ポートレート肌補正（並列）");
    expect(expandedHtml).toContain("シネマ・ティール＆オレンジ");
    expect(expandedHtml).toContain("シンプル基本構成");

    // 英語専門用語が UI 文言へ露出していないことを検証
    const panelStandaloneHtml = renderToStaticMarkup(
      createElement(ColorNodeGraphPanel, {
        graph: parallelGraph,
        liveStatus: {
          primaryModified: true,
          hslEnabled: true,
          powerWindowEnabled: true,
          lutActive: false,
        },
        onSelectNode: () => {},
        onToggleNodeBypass: () => {},
        onResetNode: () => {},
        onAddSerialNode: () => {},
        onRemoveNode: () => {},
        onSetTopology: () => {},
        onApplyTemplate: () => {},
        onUpdateSerialGrade: () => {},
      }),
    );
    for (const rawEnglish of [
      "Primary",
      "Bypass",
      "Reset",
      "Parallel Mixer",
      "Add Node",
      "Node Graph",
      "HSL Qualifier",
      "Power Window",
    ]) {
      expect(panelStandaloneHtml).not.toContain(rawEnglish);
    }

    // 全テンプレートボタンが whitespace-nowrap を備える
    for (const tpl of COLOR_NODE_TEMPLATES) {
      const btnTag =
        panelStandaloneHtml.match(
          new RegExp(`<button[^>]*data-testid="color-node-template-${tpl.id}"[^>]*>`),
        )?.[0] ?? "";
      expect(btnTag).toContain("whitespace-nowrap");
    }

    // 3. ProgramMonitor がノードグラフのトポロジー・個別バイパスと連動し、HSL／部分補正／LUT／追加シリアルを反映・遮断できる
    proEditsStoreActions.applyHslQualifierPreset(clipA.id, "skin_protect_grade");
    proEditsStoreActions.applyPowerWindowPreset(clipA.id, "face_spotlight");

    const monitorActiveHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: laptopStudio }),
    );
    expect(monitorActiveHtml).toContain('data-color-node-topology="parallel"');
    expect(monitorActiveHtml).toContain('data-color-node-bypassed-count="0"');
    expect(monitorActiveHtml).toContain('data-hsl-qualifier-active="true"');
    expect(monitorActiveHtml).toContain('data-power-window-active="true"');

    // ノードグラフ側で特定色キーをバイパスすると ProgramMonitor の HSL アクティブ状態も即座に停止する
    colorNodeGraphActions.toggleNodeBypass(added.project.id, clipA.id, "node_hsl");
    const monitorBypassedHtml = renderToStaticMarkup(
      createElement(ProgramMonitor, { studio: laptopStudio }),
    );
    expect(monitorBypassedHtml).toContain('data-color-node-bypassed-count="1"');
    expect(monitorBypassedHtml).toContain('data-hsl-qualifier-active="false"');
    expect(monitorBypassedHtml).toContain('data-power-window-active="true"');

    // 4. キャンバス後処理ヘルパー（追加シリアル色調 + フィルム LUT）が実ピクセルを非破壊に変化させる
    const pixels = new Uint8ClampedArray([120, 120, 120, 255, 80, 110, 150, 255]);
    const canvas = createMockCanvasFromRgba(pixels, 2, 1);
    const cinemaGrade = evaluateEffectiveGradeWithNodeGraph(
      ZERO_CLIP_ADJUSTMENT,
      applyNodeTreeTemplate("cinema_teal_orange"),
    );
    expect(applyColorGradePostProcessToCanvas(canvas, cinemaGrade)).toBe(true);
    expect(pixels[0]).toBeGreaterThan(pixels[2]); // 暖色シフトが実ピクセルへ反映

    const tealOrangeLut = getStudioLutById("teal-orange");
    expect(tealOrangeLut).not.toBeNull();
    if (tealOrangeLut) {
      const beforeRgb = [pixels[4], pixels[5], pixels[6]];
      expect(applyClipLutPostProcessToCanvas(canvas, { lut: tealOrangeLut, intensity: 0.8 })).toBe(
        true,
      );
      const afterRgb = [pixels[4], pixels[5], pixels[6]];
      expect(afterRgb).not.toEqual(beforeRgb);
    }
  });
});
