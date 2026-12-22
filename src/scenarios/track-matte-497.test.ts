import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioStateController } from "../app/useStudioState";
import { TrackMattePanel } from "../features/timeline/TrackMattePanel";
import { TrackMatteStudioModal } from "../features/timeline/TrackMatteStudioModal";
import {
  applyTrackMatteToRgbaBuffer,
  collectHiddenTrackMatteSourceIds,
  validateClipTrackMatteSpec,
} from "../features/timeline/trackMatteMath";
import {
  clipTrackMatteDtoToSpec,
  clipTrackMatteSpecToDto,
  getTrackMatteState,
  trackMatteStoreActions,
} from "../features/timeline/trackMatteStore";
import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../generated/bindings";

function makeClip(
  id: string,
  name: string,
  sourcePath: string,
  startMs: number,
  durationMs: number,
): TimelineClipDto_Serialize {
  return {
    id,
    name,
    sourcePath,
    startMs,
    durationMs,
    sourceInMs: 0,
    transform: {
      zoom: 1,
      panX: 0,
      panY: 0,
      rotationDeg: 0,
      opacity: 1,
      cropX: 0,
      cropY: 0,
      cropWidth: 1,
      cropHeight: 1,
    },
    adjustment: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      highlights: 0,
      shadows: 0,
    },
    transitionIn: null,
    keyframes: [],
    effects: [],
    volumeDb: 0,
    audioGainDb: 0,
    muted: false,
    fadeInMs: 0,
    fadeOutMs: 0,
  };
}

function makeMockTimeline(): TimelineSnapshotDto_Serialize {
  return {
    projectId: "proj_497",
    width: 1280,
    height: 720,
    fps: 30,
    totalDurationMs: 4000,
    activeMixPreset: "full_mix",
    audibleTrackIds: ["a_bgm"],
    tracks: [
      {
        id: "v1",
        name: "Video 1",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [makeClip("clip_fill_1", "風景カット", "/tmp/landscape.png", 0, 4000)],
        subtitleCues: [],
      },
      {
        id: "v2",
        name: "Video 2",
        kind: "video",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [makeClip("clip_matte_1", "動く題字", "/tmp/title.png", 500, 3000)],
        subtitleCues: [],
      },
      {
        id: "a_bgm",
        name: "BGM",
        kind: "audio_bgm",
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [makeClip("clip_bgm_1", "メインBGM", "/tmp/bgm.wav", 0, 4000)],
        subtitleCues: [],
      },
    ],
    duckingRules: [],
    revision: 1,
  };
}

function makeMockStudio(timeline: TimelineSnapshotDto_Serialize): StudioStateController {
  return {
    timeline,
    project: null,
    playheadMs: 1200,
    selectedClipId: "clip_fill_1",
    loadedImages: new Map(),
    setPlayheadMs: vi.fn(),
  } as unknown as StudioStateController;
}

describe("Issue #497: 動く文字・図形のトラックマット＆アルファ反転シナリオ", () => {
  beforeEach(() => {
    trackMatteStoreActions.reset();
    trackMatteStoreActions.setIpcBridge(null);
  });

  afterEach(() => {
    trackMatteStoreActions.reset();
    trackMatteStoreActions.setIpcBridge(null);
  });

  it("シナリオ 1: 半透明エッジを保った通常アルファマットと反転アルファマット・時間外挙動を実画素レベルで一致評価する", () => {
    const matte = new Uint8ClampedArray([
      255, 0, 220, 255, 255, 0, 220, 128, 255, 0, 220, 64, 0, 0, 0, 0,
    ]);

    const fillAlpha = new Uint8ClampedArray([
      220, 160, 50, 255, 220, 160, 50, 255, 220, 160, 50, 255, 220, 160, 50, 255,
    ]);
    applyTrackMatteToRgbaBuffer(
      fillAlpha,
      matte,
      4,
      1,
      {
        matteClipId: "clip_matte_1",
        mode: "alpha",
        hideMatteSource: true,
        featherPx: 0,
        enabled: true,
      },
      1,
    );
    expect(fillAlpha[3]).toBe(255);
    expect(fillAlpha[7]).toBe(128);
    expect(fillAlpha[11]).toBe(64);
    expect(fillAlpha[15]).toBe(0);
    expect(fillAlpha[12]).toBe(0);

    const fillInverted = new Uint8ClampedArray([
      220, 160, 50, 255, 220, 160, 50, 255, 220, 160, 50, 255, 220, 160, 50, 255,
    ]);
    applyTrackMatteToRgbaBuffer(
      fillInverted,
      matte,
      4,
      1,
      {
        matteClipId: "clip_matte_1",
        mode: "alpha_inverted",
        hideMatteSource: true,
        featherPx: 0,
        enabled: true,
      },
      1,
    );
    expect(fillInverted[3]).toBe(0);
    expect(fillInverted[7]).toBe(127);
    expect(fillInverted[11]).toBe(191);
    expect(fillInverted[15]).toBe(255);

    const outSpanNormal = new Uint8ClampedArray([200, 150, 40, 255]);
    applyTrackMatteToRgbaBuffer(outSpanNormal, null, 1, 1, {
      matteClipId: "clip_matte_1",
      mode: "alpha",
      hideMatteSource: true,
      featherPx: 0,
      enabled: true,
    });
    expect(outSpanNormal[3]).toBe(0);

    const outSpanInv = new Uint8ClampedArray([200, 150, 40, 255]);
    applyTrackMatteToRgbaBuffer(outSpanInv, null, 1, 1, {
      matteClipId: "clip_matte_1",
      mode: "alpha_inverted",
      hideMatteSource: true,
      featherPx: 0,
      enabled: true,
    });
    expect(outSpanInv[3]).toBe(255);
  });

  it("シナリオ 2: サイドバー入口と広画面スタジオでマット源設定・反転・フェザー・解除を行い内部 ID を露出せず DTO 往復一致する", () => {
    const timeline = makeMockTimeline();
    const studio = makeMockStudio(timeline);
    const setClipTrackMatteMock = vi.fn().mockResolvedValue(undefined);
    trackMatteStoreActions.setIpcBridge({ setClipTrackMatte: setClipTrackMatteMock });

    const panelHtmlBefore = renderToStaticMarkup(
      createElement(TrackMattePanel, { studio, selectedClip: timeline.tracks[0].clips[0] }),
    );
    expect(panelHtmlBefore).toContain("トラックマット（型抜き・反転）");
    expect(panelHtmlBefore).toContain("広画面でトラックマットスタジオを開く");

    trackMatteStoreActions.openStudioModal("clip_fill_1");
    expect(
      trackMatteStoreActions.setClipTrackMatte(
        "clip_fill_1",
        {
          matteClipId: "clip_matte_1",
          mode: "alpha",
          hideMatteSource: true,
          featherPx: 0,
          enabled: true,
        },
        timeline,
      ),
    ).toBe(true);
    expect(
      collectHiddenTrackMatteSourceIds(getTrackMatteState().clipMattes).has("clip_matte_1"),
    ).toBe(true);

    // アルファ反転＋フェザー 6px へ更新 & DTO ラウンドトリップ検証
    expect(
      trackMatteStoreActions.setClipTrackMatte(
        "clip_fill_1",
        {
          matteClipId: "clip_matte_1",
          mode: "alpha_inverted",
          hideMatteSource: true,
          featherPx: 6,
          enabled: true,
        },
        timeline,
      ),
    ).toBe(true);
    const active = getTrackMatteState().clipMattes.clip_fill_1;
    expect(active).toBeDefined();
    if (active) {
      expect(clipTrackMatteDtoToSpec(clipTrackMatteSpecToDto(active))).toEqual(active);
    }

    const modalHtml = renderToStaticMarkup(createElement(TrackMatteStudioModal, { studio }));
    // 可視テキストからタグ・value属性を除いた領域に内部 ID が露出せず、自然な日本語名が表示される
    const visibleText = modalHtml.replace(/<[^>]+>/g, " ");
    expect(visibleText).not.toMatch(/\b(?:clip_fill_1|clip_matte_1|clip_bgm_1)\b/);
    expect(visibleText).toContain("風景カット");
    expect(visibleText).toContain("動く題字");
    expect(visibleText).not.toContain("メインBGM");
    expect(visibleText).toContain("アルファ反転");
    expect(visibleText).toContain("6.0px");

    // 解除で元映像へ復帰
    trackMatteStoreActions.setClipTrackMatte("clip_fill_1", null, timeline);
    expect(getTrackMatteState().clipMattes.clip_fill_1).toBeUndefined();
    expect(collectHiddenTrackMatteSourceIds(getTrackMatteState().clipMattes).size).toBe(0);
    expect(setClipTrackMatteMock).toHaveBeenLastCalledWith("clip_fill_1", null);
  });

  it("シナリオ 3（負の検証）: 自己参照・音声参照・循環参照・範囲外フェザーを明確な日本語エラーで拒否する", () => {
    const timeline = makeMockTimeline();

    const selfRef = validateClipTrackMatteSpec(
      timeline,
      "clip_fill_1",
      {
        matteClipId: "clip_fill_1",
        mode: "alpha",
        hideMatteSource: true,
        featherPx: 0,
        enabled: true,
      },
      {},
    );
    expect(selfRef.ok).toBe(false);
    expect(selfRef.error).toContain("自分");

    const audioRef = validateClipTrackMatteSpec(
      timeline,
      "clip_fill_1",
      {
        matteClipId: "clip_bgm_1",
        mode: "alpha",
        hideMatteSource: true,
        featherPx: 0,
        enabled: true,
      },
      {},
    );
    expect(audioRef.ok).toBe(false);
    expect(audioRef.error).toContain("音声");

    const badFeather = validateClipTrackMatteSpec(
      timeline,
      "clip_fill_1",
      {
        matteClipId: "clip_matte_1",
        mode: "alpha",
        hideMatteSource: true,
        featherPx: 99,
        enabled: true,
      },
      {},
    );
    expect(badFeather.ok).toBe(false);

    expect(
      trackMatteStoreActions.setClipTrackMatte(
        "clip_fill_1",
        {
          matteClipId: "clip_matte_1",
          mode: "alpha",
          hideMatteSource: true,
          featherPx: 0,
          enabled: true,
        },
        timeline,
      ),
    ).toBe(true);
    expect(
      trackMatteStoreActions.setClipTrackMatte(
        "clip_matte_1",
        {
          matteClipId: "clip_fill_1",
          mode: "alpha",
          hideMatteSource: true,
          featherPx: 0,
          enabled: true,
        },
        timeline,
      ),
    ).toBe(false);
    expect(getTrackMatteState().lastError).toContain("循環");
  });
});
