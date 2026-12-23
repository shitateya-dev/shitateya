import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLibraryMediaUrl, resolveMediaUrl, setRuntimeMediaBaseUrl } from "../app/mediaUrl";
import { DEFAULT_CLIP_TRANSFORM, ZERO_CLIP_ADJUSTMENT } from "../app/studioTypes";
import {
  AudioAssetPreviewBar,
  formatPreviewSeconds,
  isPlayableAudioUrl,
} from "../features/library/AudioAssetPreviewBar";
import { createSeedLibraryEntries } from "../features/library/assetLibraryClient";
import {
  evaluateVideoSlotSeek,
  shouldAcceptNativeAudioPosition,
  shouldSuppressLiveFrameFetch,
  VIDEO_PLAYBACK_DRIFT_THRESHOLD_SEC,
  VIDEO_SEEK_COOLDOWN_MS,
} from "../features/timeline/ProgramMonitor";
import {
  buildTimelineAudioChunkUri,
  buildTimelineFrameUri,
  computeLiveAudioMeters,
  createTimelineWebAudioEngine,
  INITIAL_AUDIO_MIXER_STATE,
} from "../features/timeline/playbackEngine";
import { previewCacheStoreActions } from "../features/timeline/previewCacheStore";
import type { TimelineSnapshotDto_Serialize } from "../generated/bindings";

describe("Issue #988: Ubuntu / macOS 実音試聴・HTTP 配信・滑らか再生シナリオ", () => {
  beforeEach(() => {
    setRuntimeMediaBaseUrl(null);
  });

  afterEach(() => {
    setRuntimeMediaBaseUrl(null);
    vi.restoreAllMocks();
  });

  it("シナリオ 2: mediaBaseUrl 設定時は shitateya-media:// ではなくローカル専用 HTTP URL を優先する", () => {
    const base = "http://127.0.0.1:41234/0123456789abcdef0123456789abcdef";
    expect(buildLibraryMediaUrl("entry_1", null, false)).toBeNull();
    expect(buildLibraryMediaUrl("entry_1", null, true)).toBe(
      "shitateya-media://localhost/library-media/entry_1",
    );

    // 不正形式の baseUrl（外部ホスト・非ループバック）は無視する
    setRuntimeMediaBaseUrl("https://evil.example.com/abc");
    expect(resolveMediaUrl("shitateya-media://localhost/preview-cache/p1/h1.mp4")).toBe(
      "shitateya-media://localhost/preview-cache/p1/h1.mp4",
    );

    setRuntimeMediaBaseUrl(base);
    expect(buildLibraryMediaUrl("entry_1")).toBe(`${base}/library-media/entry_1`);
    expect(
      buildTimelineFrameUri({
        projectId: "proj_1",
        revision: 3,
        timeMs: 1_500,
        maxWidth: 960,
        format: "jpeg",
        quality: 82,
      }),
    ).toBe(`${base}/timeline-frame/proj_1?timeMs=1500&rev=3&maxWidth=960&format=jpeg&quality=82`);
    expect(
      buildTimelineAudioChunkUri({
        projectId: "proj_1",
        revision: 3,
        startFrame: 0,
        frames: 2048,
      }),
    ).toBe(`${base}/timeline-audio/proj_1?startFrame=0&frames=2048&rev=3`);

    // Tauri 返却の preview-cache セグメント URL も setPlan で HTTP URL へ正規化される
    previewCacheStoreActions.setPlan({
      projectId: "proj_http_upgrade",
      width: 640,
      height: 360,
      fps: 30,
      segmentDurationMs: 2_000,
      totalDurationMs: 2_000,
      readyCount: 1,
      totalCount: 1,
      segments: [
        {
          index: 0,
          startMs: 0,
          endMs: 2_000,
          hash: "seg_abc",
          state: "ready",
          mediaUrl: "shitateya-media://localhost/preview-cache/proj_http_upgrade/seg_abc.mp4",
        },
      ],
    });
    expect(previewCacheStoreActions.getPlan("proj_http_upgrade")?.segments[0]?.mediaUrl).toBe(
      `${base}/preview-cache/proj_http_upgrade/seg_abc.mp4`,
    );
    previewCacheStoreActions.clearProject("proj_http_upgrade");
  });

  it("シナリオ 1: 共有ライブラリー音声試聴は 6 秒フェイク和音へ逃げず、実尺・シーク・role=alert を誠実に表示する", () => {
    const audioEntry = createSeedLibraryEntries().find((e) => e.kind === "audio");
    expect(audioEntry).toBeDefined();
    if (!audioEntry) return;

    // 1. 実尺不明時は 0:06 の嘘を表示せず --:-- / --:-- を表示
    const unknownHtml = renderToStaticMarkup(
      createElement(AudioAssetPreviewBar, { entry: audioEntry, active: true }),
    );
    expect(unknownHtml).toContain("--:-- / --:--");
    expect(unknownHtml).not.toContain("0:06");
    expect(unknownHtml).toContain('data-audio-playing="false"');
    expect(unknownHtml).toContain('role="slider"');

    // 2. 実尺 15 秒が判明したら 0:00 / 0:15 を表示
    const knownHtml = renderToStaticMarkup(
      createElement(AudioAssetPreviewBar, {
        entry: audioEntry,
        active: true,
        sourceUrl:
          "http://127.0.0.1:41234/0123456789abcdef0123456789abcdef/library-media/entry_voice",
        initialDurationSec: 15,
      }),
    );
    expect(knownHtml).toContain("0:00 / 0:15");
    expect(knownHtml).toContain('aria-valuemax="15"');
    expect(formatPreviewSeconds(null)).toBe("--:--");
    expect(formatPreviewSeconds(15)).toBe("0:15");

    // 3. 再生失敗／デバイス不在時は role="alert" を表示し data-audio-playing="false" を維持
    const errHtml = renderToStaticMarkup(
      createElement(AudioAssetPreviewBar, {
        entry: audioEntry,
        active: true,
        useNativeAudio: true,
        initialError: "出力デバイスが見つかりません",
      }),
    );
    expect(errHtml).toContain('role="alert"');
    expect(errHtml).toContain("出力デバイスが見つかりません");
    expect(errHtml).toContain('data-audio-playing="false"');
    expect(errHtml).not.toContain("実音源を再生中");
    expect(errHtml).not.toContain("プレビュー音を再生中");

    // 4. URL 判定（非 HTTP/media スキームを拒否）
    expect(isPlayableAudioUrl("file:///etc/passwd")).toBe(false);
    expect(
      isPlayableAudioUrl(
        "http://127.0.0.1:41234/0123456789abcdef0123456789abcdef/library-media/e1",
      ),
    ).toBe(true);
    expect(isPlayableAudioUrl("shitateya-media://localhost/library-media/e1")).toBe(true);
  });

  it("シナリオ 4: キャッシュ動画再生中の裏側フレーム停止・シーク暴走防止・古い再生位置無視が守られる", () => {
    expect(
      shouldSuppressLiveFrameFetch({
        isTauriDesktop: true,
        segmentVideoActive: true,
        activeSegmentHash: "seg_ok",
        failedSegmentHashes: new Set(),
        activeSlotReadyState: 3,
        isPlaying: true,
      }),
    ).toBe(true);
    expect(
      shouldSuppressLiveFrameFetch({
        isTauriDesktop: true,
        segmentVideoActive: true,
        activeSegmentHash: "seg_bad",
        failedSegmentHashes: new Set(["seg_bad"]),
        activeSlotReadyState: 3,
        isPlaying: true,
      }),
    ).toBe(false);

    expect(VIDEO_PLAYBACK_DRIFT_THRESHOLD_SEC).toBeGreaterThanOrEqual(0.2);
    expect(VIDEO_SEEK_COOLDOWN_MS).toBeGreaterThanOrEqual(400);
    expect(
      evaluateVideoSlotSeek({
        readyState: 0,
        seeking: false,
        currentTimeSec: 0,
        targetLocalSec: 1.5,
        lastSeekAtMs: 0,
        nowMs: 1_000,
        isInitialBind: true,
      }),
    ).toEqual({ shouldSeek: false, deferUntilMetadata: true, targetSec: 1.5 });
    expect(
      evaluateVideoSlotSeek({
        readyState: 3,
        seeking: true,
        currentTimeSec: 1.0,
        targetLocalSec: 2.0,
        lastSeekAtMs: 0,
        nowMs: 1_000,
        isInitialBind: false,
      }).shouldSeek,
    ).toBe(false);
    expect(
      evaluateVideoSlotSeek({
        readyState: 3,
        seeking: false,
        currentTimeSec: 1.0,
        targetLocalSec: 1.15,
        lastSeekAtMs: 0,
        nowMs: 2_000,
        isInitialBind: false,
      }).shouldSeek,
    ).toBe(false);
    expect(
      evaluateVideoSlotSeek({
        readyState: 3,
        seeking: false,
        currentTimeSec: 1.0,
        targetLocalSec: 1.35,
        lastSeekAtMs: 1_800,
        nowMs: 2_000,
        isInitialBind: false,
      }).shouldSeek,
    ).toBe(false);
    expect(
      evaluateVideoSlotSeek({
        readyState: 3,
        seeking: false,
        currentTimeSec: 1.0,
        targetLocalSec: 1.35,
        lastSeekAtMs: 1_500,
        nowMs: 2_000,
        isInitialBind: false,
      }).shouldSeek,
    ).toBe(true);

    expect(
      shouldAcceptNativeAudioPosition({
        statusMode: "timeline",
        statusIsPlaying: true,
        statusGeneration: 2,
        expectedGeneration: 3,
        nowMs: 1_000,
        seekGuardUntilMs: 500,
      }),
    ).toBe(false);
    expect(
      shouldAcceptNativeAudioPosition({
        statusMode: "timeline",
        statusIsPlaying: true,
        statusGeneration: 3,
        expectedGeneration: 3,
        nowMs: 400,
        seekGuardUntilMs: 500,
      }),
    ).toBe(false);
    expect(
      shouldAcceptNativeAudioPosition({
        statusMode: "timeline",
        statusIsPlaying: true,
        statusGeneration: 3,
        expectedGeneration: 3,
        nowMs: 600,
        seekGuardUntilMs: 500,
      }),
    ).toBe(true);
  });

  it("シナリオ 3: デスクトップ音声失敗時は偽メーターを出さず、Web Audio も resume 失敗を通知する", async () => {
    const timeline: TimelineSnapshotDto_Serialize = {
      projectId: "proj_988",
      revision: 1,
      width: 1280,
      height: 720,
      fps: 30,
      totalDurationMs: 10_000,
      activeMixPreset: "full_mix",
      audibleTrackIds: ["a1"],
      tracks: [
        {
          id: "a1",
          name: "Voice",
          kind: "audio_bgm",
          visible: true,
          muted: false,
          solo: false,
          volumeDb: 0,
          clips: [
            {
              id: "c1",
              name: "TK_voice.wav",
              sourcePath: "/tmp/TK_voice.wav",
              startMs: 0,
              durationMs: 10_000,
              sourceInMs: 0,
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
      ],
      duckingRules: [],
    };

    const suppressed = computeLiveAudioMeters({
      timeline,
      mediaAssets: [],
      playheadMs: 1_000,
      isPlaying: true,
      mixerState: INITIAL_AUDIO_MIXER_STATE,
      liveEngineMeter: {
        peakLeft: 0,
        peakRight: 0,
        clipping: false,
        revision: 1,
        active: false,
      },
      suppressFallbackMeter: true,
    });
    expect(suppressed.master.left).toBe(0);
    expect(suppressed.master.right).toBe(0);
    expect(suppressed.tracks.a1.left).toBe(0);

    const errors: Array<string | null> = [];
    const meters: boolean[] = [];
    const engine = createTimelineWebAudioEngine({
      createAudioContext: () =>
        ({
          state: "suspended",
          currentTime: 0,
          destination: {},
          createGain: () => ({
            gain: { value: 1, setTargetAtTime: () => undefined },
            connect: () => undefined,
            disconnect: () => undefined,
          }),
          resume: async () => {
            throw new Error("AudioContext blocked");
          },
          close: async () => undefined,
        }) as unknown as AudioContext,
      onError: (msg) => errors.push(msg),
      onMeterUpdate: (m) => meters.push(m.active),
    });
    await engine.resume();
    expect(errors.some((e) => e?.includes("AudioContext blocked"))).toBe(true);
    expect(meters).toContain(false);
    engine.dispose();
  });
});
