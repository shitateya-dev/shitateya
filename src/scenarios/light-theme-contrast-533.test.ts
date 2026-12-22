import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import type { StudioStateController } from "../app/useStudioState";
import {
  recoveryStoreActions,
  resetRecoveryStore,
  runWithUnsavedGuard,
} from "../features/recovery/recoveryStore";
import { StudioOverlays } from "../features/recovery/StudioOverlays";
import { StoryboardWorkspace } from "../features/storyboard/StoryboardWorkspace";
import { storyboardActions } from "../features/storyboard/storyboardStore";
import { CompoundSequenceBar } from "../features/timeline/CompoundSequenceBar";
import {
  getCompoundSequenceState,
  resetCompoundSequenceState,
} from "../features/timeline/compoundSequenceStore";
import { MultiTrackTimeline } from "../features/timeline/MultiTrackTimeline";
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
  const body = match[1];
  const vars: Record<string, string> = {};
  for (const line of body.split("\n")) {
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

function compositeOver(fg: RgbaColor, bg: RgbaColor, overrideAlpha?: number): RgbaColor {
  const alpha = overrideAlpha ?? fg.a;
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
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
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
      version: "0.0.24",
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
    isDirty: true,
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
    selectedTrackId: firstVideoTrack?.id ?? null,
    selectedClipId: firstClip?.id ?? null,
    selectClip: noop,
    clearClipSelection: noop,
    selectedSubtitleCueId: null,
    setSelectedSubtitleCueId: noop,
    mediaAssets: project.mediaPool,
    setWorkspace: noop,
    newProject: asyncNoop,
    openProjectFromDialog: asyncNoop,
    openProjectFromPath: asyncNoop,
    saveProject: async () => true,
    saveProjectAs: async () => true,
    refreshSync: asyncNoop,
    addPhotoLayerFromDialog: asyncNoop,
    addTextLayer: asyncNoop,
    addShapeLayer: asyncNoop,
    toggleLayerVisibility: asyncNoop,
    toggleLayerLock: asyncNoop,
    setLayerOpacity: asyncNoop,
    setLayerBlendMode: asyncNoop,
    setLayerTransform: asyncNoop,
    setLayerColor: asyncNoop,
    setLayerMask: asyncNoop,
    setLayerTextStyle: asyncNoop,
    setLayerShapeStyle: asyncNoop,
    reorderLayer: asyncNoop,
    duplicateLayer: asyncNoop,
    deleteLayer: asyncNoop,
    applySmartFilter: asyncNoop,
    addMediaAssetsViaDialog: asyncNoop,
    addMediaAssetsFromFiles: asyncNoop,
    addMediaAssetToTimeline: asyncNoop,
    addTimelineTrack: asyncNoop,
    toggleTrackLock: asyncNoop,
    toggleTrackMute: asyncNoop,
    setTrackSolo: asyncNoop,
    renameTrack: asyncNoop,
    deleteTrack: asyncNoop,
    setClipTransform: asyncNoop,
    setClipAdjustment: asyncNoop,
    setClipTiming: asyncNoop,
    splitClipAtPlayhead: asyncNoop,
    deleteClip: asyncNoop,
    duplicateClip: asyncNoop,
    setClipTransition: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    updateClipKeyframe: asyncNoop,
    deleteClipKeyframe: asyncNoop,
    addSubtitleCue: asyncNoop,
    updateSubtitleCue: asyncNoop,
    deleteSubtitleCue: asyncNoop,
    setSubtitleStyle: asyncNoop,
    syncStoryboardToTimeline: async () => null,
    setClipChromaKey: asyncNoop,
    setClipLut: asyncNoop,
    setClipColorMatch: asyncNoop,
    setClipAudioEq: asyncNoop,
    setClipAudioEffects: asyncNoop,
    exportImage: asyncNoop,
    exportVideo: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
  } as unknown as StudioStateController;
}

describe("Issue #533: 明るい画面表示（Light テーマ）のタイムライン・絵コンテ・確認ダイアログ・完了通知のコントラストと視認性", () => {
  afterEach(() => {
    resetRecoveryStore();
    storyboardActions.resetAllForTests();
    resetCompoundSequenceState();
  });

  it("シナリオ 1: Light / Dark 両テーマの CSS トークンが対象全領域で WCAG AA（通常文字 4.5:1 以上）を満たす", () => {
    const themeCss = readFileSync(resolve(process.cwd(), "src/styles/theme.css"), "utf8");
    const darkVars = parseCssBlockVars(themeCss, /:root\s*\{([\s\S]*?)\n\}/);
    const lightOverrides = parseCssBlockVars(themeCss, /\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
    const lightVars = { ...darkVars, ...lightOverrides };

    const lightSurface = parseColor(lightVars["--bg-surface"]);
    const lightPanel = parseColor(lightVars["--bg-panel"]);
    const lightSubbar = parseColor(lightVars["--bg-subbar"]);
    const lightTextPrimary = parseColor(lightVars["--text-primary"]);

    // 1. 絵コンテ（未使用・承認保護・採用済み・承認採用中・版数バッジ）で使うステータス・アクセント系トークン
    const statusOkLight = parseColor(lightVars["--status-ok"]);
    const statusWarnLight = parseColor(lightVars["--status-warn"]);
    const statusDangerLight = parseColor(lightVars["--status-danger"]);
    const accentFocusLight = parseColor(lightVars["--accent-focus"]);

    expect(contrastRatio(statusOkLight, lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(statusOkLight, compositeOver(statusOkLight, lightPanel, 0.2)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(statusWarnLight, lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(statusWarnLight, compositeOver(statusWarnLight, lightPanel, 0.2)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(statusDangerLight, lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(statusDangerLight, compositeOver(statusDangerLight, lightPanel, 0.2)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(accentFocusLight, compositeOver(accentFocusLight, lightPanel, 0.12)),
    ).toBeGreaterThanOrEqual(4.5);

    // 2. シーケンス／複合クリップバーの背景・比率バッジ・ボタン・無効化ボタン
    expect(contrastRatio(lightTextPrimary, lightSubbar)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        parseColor(lightVars["--select-fg-disabled"]),
        parseColor(lightVars["--select-bg-disabled"]),
      ),
    ).toBeGreaterThanOrEqual(4.5);

    for (const tone of ["cyan", "blue", "purple", "emerald", "amber"] as const) {
      const fg = parseColor(lightVars[`--tone-${tone}-fg`]);
      const bg = compositeOver(parseColor(lightVars[`--tone-${tone}-bg`]), lightSurface);
      const bgStrong = compositeOver(
        parseColor(lightVars[`--tone-${tone}-bg-strong`]),
        lightSubbar,
      );
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(fg, bgStrong)).toBeGreaterThanOrEqual(4.5);
    }

    // 3. タイムライン上の映像・写真・字幕・音声・複合クリップの文字（濃い帯色に対し明色文字）
    const clipFgLight = parseColor(lightVars["--track-clip-fg"]);
    for (const trackToken of [
      "--track-video-bg",
      "--track-photo-bg",
      "--track-subtitle-bg",
      "--track-bgm-bg",
      "--track-ambient-bg",
      "--track-sfx-bg",
      "--track-compound-bg",
    ] as const) {
      expect(contrastRatio(clipFgLight, parseColor(lightVars[trackToken]))).toBeGreaterThanOrEqual(
        7.0,
      );
    }

    // 4. 完了通知・警告・エラー・情報トーストおよびドラフト復旧バナー
    for (const toastBgToken of [
      "--toast-success-bg",
      "--toast-warn-bg",
      "--toast-error-bg",
      "--toast-info-bg",
      "--toast-banner-warn-bg",
    ] as const) {
      expect(
        contrastRatio(lightTextPrimary, parseColor(lightVars[toastBgToken])),
      ).toBeGreaterThanOrEqual(7.0);
    }

    // 5. 未保存確認ダイアログの危険操作ボタン（「破棄して続行」）と保存ボタン（「保存して続行」）
    expect(
      contrastRatio(
        parseColor(lightVars["--btn-danger-fg"]),
        parseColor(lightVars["--btn-danger-bg"]),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(
        parseColor(lightVars["--btn-danger-fg"]),
        parseColor(lightVars["--btn-danger-bg-hover"]),
      ),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(parseColor(lightVars["--accent-on-solid"]), accentFocusLight),
    ).toBeGreaterThanOrEqual(4.5);

    // 6. Dark テーマの既存コントラストも損なわれていないこと
    const darkTextPrimary = parseColor(darkVars["--text-primary"]);
    const darkSubbar = parseColor(darkVars["--bg-subbar"]);
    expect(contrastRatio(darkTextPrimary, darkSubbar)).toBeGreaterThanOrEqual(7.0);
    expect(
      contrastRatio(darkTextPrimary, parseColor(darkVars["--toast-success-bg"])),
    ).toBeGreaterThanOrEqual(7.0);
    expect(
      contrastRatio(
        parseColor(darkVars["--btn-danger-fg"]),
        compositeOver(parseColor(darkVars["--btn-danger-bg"]), parseColor(darkVars["--bg-panel"])),
      ),
    ).toBeGreaterThanOrEqual(7.0);
    expect(
      contrastRatio(
        parseColor(darkVars["--accent-on-solid"]),
        parseColor(darkVars["--accent-focus"]),
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("シナリオ 2: タイムライン（複合クリップバー・V1クリップ・直接変形ボタン）・完了通知・未保存確認ダイアログ・絵コンテが直書きダーク色を排しテーマトークンで描画される", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "LightThemeCheck",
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

    // 1. 複合クリップバー（通常状態・プリセット展開・ネストボタン・16:9 バッジ）
    const barHtml = renderToStaticMarkup(
      createElement(CompoundSequenceBar, {
        state: getCompoundSequenceState(),
        initialPresetMenuOpen: true,
      }),
    );
    expect(barHtml).toContain("bg-[var(--bg-subbar)]");
    expect(barHtml).toContain("text-[var(--tone-blue-fg)]");
    expect(barHtml).toContain("text-[var(--tone-purple-fg)]");
    expect(barHtml).toContain("text-[var(--select-fg-disabled)]");
    expect(barHtml).toContain("複合クリップ化（ネスト）");
    expect(barHtml).not.toContain("bg-[#191b1f]");
    expect(barHtml).not.toContain("text-[#93c5fd]");
    expect(barHtml).not.toContain("text-[#e9d5ff]");

    // 2. マルチトラックタイムライン上の映像クリップ（V1）が暗帯上の明色文字トークンを使う
    const timelineHtml = renderToStaticMarkup(createElement(MultiTrackTimeline, { studio }));
    expect(timelineHtml).toContain("op_bg.mp4");
    expect(timelineHtml).toContain("text-[var(--track-clip-fg)]");

    // 3. プログラムモニター上部の「画面上で直接変形」ボタンがテーマ対応トークンを使う
    const monitorHtml = renderToStaticMarkup(createElement(ProgramMonitor, { studio }));
    const directTransformBtnMatch = monitorHtml.match(
      /<button[^>]*data-testid="monitor-direct-transform-toggle"[^>]*>/,
    );
    expect(directTransformBtnMatch).not.toBeNull();
    expect(directTransformBtnMatch?.[0]).toContain("text-[var(--tone-cyan-fg)]");
    expect(directTransformBtnMatch?.[0]).not.toContain("text-[#7dd3fc]");
    expect(monitorHtml).toContain("画面上で直接変形");
    expect(monitorHtml).not.toContain("text-cyan-100");

    // 4. 完了通知トースト（「本編タイムラインへ反映しました」）と未保存変更確認ダイアログ（「破棄して続行」）
    recoveryStoreActions.pushToast({
      severity: "success",
      title: "本編タイムラインへ反映しました",
      message: "絵コンテ 3 カットを本編タイムラインへ反映しました。",
      autoDismissMs: null,
    });
    const guardState = runWithUnsavedGuard({
      isDirty: true,
      kind: "open_project",
      projectName: project.name,
      onSave: async () => {},
      onProceed: async () => {},
    });
    expect(guardState).toBe("guarded");
    const overlaysHtml = renderToStaticMarkup(createElement(StudioOverlays, { studio }));
    expect(overlaysHtml).toContain("本編タイムラインへ反映しました");
    expect(overlaysHtml).toContain("bg-[var(--toast-success-bg)]");
    expect(overlaysHtml).not.toContain("bg-[#17261f]");
    expect(overlaysHtml).toContain("破棄して続行");
    expect(overlaysHtml).toContain("text-[var(--btn-danger-fg)]");
    expect(overlaysHtml).toContain("bg-[var(--btn-danger-bg)]");
    expect(overlaysHtml).not.toContain("text-[#fecaca]");
    expect(overlaysHtml).toContain("text-[var(--accent-on-solid)]");
    recoveryStoreActions.cancelUnsavedGuard();

    // 5. 絵コンテ（「脚本・改訂連動」の未使用・承認保護と、「版比較・修正指示」の採用済み・承認採用中）
    storyboardActions.setActiveProject(project.id);
    storyboardActions.importScriptFromText(
      "○ 喫茶店・夕方\nアオイ「新しいコーヒー豆を試してみよう」\n（カウンター越しに笑顔を見せる）",
      { title: "確認脚本", replaceExisting: true },
    );
    const scriptViewHtml = renderToStaticMarkup(
      createElement(StoryboardWorkspace, {
        projectId: project.id,
        initialViewMode: "script",
        mediaPool: [],
        mediaThumbUrls: new Map(),
        onSyncToTimeline: async () => null,
      }),
    );
    expect(scriptViewHtml).toContain("未使用");
    expect(scriptViewHtml).toContain("text-[var(--status-warn)]");

    const reviewViewHtml = renderToStaticMarkup(
      createElement(StoryboardWorkspace, {
        projectId: project.id,
        initialViewMode: "review",
        mediaPool: [],
        mediaThumbUrls: new Map(),
        onSyncToTimeline: async () => null,
      }),
    );
    expect(reviewViewHtml).toContain("text-[var(--status-ok)]");
    expect(reviewViewHtml).toContain("cut-card-version-");
  });
});
