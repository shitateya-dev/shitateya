import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import { applyFairlightPreset } from "../features/audio/audioDspTypes";
import {
  FAIRLIGHT_WORKSPACE_VIEWS,
  FairlightRackPanel,
  inferSelectedMixerStripId,
  resolveFairlightMixerInputLevels,
  syncFairlightMixerTracks,
} from "../features/audio/FairlightRackPanel";
import {
  createDefaultFairlightMixerState,
  type MixerChannelStripState,
  updateSidechainDucking,
  updateTrackStrip,
} from "../features/audio/fairlightMixerModel";

describe("Fairlight マルチトラック・ミキサーコンソール Audio ワークスペース統合 利用者シナリオ (Issue #88)", () => {
  it("シナリオ 1: 既定表示の DSP ラックとミキサーコンソール切替タブがヘッダーに描画され、ワンクリック切替先のコンソールへ正しく遷移できる", () => {
    expect(FAIRLIGHT_WORKSPACE_VIEWS.map((view) => view.id)).toEqual(["dsp", "mixer"]);

    // 1. 既定（未指定）では DSP ラック表示を維持し、ヘッダー切替ピルと既存 DSP UI がすべて揃う
    const defaultHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        targetLabel: "A1 ナレーション",
      }),
    );
    expect(defaultHtml).toContain('data-testid="fairlight-rack-panel" data-active-view="dsp"');
    expect(defaultHtml).toContain('data-testid="fairlight-view-switcher"');
    expect(defaultHtml).toContain('data-testid="fairlight-view-tab-dsp"');
    expect(defaultHtml).toContain('data-testid="fairlight-view-tab-mixer"');
    expect(defaultHtml).toContain("DSP ラック");
    expect(defaultHtml).toContain("ミキサーコンソール");
    expect(defaultHtml).toContain(
      'role="tab" aria-selected="true" data-testid="fairlight-view-tab-dsp"',
    );
    expect(defaultHtml).toContain(
      'role="tab" aria-selected="false" data-testid="fairlight-view-tab-mixer"',
    );
    expect(defaultHtml).toContain('data-testid="fairlight-eq-rack"');
    expect(defaultHtml).toContain('data-testid="fairlight-rust-ipc-bar"');
    expect(defaultHtml).not.toContain('data-testid="fairlight-mixer-console"');

    // 2. ミキサーコンソール表示へ切り替えると FairlightMixerConsole が描画され、全トラック・サブバス・Master・自動ダッキングが操作可能になる
    const mixerHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        targetLabel: "A1 ナレーション",
        initialView: "mixer",
      }),
    );
    expect(mixerHtml).toContain('data-testid="fairlight-rack-panel" data-active-view="mixer"');
    expect(mixerHtml).toContain(
      'role="tab" aria-selected="false" data-testid="fairlight-view-tab-dsp"',
    );
    expect(mixerHtml).toContain(
      'role="tab" aria-selected="true" data-testid="fairlight-view-tab-mixer"',
    );
    expect(mixerHtml).toContain('data-testid="fairlight-mixer-view"');
    expect(mixerHtml).toContain('data-testid="fairlight-mixer-console"');
    expect(mixerHtml).toContain('data-testid="fairlight-preview-bar"');
    expect(mixerHtml).toContain('data-testid="fairlight-mixer-ducking-toggle"');
    for (const trackId of ["a1", "a2", "a3", "a4"]) {
      expect(mixerHtml).toContain(`data-testid="mixer-track-strip-${trackId}"`);
    }
    for (const busId of ["dialogue", "bgm", "sfx", "master"]) {
      expect(mixerHtml).toContain(`data-testid="mixer-bus-strip-${busId}"`);
    }
    expect(mixerHtml).not.toContain('data-testid="fairlight-eq-rack"');
    expect(mixerHtml).not.toContain('data-testid="fairlight-rust-ipc-bar"');

    // 3. App の Audio (Fairlight) ワークスペース経由でも切替ピルが組み込まれ、既定の DSP 表示と既存要素が維持される
    const client = createBrowserStudioClient();
    const appAudioHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(appAudioHtml).toContain('data-testid="audio-studio-workspace"');
    expect(appAudioHtml).toContain('data-testid="fairlight-rack-panel" data-active-view="dsp"');
    expect(appAudioHtml).toContain('data-testid="fairlight-view-switcher"');
    expect(appAudioHtml).toContain('data-testid="fairlight-view-tab-mixer"');
    expect(appAudioHtml).toContain("FAIRLIGHT DSP");
  });

  it("シナリオ 2: ミキサーコンソール統合時の再生状態連動（停止/無音時は 0% 消灯・再生中は点灯と自動ダッキング反映）", () => {
    const duckingState = updateSidechainDucking(
      updateTrackStrip(createDefaultFairlightMixerState(), "a3", { gainDb: 0 }),
      {
        enabled: true,
        thresholdDb: -24,
        ratio: 4,
        maxReductionDb: 12,
      },
    );

    // 1. 停止中（isPlaying: false）は入力レベルがあっても全 LED VU メーターおよびヘッダー計器が厳密に 0% 消灯
    const stoppedMixerHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        view: "mixer",
        mixerState: duckingState,
        isPlaying: false,
        trackInputLevelsDb: { a1: -12, a3: -14 },
      }),
    );
    expect(stoppedMixerHtml).toContain('data-playing="false"');
    expect(stoppedMixerHtml).toContain("停止中・無音");
    expect(stoppedMixerHtml).not.toContain('data-led-lit="true"');
    expect(stoppedMixerHtml).toContain(
      'data-testid="fairlight-telemetry-bar" data-meter-active="false"',
    );
    expect(stoppedMixerHtml).toContain(">-∞<");

    // 2. 再生中でも無音（trackInputLevelsDb が空）なら全 LED VU メーターが 0% 消灯のまま
    const silentPlayingHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        view: "mixer",
        mixerState: duckingState,
        isPlaying: true,
        trackInputLevelsDb: {},
      }),
    );
    expect(silentPlayingHtml).toContain('data-playing="true"');
    expect(silentPlayingHtml).not.toContain('data-led-lit="true"');
    expect(silentPlayingHtml).toContain(
      'data-testid="fairlight-telemetry-bar" data-meter-active="false"',
    );

    // 3. 再生中＋Dialogue(-12dBFS) / BGM(-14dBFS) 入力時は LED 点灯・DUCK -9.0 dB 発動・ヘッダー Master 計器連動
    const activePlayingHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        view: "mixer",
        mixerState: duckingState,
        isPlaying: true,
        trackInputLevelsDb: { a1: -12, a3: -14 },
      }),
    );
    expect(activePlayingHtml).toContain('data-playing="true"');
    expect(activePlayingHtml).toContain("再生中");
    expect(activePlayingHtml).toContain('data-led-lit="true"');
    expect(activePlayingHtml).toContain('data-ducking-active="true"');
    expect(activePlayingHtml).toContain("DUCK -9.0 dB");
    expect(activePlayingHtml).toContain(
      'data-testid="fairlight-telemetry-bar" data-meter-active="true"',
    );

    // 4. Web Audio 試聴再生時の音源別ルーティングと停止時無音化ヘルパー検証
    const tracks = duckingState.tracks;
    expect(
      resolveFairlightMixerInputLevels({
        isPlaying: false,
        isPreviewPlaying: false,
        previewSourceId: "vocal_formant",
        liveMeter: { peakDb: -6, rmsDb: -12, gainReductionDb: 2, vuRatio: 0.8, clipping: false },
        inputLevelDb: -12,
        trackInputLevelsDb: { a1: -10 },
        tracks,
      }),
    ).toEqual({});

    expect(
      resolveFairlightMixerInputLevels({
        isPlaying: false,
        isPreviewPlaying: true,
        previewSourceId: "vocal_formant",
        liveMeter: { peakDb: -8, rmsDb: -14, gainReductionDb: 0, vuRatio: 0.7, clipping: false },
        tracks,
      }),
    ).toEqual({ a1: -14 });

    expect(
      resolveFairlightMixerInputLevels({
        isPlaying: false,
        isPreviewPlaying: true,
        previewSourceId: "bgm_beat",
        liveMeter: { peakDb: -9, rmsDb: -15, gainReductionDb: 0, vuRatio: 0.65, clipping: false },
        tracks,
      }),
    ).toEqual({ a3: -15 });

    expect(
      resolveFairlightMixerInputLevels({
        isPlaying: false,
        isPreviewPlaying: true,
        previewSourceId: "noise_test",
        liveMeter: { peakDb: -10, rmsDb: -16, gainReductionDb: 0, vuRatio: 0.6, clipping: false },
        tracks,
      }),
    ).toEqual({ a4: -16 });
  });

  it("シナリオ 3: トラック一覧同期で既存のフェーダー/パン/Solo 調整を保持しつつカスタムトラックを表示し、DSP プリセット連携も維持する", () => {
    const editedBase = updateTrackStrip(createDefaultFairlightMixerState(), "a1", {
      gainDb: 3.5,
      pan: -25,
      solo: true,
      outputBus: "dialogue",
    });

    const incomingTracks: MixerChannelStripState[] = [
      {
        id: "a1",
        name: "A1 主音声（更新後）",
        shortLabel: "A1",
        colorHex: "#4b8df8",
        gainDb: 0,
        pan: 0,
        muted: false,
        solo: false,
        outputBus: "dialogue",
        fxSends: { reverb: 0, delay: 0 },
        dspBypassed: false,
      },
      {
        id: "a5_amb",
        name: "A5 環境音フィールド",
        shortLabel: "A5",
        colorHex: "#9b72cf",
        gainDb: -4.5,
        pan: 15,
        muted: false,
        solo: false,
        outputBus: "sfx",
        fxSends: { reverb: 0.3, delay: 0.1 },
        dspBypassed: false,
      },
    ];

    const synced = syncFairlightMixerTracks(editedBase, incomingTracks);
    expect(synced.tracks).toHaveLength(2);
    // 既存 ID のユーザー操作値 (gainDb/pan/solo) は保持し、名称だけ最新へ同期
    expect(synced.tracks[0].name).toBe("A1 主音声（更新後）");
    expect(synced.tracks[0].gainDb).toBe(3.5);
    expect(synced.tracks[0].pan).toBe(-25);
    expect(synced.tracks[0].solo).toBe(true);
    // 新規トラックはそのまま追加される
    expect(synced.tracks[1].id).toBe("a5_amb");
    expect(synced.tracks[1].gainDb).toBe(-4.5);

    expect(inferSelectedMixerStripId("A5 環境音フィールド", synced.tracks)).toBe("a5_amb");
    expect(inferSelectedMixerStripId("マスターバス (Master Bus)", synced.tracks)).toBe("master");

    const customMixerHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: applyFairlightPreset("podcast_warm"),
        targetLabel: "A5 環境音フィールド",
        view: "mixer",
        mixerTracks: incomingTracks,
      }),
    );
    expect(customMixerHtml).toContain('data-active-preset="podcast_warm"');
    expect(customMixerHtml).toContain('data-testid="mixer-track-strip-a5_amb"');
    expect(customMixerHtml).toContain("A5 環境音フィールド");
    expect(customMixerHtml).toContain("2 TRK / 3 BUS + MASTER");
  });
});
