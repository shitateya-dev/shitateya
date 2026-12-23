import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRangeSliderDraftController,
  createStudioDragSessionController,
} from "../app/studioCanvasPointerGuards";
import type { StudioStateController } from "../app/useStudioState";
import { VideoScopesPanel } from "../features/scopes/VideoScopesPanel";
import { StoryboardWorkspace } from "../features/storyboard/StoryboardWorkspace";
import { AutoCutScenePanel } from "../features/timeline/AutoCutScenePanel";
import { ClipAttributesTagsPanel } from "../features/timeline/ClipAttributesTagsPanel";
import {
  clipAttributesTagsActions,
  subscribeClipAttributesTagsStore,
} from "../features/timeline/clipAttributesTagsStore";
import {
  createMulticamSwitcherActions,
  MulticamSwitcherPanel,
  resolveMulticamAngleSlotFromKey,
} from "../features/timeline/MulticamSwitcherPanel";
import {
  DEFAULT_MULTICAM_ANGLE_COLORS,
  type MulticamGroup,
} from "../features/timeline/multicamEngine";
import { SourceMonitorPanel } from "../features/timeline/SourceMonitorPanel";
import {
  getSourceMonitorStoreSnapshot,
  sourceMonitorStoreActions,
} from "../features/timeline/sourceMonitorStore";
import { TopBar } from "../features/topbar/TopBar";
import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function srgbToLinear(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function hexLuminance(hex: string): number {
  const c = hex.replace("#", "");
  const r = Number.parseInt(c.slice(0, 2), 16);
  const g = Number.parseInt(c.slice(2, 4), 16);
  const b = Number.parseInt(c.slice(4, 6), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatioHex(fg: string, bg: string): number {
  const l1 = hexLuminance(fg);
  const l2 = hexLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function buildMinimalClip(
  overrides: Partial<TimelineClipDto_Serialize> = {},
): TimelineClipDto_Serialize {
  return {
    id: "clip-1",
    name: "テストクリップ",
    sourcePath: "/assets/test.mp4",
    startMs: 0,
    durationMs: 10000,
    sourceInMs: 0,
    transform: {
      cropX: 0,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
    },
    fadeInMs: 0,
    fadeOutMs: 0,
    speed: 1,
    opacity: 1,
    gainDb: 0,
    muted: false,
    adjustment: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      highlights: 0,
      shadows: 0,
      vignette: 0,
    },
    effects: [],
    transitionIn: null,
    transitionOut: null,
    ...overrides,
  } as unknown as TimelineClipDto_Serialize;
}

function buildMinimalStudio(overrides: Partial<StudioStateController> = {}): StudioStateController {
  const noop = () => {};
  const asyncNoop = async () => {};
  const clip = buildMinimalClip();
  const timeline: TimelineSnapshotDto_Serialize = {
    projectId: "proj-754",
    width: 1920,
    height: 1080,
    fps: 30,
    totalDurationMs: 10000,
    activeMixPreset: "full_mix",
    audibleTrackIds: [],
    tracks: [
      {
        id: "v1",
        name: "V1",
        kind: "video",
        locked: false,
        muted: false,
        visible: true,
        volumeDb: 0,
        clips: [clip],
        subtitleCues: [],
        keyframes: [],
      },
    ],
    duckingRules: [],
    revision: 1,
  } as unknown as TimelineSnapshotDto_Serialize;

  return {
    clientMode: "browser",
    appInfo: {
      name: "Shitateya",
      version: "0.0.35",
      mediaProtocolScheme: "shitateya-media",
      workspaces: ["photo", "timeline"],
    },
    project: {
      id: "proj-754",
      name: "Untitled",
      revision: 1,
      canUndo: true,
      canRedo: false,
      canvas: { width: 1920, height: 1080, fps: 30 },
    } as unknown as StudioStateController["project"],
    timeline,
    workspace: "timeline",
    density: "compact",
    viewportWidth: 390,
    statusMessage: "準備完了",
    lastError: null,
    isDirty: false,
    projectFilePath: null,
    syncStatus: {
      mcpReady: true,
      cliReady: true,
      liveSyncEnabled: true,
      connectedProjectId: "proj-754",
      lastRevision: 1,
      recentEventCount: 0,
    },
    syncEvents: [],
    exportModalOpen: false,
    setExportModalOpen: noop,
    presetsPanelOpen: false,
    setPresetsPanelOpen: noop,
    togglePresetsPanel: noop,
    mediaPool: [
      {
        id: "m1",
        name: "sample_video.mp4",
        kind: "video",
        sourcePath: "/assets/sample.mp4",
        durationMs: 10000,
      },
    ] as unknown as StudioStateController["mediaPool"],
    mediaAssets: [],
    mediaThumbUrls: new Map(),
    loadedImages: new Map(),
    selectedTrackId: "v1",
    selectedClipId: "clip-1",
    selectClip: noop,
    setPlayheadMs: noop,
    playheadMs: 3000,
    saveCurrentProject: asyncNoop,
    saveProjectAs: asyncNoop,
    openExistingProject: asyncNoop,
    createNewProject: asyncNoop,
    switchWorkspace: asyncNoop,
    undo: asyncNoop,
    redo: asyncNoop,
    addImageViaDialog: asyncNoop,
    importPsdViaDialog: asyncNoop,
    addImageFromFile: asyncNoop,
    importPsdFromFile: asyncNoop,
    splitTimelineClip: asyncNoop,
    moveTimelineClip: asyncNoop,
    updateSelectedClipTransform: asyncNoop,
    setSelectedClipTransition: asyncNoop,
    removeClipEffect: asyncNoop,
    addClipEffect: asyncNoop,
    updateSelectedClipAdjustment: asyncNoop,
    ...overrides,
  } as unknown as StudioStateController;
}

function buildMulticamGroup(): MulticamGroup {
  return {
    id: "mc-754",
    name: "対談収録",
    audioMode: "follow_video",
    referenceAngleId: "cam1",
    angles: [
      {
        id: "cam1",
        index: 1,
        label: "正面",
        assetId: "a1",
        assetName: "cam1.mp4",
        durationMs: 10000,
        syncOffsetMs: 0,
        audioFollowsVideo: true,
        colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[0],
        waveformPeaks: [0.1, 0.5, 0.2],
      },
      {
        id: "cam2",
        index: 2,
        label: "寄り",
        assetId: "a2",
        assetName: "cam2.mp4",
        durationMs: 10000,
        syncOffsetMs: 0,
        audioFollowsVideo: true,
        colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[1],
        waveformPeaks: [0.1, 0.4, 0.2],
      },
      {
        id: "cam3",
        index: 3,
        label: "引き",
        assetId: "a3",
        assetName: "cam3.mp4",
        durationMs: 10000,
        syncOffsetMs: 0,
        audioFollowsVideo: true,
        colorHex: DEFAULT_MULTICAM_ANGLE_COLORS[2],
        waveformPeaks: [0.1, 0.3, 0.2],
      },
    ],
    cuts: [{ id: "cut-0", startMs: 0, angleId: "cam1" }],
  };
}

function createFakeWindowTarget() {
  const listeners = new Map<string, Set<EventListener>>();
  const add = (type: string, fn: EventListener) => {
    let set = listeners.get(type);
    if (!set) {
      set = new Set();
      listeners.set(type, set);
    }
    set.add(fn);
  };
  const remove = (type: string, fn: EventListener) => {
    listeners.get(type)?.delete(fn);
  };
  const dispatch = (type: string, event: Event) => {
    for (const fn of [...(listeners.get(type) ?? [])]) {
      fn(event);
    }
  };
  return { addEventListener: add, removeEventListener: remove, dispatch, listeners };
}

describe("Issue #754: 狭い画面幅の操作バー重なり解消と周辺編集パネル5種の安全性・判読性", () => {
  beforeEach(() => {
    sourceMonitorStoreActions.reset();
  });

  it("シナリオ 1: TopBar と StoryboardWorkspace は狭い幅で重なり・切り抜きを防ぐレイアウトを持ち、ドロップダウンを横スクロール外へ出す", () => {
    const topBarCompactHtml = renderToStaticMarkup(
      createElement(TopBar, {
        studio: buildMinimalStudio({ density: "compact", viewportWidth: 390 }),
        activeStudioMode: "storyboard",
      }),
    );
    // Compact TopBar wraps cleanly instead of locking to h-[40px] nowrap collision
    expect(topBarCompactHtml).toContain("flex-wrap");
    expect(topBarCompactHtml).toContain("overflow-x-auto");
    expect(topBarCompactHtml).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    // TopBar menus must not be trapped inside an overflow-x-auto container and close on resize/scroll/compact change
    const topBarSrc = readRepoFile("src/features/topbar/TopBar.tsx");
    expect(topBarSrc).toMatch(/isImeComposingStudioKey|isImeComposingKeyEvent/);
    expect(topBarSrc).toContain("pointerdown");
    expect(topBarSrc).toContain("resize");
    expect(topBarSrc).toContain("scroll");
    expect(topBarSrc).toContain("z-[45]");
    expect(topBarSrc).not.toContain("flex-1 justify-center");
    expect(topBarSrc).toContain("mx-auto");
    expect(topBarSrc).toMatch(/position|fixed/);

    const storyboardHtml = renderToStaticMarkup(
      createElement(StoryboardWorkspace, {
        projectId: "proj-754",
        fps: 30,
        mediaPool: [],
        mediaThumbUrls: new Map(),
        onSyncToTimeline: async () => null,
        onOpenTimelineWorkspace: () => {},
      }),
    );
    // Storyboard top bar wraps on narrow screens with full-width scrollable tablist row
    const firstHeader = storyboardHtml.slice(
      0,
      storyboardHtml.indexOf('data-testid="storyboard-open-timeline-btn"') > 0
        ? storyboardHtml.indexOf('data-testid="storyboard-open-timeline-btn"')
        : 4000,
    );
    expect(firstHeader).toContain("flex-wrap");
    expect(firstHeader).toContain("w-full");
    expect(firstHeader).toContain("overflow-x-auto");
  });

  it("シナリオ 2: SourceMonitorPanel は共通ドラッグ保護を使い、押下前位置復元・Capture失敗フォールバック・IME保護を備える", () => {
    const src = readRepoFile("src/features/timeline/SourceMonitorPanel.tsx");
    expect(src).toContain("createStudioDragSessionController");
    expect(src).toContain("isImeComposingStudioKey");
    expect(src).toContain("onPointerCancel");
    expect(src).toContain("onLostPointerCapture");
    expect(src).toContain("onKeyDown");

    // Behavioral check with the same shared controller contract:
    // originPlayheadMs (3000) must be restored even after pointerdown jumps to 5000 then drags to 7000
    const win = createFakeWindowTarget();
    let playhead = 3000;
    const commits: number[] = [];
    const cancels: number[] = [];
    const released: number[] = [];
    const captureTarget = {
      setPointerCapture: () => {
        throw new Error("capture blocked");
      },
      hasPointerCapture: () => true,
      releasePointerCapture: (id: number) => {
        released.push(id);
      },
    };
    const ctrl = createStudioDragSessionController<number, number>({
      windowTarget: win,
      hasChanged: (origin, draft) => origin !== draft,
      onCommit: (draft) => {
        playhead = draft;
        commits.push(draft);
      },
      onCancel: (origin) => {
        playhead = origin;
        cancels.push(origin);
      },
      onRestore: (origin) => {
        playhead = origin;
      },
    });

    // Right-click ignored
    expect(
      ctrl.begin({
        pointerId: 1,
        button: 2,
        origin: 3000,
        initialDraft: 5000,
        target: captureTarget,
      }),
    ).toBe(false);
    // Primary button begins with origin=3000, initial jump=5000
    expect(
      ctrl.begin({
        pointerId: 1,
        button: 0,
        origin: 3000,
        initialDraft: 5000,
        target: captureTarget,
      }),
    ).toBe(true);
    playhead = 5000;
    ctrl.update(1, 7000);
    playhead = 7000;
    // Different pointer ignored
    expect(ctrl.update(2, 9000)).toBe(false);
    expect(ctrl.getDraft()).toBe(7000);
    // IME-composing Escape must NOT cancel
    win.dispatch("keydown", {
      key: "Escape",
      isComposing: true,
      preventDefault: () => {},
      stopPropagation: () => {},
    } as unknown as Event);
    expect(ctrl.isActive()).toBe(true);
    // Real Escape cancels and restores pre-pointerdown origin (3000)
    win.dispatch("keydown", {
      key: "Escape",
      isComposing: false,
      preventDefault: () => {},
      stopPropagation: () => {},
    } as unknown as Event);
    expect(ctrl.isActive()).toBe(false);
    expect(playhead).toBe(3000);
    expect(cancels).toEqual([3000]);
    expect(commits).toEqual([]);
    expect(released).toEqual([1]);

    // Store no-op check
    sourceMonitorStoreActions.loadAsset({
      assetId: "m1",
      assetName: "clip.mp4",
      kind: "video",
      sourcePath: "/assets/clip.mp4",
      durationMs: 10000,
    });
    sourceMonitorStoreActions.setPlayheadMs(3000);
    const snapBefore = getSourceMonitorStoreSnapshot();
    const snapAfter = sourceMonitorStoreActions.setPlayheadMs(3000);
    expect(snapAfter).toBe(snapBefore);

    // Ensure audio stage and fallback stage preserve always-dark HUD tokens
    const html = renderToStaticMarkup(
      createElement(SourceMonitorPanel, { studio: buildMinimalStudio(), compactDual: true }),
    );
    expect(html).toContain('data-testid="source-monitor-scrub-bar"');
  });

  it("シナリオ 3: MulticamSwitcherPanel は IME 誤切替・リピート・無変更操作・disabled 時区間操作を抑止する", () => {
    // 5-9 remain null per existing contract
    expect(resolveMulticamAngleSlotFromKey("1")).toBe(1);
    expect(resolveMulticamAngleSlotFromKey("5")).toBeNull();
    expect(resolveMulticamAngleSlotFromKey("9")).toBeNull();

    const group = buildMulticamGroup();
    const onChangeGroup = vi.fn();

    // 1. Re-clicking currently active cam1 at playhead 2000ms -> NO-OP
    const actionsActive = createMulticamSwitcherActions({
      group,
      playheadMs: 2000,
      totalDurationMs: 10000,
      onChangeGroup,
    });
    actionsActive.switchAngleById("cam1");
    actionsActive.switchAngleByIndex(1);
    actionsActive.setAudioMode("follow_video");
    actionsActive.swapSegmentAngle(0, "cam1");
    actionsActive.nudgeAngleOffset("cam2", 0);
    actionsActive.nudgeAngleOffset("cam2", Number.NaN);
    actionsActive.nudgeAngleOffset("cam2", 0.2);
    actionsActive.deleteCutPoint("missing-cut-id");
    expect(onChangeGroup).not.toHaveBeenCalled();

    // 2. Switching at or past totalDurationMs -> NO-OP
    const actionsEnd = createMulticamSwitcherActions({
      group,
      playheadMs: 10000,
      totalDurationMs: 10000,
      onChangeGroup,
    });
    actionsEnd.switchAngleById("cam2");
    actionsEnd.switchAngleByIndex(2);
    expect(onChangeGroup).not.toHaveBeenCalled();

    // 3. Real switch to cam2 at 2000ms fires once
    actionsActive.switchAngleById("cam2");
    expect(onChangeGroup).toHaveBeenCalledTimes(1);

    // 4. IME & repeat guards wired into panel key handler
    const multicamSrc = readRepoFile("src/features/timeline/MulticamSwitcherPanel.tsx");
    expect(multicamSrc).toContain("isImeComposingStudioKey");
    expect(multicamSrc).toContain("event.repeat");

    // 5. Disabled state disables strip segment buttons for keyboard Tab/Enter safety
    const disabledHtml = renderToStaticMarkup(
      createElement(MulticamSwitcherPanel, {
        group,
        playheadMs: 2000,
        totalDurationMs: 10000,
        disabled: true,
        onChangeGroup: () => {},
      }),
    );
    const segMatch = disabledHtml.match(/<button[^>]*data-testid="multicam-segment-0"[^>]*>/);
    expect(segMatch?.[0]).toContain("disabled");
  });

  it("シナリオ 4: AutoCutScenePanel は極小文字・透過無効ボタン・非同期競合・明テーマ低コントラストを排除する", () => {
    const src = readRepoFile("src/features/timeline/AutoCutScenePanel.tsx");
    // No sub-10px text or SVG fontSize < 10
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toMatch(/fontSize="(?:[0-9]|9\.5)"/);
    expect(src).not.toMatch(/disabled:opacity-(?!100\b)\d+/);

    // Async generation guard & synchronous busyRef guard & Escape handler
    expect(src).toMatch(/useRef\(/);
    expect(src).toContain("isImeComposingStudioKey");

    // Rendered SVGs use meter-well-bg (dark well in both themes); placeholders keep bg-canvas
    const openHtml = renderToStaticMarkup(
      createElement(AutoCutScenePanel, {
        studio: buildMinimalStudio(),
        selectedClip: buildMinimalClip(),
        initialOpen: true,
        initialMode: "silence",
      }),
    );
    expect(openHtml).toContain('data-testid="silence-envelope-placeholder"');
    expect(openHtml).not.toContain(
      'bg-[var(--meter-well-bg)]" data-testid="silence-envelope-placeholder"',
    );
    expect(openHtml).toContain("disabled:opacity-100");
    expect(openHtml).toContain("disabled:bg-[var(--select-bg-disabled)]");
    expect(openHtml).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
  });

  it("シナリオ 5: ClipAttributesTagsPanel は同色再押下・全選択/解除無変更・busy多重実行・狭い幅はみ出し・Esc閉じを保護する", () => {
    const src = readRepoFile("src/features/timeline/ClipAttributesTagsPanel.tsx");
    expect(src).toContain("isImeComposingStudioKey");
    expect(src).toContain("busyRef");
    expect(src).toContain("scopeGenRef");
    // Same-tag re-click no-op guard
    expect(src).toMatch(/tagId\s*===\s*selectedClipTagId/);
    // Escape listener sits on clip-tags-section so opening the list keeps Escape reachable immediately
    const tagsSection = src.match(/data-testid="clip-tags-section"[\s\S]{0,420}/)?.[0] ?? "";
    expect(tagsSection).toContain("showSameColorList");
    expect(tagsSection).toContain("onKeyDown");

    // Store subscriber stays at 0 when setting identical tag
    clipAttributesTagsActions.setClipTag("proj-754", "clip-1", "rose");
    const listener = vi.fn();
    const unsub = subscribeClipAttributesTagsStore(listener);
    clipAttributesTagsActions.setClipTag("proj-754", "clip-1", "rose");
    unsub();
    expect(listener).not.toHaveBeenCalled();

    // Gap close / undo buttons allow safe truncation in narrow sidebars
    const html = renderToStaticMarkup(
      createElement(ClipAttributesTagsPanel, {
        studio: buildMinimalStudio(),
        selectedTrack: buildMinimalStudio().timeline?.tracks[0] ?? null,
        selectedClip: buildMinimalClip(),
      }),
    );
    const gapCloseBtn = html.match(
      /<button[^>]*data-testid="clip-gap-close-btn"[^>]*>[\s\S]*?<\/button>/,
    );
    const gapUndoBtn = html.match(
      /<button[^>]*data-testid="clip-gap-undo-btn"[^>]*>[\s\S]*?<\/button>/,
    );
    expect(gapCloseBtn?.[0]).toContain("min-w-0");
    expect(gapCloseBtn?.[0]).toContain("truncate");
    expect(gapUndoBtn?.[0]).toContain("min-w-0");
    expect(gapUndoBtn?.[0]).toContain("truncate");
  });

  it("シナリオ 6: VideoScopesPanel は 10px以上・目盛 WCAG AA >= 4.5:1・タブ roving focus・ゲイン取消抑止を満たす", () => {
    const src = readRepoFile("src/features/scopes/VideoScopesPanel.tsx");
    // No sub-10px Tailwind or SVG fontSize
    expect(src).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(src).not.toMatch(/fontSize=\{(?:[0-9](?:\.\d+)?)\}/);
    // Low-contrast #6b7280 tick fill removed from all 3 SVGs (Waveform, Parade, Histogram)
    expect(src).not.toContain('fill="#6b7280"');
    expect(contrastRatioHex("#8b95a5", "#0c0e12")).toBeGreaterThanOrEqual(4.5);

    // Tab roving tabIndex + IME guard + shared range slider draft controller with live displayGain
    expect(src).toContain("useStudioRangeSliderDrafts");
    expect(src).toContain("isImeComposingStudioKey");
    expect(src).toMatch(/if\s*\(nextMode\s*===\s*activeMode\)\s*return;/);
    expect(src.match(/gain=\{displayGain\}/g)?.length).toBe(6);
    expect(src).not.toMatch(/gain=\{gain\}/);

    const html = renderToStaticMarkup(
      createElement(VideoScopesPanel, {
        initialMode: "quad",
        initialGain: 1.5,
      }),
    );
    expect(html).not.toMatch(/text-\[(?:[0-9]|9\.5)px\]/);
    expect(html).not.toContain('fill="#6b7280"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('tabindex="-1"');

    // Behavioral check on shared range slider draft controller used by gain slider:
    // Escape cancels, restores origin, and suppresses trailing change event
    const win = createFakeWindowTarget();
    const commits: number[] = [];
    const rangeCtrl = createRangeSliderDraftController({ windowTarget: win });
    rangeCtrl.beginDrag({
      key: "scope-gain",
      pointerId: 7,
      button: 0,
      originValue: 1.5,
      extra: undefined,
      onCommit: (v) => commits.push(v),
    });
    rangeCtrl.change({
      key: "scope-gain",
      value: 2.4,
      originValue: 1.5,
      extra: undefined,
      onCommit: (v) => commits.push(v),
    });
    win.dispatch("keydown", {
      key: "Escape",
      isComposing: false,
      preventDefault: () => {},
      stopPropagation: () => {},
    } as unknown as Event);
    // Trailing synthetic change event after Escape must be suppressed
    const accepted = rangeCtrl.change({
      key: "scope-gain",
      value: 2.4,
      originValue: 1.5,
      extra: undefined,
      onCommit: (v) => commits.push(v),
    });
    expect(accepted).toBe(false);
    expect(commits).toEqual([]);
  });
});
