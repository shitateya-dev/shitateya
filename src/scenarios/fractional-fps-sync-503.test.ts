import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBrowserStudioClient } from "../app/studioClient";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  ZERO_CLIP_ADJUSTMENT,
} from "../app/studioTypes";
import {
  computeSequenceTimebaseSummary,
  durationMsForFrameSpanRational,
  formatRationalFpsLabel,
  formatTimecodeForFrameRational,
  frameIndexForTimeMsRational,
  resolveRationalFps,
  timeMsForFrameIndexRational,
} from "../app/timecode";
import { resolveVisibleVisualClipsAtFrame } from "../features/timeline/playbackEngine";
import { SequenceTimebasePopover } from "../features/timeline/SequenceTimebasePopover";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

function makeMixedFpsTimeline(
  fps: number,
  fpsNum: number | null,
  fpsDen: number | null,
  dropFrameTimecode = false,
): TimelineSnapshotDto_Serialize {
  const rate = resolveRationalFps(fps, fpsNum, fpsDen);
  return {
    projectId: "proj-503",
    width: 1920,
    height: 1080,
    fps,
    ...(fpsNum && fpsDen ? { fpsNum, fpsDen } : {}),
    ...(dropFrameTimecode ? { dropFrameTimecode: true } : {}),
    totalDurationMs: timeMsForFrameIndexRational(504, rate),
    activeMixPreset: "full_mix",
    audibleTrackIds: ["a_bgm"],
    tracks: [
      {
        id: "v1",
        name: "Video 1 (Main)",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        gainDb: 0,
        pan: 0,
        clips: [
          {
            id: "clip_cam_a",
            name: "カメラA 冒頭カット",
            sourcePath: "/assets/cam_a_23976.mp4",
            startMs: 0,
            durationMs: durationMsForFrameSpanRational(0, 168, rate),
            sourceInMs: 0,
            startFrame: 0,
            durationFrames: 168,
            sourceFpsNum: 24_000,
            sourceFpsDen: 1_001,
            transform: { ...DEFAULT_CLIP_TRANSFORM },
            adjustment: { ...ZERO_CLIP_ADJUSTMENT },
            transitionIn: null,
            keyframes: [],
            effects: [],
            volumeDb: 0,
            muted: false,
          },
          {
            id: "clip_cam_b",
            name: "カメラB 中間カット",
            sourcePath: "/assets/cam_b_2997.mp4",
            startMs: timeMsForFrameIndexRational(168, rate),
            durationMs: durationMsForFrameSpanRational(168, 168, rate),
            sourceInMs: 0,
            startFrame: 168,
            durationFrames: 168,
            sourceFpsNum: 30_000,
            sourceFpsDen: 1_001,
            transform: { ...DEFAULT_CLIP_TRANSFORM },
            adjustment: { ...ZERO_CLIP_ADJUSTMENT },
            transitionIn: null,
            keyframes: [],
            effects: [],
            volumeDb: 0,
            muted: false,
          },
          {
            id: "clip_draw_c",
            name: "作画C 終盤カット",
            sourcePath: "/assets/draw_c_24.mp4",
            startMs: timeMsForFrameIndexRational(336, rate),
            durationMs: durationMsForFrameSpanRational(336, 168, rate),
            sourceInMs: 0,
            startFrame: 336,
            durationFrames: 168,
            sourceFpsNum: 24,
            sourceFpsDen: 1,
            transform: { ...DEFAULT_CLIP_TRANSFORM },
            adjustment: { ...ZERO_CLIP_ADJUSTMENT },
            transitionIn: null,
            keyframes: [],
            effects: [],
            volumeDb: 0,
            muted: false,
          },
        ],
        subtitleCues: [],
      },
      {
        id: "sub_1",
        name: "Subtitle 1",
        kind: "subtitle",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        gainDb: 0,
        pan: 0,
        clips: [],
        subtitleCues: [
          {
            id: "sub_1_cue",
            startMs: 410,
            endMs: 1_125,
            text: "冒頭セリフ",
            style: { ...DEFAULT_SUBTITLE_STYLE },
          },
        ],
      },
    ],
    duckingRules: [],
    markers: [
      {
        id: "beat_0",
        timeMs: 500,
        label: "Beat 1",
        colorHex: "#f59e0b",
        kind: "beat",
      },
      {
        id: "beat_1",
        timeMs: 10_010,
        label: "Beat 2",
        colorHex: "#f59e0b",
        kind: "beat",
      },
    ],
    revision: 1,
  };
}

describe("Issue #503: 分数フレームレート混在長尺の時間基準・SMPTE タイムコード・UI 確認シナリオ", () => {
  it("23.976 / 29.97 / 24fps 素材混在作品で採用納品速度・仕上がり尺・混在警告を UI で確認でき、生 ID を露出しない", () => {
    const timeline = makeMixedFpsTimeline(24, 24_000, 1_001, false);
    const summary = computeSequenceTimebaseSummary(timeline);

    expect(summary.displayLabel).toBe("23.976 fps");
    expect(summary.fractionLabel).toBe("24000/1001");
    expect(summary.totalFrames).toBe(504);
    expect(summary.exactDurationSec).toBeCloseTo(21.021, 3);
    expect(summary.durationTimecode).toBe("00:00:21:00");
    expect(summary.hasMixedFrameRates).toBe(true);
    expect(summary.mismatchedClipCount).toBe(2);

    const html = renderToStaticMarkup(
      createElement(SequenceTimebasePopover, {
        timeline,
        defaultOpen: true,
      }),
    );

    expect(html).toContain("23.976fps");
    expect(html).toContain("24000/1001");
    expect(html).toContain("504 コマ");
    expect(html).toContain("21.021秒");
    expect(html).toContain("納品速度と異なる撮影速度の素材が 2 件混在しています");
    expect(html).toContain("カメラA 冒頭カット");
    expect(html).toContain("カメラB 中間カット");
    expect(html).toContain("作画C 終盤カット");
    expect(html).toContain("29.97 fps");
    expect(html).toContain("24 fps");
    // 生クリップ ID が UI テキストとして露出していないこと
    expect(html).not.toContain("clip_cam_a");
    expect(html).not.toContain("clip_cam_b");
    expect(html).not.toContain("clip_draw_c");
  });

  it("30 分・1 時間の長尺で有理数時刻変換と SMPTE 29.97 DF / 59.94 DF タイムコードが累積ドリフトゼロで一致する", () => {
    const r23976 = resolveRationalFps(24, 24_000, 1_001);
    const r2997 = resolveRationalFps(30, 30_000, 1_001);
    const r5994 = resolveRationalFps(60, 60_000, 1_001);

    // 23.976fps @ 30 分 (43,156 frames = 1,799,964.833ms)
    const ms30m23976 = timeMsForFrameIndexRational(43_156, r23976);
    expect(ms30m23976).toBe(1_799_965);
    expect(frameIndexForTimeMsRational(ms30m23976, r23976)).toBe(43_156);

    // 29.97fps @ 30 分 (53,946 frames) SMPTE Drop-Frame
    expect(formatTimecodeForFrameRational(1_799, r2997, true)).toBe("00;00;59;29");
    expect(formatTimecodeForFrameRational(1_800, r2997, true)).toBe("00;01;00;02");
    expect(formatTimecodeForFrameRational(17_981, r2997, true)).toBe("00;09;59;29");
    expect(formatTimecodeForFrameRational(17_982, r2997, true)).toBe("00;10;00;00");
    expect(formatTimecodeForFrameRational(53_946, r2997, true)).toBe("00;30;00;00");
    expect(formatRationalFpsLabel(r2997, true)).toBe("29.97 fps DF");
    expect(formatRationalFpsLabel(r5994, true)).toBe("59.94 fps DF");

    // 59.94fps @ 1 時間 (215,784 frames)
    const ms60m5994 = timeMsForFrameIndexRational(215_784, r5994);
    expect(frameIndexForTimeMsRational(ms60m5994, r5994)).toBe(215_784);
  });

  it("ブラウザクライアントで 23.976 ↔ 29.97 DF ↔ 23.976 へ切り替えても音楽の拍・字幕・止め絵境界が崩れない", async () => {
    const client = createBrowserStudioClient();
    const project = await client.createProject({
      name: "Fractional FPS Browser Sync",
      canvas: {
        width: 1920,
        height: 1080,
        fps: 24,
        backgroundHex: "#101420",
      },
    });
    const projectId = project.id;

    // 23.976fps に設定
    const res23976 = await client.updateProjectSettings?.({
      projectId,
      width: 1920,
      height: 1080,
      fps: 24,
      fpsNum: 24_000,
      fpsDen: 1_001,
      dropFrameTimecode: false,
    });
    expect(res23976?.timeline.fpsNum).toBe(24_000);
    expect(res23976?.timeline.fpsDen).toBe(1_001);

    await client.addTimelineClip({
      projectId,
      trackId: "v1",
      placementMode: "exact",
      clip: {
        id: "v_hold",
        name: "止め絵クリップ",
        sourcePath: "/assets/hold.png",
        startMs: 1_001,
        durationMs: 1_001,
        sourceInMs: 0,
        startFrame: 24,
        durationFrames: 24,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });

    await client.addTimelineClip({
      projectId,
      trackId: "a_bgm",
      placementMode: "exact",
      clip: {
        id: "bgm_beat_sync",
        name: "BGM 拍トラック",
        sourcePath: "/assets/bgm.wav",
        startMs: 500,
        durationMs: 1_500,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        muted: false,
      },
    });
    await client.upsertSubtitleCue({
      projectId,
      trackId: "sub_1",
      cue: {
        id: "sub_1_a",
        startMs: 410,
        endMs: 1_125,
        text: "字幕開始時刻を維持",
        style: { ...DEFAULT_SUBTITLE_STYLE },
      },
    });

    // 29.97 DF へ切替
    const res2997 = await client.updateProjectSettings?.({
      projectId,
      width: 1920,
      height: 1080,
      fps: 30,
      fpsNum: 30_000,
      fpsDen: 1_001,
      dropFrameTimecode: true,
    });
    expect(res2997?.timeline.fpsNum).toBe(30_000);
    expect(res2997?.timeline.fpsDen).toBe(1_001);
    expect(res2997?.timeline.dropFrameTimecode).toBe(true);
    const bgmAfter2997 = res2997?.timeline.tracks.find((t) => t.id === "a_bgm")?.clips[0];
    expect(bgmAfter2997?.startMs).toBe(500);
    expect(bgmAfter2997?.durationMs).toBe(1_500);
    const subAfter2997 = res2997?.timeline.tracks.find((t) => t.id === "sub_1")?.subtitleCues[0];
    expect(subAfter2997?.startMs).toBe(410);
    expect(subAfter2997?.endMs).toBe(1_125);

    // 23.976 へ戻す → 止め絵の可視フレーム境界 [24, 48) が 1 コマもずれない
    const resBack = await client.updateProjectSettings?.({
      projectId,
      width: 1920,
      height: 1080,
      fps: 24,
      fpsNum: 24_000,
      fpsDen: 1_001,
      dropFrameTimecode: false,
    });
    const backTl = resBack?.timeline;
    expect(backTl).toBeDefined();
    if (!backTl) return;
    expect(resolveVisibleVisualClipsAtFrame(backTl, 23).map((v) => v.clip.id)).not.toContain(
      "v_hold",
    );
    expect(resolveVisibleVisualClipsAtFrame(backTl, 24).map((v) => v.clip.id)).toContain("v_hold");
    expect(resolveVisibleVisualClipsAtFrame(backTl, 47).map((v) => v.clip.id)).toContain("v_hold");
    expect(resolveVisibleVisualClipsAtFrame(backTl, 48).map((v) => v.clip.id)).not.toContain(
      "v_hold",
    );
  });
});
