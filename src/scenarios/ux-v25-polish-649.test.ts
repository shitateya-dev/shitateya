import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { WindowControlButtons } from "../app/WindowChrome";
import { AudioAutomationEnvelopePanel } from "../features/audio/AudioAutomationEnvelopePanel";
import { createEmptyBibleVersionDocument } from "../features/bible/bibleVersionEngine";
import { bibleVersionActions } from "../features/bible/bibleVersionStore";
import { StoryTimelinePanel } from "../features/bible/StoryTimelinePanel";
import {
  CASTING_EXCLUDED_BADGE_CLASS,
  CASTING_SCOPE_META,
  CASTING_UNSET_BADGE_CLASS,
  createEmptyShotCastingDocument,
} from "../features/bible/shotCastingEngine";
import { shotCastingActions } from "../features/bible/shotCastingStore";
import { applyFlashbackStoryTimelineDemo } from "../features/bible/storyTimelinePresets";
import { storyTimelineActions } from "../features/bible/storyTimelineStore";
import { WorldBibleWorkspace } from "../features/bible/WorldBibleWorkspace";
import {
  isEntryVisibleInContext,
  WORLD_BIBLE_KIND_META,
  type WorldBibleContext,
} from "../features/bible/worldBibleEngine";
import { getWorldBibleState, worldBibleActions } from "../features/bible/worldBibleStore";
import { worldGraphMapActions } from "../features/bible/worldGraphMapStore";
import { InspectorSlider } from "../features/inspector/InspectorSlider";
import { GroundReflectionPanel } from "../features/photo/GroundReflectionPanel";
import { applyGroundReflectionPreset } from "../features/photo/groundReflectionEngine";
import { LayerStylesPanel } from "../features/photo/LayerStylesPanel";
import { LensPerspectivePanel } from "../features/photo/LensPerspectivePanel";
import { LiquifyPanel } from "../features/photo/LiquifyPanel";
import { createDefaultLayerStyleConfig } from "../features/photo/layerStylesEngine";
import { createDefaultLensPerspectiveConfig } from "../features/photo/lensPerspectiveEngine";
import { createDefaultLiquifyConfig } from "../features/photo/liquifyWarpEngine";
import { PerspectiveWarpPanel } from "../features/photo/PerspectiveWarpPanel";
import { PhotoDetailDehazePanel } from "../features/photo/PhotoDetailDehazePanel";
import {
  applyPerspectiveWarpPreset,
  createDefaultPerspectiveWarpConfig,
} from "../features/photo/perspectiveWarpEngine";
import { createPhotoDetailSpecFromPreset } from "../features/photo/photoDetailDehazeEngine";
import { AudioMixerPanel } from "../features/timeline/AudioMixerPanel";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
import { resetAudioMixerState, toggleMixerMasterMute } from "../features/timeline/playbackEngine";
import { proEditsStoreActions, resetProEditsState } from "../features/timeline/proEditsStore";
import { timelineEditingStoreActions } from "../features/timeline/timelineEditingMath";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

const TARGET_TS_FILES = [
  "src/features/bible/WorldBibleWorkspace.tsx",
  "src/features/bible/worldBibleEngine.ts",
  "src/features/bible/shotCastingEngine.ts",
  "src/features/bible/StoryTimelinePanel.tsx",
  "src/features/inspector/InspectorSlider.tsx",
  "src/app/WindowChrome.tsx",
  "src/features/timeline/AudioMixerPanel.tsx",
  "src/features/timeline/MultiTrackTimeline.tsx",
  "src/features/audio/AudioAutomationEnvelopePanel.tsx",
  "src/features/photo/PerspectiveWarpPanel.tsx",
  "src/features/photo/GroundReflectionPanel.tsx",
  "src/features/photo/LensPerspectivePanel.tsx",
  "src/features/photo/LayerStylesPanel.tsx",
  "src/features/photo/LiquifyPanel.tsx",
  "src/features/photo/PhotoDetailDehazePanel.tsx",
] as const;

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseCssVars(css: string, blockRegex: RegExp): Record<string, string> {
  const match = css.match(blockRegex);
  if (!match) throw new Error(`CSS block not found: ${blockRegex}`);
  const vars: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const m = line.match(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/i);
    if (m) vars[m[1]] = m[2].trim();
  }
  return vars;
}

function parseColor(raw: string): Rgba {
  const s = raw.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 6) {
      return {
        r: Number.parseInt(hex.slice(0, 2), 16),
        g: Number.parseInt(hex.slice(2, 4), 16),
        b: Number.parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
  }
  const rgba = s.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i,
  );
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  throw new Error(`Unsupported color: ${raw}`);
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a;
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function relativeLuminance(c: Rgba): number {
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(c.r) + 0.7152 * toLinear(c.g) + 0.0722 * toLinear(c.b);
}

function contrastRatio(fg: Rgba, bg: Rgba): number {
  const l1 = relativeLuminance(fg.a < 1 ? composite(fg, bg) : fg);
  const l2 = relativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function resolveVarToken(className: string, prefix: "bg" | "text", vars: Record<string, string>) {
  const m = className.match(new RegExp(`${prefix}-\\[var\\((--[a-z0-9-]+)\\)\\]`));
  if (!m) throw new Error(`Missing ${prefix}-[var(--...)] in: ${className}`);
  const val = vars[m[1]];
  if (!val) throw new Error(`Unknown CSS var ${m[1]}`);
  return { token: m[1], color: parseColor(val) };
}

function readRel(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeClip(overrides: Partial<TimelineClipDto_Serialize> = {}): TimelineClipDto_Serialize {
  return {
    id: "clip-1",
    name: "クリップ1",
    sourcePath: "/tmp/clip.mp4",
    assetId: "asset-1",
    startMs: 0,
    durationMs: 5000,
    sourceOffsetMs: 0,
    speed: 1,
    volumeDb: 0,
    audioGainDb: 0,
    muted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    opacity: 1,
    effects: [],
    keyframes: [],
    transform: { scale: 1, x: 0, y: 0, rotationDeg: 0, crop: null },
    adjustment: null,
    transitionIn: null,
    transitionOut: null,
    ...overrides,
  } as unknown as TimelineClipDto_Serialize;
}

function makeTestTrack(
  overrides: Partial<TimelineTrackDto_Serialize> = {},
): TimelineTrackDto_Serialize {
  return {
    id: "a_bgm",
    kind: "audio_bgm",
    name: "A1 BGM",
    height: 44,
    muted: false,
    solo: false,
    locked: false,
    visible: true,
    volumeDb: 0,
    pan: 0,
    duckingEnabled: false,
    duckingAmountDb: -12,
    duckingAttackMs: 120,
    duckingReleaseMs: 320,
    clips: [],
    subtitleCues: [],
    ...overrides,
  } as unknown as TimelineTrackDto_Serialize;
}

function makeTimeline(
  tracks: TimelineTrackDto_Serialize[],
  overrides: Partial<TimelineSnapshotDto_Serialize> = {},
): TimelineSnapshotDto_Serialize {
  return {
    durationMs: 12000,
    totalDurationMs: 12000,
    width: 1920,
    height: 1080,
    fps: 30,
    fpsNum: 30,
    fpsDen: 1,
    dropFrame: false,
    activeMixPreset: "full_mix",
    tracks,
    adjustmentLayers: [],
    duckingRules: [],
    markers: [],
    beatConfig: { enabled: false, bpm: 120, offsetMs: 0, snapEnabled: false },
    ...overrides,
  } as unknown as TimelineSnapshotDto_Serialize;
}

function makeMockStudio(
  timeline: TimelineSnapshotDto_Serialize,
  overrides: Partial<StudioStateController> = {},
): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const project = {
    id: "proj-v25",
    name: "テスト案件",
    revision: 1,
    filePath: null,
    mediaPool: [],
    photoCanvas: { width: 1920, height: 1080, layers: [] },
  } as unknown as ProjectSnapshotDto_Serialize;
  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.31",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project,
    timeline,
    workspace: "timeline",
    density: "desktop",
    viewportWidth: 1366,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: null,
    syncStatus: {
      mcpReady: false,
      cliReady: false,
      liveSyncEnabled: false,
      connectedProjectId: null,
      lastRevision: 1,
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
    playheadMs: 1200,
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
  } as unknown as StudioStateController;
}

const TEST_CONTEXT: WorldBibleContext = {
  projectId: "proj-v25",
  projectTitle: "テスト作品",
  seriesId: null,
  seriesTitle: null,
};

describe("Issue #649: 設定集・音声調整・タイムライン・写真補正・窓操作の視認性と無効状態の明確化", () => {
  afterEach(() => {
    timelineEditingStoreActions.resetTimelineEditingSession();
    resetAudioMixerState();
    resetProEditsState();
    storyTimelineActions.resetAllForTests();
    worldGraphMapActions.resetAllForTests();
    bibleVersionActions.resetAllForTests();
    shotCastingActions.resetAllForTests();
    worldBibleActions.resetAllForTests();
  });

  it("最小文字サイズ: DB_SCALE_TICKS（AudioMixerPanel の aria-hidden VU 目盛り）以外に 10px 未満 UI 文字が残っていないこと", () => {
    const violations: string[] = [];
    for (const rel of TARGET_TS_FILES) {
      const lines = readRel(rel).split("\n");
      lines.forEach((line, idx) => {
        if (!/text-\[(?:[0-9](?:\.[0-9]+)?px)\]/.test(line)) return;
        const context = lines.slice(Math.max(0, idx - 3), idx + 5).join("\n");
        const isSoleException =
          rel === "src/features/timeline/AudioMixerPanel.tsx" &&
          line.includes("text-[7px]") &&
          context.includes('aria-hidden="true"') &&
          context.includes("DB_SCALE_TICKS");
        if (!isSoleException) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it("無効減衰・低コントラスト強調・固定暗背景・危険文字色の残存が 0 件であること（複数行 className も走査）", () => {
    const violations: string[] = [];
    const jsxClassRe = /className=(?:"([^"]*)"|\{`([^`]*)`\})/gs;
    const singleLineRules: Array<[string, RegExp]> = [
      ["disabled:opacity-<100", /disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/],
      ["bg-[var(--accent-focus)]/20", /bg-\[var\(--accent-focus\)\]\/20/],
      ["text-[var(--status-danger)]", /text-\[var\(--status-danger\)\]/],
      ["rgba(217,164,65,...)", /rgba\(217,\s*164,\s*65/],
    ];

    for (const rel of TARGET_TS_FILES) {
      const src = readRel(rel);
      const lines = src.split("\n");
      lines.forEach((line, idx) => {
        for (const [name, rx] of singleLineRules) {
          if (name === "rgba(217,164,65,...)" && rel.endsWith("MultiTrackTimeline.tsx")) {
            if (line.includes('fill="rgba(217, 164, 65')) continue;
          }
          if (rx.test(line)) {
            violations.push(`[${name}] ${rel}:${idx + 1}: ${line.trim()}`);
          }
        }
      });

      // Multiline className block pair checks (catches split templates across lines)
      if (rel.endsWith(".tsx")) {
        for (const m of src.matchAll(jsxClassRe)) {
          const cls = m[1] ?? m[2] ?? "";
          const lineNo = src.slice(0, m.index ?? 0).split("\n").length;
          if (
            cls.includes("bg-[var(--accent-tint)]") &&
            cls.includes("text-[var(--accent-focus)]")
          ) {
            violations.push(`[accent-tint+accent-focus] ${rel}:${lineNo}`);
          }
          if (
            (cls.includes("bg-[var(--status-danger)]") ||
              cls.includes("bg-[var(--accent-focus)]")) &&
            cls.includes("text-white")
          ) {
            violations.push(`[solid-danger-or-accent+text-white] ${rel}:${lineNo}`);
          }
          if (cls.includes("bg-[var(--status-warn)]") && cls.includes("text-[#141518]")) {
            violations.push(`[status-warn+hex-dark-text] ${rel}:${lineNo}`);
          }
        }
      }
    }

    // Fixed dark hex panel backgrounds removed from AudioMixerPanel, LensPerspectivePanel, LiquifyPanel
    for (const rel of [
      "src/features/timeline/AudioMixerPanel.tsx",
      "src/features/photo/LensPerspectivePanel.tsx",
      "src/features/photo/LiquifyPanel.tsx",
    ]) {
      const src = readRel(rel);
      expect(src).not.toMatch(/bg-\[#(?:101216|141517|181a1e|202329|d9a441)\]/);
      const bad141518 = src
        .split("\n")
        .filter((l) => l.includes("bg-[#141518]") && !l.includes("h-[1px] w-3 bg-[#141518]"));
      expect(bad141518).toEqual([]);
    }

    // Parent opacity-* dimming wrappers removed at all 5 verified sites
    expect(readRel("src/features/inspector/InspectorSlider.tsx")).not.toContain(
      'disabled ? "opacity-50"',
    );
    expect(readRel("src/features/photo/LayerStylesPanel.tsx")).not.toContain(
      'config.enabled ? "" : "opacity-60"',
    );
    expect(readRel("src/features/photo/LiquifyPanel.tsx")).not.toContain(
      "cursor-not-allowed opacity-50",
    );
    expect(readRel("src/features/timeline/AudioMixerPanel.tsx")).not.toContain(
      'excludedByPreset ? "opacity-55"',
    );
    expect(readRel("src/features/timeline/MultiTrackTimeline.tsx")).not.toContain(
      'excludedByPreset || !track.visible ? "opacity-55"',
    );

    expect(violations).toEqual([]);
  });

  it("複数行テンプレートを含む全 JSX className ブロックで disabled:border-* / solid ボタンに通常時 border が予約されていること", () => {
    const violations: string[] = [];
    const jsxClassRe = /className=(?:"([^"]*)"|\{`([^`]*)`\})/gs;

    for (const rel of TARGET_TS_FILES) {
      if (!rel.endsWith(".tsx")) continue;
      const src = readRel(rel);
      for (const m of src.matchAll(jsxClassRe)) {
        const cls = m[1] ?? m[2] ?? "";
        const tokens = cls.split(/\s+/);
        const hasBaseBorder = tokens.some(
          (t) => t === "border" || /^border-\[[0-9.]+px\]$/.test(t) || /^border-[0248]$/.test(t),
        );
        const lineNo = src.slice(0, m.index ?? 0).split("\n").length;

        if (cls.includes("disabled:border-") && !hasBaseBorder) {
          violations.push(`[disabled-no-border] ${rel}:${lineNo}: ${cls.trim().slice(0, 120)}`);
        }
        const isSolidButton =
          /(?:^|\s)bg-\[var\(--(?:accent-focus|status-danger|status-warn|status-ok)\)\]/.test(
            cls,
          ) &&
          /(?:^|\s)(?:px-|py-|h-\[)/.test(cls) &&
          !/(?:^|\s)h-\[(?:1|2)px\]/.test(cls) &&
          !/(?:^|\s)w-\[1px\]/.test(cls) &&
          !cls.includes("[clip-path:");
        if (isSolidButton && !hasBaseBorder) {
          violations.push(`[solid-btn-no-border] ${rel}:${lineNo}: ${cls.trim().slice(0, 120)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("WCAG AA コントラスト比: 全設定集種別・範囲バッジとテーマ意味トークンが Dark / Light 双方で 4.5:1 以上であること", () => {
    const css = readRel("src/styles/theme.css");
    const darkVars = parseCssVars(css, /:root\s*\{([\s\S]*?)\}/);
    const lightVars = parseCssVars(css, /\[data-theme="light"\]\s*\{([\s\S]*?)\}/);

    for (const [themeName, vars] of [
      ["dark", darkVars],
      ["light", lightVars],
    ] as const) {
      const panelBg = parseColor(vars["--bg-panel"]);
      const surfaceBg = parseColor(vars["--bg-surface"]);

      const badgeClasses = [
        ...Object.values(WORLD_BIBLE_KIND_META).map((m) => `kind:${m.kind}|${m.badgeClass}`),
        ...Object.values(CASTING_SCOPE_META).map((m) => `scope:${m.level}|${m.badgeClass}`),
        `casting:excluded|${CASTING_EXCLUDED_BADGE_CLASS}`,
        `casting:unset|${CASTING_UNSET_BADGE_CLASS}`,
      ];

      for (const entry of badgeClasses) {
        const [label, cls] = entry.split("|");
        const bgTok = resolveVarToken(cls, "bg", vars);
        const fgTok = resolveVarToken(cls, "text", vars);
        for (const [hostName, hostBg] of [
          ["panel", panelBg],
          ["surface", surfaceBg],
        ] as const) {
          const effBg = composite(bgTok.color, hostBg);
          const ratio = contrastRatio(fgTok.color, effBg);
          expect(
            ratio,
            `${themeName} ${label} on ${hostName} (${fgTok.token} on ${bgTok.token})`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }

      expect(
        contrastRatio(
          parseColor(vars["--status-danger-on-solid"]),
          parseColor(vars["--status-danger"]),
        ),
        `${themeName} status-danger-on-solid`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          parseColor(vars["--status-warn-on-solid"]),
          parseColor(vars["--status-warn"]),
        ),
        `${themeName} status-warn-on-solid`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(parseColor(vars["--status-ok-on-solid"]), parseColor(vars["--status-ok"])),
        `${themeName} status-ok-on-solid`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          parseColor(vars["--tone-blue-fg"]),
          composite(parseColor(vars["--accent-tint"]), surfaceBg),
        ),
        `${themeName} tone-blue-fg on accent-tint`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          parseColor(vars["--tone-blue-fg"]),
          composite(parseColor(vars["--tone-blue-bg"]), surfaceBg),
        ),
        `${themeName} tone-blue-fg on tone-blue-bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          parseColor(vars["--tone-amber-fg"]),
          composite(parseColor(vars["--tone-amber-bg"]), panelBg),
        ),
        `${themeName} tone-amber-fg on tone-amber-bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          parseColor(vars["--btn-danger-fg"]),
          composite(parseColor(vars["--btn-danger-bg"]), panelBg),
        ),
        `${themeName} btn-danger-fg on btn-danger-bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(parseColor(vars["--canvas-hud-fg"]), parseColor(vars["--meter-well-bg"])),
        `${themeName} canvas-hud-fg on meter-well-bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(parseColor(vars["--canvas-hud-muted"]), parseColor(vars["--meter-well-bg"])),
        `${themeName} canvas-hud-muted on meter-well-bg`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(
          parseColor(vars["--select-fg-disabled"]),
          parseColor(vars["--select-bg-disabled"]),
        ),
        `${themeName} select-fg-disabled on select-bg-disabled`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    for (const meta of Object.values(WORLD_BIBLE_KIND_META)) {
      expect(meta.badgeClass).not.toMatch(
        /\b(?:sky|teal|blue|fuchsia|amber|violet|emerald|cyan|rose|indigo)-500/,
      );
    }
    for (const meta of Object.values(CASTING_SCOPE_META)) {
      expect(meta.badgeClass).not.toMatch(/\b(?:sky|emerald|cyan|violet|amber|rose)-500/);
    }
  });

  it("条件付き renderToStaticMarkup: 全対象コンポーネントが無効・警告・ミュート・DUCK・プリセット除外・バイパス・J/L カット状態で正しく描画されること", () => {
    // 1. WorldBibleWorkspace (seeded with events/entries + missing sample badge)
    applyFlashbackStoryTimelineDemo(TEST_CONTEXT);
    const missingEntry = worldBibleActions.addEntry({
      kind: "product",
      title: "欠損テスト商品",
      summary: "見本未検出バッジの表示確認用。",
    });
    worldBibleActions.linkSample(missingEntry.entryId, {
      asset: {
        id: "missing-asset-99",
        title: "欠損見本画像",
        name: "missing.png",
        kind: "image",
        fileName: "missing.png",
        relativePath: "missing.png",
        path: "/tmp/missing.png",
        tags: [],
        durationMs: null,
        width: 100,
        height: 100,
        sampleRate: null,
        channels: null,
      } as unknown as Parameters<typeof worldBibleActions.linkSample>[1]["asset"],
      roleLabel: "欠損見本",
      note: "テスト",
    });
    const bibleHtml = renderToStaticMarkup(
      createElement(WorldBibleWorkspace, {
        context: TEST_CONTEXT,
        initialTab: "articles",
        timeline: makeTimeline([]),
      }),
    );
    expect(bibleHtml).toContain("world-bible-undo-btn");
    expect(bibleHtml).toContain("world-bible-tab-timeline");
    expect(bibleHtml).toContain("disabled:border-[var(--select-border-disabled)]");
    expect(bibleHtml).not.toContain("disabled:opacity-35");
    expect(bibleHtml).not.toContain("text-[9px]");

    // 2. StoryTimelinePanel (populated state)
    const visibleEntries = getWorldBibleState().entries.filter((e) =>
      isEntryVisibleInContext(e, TEST_CONTEXT),
    );
    const storyHtml = renderToStaticMarkup(
      createElement(StoryTimelinePanel, {
        context: TEST_CONTEXT,
        visibleEntries,
        castingDocument: createEmptyShotCastingDocument(),
        versionDocument: createEmptyBibleVersionDocument(),
        timeline: makeTimeline([]),
        onJumpToArticle: () => {},
        onJumpToCastingCut: () => {},
        onJumpToVersions: () => {},
      }),
    );
    expect(storyHtml).not.toContain("text-[9.5px]");
    expect(storyHtml).not.toContain("text-[9px]");
    expect(storyHtml).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);

    // 3. InspectorSlider (disabled + isModified: reset button border-transparent must NOT clash)
    const sliderDisabledHtml = renderToStaticMarkup(
      createElement(InspectorSlider, {
        label: "露出",
        value: 1.5,
        min: -3,
        max: 3,
        step: 0.1,
        defaultValue: 0,
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(sliderDisabledHtml).not.toContain("opacity-50");
    expect(sliderDisabledHtml).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(sliderDisabledHtml).toContain("bg-[var(--select-fg-disabled)]");
    const resetBtnMatch = sliderDisabledHtml.match(/<button[^>]*aria-label="露出をリセット"[^>]*>/);
    expect(resetBtnMatch).not.toBeNull();
    expect(resetBtnMatch?.[0]).toContain("border-[var(--select-border-disabled)]");
    expect(resetBtnMatch?.[0]).not.toContain("border-transparent");

    const sliderEnabledHtml = renderToStaticMarkup(
      createElement(InspectorSlider, {
        label: "露出",
        value: 1.5,
        min: -3,
        max: 3,
        step: 0.1,
        defaultValue: 0,
        disabled: false,
        onChange: () => {},
      }),
    );
    expect(sliderEnabledHtml).toContain("bg-[var(--accent-focus)]");

    // 4. WindowControlButtons
    const chromeHtml = renderToStaticMarkup(
      createElement(WindowControlButtons, {
        isMaximized: false,
        onMinimize: () => {},
        onToggleMaximize: () => {},
        onClose: () => {},
      }),
    );
    expect(chromeHtml).toContain(
      "hover:bg-[var(--status-danger)] hover:text-[var(--status-danger-on-solid)]",
    );
    expect(chromeHtml).not.toContain("hover:text-white");

    // 5. AudioMixerPanel (muted + solo + master muted + excludedByPreset + ducked + non-null & null clip)
    toggleMixerMasterMute();
    const bgmClip = makeClip({ id: "bgm-c1", name: "BGMクリップ", startMs: 0, durationMs: 6000 });
    const voClip = makeClip({ id: "vo-c1", name: "声クリップ", startMs: 0, durationMs: 4000 });
    const mixerTimeline = makeTimeline(
      [
        makeTestTrack({
          id: "a_bgm",
          kind: "audio_bgm",
          name: "A1 BGM",
          muted: false,
          clips: [bgmClip],
        }),
        makeTestTrack({
          id: "a_vo",
          kind: "audio_bgm",
          name: "A2 ナレーション",
          muted: false,
          clips: [voClip],
        }),
        makeTestTrack({
          id: "a_sfx",
          kind: "audio_sfx",
          name: "A3 効果音",
          muted: true,
          solo: true,
          clips: [],
        }),
      ],
      {
        activeMixPreset: "full_mix",
        duckingRules: [
          {
            id: "d1",
            enabled: true,
            triggerTrackId: "a_vo",
            targetTrackId: "a_bgm",
            attenuationDb: -12,
            attackMs: 50,
            releaseMs: 100,
          },
        ] as unknown as TimelineSnapshotDto_Serialize["duckingRules"],
      },
    );
    const mixerHtml = renderToStaticMarkup(
      createElement(AudioMixerPanel, {
        studio: makeMockStudio(mixerTimeline, { selectedClipId: "bgm-c1" }),
      }),
    );
    expect(mixerHtml).toContain("bg-[var(--status-danger)] text-[var(--status-danger-on-solid)]");
    expect(mixerHtml).toContain("bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]");
    expect(mixerHtml).toContain("DUCK");
    expect(mixerHtml).toContain("L/R STEREO");
    expect(mixerHtml).toContain("w-[92px]");
    expect(mixerHtml).not.toContain("bg-[#181a1e]");
    expect(mixerHtml).not.toContain("text-[8px]");
    expect(mixerHtml).not.toContain('disabled="" aria-label="選択オーディオクリップのフェードイン');

    // music_only preset excludes SFX strip (opaque disabled) + null audio clip -> IN/OUT disabled
    const mixerEmptyHtml = renderToStaticMarkup(
      createElement(AudioMixerPanel, {
        studio: makeMockStudio(
          makeTimeline(
            [
              makeTestTrack({ id: "a_bgm", kind: "audio_bgm", clips: [] }),
              makeTestTrack({ id: "a_sfx", kind: "audio_sfx", name: "A2 効果音", clips: [] }),
            ],
            { activeMixPreset: "music_only" },
          ),
          { selectedClipId: null },
        ),
      }),
    );
    expect(mixerEmptyHtml).toContain("bg-[var(--select-bg-disabled)]");
    expect(mixerEmptyHtml).toContain("disabled:border-[var(--select-border-disabled)]");

    // 6. MultiTrackTimeline (muted/solo/excludedByPreset/J-L cut bar/delete btn/detect-beats btn)
    const vClip = makeClip({ id: "v-c1", name: "映像クリップ", startMs: 1000, durationMs: 4000 });
    proEditsStoreActions.setAudioSplitEdit({
      clipId: "v-c1",
      audioLeadInMs: 300,
      audioTrailOutMs: 250,
      detached: false,
      detachedStartMs: null,
      detachedDurationMs: null,
      audioGainDb: 0,
      muted: false,
    });
    const mtTimeline = makeTimeline(
      [
        makeTestTrack({ id: "v1", kind: "video", name: "V1 映像", clips: [vClip] }),
        makeTestTrack({
          id: "a_bgm",
          kind: "audio_bgm",
          name: "A1 BGM",
          muted: true,
          solo: true,
          clips: [bgmClip],
        }),
        makeTestTrack({
          id: "a_sfx",
          kind: "audio_sfx",
          name: "A2 効果音",
          visible: false,
          clips: [],
        }),
      ],
      { activeMixPreset: "music_only" },
    );
    const mtHtml = renderToStaticMarkup(
      createElement(MultiTrackTimeline, {
        studio: makeMockStudio(mtTimeline, { selectedTrackId: "v1", selectedClipId: "v-c1" }),
      }),
    );
    expect(mtHtml).toContain("bg-[var(--status-danger)] text-[var(--status-danger-on-solid)]");
    expect(mtHtml).toContain("bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]");
    expect(mtHtml).toContain("bg-[var(--select-bg-disabled)]");
    expect(mtHtml).toContain("J -300ms");
    expect(mtHtml).toContain("L +250ms");
    expect(mtHtml).toContain("detect-beats-btn");
    expect(mtHtml).not.toContain("text-[7px]");

    // 7. AudioAutomationEnvelopePanel (enabled & disabled + pan lane buttons)
    const autoOnHtml = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 10000,
        volumeEnabled: true,
        volumePoints: [
          { id: "p1", timeMs: 0, gainDb: 0 },
          { id: "p2", timeMs: 10000, gainDb: -3 },
        ],
        onVolumeChange: () => {},
        disabled: false,
      }),
    );
    expect(autoOnHtml).toContain("bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]");
    expect(autoOnHtml).not.toContain("text-[9px]");

    const autoDisabledHtml = renderToStaticMarkup(
      createElement(AudioAutomationEnvelopePanel, {
        durationMs: 10000,
        volumeEnabled: false,
        volumePoints: [],
        onVolumeChange: () => {},
        disabled: true,
      }),
    );
    expect(autoDisabledHtml).not.toContain("disabled:opacity-40");

    // 8. Photo 6 panels (disabled + preset-matched + bypass banners + mutually exclusive borders)
    const pWarpHtml = renderToStaticMarkup(
      createElement(PerspectiveWarpPanel, {
        config: applyPerspectiveWarpPreset(
          "vertical_keystone_fix",
          createDefaultPerspectiveWarpConfig(),
        ),
        editActive: true,
        disabled: true,
        onChange: () => {},
        onToggleEditActive: () => {},
      }),
    );
    expect(pWarpHtml).not.toContain("bg-[var(--accent-focus)]/20");
    expect(pWarpHtml).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(pWarpHtml).toContain("disabled:opacity-100");

    const reflHtml = renderToStaticMarkup(
      createElement(GroundReflectionPanel, {
        config: {
          ...applyGroundReflectionPreset("studio_product"),
          enabled: false,
        },
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(reflHtml).not.toContain("bg-[var(--accent-focus)]/20");
    expect(reflHtml).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(reflHtml).toContain("disabled:opacity-100");

    const lensHtml = renderToStaticMarkup(
      createElement(LensPerspectivePanel, {
        canvasWidth: 1280,
        canvasHeight: 720,
        config: { ...createDefaultLensPerspectiveConfig(), enabled: true },
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(lensHtml).not.toContain("bg-[#141517]");
    expect(lensHtml).not.toMatch(/disabled:opacity-(?:[0-9]|[1-9][0-9])(?![0-9])/);
    expect(lensHtml).toContain("disabled:opacity-100");

    const bypassStyleCfg = createDefaultLayerStyleConfig();
    bypassStyleCfg.enabled = false;
    bypassStyleCfg.dropShadow.enabled = true;
    const stylesHtml = renderToStaticMarkup(
      createElement(LayerStylesPanel, {
        config: bypassStyleCfg,
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(stylesHtml).toContain("layer-styles-bypass-banner");
    expect(stylesHtml).not.toContain("opacity-60");
    expect(stylesHtml).toContain("bg-[var(--select-bg-disabled)]");
    expect(stylesHtml).toContain("disabled:text-[var(--select-fg-disabled)]");

    const liquifyBypassHtml = renderToStaticMarkup(
      createElement(LiquifyPanel, {
        config: { ...createDefaultLiquifyConfig(), enabled: false },
        disabled: true,
        onChange: () => {},
      }),
    );
    expect(liquifyBypassHtml).not.toContain("opacity-50");
    expect(liquifyBypassHtml).not.toContain("bg-[#141517]");
    const padMatch = liquifyBypassHtml.match(/<div[^>]*data-testid="liquify-warp-pad"[^>]*>/);
    if (padMatch) {
      expect(padMatch[0]).toContain("border-[var(--select-border-disabled)]");
      expect(padMatch[0]).not.toContain("border-[var(--border-default)]");
    }

    const dehazeHtml = renderToStaticMarkup(
      createElement(PhotoDetailDehazePanel, {
        spec: createPhotoDetailSpecFromPreset("product_crisp_sharp"),
        disabled: true,
        onUpdateParams: () => {},
        onApplyPreset: () => {},
        onToggleEnabled: () => {},
        onToggleShowBeforeOriginal: () => {},
        onReset: () => {},
      }),
    );
    expect(dehazeHtml).not.toContain("bg-[var(--accent-focus)]/20");
    expect(dehazeHtml).not.toContain("text-[9px]");
    expect(dehazeHtml).toContain("bg-[var(--select-fg-disabled)]");
  });

  it("CI 独立: 一時ディレクトリへ vite build した実 CSS の Tailwind v4 カスケード順と .st-range:disabled を検証する", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "shitateya-ux-v25-css-"));
    try {
      execFileSync(
        process.platform === "win32" ? "pnpm.cmd" : "pnpm",
        ["exec", "vite", "build", "--outDir", tmpDir, "--emptyOutDir"],
        { cwd: ROOT, stdio: "pipe" },
      );
      const assetsDir = path.join(tmpDir, "assets");
      const cssFile = fs.readdirSync(assetsDir).find((f) => f.endsWith(".css"));
      expect(cssFile).toBeTruthy();
      const css = fs.readFileSync(path.join(assetsDir, cssFile as string), "utf8");

      const borderTransparentIdx = css.indexOf(".border-transparent");
      const disabledBorderIdx = css.indexOf(
        ".disabled\\:border-\\[var\\(--select-border-disabled\\)\\]:disabled",
      );
      const accentBgIdx = css.indexOf(".bg-\\[var\\(--accent-focus\\)\\]");
      const disabledBgIdx = css.indexOf(
        ".disabled\\:bg-\\[var\\(--select-bg-disabled\\)\\]:disabled",
      );
      const accentOnSolidIdx = css.indexOf(".text-\\[var\\(--accent-on-solid\\)\\]");
      const disabledTextIdx = css.indexOf(
        ".disabled\\:text-\\[var\\(--select-fg-disabled\\)\\]:disabled",
      );

      expect(borderTransparentIdx).toBeGreaterThan(-1);
      expect(disabledBorderIdx).toBeGreaterThan(borderTransparentIdx);
      expect(accentBgIdx).toBeGreaterThan(-1);
      expect(disabledBgIdx).toBeGreaterThan(accentBgIdx);
      expect(accentOnSolidIdx).toBeGreaterThan(-1);
      expect(disabledTextIdx).toBeGreaterThan(accentOnSolidIdx);

      expect(css).toMatch(/input\[type=["']?range["']?\]\.st-range:disabled/);
      expect(css).toContain("select-border-disabled");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60000);
});
