import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { createEmptyShotCastingDocument } from "../features/bible/shotCastingEngine";
import { WorldGraphPanel } from "../features/bible/WorldGraphPanel";
import type { WorldBibleContext } from "../features/bible/worldBibleEngine";
import { getWorldBibleState, worldBibleActions } from "../features/bible/worldBibleStore";
import {
  applyCommercialGraphMapDemo,
  applyWorldbuildingGraphMapDemo,
} from "../features/bible/worldGraphMapPresets";
import { worldGraphMapActions } from "../features/bible/worldGraphMapStore";
import { PhotoInspector } from "../features/inspector/PhotoInspector";
import { InbetweenEvalPanel } from "../features/photo/InbetweenEvalPanel";
import { InbetweenEvalStudioModal } from "../features/photo/InbetweenEvalStudioModal";
import { buildInbetweenEvaluationReport } from "../features/photo/inbetweenEvalEngine";
import {
  getInbetweenEvalState,
  inbetweenEvalActions,
  resolveProjectInbetweenEval,
} from "../features/photo/inbetweenEvalStore";
import { PhotoViewport } from "../features/photo/PhotoViewport";
import { EffectsInspectorTab } from "../features/timeline/EffectsInspectorTab";
import { KeyframeGraphEditor } from "../features/timeline/KeyframeGraphEditor";
import { ProEditsInspectorTab } from "../features/timeline/ProEditsInspectorTab";
import { resetProEditsState } from "../features/timeline/proEditsStore";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Box2D {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function parseCssBlockVars(css: string, selectorRegex: RegExp): Record<string, string> {
  const match = css.match(selectorRegex);
  if (!match) {
    throw new Error(`CSS selector block not found: ${selectorRegex}`);
  }
  const vars: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const varMatch = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (varMatch) {
      vars[varMatch[1]] = varMatch[2].trim();
    }
  }
  return vars;
}

function parseColor(raw: string): RgbaColor {
  const trimmed = raw.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 6) {
      return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
  }
  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i,
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    };
  }
  throw new Error(`Unsupported color value: ${raw}`);
}

function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const alpha = fg.a;
  return {
    r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
    g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
    b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
    a: 1,
  };
}

function relativeLuminance(c: RgbaColor): number {
  const linear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(c.r) + 0.7152 * linear(c.g) + 0.0722 * linear(c.b);
}

function contrastRatio(a: RgbaColor, b: RgbaColor): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function boxesOverlap(a: Box2D, b: Box2D): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function extractSvgNodeAndPillBoxes(svgHtml: string): {
  readonly nodes: Box2D[];
  readonly pills: Box2D[];
} {
  const nodes: Box2D[] = [];
  const pills: Box2D[] = [];

  const nodeRegex =
    /<g[^>]*data-testid="world-graph-node-([^"]+)"[^>]*transform="translate\(([-\d.]+),\s*([-\d.]+)\)"[^>]*>\s*<rect[^>]*width="([\d.]+)"[^>]*height="([\d.]+)"/g;
  for (const match of svgHtml.matchAll(nodeRegex)) {
    nodes.push({
      id: match[1],
      x: Number(match[2]),
      y: Number(match[3]),
      width: Number(match[4]),
      height: Number(match[5]),
    });
  }

  const pillRegex =
    /<g[^>]*data-testid="world-graph-edge-pill-([^"]+)"[^>]*transform="translate\(([-\d.]+),\s*([-\d.]+)\)"[^>]*>\s*<rect[^>]*width="([\d.]+)"[^>]*height="([\d.]+)"/g;
  for (const match of svgHtml.matchAll(pillRegex)) {
    pills.push({
      id: match[1],
      x: Number(match[2]),
      y: Number(match[3]),
      width: Number(match[4]),
      height: Number(match[5]),
    });
  }

  return { nodes, pills };
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const firstVideoTrack = timeline.tracks.find((t) => t.kind === "video" && t.clips.length > 0);
  const firstClip = firstVideoTrack?.clips[0] ?? null;

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.26",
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
    exportModalOpen: false,
    setExportModalOpen: noop,
    activeTool: "move",
    setActiveTool: noop,
    selectedLayerId: project.layers[0]?.id ?? null,
    setSelectedLayerId: noop,
    selectedLayer: project.layers[0] ?? null,
    selectedClipId: firstClip?.id ?? null,
    setSelectedClipId: noop,
    selectedClip: firstClip,
    selectedClipTrack: firstVideoTrack ?? null,
    playheadMs: 0,
    setPlayheadMs: noop,
    isPlaying: false,
    togglePlay: noop,
    stopPlayback: noop,
    zoom: 1,
    setZoom: noop,
    zoomIn: noop,
    zoomOut: noop,
    zoomReset: noop,
    pan: { x: 0, y: 0 },
    setPan: noop,
    showCheckerboard: true,
    toggleCheckerboard: noop,
    compareSplit: false,
    toggleCompareSplit: noop,
    compareSplitPos: 0.5,
    setCompareSplitPos: noop,
    setWorkspace: noop,
    undo: asyncNoop,
    redo: asyncNoop,
    createNewProject: asyncNoop,
    openProjectFromPath: asyncNoop,
    saveCurrentProject: asyncNoop,
    saveCurrentProjectAs: asyncNoop,
    importImageLayer: asyncNoop,
    importImageFile: asyncNoop,
    importPsdFile: asyncNoop,
    importAudioFile: asyncNoop,
    importVideoFile: asyncNoop,
    addSolidLayer: asyncNoop,
    addTextLayer: asyncNoop,
    addVectorLayer: asyncNoop,
    duplicateLayer: asyncNoop,
    deleteLayer: asyncNoop,
    toggleLayerVisibility: asyncNoop,
    toggleLayerLock: asyncNoop,
    setLayerOpacity: asyncNoop,
    setLayerBlendMode: asyncNoop,
    renameLayer: asyncNoop,
    reorderLayer: asyncNoop,
    moveLayerOffset: asyncNoop,
    setLayerTransform: asyncNoop,
    setLayerContent: asyncNoop,
    setLayerMask: asyncNoop,
    setLayerEffects: asyncNoop,
    setLayerCrop: asyncNoop,
    setProjectGrade: asyncNoop,
    updateCanvasGeometry: asyncNoop,
    addClipToTrack: asyncNoop,
    updateClipTiming: asyncNoop,
    updateClipTransform: asyncNoop,
    updateClipAudio: asyncNoop,
    updateClipSubtitle: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    removeClip: asyncNoop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    setTimelineTransitions: asyncNoop,
    setTimelineAudioDucking: asyncNoop,
    addTrack: asyncNoop,
    removeTrack: asyncNoop,
    toggleTrackMute: asyncNoop,
    toggleTrackLock: asyncNoop,
    toggleTrackSolo: asyncNoop,
    setTrackGain: asyncNoop,
    loadedImages: new Map(),
    mediaAssets: [],
    exportOutput: asyncNoop,
    busy: false,
    errorMessage: null,
  } as unknown as StudioStateController;
}

afterEach(() => {
  resetProEditsState();
  worldBibleActions.resetAllForTests();
  worldGraphMapActions.resetAllForTests();
  inbetweenEvalActions.resetAllForTest();
});

describe("Issue #553 & #554: Light テーマ 4 箇所コントラスト・相関図ラベル非重なり・中割り評価開発番号除去シナリオ", () => {
  it("Issue #553: Light / Dark 両テーマで演出ボタン・動きグラフ案内＆上部数値・効果ぼかし数値・Photo主要ボタンが WCAG AA（4.5:1 以上）とトークン統一を満たす", async () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf-8");
    const darkVars = parseCssBlockVars(css, /:root\s*\{([\s\S]*?)\n\}/);
    const lightVars = parseCssBlockVars(css, /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);

    for (const [themeName, vars] of [
      ["Dark", darkVars],
      ["Light", lightVars],
    ] as const) {
      const panelBg = parseColor(vars["--bg-panel"]);
      const surfaceBg = parseColor(vars["--bg-surface"]);
      const subbarBg = parseColor(vars["--bg-subbar"]);

      // 1. 演出タブ「現在位置に調整クリップを追加」ボタン（--tone-purple-fg on --tone-purple-bg-strong）
      const purpleBg = compositeOver(parseColor(vars["--tone-purple-bg-strong"]), panelBg);
      const purpleFg = parseColor(vars["--tone-purple-fg"]);
      expect(
        contrastRatio(purpleFg, purpleBg),
        `${themeName} 調整クリップ追加ボタン`,
      ).toBeGreaterThanOrEqual(4.5);

      // 2. 動きタブ グラフ下部案内バー（--text-secondary on --bg-subbar）＆ 上部数値（--tone-cyan-fg on --bg-surface）
      expect(
        contrastRatio(parseColor(vars["--text-secondary"]), subbarBg),
        `${themeName} グラフ下部案内文`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(parseColor(vars["--tone-cyan-fg"]), surfaceBg),
        `${themeName} ぼかし強度数値チップ・グラフ上部数値`,
      ).toBeGreaterThanOrEqual(4.5);

      // 3. Photo 主要ボタン（「画像を追加」「SNS 一括展開・書き出しを開く」: --accent-on-solid on --accent-focus）
      expect(
        contrastRatio(parseColor(vars["--accent-on-solid"]), parseColor(vars["--accent-focus"])),
        `${themeName} Photo 主要アクションボタン`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // 4 箇所の実コンポーネント描画で旧ハードコード低コントラスト指定が残っていないことを確認
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "UxV16PolishCheck",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const added = await client.addMediaAssets({
      projectId: project.id,
      paths: ["/media/op_bg.mp4"],
    });
    const timeline = await client.appendMediaClips({
      projectId: project.id,
      trackId: "v1",
      items: [{ assetId: added.addedAssets[0].id, durationMs: 4000 }],
      placementMode: "append",
    });
    const studio = buildMockStudio(project, timeline);

    const firstClip = timeline.tracks.find((t) => t.kind === "video")?.clips[0];
    expect(firstClip).toBeDefined();
    if (!firstClip) {
      throw new Error("Expected first video clip");
    }

    // 1. 演出タブ（ProEditsInspectorTab）
    const proEditsHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, { studio, selectedClip: firstClip }),
    );
    expect(proEditsHtml).toContain("現在位置に調整クリップを追加");
    expect(proEditsHtml).not.toContain("bg-[#342847]");
    expect(proEditsHtml).toContain("bg-[var(--tone-purple-bg-strong)]");
    expect(proEditsHtml).toContain("text-[var(--tone-purple-fg)]");

    // 2. 動きタブ（KeyframeGraphEditor — ぼかし強度 1 点キーフレーム状態）
    const blurClip = {
      ...firstClip,
      keyframes: [
        {
          id: "kf_blur_1",
          property: "blur_radius" as const,
          timeMs: 1000,
          value: 6.0,
          easing: "ease_in_out" as const,
        },
      ],
    };
    const graphHtml = renderToStaticMarkup(
      createElement(KeyframeGraphEditor, {
        clip: blurClip,
        property: "blur_radius",
        playheadLocalMs: 1000,
        fallbackValue: 0,
        selectedKeyframeId: "kf_blur_1",
        customHandlesById: {},
        onSelectProperty: () => {},
        onSelectKeyframe: () => {},
        onSeekLocalMs: () => {},
        onUpdateKeyframe: () => {},
        onUpdateSegmentHandles: () => {},
        onApplySplinePreset: () => {},
        onQuickAddAtPlayhead: () => {},
      }),
    );
    expect(graphHtml).toContain("もう1点追加するとベジェハンドルで緩急を調整できます");
    expect(graphHtml).not.toContain("bg-[#15181e]/95");
    expect(graphHtml).toContain("bg-[var(--bg-subbar)]");
    expect(graphHtml).toContain('style="color:var(--tone-cyan-fg)"');
    expect(graphHtml).not.toContain('style="color:#38bdf8"');

    // 3. 効果タブ（EffectsInspectorTab — ガウスぼかし + キーフレームチップ）
    const blurEffectsClip = {
      ...blurClip,
      effects: [
        {
          id: "fx_blur_1",
          kind: "gaussian_blur" as const,
          enabled: true,
          intensity: 6.0,
          colorHex: null,
          secondary: null,
        },
      ],
    };
    const effectsTimeline: TimelineSnapshotDto_Serialize = {
      ...timeline,
      tracks: timeline.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) => (clip.id === blurEffectsClip.id ? blurEffectsClip : clip)),
      })),
    };
    const effectsStudio = {
      ...studio,
      timeline: effectsTimeline,
      selectedClip: blurEffectsClip,
      selectedClipId: blurEffectsClip.id,
    };
    const effectsHtml = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio: effectsStudio,
        selectedClip: blurEffectsClip,
      }),
    );
    expect(effectsHtml).toContain("6.0px");
    expect(effectsHtml).not.toContain("text-[#38bdf8]");
    expect(effectsHtml).toContain("text-[var(--tone-cyan-fg)]");

    // 4. Photo 画面（「画像を追加」＆「SNS 一括展開・書き出しを開く」）
    const emptyPhotoProject: ProjectSnapshotDto_Serialize = { ...project, layers: [] };
    const emptyPhotoStudio = {
      ...studio,
      workspace: "photo" as const,
      project: emptyPhotoProject,
      selectedLayer: null,
      selectedLayerId: null,
    };
    const photoViewportHtml = renderToStaticMarkup(
      createElement(PhotoViewport, { studio: emptyPhotoStudio }),
    );
    expect(photoViewportHtml).toContain("画像を追加");
    expect(photoViewportHtml).not.toContain("text-[#111318]");
    expect(photoViewportHtml).toContain("text-[var(--accent-on-solid)]");

    const photoInspectorHtml = renderToStaticMarkup(
      createElement(PhotoInspector, { studio: emptyPhotoStudio }),
    );
    expect(photoInspectorHtml).toContain("SNS 一括展開・書き出しを開く");
    expect(photoInspectorHtml).not.toContain("text-[#111318]");
    expect(photoInspectorHtml).toContain("text-[var(--accent-on-solid)]");
  });

  it("Issue #554 (1): 人物・組織相関図の初期配置および自動整列で、すべての関係ラベル札とすべてのノードカード（およびラベル札同士）の矩形交差が 0 件になる", () => {
    const makeContext = (projectId: string, projectTitle: string): WorldBibleContext => ({
      projectId,
      projectTitle,
      seriesId: null,
      seriesTitle: null,
      sharedScopeId: "project",
      episodeId: null,
      episodeTitle: null,
      episodeNumber: null,
    });
    const context = makeContext("proj_graph_554", "蒼海連邦サンプル");
    applyWorldbuildingGraphMapDemo(context, []);
    const castingDoc = createEmptyShotCastingDocument();

    const renderAndAssertZeroOverlap = (phaseLabel: string, activeContext: WorldBibleContext) => {
      const visibleEntries = getWorldBibleState().entries;
      const html = renderToStaticMarkup(
        createElement(WorldGraphPanel, {
          context: activeContext,
          visibleEntries,
          libraryEntries: [],
          castingDocument: castingDoc,
          onJumpToArticle: () => {},
          onJumpToMapLocation: () => {},
          onJumpToCastingCut: () => {},
          onCreateEntry: () => {},
        }),
      );
      const { nodes, pills } = extractSvgNodeAndPillBoxes(html);
      expect(nodes.length, `${phaseLabel}: ノード数が十分描画される`).toBeGreaterThanOrEqual(4);
      expect(pills.length, `${phaseLabel}: 関係ラベル札がすべて描画される`).toBeGreaterThanOrEqual(
        3,
      );

      for (const pill of pills) {
        expect(
          pill.x,
          `${phaseLabel}: ラベル札 ${pill.id} が左端見切れしない`,
        ).toBeGreaterThanOrEqual(0);
        expect(
          pill.y,
          `${phaseLabel}: ラベル札 ${pill.id} が上端見切れしない`,
        ).toBeGreaterThanOrEqual(0);
        for (const node of nodes) {
          expect(
            boxesOverlap(pill, node),
            `${phaseLabel}: ラベル札(${pill.id}) と ノード(${node.id}) が重ならない`,
          ).toBe(false);
        }
      }

      for (let i = 0; i < pills.length; i += 1) {
        for (let j = i + 1; j < pills.length; j += 1) {
          expect(
            boxesOverlap(pills[i], pills[j]),
            `${phaseLabel}: ラベル札(${pills[i].id}) と ラベル札(${pills[j].id}) が重ならない`,
          ).toBe(false);
        }
      }
    };

    // 1. 初期配置（物語・世界観プリセット）
    renderAndAssertZeroOverlap("物語・世界観 初期配置", context);

    // 2. 自動整列ボタン押下後
    worldGraphMapActions.autoLayoutNodes(getWorldBibleState().entries);
    renderAndAssertZeroOverlap("物語・世界観 自動整列後", context);

    // 3. すべて表示プリセットでの自動整列後
    worldGraphMapActions.setKindPreset("all");
    worldGraphMapActions.autoLayoutNodes(getWorldBibleState().entries);
    renderAndAssertZeroOverlap("全種別表示 自動整列後", context);

    // 4. 広告・商品紹介サンプルでも初期配置・自動整列ともに交差 0 件
    worldBibleActions.resetAllForTests();
    worldGraphMapActions.resetAllForTests();
    const commercialContext = makeContext("proj_cm_554", "広告サンプル");
    applyCommercialGraphMapDemo(commercialContext, []);
    renderAndAssertZeroOverlap("広告サンプル 初期配置", commercialContext);
    worldGraphMapActions.autoLayoutNodes(getWorldBibleState().entries);
    renderAndAssertZeroOverlap("広告サンプル 自動整列後", commercialContext);
  });

  it("Issue #554 (2): 中割り評価パネル・比較評価スタジオモーダル・出力レポートのいずれにも開発管理番号（#509 等）が露出しない", () => {
    const projectId = "proj_inbetween_554";
    const state = resolveProjectInbetweenEval(getInbetweenEvalState(), projectId);
    const report = buildInbetweenEvaluationReport(state);

    const panelHtml = renderToStaticMarkup(createElement(InbetweenEvalPanel, { projectId }));
    const modalHtml = renderToStaticMarkup(
      createElement(InbetweenEvalStudioModal, {
        open: true,
        projectId,
        onClose: () => {},
        initialRightTab: "costume",
      }),
    );

    const stripTags = (html: string) => html.replace(/<[^>]+>/g, " ");
    const panelText = stripTags(panelHtml);
    const modalText = stripTags(modalHtml);
    const issueNumberPattern = /#[0-9]{2,4}/;

    expect(panelText).toContain("採用衣装・設定版 固定");
    expect(panelText).not.toMatch(issueNumberPattern);

    expect(modalText).toContain("固定原画・採用設定版・衣装整合性の検証結果");
    expect(modalText).toContain("採用設定版");
    expect(modalText).not.toMatch(issueNumberPattern);

    expect(report.formattedMarkdownJa).toContain("採用設定版の維持: 100% 維持");
    expect(report.formattedMarkdownJa).not.toMatch(issueNumberPattern);
  });
});
