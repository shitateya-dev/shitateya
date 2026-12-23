import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRangeSliderDraftController } from "../app/studioCanvasPointerGuards";
import { createBrowserStudioClient } from "../app/studioClient";
import { DEFAULT_SUBTITLE_STYLE, type MediaPoolItem } from "../app/studioTypes";
import type { StudioStateController } from "../app/useStudioState";
import { resetRecoveryStore } from "../features/recovery/recoveryStore";
import {
  AudioMixerPanel,
  parseStrictFadeMsDraft,
  persistClipAudioMix,
  persistTrackAudioMix,
} from "../features/timeline/AudioMixerPanel";
import { DepthCameraPanel } from "../features/timeline/DepthCameraPanel";
import { depthCameraStoreActions } from "../features/timeline/depthCameraStore";
import { EffectsInspectorTab } from "../features/timeline/EffectsInspectorTab";
import { isDarkHexColor, KaraokeSubtitlePanel } from "../features/timeline/KaraokeSubtitlePanel";
import { createDefaultKaraokeSubtitleConfig } from "../features/timeline/karaokeSubtitleEngine";
import { MediaPool } from "../features/timeline/MediaPool";
import {
  mediaAssetMetaActions,
  resetMediaAssetMetaStore,
} from "../features/timeline/mediaAssetMetaStore";
import { resetAudioMixerState } from "../features/timeline/playbackEngine";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../generated/bindings";

const ROOT = path.resolve(__dirname, "../..");

function readRepoFile(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function makeClip(overrides: Partial<TimelineClipDto_Serialize> = {}): TimelineClipDto_Serialize {
  return {
    id: "clip_1",
    assetId: "asset_1",
    name: "テスト映像",
    sourcePath: "/tmp/test.mp4",
    startMs: 0,
    durationMs: 5000,
    sourceInMs: 0,
    sourceOutMs: 5000,
    opacity: 1,
    volumeDb: 0,
    audioGainDb: 0,
    fadeInMs: 250,
    fadeOutMs: 300,
    speed: 1,
    reverse: false,
    muted: false,
    transform: {
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      rotationDeg: 0,
      anchorX: 0.5,
      anchorY: 0.5,
    },
    effects: [],
    keyframes: [],
    blendMode: "normal",
    transitionIn: null,
    transitionOut: null,
    keyer: null,
    motionTracking: null,
    ...overrides,
  } as unknown as TimelineClipDto_Serialize;
}

function makeTrack(
  overrides: Partial<TimelineTrackDto_Serialize> = {},
): TimelineTrackDto_Serialize {
  return {
    id: "v1",
    name: "V1 メイン映像",
    kind: "video",
    muted: false,
    solo: false,
    locked: false,
    hidden: false,
    volumeDb: 0,
    pan: 0,
    clips: [],
    ...overrides,
  } as unknown as TimelineTrackDto_Serialize;
}

async function buildStudioFixture(overrides: Partial<StudioStateController> = {}) {
  const client = createBrowserStudioClient();
  const project: ProjectSnapshotDto_Serialize = await client.createProject({
    name: "TimelineCoreQA902",
    canvas: { width: 1920, height: 1080, fps: 30, backgroundHex: "#141518" },
  });
  const baseTimeline: TimelineSnapshotDto_Serialize = await client.getTimeline(project.id);
  const videoClip = makeClip({ id: "v_clip_1", name: "メインカット" });
  const audioClip = makeClip({
    id: "a_clip_1",
    name: "BGM素材",
    durationMs: 8000,
    fadeInMs: 250,
    fadeOutMs: 400,
  });
  const timeline: TimelineSnapshotDto_Serialize = {
    ...baseTimeline,
    tracks: [
      makeTrack({ id: "v1", kind: "video", name: "V1 メイン映像", clips: [videoClip] }),
      makeTrack({ id: "a_bgm", kind: "audio_bgm", name: "A1 BGM", clips: [audioClip] }),
    ],
  };
  const mediaPool: MediaPoolItem[] = [
    {
      id: "asset_1",
      name: "テスト動画.mp4",
      kind: "video",
      sourcePath: "/tmp/test.mp4",
      durationMs: 5000,
      resolution: "1920×1080",
      accentHex: "#3b82c4",
      suggestedTrackKind: "video",
    },
    {
      id: "asset_bgm",
      name: "BGM.wav",
      kind: "audio",
      sourcePath: "/tmp/bgm.wav",
      durationMs: 8000,
      accentHex: "#3da072",
      suggestedTrackKind: "audio_bgm",
      waveformPeaks: [0.2, 0.5, 0.8, 0.4, 0.6, 0.9, 0.3, 0.7],
    },
  ];
  const noop = () => {};
  const asyncNoop = async () => {};
  const studio = {
    clientMode: "browser",
    workspace: "timeline",
    density: "desktop",
    viewportWidth: 1920,
    project,
    timeline,
    mediaPool,
    mediaAssets: [],
    mediaThumbUrls: new Map(),
    loadedImages: new Map(),
    selectedTrackId: "v1",
    selectedClipId: "v_clip_1",
    playheadMs: 1000,
    isPlaying: false,
    setPlayheadMs: noop,
    toggleTrackMute: noop,
    toggleTrackSolo: noop,
    addClipEffect: asyncNoop,
    removeClipEffect: asyncNoop,
    upsertClipKeyframe: asyncNoop,
    removeClipKeyframe: asyncNoop,
    addMediaItemToTimeline: asyncNoop,
    appendMediaClipsToTimeline: asyncNoop,
    removeMediaAsset: asyncNoop,
    splitTimelineClip: asyncNoop,
    moveTimelineClip: asyncNoop,
    removeTimelineClip: asyncNoop,
    trimTimelineClip: asyncNoop,
    ...overrides,
  } as unknown as StudioStateController;

  return { project, timeline, videoClip, audioClip, mediaPool, studio };
}

function createFakeWindowTarget() {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    addEventListener(type: string, fn: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListener) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, evt: Partial<Event & KeyboardEvent & PointerEvent> = {}) {
      const event = {
        type,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        stopImmediatePropagation: vi.fn(),
        ...evt,
      } as unknown as Event;
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn(event);
      }
      return event;
    },
  };
}

describe("Issue #902: タイムライン中核 5 パネルの実務品質 QA シナリオ", () => {
  beforeEach(() => {
    resetAudioMixerState();
    resetRecoveryStore();
    resetMediaAssetMetaStore({ clearStorage: false, storage: null });
    depthCameraStoreActions.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("シナリオ 1: AudioMixerPanel の厳格フェード数値解析・失敗経路・パン中断復元・回帰保護", async () => {
    // 1. 厳格数値解析: 全角・正負符号・小数を正規化し、部分数値・指数表記・非有限を厳格拒否
    expect(parseStrictFadeMsDraft("５００", 2000)).toBe(500);
    expect(parseStrictFadeMsDraft("+500", 2000)).toBe(500);
    expect(parseStrictFadeMsDraft("500.7", 2000)).toBe(501);
    expect(parseStrictFadeMsDraft("-50", 2000)).toBe(0);
    expect(parseStrictFadeMsDraft("ー５０", 2000)).toBe(0);
    expect(parseStrictFadeMsDraft("-0", 2000)).toBe(0);
    expect(parseStrictFadeMsDraft("9999", 2000)).toBe(2000);
    expect(parseStrictFadeMsDraft("", 2000)).toBeNull();
    expect(parseStrictFadeMsDraft("   ", 2000)).toBeNull();
    expect(parseStrictFadeMsDraft("500abc", 2000)).toBeNull();
    expect(parseStrictFadeMsDraft("50ms", 2000)).toBeNull();
    expect(parseStrictFadeMsDraft("1e9", 2000)).toBeNull();
    expect(parseStrictFadeMsDraft("NaN", 2000)).toBeNull();
    expect(parseStrictFadeMsDraft("Infinity", 2000)).toBeNull();
    expect(parseStrictFadeMsDraft("abc", 2000)).toBeNull();

    // 2. persist* の null 返却失敗経路（backend 例外を吸収して null を返す契約を維持）
    const { studio } = await buildStudioFixture({
      clientMode: "tauri",
      selectedTrackId: "a_bgm",
      selectedClipId: "a_clip_1",
    });
    const failingBackend = {
      setTrackAudioMix: vi.fn().mockRejectedValue(new Error("ipc failed")),
      setClipAudioMix: vi.fn().mockRejectedValue(new Error("ipc failed")),
    };
    expect(await persistTrackAudioMix(studio, "a_bgm", -3, 0.2, failingBackend)).toBeNull();
    expect(await persistClipAudioMix(studio, "a_clip_1", 0, 100, 200, failingBackend)).toBeNull();

    // 3. 実描画契約: text draft 入力・aria-label 維持・VU目盛10px以上化・狭幅 flex-wrap
    const html = renderToStaticMarkup(createElement(AudioMixerPanel, { studio }));
    expect(html).toContain('type="text"');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('aria-label="選択オーディオクリップのフェードイン (ms)"');
    expect(html).toContain('aria-label="選択オーディオクリップのフェードアウト (ms)"');
    expect(html).not.toContain('disabled="" aria-label="選択オーディオクリップのフェードイン');
    expect(html).toContain("flex-wrap");
    expect(html).toContain('data-testid="audio-mixer-vu-scale"');
    expect(html).not.toContain("text-[7px]");

    // 4. ソースレベル安全契約（世代番号・Escape後Blur抑止・パン用ドラフトフック・既存必須フック）
    const src = readRepoFile("src/features/timeline/AudioMixerPanel.tsx");
    expect(src).toContain("useStudioRangeSliderDrafts");
    expect(src).toContain("trackMixGenRef");
    expect(src).toContain("clipFadeGenRef");
    expect(src).toContain("skipNextFadeInBlurRef");
    expect(src).toContain("skipNextFadeOutBlurRef");
    expect(src).toContain("onLostPointerCapture");
    expect(src).toContain("attachActiveDragAbortListeners");
  });

  it("シナリオ 3: MediaPool のメタ編集保護・検索 Esc・色丸視認性・削除失敗保護", async () => {
    mediaAssetMetaActions.setAssetTags("asset_1", ["OP", "空撮"], null);
    mediaAssetMetaActions.setAssetNote("asset_1", "冒頭カット", null);
    const { studio } = await buildStudioFixture();
    const html = renderToStaticMarkup(
      createElement(MediaPool, {
        studio,
        initialExpandedMetaAssetId: "asset_1",
      }),
    );

    expect(html).toContain('data-testid="media-meta-editor-asset_1"');
    expect(html).toContain('data-testid="media-tags-input-asset_1"');
    expect(html).toContain('data-testid="media-note-input-asset_1"');
    expect(html).toContain("max-sm:opacity-100");
    expect(html).toContain("focus-visible:opacity-100");
    expect(html).toContain("hover:text-[var(--btn-danger-fg)]");
    expect(html).toContain("border-[var(--border-default)]");
    expect(html).not.toContain("border-white/40");
    expect(html).not.toContain("border-black/40");
    expect(html).not.toContain("hover:bg-[var(--accent-focus)]/25");

    const src = readRepoFile("src/features/timeline/MediaPool.tsx");
    expect(src).toContain("skipNextMetaBlurRef");
    expect(src).toContain("event.currentTarget.contains(related)");
    expect(src).toContain("await studio.removeMediaAsset(assetId)");
    expect(src.indexOf("await studio.removeMediaAsset(assetId)")).toBeLessThan(
      src.indexOf("mediaAssetMetaActions.clearAssetMeta(assetId)"),
    );
  });

  it("シナリオ 4: EffectsInspectorTab の文字サイズ・無効表現・作品分離・非同期競合ガード", async () => {
    const { studio, videoClip } = await buildStudioFixture();
    const clipWithBlur = makeClip({
      ...videoClip,
      effects: [
        {
          id: "eff_blur_1",
          kind: "gaussian_blur",
          enabled: true,
          intensity: 8,
          colorHex: null,
          secondary: null,
        },
      ],
      keyframes: [{ id: "kf_b0", property: "blur_radius", timeMs: 0, value: 0, easing: "hold" }],
    });
    const html = renderToStaticMarkup(
      createElement(EffectsInspectorTab, {
        studio,
        selectedClip: clipWithBlur,
      }),
    );

    expect(html).not.toContain("text-[8px]");
    expect(html).not.toContain("text-[9px]");
    expect(html).toContain("停止");
    expect(html).toContain("hover:bg-[var(--btn-danger-bg)]");

    const src = readRepoFile("src/features/timeline/EffectsInspectorTab.tsx");
    expect(src).not.toContain("text-[8px]");
    expect(src).not.toContain("text-[9px]");
    expect(src).not.toContain("disabled:opacity-50");
    expect(src).not.toContain("rgba(75,141,248,0.24)");
    expect(src).not.toContain("hover:text-[var(--status-danger)]");
    expect(src).toContain("activeClipKey");
    expect(src).toContain("analysisReqGenRef");
    expect(src).toContain("activeClipKeyRef.current !== originClipKey");
    expect(src).toContain("effects-inspector-error");
  });

  it("シナリオ 5: KaraokeSubtitlePanel の厳密16進判定・busy全ロック・ドラッグ中断復元", () => {
    // 1. isDarkHexColor 厳密正規表現バリデーションと正負対照
    expect(isDarkHexColor("#000")).toBe(true);
    expect(isDarkHexColor("#000000")).toBe(true);
    expect(isDarkHexColor("  #0a0a0a  ")).toBe(true);
    expect(isDarkHexColor("#fff")).toBe(false);
    expect(isDarkHexColor("#ffffff")).toBe(false);
    expect(isDarkHexColor("#zzz")).toBe(false);
    expect(isDarkHexColor("#zzzzzz")).toBe(false);
    expect(isDarkHexColor("#12345")).toBe(false);
    expect(isDarkHexColor("#000000ff")).toBe(false);
    expect(isDarkHexColor("")).toBe(false);

    // 2. busy=true 時は色入力・スクラバー・全ボタンが無効化され、ライトテーマ低コントラスト色がない
    const config = createDefaultKaraokeSubtitleConfig();
    const busyHtml = renderToStaticMarkup(
      createElement(KaraokeSubtitlePanel, {
        config,
        selectedCue: {
          id: "cue_1",
          startMs: 0,
          endMs: 3000,
          text: "今夜|歌おう",
          style: {
            ...DEFAULT_SUBTITLE_STYLE,
            colorHex: "#ffffff",
            outlineColorHex: "#000000",
            outlineWidth: 2,
            backgroundHex: "#000000",
            backgroundOpacity: 0.4,
          },
        },
        cueCount: 1,
        playheadMs: 1000,
        busy: true,
        onSelectPreset: () => {},
        onPatchConfig: () => {},
        onApplyToSelected: () => {},
        onApplyToAll: () => {},
        onReset: () => {},
      }),
    );
    expect(busyHtml).not.toContain("text-[#f5b942]");
    expect(busyHtml).not.toContain("text-[#34d399]");
    expect(busyHtml).toContain("text-[var(--tone-amber-fg)]");
    expect(busyHtml).toContain("text-[var(--tone-emerald-fg)]");
    expect(busyHtml).toContain("flex flex-wrap gap-1");
    expect(busyHtml).toMatch(
      /disabled=""[^>]*data-testid="karaoke-preview-scrubber"|data-testid="karaoke-preview-scrubber"[^>]*disabled=""/,
    );
    expect(busyHtml).toMatch(
      /disabled=""[^>]*data-testid="karaoke-highlight-color"|data-testid="karaoke-highlight-color"[^>]*disabled=""/,
    );
    expect(busyHtml).toMatch(
      /disabled=""[^>]*data-testid="karaoke-pill-color"|data-testid="karaoke-pill-color"[^>]*disabled=""/,
    );
    expect(busyHtml).toMatch(
      /disabled=""[^>]*data-testid="karaoke-passed-color"|data-testid="karaoke-passed-color"[^>]*disabled=""/,
    );

    // 3. RangeSliderDraftController: Escape キャンセル時の復元と直後合成 change 抑止
    const win = createFakeWindowTarget();
    const commits: number[] = [];
    const ctrl = createRangeSliderDraftController({ windowTarget: win });
    ctrl.beginDrag({
      key: "karaoke-preview",
      pointerId: 1,
      button: 0,
      originValue: 40,
      extra: undefined,
      onCommit: (val) => commits.push(val),
    });
    ctrl.change({
      key: "karaoke-preview",
      value: 80,
      originValue: 40,
      extra: undefined,
      onCommit: (val) => commits.push(val),
    });
    expect(ctrl.getDraftEntry()?.value).toBe(80);
    win.dispatch("keydown", { key: "Escape" });
    expect(ctrl.getDraftEntry()).toBeNull();
    expect(ctrl.isKeySuppressed("karaoke-preview")).toBe(true);
    expect(
      ctrl.change({
        key: "karaoke-preview",
        value: 90,
        originValue: 40,
        extra: undefined,
        onCommit: (val) => commits.push(val),
      }),
    ).toBe(false);
    expect(commits).toEqual([]);
    ctrl.dispose();
  });

  it("シナリオ 6: DepthCameraPanel の 10px 以上化・開閉/選択状態・非有限値防御", async () => {
    const { studio, videoClip } = await buildStudioFixture();

    // 1. 通常のプリセット選択状態（人物 depthZ=0）
    depthCameraStoreActions.setClipPlane(videoClip.id, { enabled: true, depthZ: 0 });
    const normalHtml = renderToStaticMarkup(
      createElement(DepthCameraPanel, { studio, selectedClip: videoClip }),
    );
    expect(normalHtml).not.toContain("text-[9px]");
    expect(normalHtml).not.toContain("text-[9.5px]");
    expect(normalHtml).toContain('aria-expanded="true"');
    expect(normalHtml).toContain('data-testid="depth-quick-subject" aria-pressed="true"');
    expect(normalHtml).toContain('data-testid="depth-quick-foreground" aria-pressed="false"');
    expect(normalHtml).toContain('data-testid="depth-quick-background" aria-pressed="false"');
    expect(normalHtml).toContain("min-h-[26px]");
    expect(normalHtml).toContain("flex-wrap");

    // 2. ストア経由で非有限 depthZ（NaN）を渡しても NaN / Infinity 表示しないこと & パネル側の防御契約
    depthCameraStoreActions.setClipPlane(videoClip.id, { enabled: true, depthZ: Number.NaN });
    const nanHtml = renderToStaticMarkup(
      createElement(DepthCameraPanel, { studio, selectedClip: videoClip }),
    );
    expect(nanHtml).not.toContain("NaN");
    expect(nanHtml).not.toContain("Infinity");

    // 3. プリセット外の有限奥行きでは 3 ボタンいずれも aria-pressed="false"
    depthCameraStoreActions.setClipPlane(videoClip.id, { enabled: true, depthZ: 1.2 });
    const customHtml = renderToStaticMarkup(
      createElement(DepthCameraPanel, { studio, selectedClip: videoClip }),
    );
    expect(customHtml).toContain("Z=1.2");
    expect(customHtml).toContain('data-testid="depth-quick-foreground" aria-pressed="false"');
    expect(customHtml).toContain('data-testid="depth-quick-subject" aria-pressed="false"');
    expect(customHtml).toContain('data-testid="depth-quick-background" aria-pressed="false"');

    // 4. パネル本体にも Number.isFinite ガード（非有限時の奥行き未定・誤点灯防止）があること
    const depthSrc = readRepoFile("src/features/timeline/DepthCameraPanel.tsx");
    expect(depthSrc).toContain("Number.isFinite(evaluated.focusDistance)");
    expect(depthSrc).toContain("Number.isFinite(selectedDepthZ)");
    expect(depthSrc).toContain("奥行き未定");
  });

  it("横断チェック: 対象 5 パネルに 10px 未満 UI 文字が残っていないこと（DB_SCALE_TICKS 例外除く）", () => {
    const files = [
      "src/features/timeline/MediaPool.tsx",
      "src/features/timeline/EffectsInspectorTab.tsx",
      "src/features/timeline/AudioMixerPanel.tsx",
      "src/features/timeline/KaraokeSubtitlePanel.tsx",
      "src/features/timeline/DepthCameraPanel.tsx",
    ];
    const violations: string[] = [];
    for (const rel of files) {
      const lines = readRepoFile(rel).split("\n");
      lines.forEach((line, idx) => {
        if (!/text-\[(?:[0-9](?:\.[0-9]+)?px)\]/.test(line)) return;
        const ctx = lines.slice(Math.max(0, idx - 3), idx + 5).join("\n");
        const isAllowedVuTick =
          rel === "src/features/timeline/AudioMixerPanel.tsx" &&
          line.includes("text-[7px]") &&
          ctx.includes('aria-hidden="true"') &&
          ctx.includes("DB_SCALE_TICKS");
        if (!isAllowedVuTick) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
