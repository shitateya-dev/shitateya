import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import { AudioSpatialPitchPanel } from "../features/audio/AudioSpatialPitchPanel";
import { AudioSpectrumPhasePanel } from "../features/audio/AudioSpectrumPhasePanel";
import { createDefaultFairlightChain } from "../features/audio/audioDspTypes";
import { FairlightMixerConsole } from "../features/audio/FairlightMixerConsole";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import { LoudnessMasteringPanel } from "../features/audio/LoudnessMasteringPanel";
import { VoiceCleanupPanel } from "../features/audio/VoiceCleanupPanel";
import { RgbHistogram } from "../features/inspector/RgbHistogram";
import { SharedAssetLibraryModal } from "../features/library/SharedAssetLibraryModal";
import { BezierCurveEditor } from "../features/presets/BezierCurveEditor";
import { Scene3DStudioPanel } from "../features/scene3d/Scene3DStudioPanel";
import { ClipAttributesTagsPanel } from "../features/timeline/ClipAttributesTagsPanel";
import { ColorNodeGraphPanel } from "../features/timeline/ColorNodeGraphPanel";
import { createDefaultColorNodeGraph } from "../features/timeline/colorNodeGraphEngine";
import { ProEditsInspectorTab } from "../features/timeline/ProEditsInspectorTab";
import { ProgramMonitor } from "../features/timeline/ProgramMonitor";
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
  throw new Error(`Unsupported color token value: ${raw}`);
}

function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const a = fg.a;
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a)),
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

const DARK_PANEL_HEX_RE = /\bbg-\[#(?:0[0-9a-f]{5}|1[0-9a-f]{5}|2[0-5][0-9a-f]{4})\](?:\/\d+)?/gi;
const ACCENT_WITH_HARDCODED_DARK_TEXT_RE =
  /bg-\[var\(--accent-focus\)\][^"']*text-\[#(?:0[0-9a-f]{5}|1[0-9a-f]{5})\]/gi;

function findHardcodedDarkPanelBgs(markup: string): string[] {
  return markup.match(DARK_PANEL_HEX_RE) ?? [];
}

function findHardcodedDarkTextOnAccent(markup: string): string[] {
  return markup.match(ACCENT_WITH_HARDCODED_DARK_TEXT_RE) ?? [];
}

function buildMockStudio(
  project: ProjectSnapshotDto_Serialize,
  timeline: TimelineSnapshotDto_Serialize,
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.26",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    workspace: "timeline",
    project,
    timeline,
    mediaPool: [],
    mediaAssets: [],
    previewUrl: null,
    selectedLayerId: null,
    selectedTrackId: null,
    selectedClipId: null,
    selectedSubtitleId: null,
    playheadMs: 0,
    isPlaying: false,
    playbackRate: 1,
    activeTool: "select",
    zoom: 1,
    busy: false,
    error: null,
    notice: null,
    exportModalOpen: false,
    openProjectModalOpen: false,
    saveProjectModalOpen: false,
    projectSettingsOpen: false,
    presetsPanelOpen: false,
    isDirty: false,
    exportResult: null,
    setExportModalOpen: noop,
    setOpenProjectModalOpen: noop,
    setSaveProjectModalOpen: noop,
    setProjectSettingsOpen: noop,
    setPresetsPanelOpen: noop,
    setSelectedLayerId: noop,
    selectTimelineClip: noop,
    setSelectedSubtitleId: noop,
    setActiveTool: noop,
    setZoom: noop,
    setPlayheadMs: noop,
    setIsPlaying: noop,
    setPlaybackRate: noop,
    clearError: noop,
    clearNotice: noop,
    showNotice: noop,
    refreshState: asyncNoop,
    switchWorkspace: asyncNoop,
    createProject: async () => true,
    openProject: async () => true,
    saveProject: async () => true,
    updateProjectSettings: async () => true,
    importPhotoFile: asyncNoop,
    importPhotoBuffer: asyncNoop,
    importPsdFile: asyncNoop,
    importPsdBuffer: asyncNoop,
    addAdjustmentLayer: asyncNoop,
    addTextLayer: asyncNoop,
    addShapeLayer: asyncNoop,
    toggleLayerVisibility: asyncNoop,
    toggleLayerLock: asyncNoop,
    deleteLayer: asyncNoop,
    duplicateLayer: asyncNoop,
    reorderLayer: asyncNoop,
    updateLayerProperties: asyncNoop,
    addLayerMask: asyncNoop,
    updateLayerMask: asyncNoop,
    removeLayerMask: asyncNoop,
    updateColorGrade: asyncNoop,
    updateToneCurve: asyncNoop,
    updateColorWheels: asyncNoop,
    updateLevelsHsl: asyncNoop,
    addLayerFilter: asyncNoop,
    updateLayerFilter: asyncNoop,
    removeLayerFilter: asyncNoop,
    reorderLayerFilter: asyncNoop,
    importMediaFiles: asyncNoop,
    importMediaBuffers: asyncNoop,
    appendClipToTrack: asyncNoop,
    updateClip: asyncNoop,
    splitClip: asyncNoop,
    deleteClip: asyncNoop,
    addTrack: asyncNoop,
    updateTrack: asyncNoop,
    addSubtitle: asyncNoop,
    updateSubtitle: asyncNoop,
    deleteSubtitle: asyncNoop,
    updateAudioMix: asyncNoop,
    exportImage: async () => null,
    exportVideo: async () => null,
    createRenderPreviewUrl: async () => null,
    inspectProjectFile: async () => null,
    saveProjectToPath: async () => null,
    listRecentProjects: async () => [],
    openProjectByPath: async () => true,
    getProjectHubOverview: async () => ({
      defaultProjectsDir: "~/Documents/Shitateya/Projects",
      registeredFolders: [],
      series: [],
      items: [],
      lastOpenedPath: null,
    }),
    setDefaultProjectsDir: async () => ({
      defaultProjectsDir: "~/Documents/Shitateya/Projects",
      registeredFolders: [],
      series: [],
      items: [],
      lastOpenedPath: null,
    }),
    registerProjectFolder: async () => ({
      defaultProjectsDir: "~/Documents/Shitateya/Projects",
      registeredFolders: [],
      series: [],
      items: [],
      lastOpenedPath: null,
    }),
    unregisterProjectFolder: async () => ({
      defaultProjectsDir: "~/Documents/Shitateya/Projects",
      registeredFolders: [],
      series: [],
      items: [],
      lastOpenedPath: null,
    }),
    createSeries: async () => null,
    addSeriesEpisode: async () => null,
    assignProjectToSeries: async () => true,
    updateClipTransform: asyncNoop,
    setClipTransition: asyncNoop,
    reorderClip: asyncNoop,
    addKeyframe: asyncNoop,
    deleteKeyframe: asyncNoop,
    updateKeyframe: asyncNoop,
    addMarker: asyncNoop,
    deleteMarker: asyncNoop,
    addSpeedRampPoint: asyncNoop,
    deleteSpeedRampPoint: asyncNoop,
    exportSrt: async () => "",
    exportVtt: async () => "",
    importSrtContent: asyncNoop,
    replaceAudioTrack: asyncNoop,
    applyBatchEdit: async () => true,
  } as unknown as StudioStateController;
}

describe("Issue #552: 明るい画面表示・暗い画面表示の横断視認性シナリオ", () => {
  it("負の検証（空振り防止）: 破綻した配色ペアおよび直書き暗背景・黒文字青ボタンを確実に不合格として検出する", () => {
    // 1. 音声スタジオで実測された黒背景に黒文字（#0f172a on #16181c）
    const audioBlackOnBlack = contrastRatio(parseColor("#0f172a"), parseColor("#16181c"));
    expect(audioBlackOnBlack).toBeLessThan(1.2);

    // 2. 青主要ボタンの黒文字固定（#111318 on #1d4ed8）
    const darkOnBlueCta = contrastRatio(parseColor("#111318"), parseColor("#1d4ed8"));
    expect(darkOnBlueCta).toBeLessThan(3.0);

    // 3. ギャップ詰めボタンの白地に薄水色文字（#e0f2fe on #f6f8fb）
    const paleCyanOnLight = contrastRatio(parseColor("#e0f2fe"), parseColor("#f6f8fb"));
    expect(paleCyanOnLight).toBeLessThan(1.2);

    // 4. 旧 Dark --text-muted（#636977 on #25282e）
    const oldDarkMuted = contrastRatio(parseColor("#636977"), parseColor("#25282e"));
    expect(oldDarkMuted).toBeLessThan(3.0);

    // 5. マークアップ検査が直書き暗背景・青ボタン黒文字を確実に検知できること
    expect(
      findHardcodedDarkPanelBgs('<div class="bg-[#16181c] text-[var(--text-primary)]">EQ</div>'),
    ).toHaveLength(1);
    expect(
      findHardcodedDarkTextOnAccent(
        '<button class="bg-[var(--accent-focus)] text-[#111318]">画像を追加</button>',
      ),
    ).toHaveLength(1);
  });

  it("theme.css の Light / Dark 両トークンが音声・暗面HUD・軸・ベジェ・主要ボタン・Dark補助文字の全ペアで WCAG AA 基準を満たす", () => {
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const darkVars = parseCssBlockVars(themeCss, /:root\s*\{([\s\S]*?)\n\}/);
    const lightOverrides = parseCssBlockVars(themeCss, /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
    const lightVars: Record<string, string> = { ...darkVars, ...lightOverrides };

    // Dark テーマの --text-muted がパネル・表面背景に対して WCAG AA (4.5:1) 以上を満たすこと
    const darkMuted = parseColor(darkVars["--text-muted"]);
    expect(contrastRatio(darkMuted, parseColor(darkVars["--bg-panel"]))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrastRatio(darkMuted, parseColor(darkVars["--bg-surface"]))).toBeGreaterThanOrEqual(
      4.5,
    );

    // 主要青ボタンの --accent-on-solid が Light / Dark 両方で --accent-focus に対して 4.5:1 以上
    expect(
      contrastRatio(
        parseColor(lightVars["--accent-on-solid"]),
        parseColor(lightVars["--accent-focus"]),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        parseColor(darkVars["--accent-on-solid"]),
        parseColor(darkVars["--accent-focus"]),
      ),
    ).toBeGreaterThanOrEqual(4.5);

    // 暗面維持領域用（空モニター・3D HUD・ベジェ暗盤等）の専用トークンが両テーマで 4.5:1 以上
    for (const vars of [lightVars, darkVars]) {
      const hudBg = compositeOver(parseColor(vars["--canvas-hud-bg"]), parseColor("#0c0d10"));
      expect(contrastRatio(parseColor(vars["--canvas-hud-fg"]), hudBg)).toBeGreaterThanOrEqual(7.0);
      expect(contrastRatio(parseColor(vars["--canvas-hud-muted"]), hudBg)).toBeGreaterThanOrEqual(
        4.5,
      );

      // R/G/B・X/Y/Z 軸ラベルトークンが背景面に対して 4.5:1 以上
      const panelBg = parseColor(vars["--bg-panel"]);
      const canvasBg = parseColor(vars["--bg-canvas"]);
      for (const axisToken of ["--axis-x-fg", "--axis-y-fg", "--axis-z-fg"]) {
        expect(contrastRatio(parseColor(vars[axisToken]), panelBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(parseColor(vars[axisToken]), canvasBg)).toBeGreaterThanOrEqual(4.5);
      }

      // ベジェ曲線座標ラベルトークンが表面背景に対して 4.5:1 以上
      const surfaceBg = parseColor(vars["--bg-surface"]);
      expect(contrastRatio(parseColor(vars["--bezier-p1-fg"]), surfaceBg)).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrastRatio(parseColor(vars["--bezier-p2-fg"]), surfaceBg)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it("音声スタジオ（DSP ラック・ミキサー・ラウドネス・音声修復・スペクトラム・空間音質）に暗背景固定や青ボタン黒文字が残っていない", () => {
    const chain = createDefaultFairlightChain();
    const loudnessHtml = renderToStaticMarkup(
      createElement(LoudnessMasteringPanel, {
        chain,
        standardId: "youtube",
        onSelectStandard: () => {},
        activeMasteringPresetId: null,
        onApplyMasteringPreset: () => {},
        abCompareMode: "mastered",
        onToggleAbCompare: () => {},
        onAutoNormalize: () => {},
      }),
    );
    const voiceHtml = renderToStaticMarkup(createElement(VoiceCleanupPanel, { defaultOpen: true }));
    const spatialHtml = renderToStaticMarkup(
      createElement(AudioSpatialPitchPanel, {
        chain,
        durationMs: 10_000,
        defaultOpen: true,
        onChangeChain: () => {},
      }),
    );
    const spectrumHtml = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain,
        defaultOpen: true,
      }),
    );
    const mixerHtml = renderToStaticMarkup(createElement(FairlightMixerConsole, {}));
    const rackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain,
        targetLabel: "マスターバス (Master Bus)",
      }),
    );

    for (const [label, html] of [
      ["LoudnessMasteringPanel", loudnessHtml],
      ["VoiceCleanupPanel", voiceHtml],
      ["AudioSpatialPitchPanel", spatialHtml],
      ["AudioSpectrumPhasePanel", spectrumHtml],
      ["FairlightMixerConsole", mixerHtml],
      ["FairlightRackPanel", rackHtml],
    ] as const) {
      expect(findHardcodedDarkPanelBgs(html), `${label} has dark panel bg`).toEqual([]);
      expect(findHardcodedDarkTextOnAccent(html), `${label} has dark text on blue CTA`).toEqual([]);
    }
  });

  it("タイムライン残存箇所・3D 演出・共有素材ライブラリ・ベジェ曲線・RGB ヒストグラムがすべてテーマ連動トークンで描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "ThemeContrast552",
      canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
    });
    const timeline = await client.getTimeline(project.id);
    const studio = buildMockStudio(project, timeline);

    // 1. タイムライン: ギャップ一括詰めボタン
    const clipAttrHtml = renderToStaticMarkup(
      createElement(ClipAttributesTagsPanel, {
        studio,
        selectedClip: null,
        selectedTrack: null,
      }),
    );
    expect(clipAttrHtml).toContain("text-[var(--tone-cyan-fg)]");
    expect(clipAttrHtml).not.toContain("text-[#e0f2fe]");

    // 2. タイムライン: 調整クリップ追加ボタン＆BPM表示
    const proEditsHtml = renderToStaticMarkup(
      createElement(ProEditsInspectorTab, { studio, selectedClip: null }),
    );
    expect(proEditsHtml).not.toContain("bg-[#342847]");
    expect(proEditsHtml).not.toContain("text-[#f59e0b]");
    expect(proEditsHtml).toContain("text-[var(--tone-purple-fg)]");
    expect(proEditsHtml).toContain("text-[var(--tone-amber-fg)]");

    // 3. タイムライン: カラーノードグラフ（ノード文字色が暗色直書き背景上で潰れない）
    const colorNodesHtml = renderToStaticMarkup(
      createElement(ColorNodeGraphPanel, {
        graph: createDefaultColorNodeGraph(),
        liveStatus: {
          primaryModified: true,
          hslEnabled: false,
          powerWindowEnabled: false,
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
    expect(colorNodesHtml).not.toContain("bg-[#0c0e13]");
    expect(colorNodesHtml).toContain('fill="var(--text-primary)"');

    // 4. タイムライン: 空モニター案内が暗面専用明色トークンを使用
    const monitorHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    expect(monitorHtml).toContain("monitor-empty-state");
    expect(monitorHtml).toContain("text-[var(--canvas-hud-fg)]");

    // 5. 3D スタジオ: 見出し・ツールバー・HUD・軸ラベル
    const scene3dHtml = renderToStaticMarkup(createElement(Scene3DStudioPanel, {}));
    expect(scene3dHtml).not.toContain("text-[#f3cf78]");
    expect(scene3dHtml).not.toContain("bg-[#2f291c]");
    expect(scene3dHtml).not.toContain("bg-[#1d3129]");
    expect(scene3dHtml).toContain("text-[var(--canvas-hud-fg)]");
    expect(scene3dHtml).toContain("text-[var(--axis-x-fg)]");

    // 6. 共有素材ライブラリ: 種別バッジ・AI再現レシピカード
    const assetLibHtml = renderToStaticMarkup(
      createElement(SharedAssetLibraryModal, {
        open: true,
        studio,
        onClose: () => {},
      }),
    );
    expect(assetLibHtml).not.toContain("bg-[#161e2b]");
    expect(assetLibHtml).not.toContain("bg-[#362911]");

    // 7. ベジェ曲線エディタ & RGB ヒストグラム
    const bezierHtml = renderToStaticMarkup(
      createElement(BezierCurveEditor, {
        curve: { x1: 0.42, y1: 0, x2: 0.58, y2: 1 },
        onChange: () => {},
      }),
    );
    expect(bezierHtml).not.toContain('fill="#636977"');
    expect(bezierHtml).not.toContain("text-[#63a8eb]");
    expect(bezierHtml).not.toContain("text-[#e0a84f]");
    expect(bezierHtml).toContain("text-[var(--bezier-p1-fg)]");
    expect(bezierHtml).toContain("text-[var(--bezier-p2-fg)]");

    const histHtml = renderToStaticMarkup(createElement(RgbHistogram, { histogram: null }));
    expect(histHtml).not.toContain("text-[#4eb873]");
    expect(histHtml).toContain("text-[var(--axis-y-fg)]");
  });

  it("全ワークスペース横断の青い主要実行ボタンに直書き暗文字（#111318 / #0d0f14）が残っていない", () => {
    const filesToCheck = [
      "src/features/photo/PhotoViewport.tsx",
      "src/features/photo/PhotoOptionBar.tsx",
      "src/features/photo/CanvasSizeModal.tsx",
      "src/features/photo/MagicWandRefinePanel.tsx",
      "src/features/photo/SnsBatchExportModal.tsx",
      "src/features/inspector/PhotoInspector.tsx",
      "src/features/inspector/RgbHistogram.tsx",
      "src/features/topbar/ExportModal.tsx",
      "src/features/topbar/VideoMultiAspectSection.tsx",
      "src/features/topbar/ProjectSettingsModal.tsx",
      "src/features/topbar/RenderQueuePanel.tsx",
      "src/features/timeline/KaraokeSubtitlePanel.tsx",
      "src/features/timeline/SubtitleInspectorTab.tsx",
      "src/features/audio/FairlightRackPanel.tsx",
      "src/features/audio/FairlightMixerConsole.tsx",
      "src/features/audio/LoudnessMasteringPanel.tsx",
      "src/features/audio/AudioSpectrumPhasePanel.tsx",
    ];
    for (const relPath of filesToCheck) {
      const content = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(
        findHardcodedDarkTextOnAccent(content),
        `${relPath} still has hardcoded dark text on --accent-focus`,
      ).toEqual([]);
    }
  });
});
