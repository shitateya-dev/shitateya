import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  computeFaderGainFromPointerY,
  computePanFromPointerDelta,
  computeVuLitSegmentCount,
  FairlightMixerConsole,
  VU_LED_SEGMENT_COUNT,
} from "../features/audio/FairlightMixerConsole";
import {
  clearAllMixerSolos,
  computeConstantPowerPanGains,
  createDefaultFairlightMixerState,
  dbToFaderRatio,
  evaluateFairlightMixer,
  faderRatioToDb,
  resetBusGainToUnity,
  resetTrackGainToUnity,
  snapMixerGainDb,
  toggleBusMute,
  toggleTrackMute,
  toggleTrackSolo,
  updateBusStrip,
  updateSidechainDucking,
  updateTrackStrip,
} from "../features/audio/fairlightMixerModel";

describe("Fairlight マルチトラック・ミキサーコンソール＆サブバスルーティング 利用者シナリオ (Issue #88)", () => {
  it("シナリオ 1: Solo 排他優先・Mute・定電力パン L/R 計算（-3dB パンロー）・0dB デテント・サブバス経由 Master 合算ゲイン検証", () => {
    // 0 dB デテントスナップ & フェーダー対数テーパー往復
    expect(snapMixerGainDb(0.35)).toBe(0);
    expect(snapMixerGainDb(-0.45)).toBe(0);
    expect(snapMixerGainDb(2.4)).toBe(2.4);
    expect(snapMixerGainDb(-72)).toBe(-60);
    expect(snapMixerGainDb(24)).toBe(12);
    expect(dbToFaderRatio(0)).toBeCloseTo(0.75, 5);
    expect(faderRatioToDb(0.75)).toBe(0);
    expect(faderRatioToDb(dbToFaderRatio(-12), false)).toBeCloseTo(-12, 1);
    expect(faderRatioToDb(dbToFaderRatio(6), false)).toBeCloseTo(6, 1);

    // -3 dB 定電力パンロー: 中央は L/R 各 -3.01 dB (0.7071)、左右端は 0 dB / -∞、全角度で L^2 + R^2 === 1.0
    const panCenter = computeConstantPowerPanGains(0);
    expect(panCenter.left).toBeCloseTo(Math.SQRT1_2, 5);
    expect(panCenter.right).toBeCloseTo(Math.SQRT1_2, 5);
    expect(panCenter.leftDb).toBeCloseTo(-3.0103, 2);
    expect(panCenter.rightDb).toBeCloseTo(-3.0103, 2);
    expect(panCenter.left ** 2 + panCenter.right ** 2).toBeCloseTo(1.0, 6);

    const panHardLeft = computeConstantPowerPanGains(-100);
    expect(panHardLeft.left).toBeCloseTo(1.0, 6);
    expect(panHardLeft.right).toBe(0);
    expect(panHardLeft.rightDb).toBe(Number.NEGATIVE_INFINITY);

    const panHardRight = computeConstantPowerPanGains(100);
    expect(panHardRight.left).toBe(0);
    expect(panHardRight.right).toBeCloseTo(1.0, 6);

    for (const pan of [-75, -35, 15, 60]) {
      const gains = computeConstantPowerPanGains(pan);
      expect(gains.left ** 2 + gains.right ** 2).toBeCloseTo(1.0, 6);
    }

    // 2 トラック（A1: Dialogue, A3: BGM）を等レベル (-18 dBFS, gain 0 dB, pan 0) で合算 → Master は +3.01 dB (-14.99 dBFS)
    let state = createDefaultFairlightMixerState();
    state = updateTrackStrip(state, "a1", { gainDb: 0, pan: 0, outputBus: "dialogue" });
    state = updateTrackStrip(state, "a2", { gainDb: 0, pan: 0, outputBus: "dialogue" });
    state = updateTrackStrip(state, "a3", { gainDb: 0, pan: 0, outputBus: "bgm" });
    state = updateTrackStrip(state, "a4", { gainDb: 0, pan: -100, outputBus: "sfx" });

    const twoTrackEval = evaluateFairlightMixer(state, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -18, a3: -18 },
    });
    expect(twoTrackEval.buses.dialogue.telemetry.combinedLevelDb).toBeCloseTo(-18, 1);
    expect(twoTrackEval.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-18, 1);
    expect(twoTrackEval.buses.master.telemetry.combinedLevelDb).toBeCloseTo(-14.99, 1);
    expect(twoTrackEval.buses.master.telemetry.momentaryLufs).toBeCloseTo(-15.6, 1);
    expect(twoTrackEval.fxSends.reverbLinear).toBeGreaterThan(0);

    // サブバスフェーダー (+6 dB on Dialogue) が Master 合算ゲインへ反映され、0 dB リセットで復帰する
    const boostedDialogue = updateBusStrip(state, "dialogue", { gainDb: 6 });
    const boostedEval = evaluateFairlightMixer(boostedDialogue, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -18 },
    });
    expect(boostedEval.buses.dialogue.telemetry.combinedLevelDb).toBeCloseTo(-12, 1);
    expect(boostedEval.buses.master.telemetry.combinedLevelDb).toBeCloseTo(-12, 1);

    const resetDialogue = resetBusGainToUnity(boostedDialogue, "dialogue");
    expect(resetDialogue.buses.dialogue.gainDb).toBe(0);

    // Mute: A3 をミュートすると BGM バスと Master から A3 が消える
    const mutedA3 = toggleTrackMute(state, "a3");
    const mutedA3Eval = evaluateFairlightMixer(mutedA3, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -18, a3: -12 },
    });
    expect(mutedA3Eval.tracks.a3.effectiveMuted).toBe(true);
    expect(mutedA3Eval.tracks.a3.muteReason).toBe("muted");
    expect(mutedA3Eval.buses.bgm.telemetry.silent).toBe(true);
    expect(mutedA3Eval.buses.master.telemetry.combinedLevelDb).toBeCloseTo(-18, 1);

    // Solo 排他優先: A4 (SFX, Hard Left -100) のみ Solo にすると、非 Solo の A1/A2/A3 はミュートされ Master は L 側のみ出力
    const soloA4 = toggleTrackSolo(state, "a4");
    const soloA4Eval = evaluateFairlightMixer(soloA4, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -12, a2: -14, a3: -10, a4: -16 },
    });
    expect(soloA4Eval.hasSoloedTrack).toBe(true);
    expect(soloA4Eval.tracks.a4.effectiveMuted).toBe(false);
    expect(soloA4Eval.tracks.a1.effectiveMuted).toBe(true);
    expect(soloA4Eval.tracks.a1.muteReason).toBe("solo_other");
    expect(soloA4Eval.tracks.a3.effectiveMuted).toBe(true);
    expect(soloA4Eval.buses.dialogue.telemetry.silent).toBe(true);
    expect(soloA4Eval.buses.bgm.telemetry.silent).toBe(true);
    expect(soloA4Eval.buses.sfx.telemetry.leftDb).toBeCloseTo(-16, 1);
    expect(soloA4Eval.buses.sfx.telemetry.rightDb).toBe(Number.NEGATIVE_INFINITY);
    expect(soloA4Eval.buses.master.telemetry.leftDb).toBeCloseTo(-16, 1);
    expect(soloA4Eval.buses.master.telemetry.rightDb).toBe(Number.NEGATIVE_INFINITY);

    // 複数 Solo（A4 + A1）で両方が出力され、Solo 解除で全トラックが復帰する
    const dualSolo = toggleTrackSolo(soloA4, "a1");
    const dualSoloEval = evaluateFairlightMixer(dualSolo, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -16, a3: -10, a4: -16 },
    });
    expect(dualSoloEval.tracks.a1.effectiveMuted).toBe(false);
    expect(dualSoloEval.tracks.a4.effectiveMuted).toBe(false);
    expect(dualSoloEval.tracks.a3.effectiveMuted).toBe(true);
    expect(dualSoloEval.buses.bgm.telemetry.silent).toBe(true);
    expect(dualSoloEval.buses.master.telemetry.combinedLevelDb).toBeCloseTo(-12.99, 1);

    const clearedSolo = clearAllMixerSolos(dualSolo);
    const clearedEval = evaluateFairlightMixer(clearedSolo, {
      isPlaying: true,
      trackInputLevelsDb: { a3: -14 },
    });
    expect(clearedEval.hasSoloedTrack).toBe(false);
    expect(clearedEval.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-14, 1);

    // サブバス Mute で配下トラックの Master 送出を遮断、DSP バイパスでオフセット無効化、トラック 0 dB リセット
    const mutedDialogueBus = toggleBusMute(state, "dialogue");
    const mutedBusEval = evaluateFairlightMixer(mutedDialogueBus, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -12 },
    });
    expect(mutedBusEval.buses.dialogue.effectiveMuted).toBe(true);
    expect(mutedBusEval.buses.master.telemetry.silent).toBe(true);

    const withDspBoost = updateTrackStrip(state, "a1", {
      gainDb: -4,
      dspGainOffsetDb: 6,
      dspBypassed: false,
    });
    const dspActiveEval = evaluateFairlightMixer(withDspBoost, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -20 },
    });
    const dspBypassEval = evaluateFairlightMixer(
      updateTrackStrip(withDspBoost, "a1", { dspBypassed: true }),
      {
        isPlaying: true,
        trackInputLevelsDb: { a1: -20 },
      },
    );
    expect(dspActiveEval.tracks.a1.telemetry.combinedLevelDb).toBeCloseTo(-18, 1);
    expect(dspBypassEval.tracks.a1.telemetry.combinedLevelDb).toBeCloseTo(-24, 1);
    expect(resetTrackGainToUnity(withDspBoost, "a1").tracks[0].gainDb).toBe(0);
  });

  it("シナリオ 2: Dialogue バス発話時の BGM バス自動サイドチェインダッキング減衰計算検証", () => {
    let state = createDefaultFairlightMixerState();
    state = updateTrackStrip(state, "a1", { gainDb: 0, pan: 0, outputBus: "dialogue" });
    state = updateTrackStrip(state, "a3", { gainDb: 0, pan: 0, outputBus: "bgm" });

    // ダッキング無効時は Dialogue が大きく発話していても BGM バスは減衰しない
    const disabledEval = evaluateFairlightMixer(state, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -12, a3: -14 },
    });
    expect(disabledEval.ducking.enabled).toBe(false);
    expect(disabledEval.ducking.gainReductionDb).toBe(0);
    expect(disabledEval.buses.bgm.duckingActive).toBe(false);
    expect(disabledEval.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-14, 1);

    // ダッキング有効化 (Dialogue -> BGM, threshold -24 dB, ratio 4:1, maxReduction 12 dB)
    const duckingState = updateSidechainDucking(state, {
      enabled: true,
      triggerBus: "dialogue",
      targetBus: "bgm",
      thresholdDb: -24,
      ratio: 4,
      maxReductionDb: 12,
    });

    // 1) Dialogue がスレッショルド未満 (-30 dBFS) ならダッキング未発動 (0 dB 減衰)
    const belowThresholdEval = evaluateFairlightMixer(duckingState, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -30, a3: -14 },
    });
    expect(belowThresholdEval.ducking.active).toBe(false);
    expect(belowThresholdEval.ducking.gainReductionDb).toBe(0);
    expect(belowThresholdEval.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-14, 1);

    // 2) Dialogue 発話 (-12 dBFS = 閾値 +12 dB 超過, 4:1) → BGM バスへ -9.0 dB 減衰 (-14 -> -23 dBFS)
    const activeDuckEval = evaluateFairlightMixer(duckingState, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -12, a3: -14 },
    });
    expect(activeDuckEval.ducking.active).toBe(true);
    expect(activeDuckEval.ducking.gainReductionDb).toBeCloseTo(9.0, 2);
    expect(activeDuckEval.buses.bgm.duckingActive).toBe(true);
    expect(activeDuckEval.buses.bgm.preDuckingLevelDb).toBeCloseTo(-14, 1);
    expect(activeDuckEval.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-23, 1);
    // Master 出力もダッキング後の BGM (-23 dBFS) + Dialogue (-12 dBFS) で合算される
    expect(activeDuckEval.buses.master.telemetry.combinedLevelDb).toBeLessThan(
      disabledEval.buses.master.telemetry.combinedLevelDb,
    );

    // 3) Dialogue が大音量 (-2 dBFS = +22 dB 超過) でも最大減衰上限 (12.0 dB) で頭打ち保護
    const cappedDuckEval = evaluateFairlightMixer(duckingState, {
      isPlaying: true,
      trackInputLevelsDb: { a1: -2, a3: -14 },
    });
    expect(cappedDuckEval.ducking.gainReductionDb).toBeCloseTo(12.0, 2);
    expect(cappedDuckEval.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-26, 1);

    // 4) Dialogue トラックがミュートされるとトリガーが途絶え、BGM ダッキングが自動解除される
    const mutedDialogueEval = evaluateFairlightMixer(toggleTrackMute(duckingState, "a1"), {
      isPlaying: true,
      trackInputLevelsDb: { a1: -10, a3: -14 },
    });
    expect(mutedDialogueEval.ducking.active).toBe(false);
    expect(mutedDialogueEval.ducking.gainReductionDb).toBe(0);
    expect(mutedDialogueEval.buses.bgm.telemetry.combinedLevelDb).toBeCloseTo(-14, 1);

    // 5) 停止中 (isPlaying: false) は減衰 0 dB・全メーター 0% 消灯
    const stoppedEval = evaluateFairlightMixer(duckingState, {
      isPlaying: false,
      trackInputLevelsDb: { a1: -10, a3: -14 },
    });
    expect(stoppedEval.ducking.gainReductionDb).toBe(0);
    expect(stoppedEval.buses.bgm.telemetry.silent).toBe(true);
    expect(stoppedEval.buses.master.telemetry.vuRatioLeft).toBe(0);
    expect(stoppedEval.buses.master.telemetry.vuRatioRight).toBe(0);
  });

  it("シナリオ 3: FairlightMixerConsole の複数トラック＋サブバス＋Master 描画・操作変換・無音/停止時 0% 消灯の SSR 確認", () => {
    // ポインタ操作変換: フェーダー 0 dB デテント位置 (上から 25%) → 0.0 dB、最上部 → +12 dB、最下部 → -60 dB
    const faderRect = { top: 0, height: 200 };
    expect(computeFaderGainFromPointerY(50, faderRect)).toBe(0);
    expect(computeFaderGainFromPointerY(0, faderRect)).toBe(12);
    expect(computeFaderGainFromPointerY(200, faderRect)).toBe(-60);

    // パン操作変換 & LED セグメント数算出
    expect(computePanFromPointerDelta(0, 30, 0)).toBeGreaterThan(0);
    expect(computePanFromPointerDelta(0, -30, 0)).toBeLessThan(0);
    expect(computePanFromPointerDelta(0, 1, 0)).toBe(0); // 中央スナップ
    expect(computeVuLitSegmentCount(0)).toBe(0);
    expect(computeVuLitSegmentCount(1)).toBe(VU_LED_SEGMENT_COUNT);

    const defaultState = createDefaultFairlightMixerState();

    // 1) 停止状態 (isPlaying: false) では入力レベルがあっても全ストリップの LED VU メーターが 0% 消灯
    const stoppedHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: defaultState,
        isPlaying: false,
        trackInputLevelsDb: { a1: -10, a2: -14, a3: -12, a4: -16 },
      }),
    );
    expect(stoppedHtml).toContain('data-testid="fairlight-mixer-console"');
    expect(stoppedHtml).toContain('data-playing="false"');
    expect(stoppedHtml).toContain("停止中・無音");
    for (const trackId of ["a1", "a2", "a3", "a4"]) {
      expect(stoppedHtml).toContain(`data-testid="mixer-track-strip-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-fader-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-pan-dial-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-mute-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-solo-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-bus-select-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-send-reverb-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-send-delay-${trackId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-dsp-bypass-${trackId}"`);
    }
    for (const busId of ["dialogue", "bgm", "sfx", "master"]) {
      expect(stoppedHtml).toContain(`data-testid="mixer-bus-strip-${busId}"`);
      expect(stoppedHtml).toContain(`data-testid="mixer-vu-meter-${busId}"`);
    }
    expect(stoppedHtml).toContain('data-testid="fairlight-mixer-ducking-toggle"');
    expect(stoppedHtml).toContain('data-testid="mixer-master-lufs"');
    expect(stoppedHtml).not.toContain('data-led-lit="true"');

    // 2) 再生中でも無音 (入力未指定 / -Infinity) なら 0% 消灯を維持
    const silentPlayingHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: defaultState,
        isPlaying: true,
        trackInputLevelsDb: {},
      }),
    );
    expect(silentPlayingHtml).toContain('data-playing="true"');
    expect(silentPlayingHtml).not.toContain('data-led-lit="true"');

    // 3) 再生中 + Dialogue 発話 & BGM 再生 + 自動ダッキング有効で、LED 点灯と DUCK 減衰バッジが描画される
    const duckingActiveState = updateSidechainDucking(
      updateTrackStrip(defaultState, "a3", { gainDb: 0 }),
      {
        enabled: true,
        thresholdDb: -24,
        ratio: 4,
        maxReductionDb: 12,
      },
    );
    const activeHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: duckingActiveState,
        isPlaying: true,
        trackInputLevelsDb: { a1: -12, a3: -14 },
      }),
    );
    expect(activeHtml).toContain('data-ducking-enabled="true"');
    expect(activeHtml).toContain('data-ducking-active="true"');
    expect(activeHtml).toContain('data-testid="mixer-bus-ducking-badge-bgm"');
    expect(activeHtml).toContain("DUCK -9.0 dB");
    expect(activeHtml).toContain('data-led-lit="true"');
    // 無音の A4 トラックは再生中でも 0% 消灯のまま
    expect(activeHtml).toContain(
      'data-testid="mixer-vu-meter-a4" data-vu-left-lit="0" data-vu-right-lit="0" data-vu-left-pct="0" data-vu-right-pct="0" data-silent="true"',
    );

    // 4) Solo 状態では非 Solo トラックに data-solo-muted="true" が反映される
    const soloHtml = renderToStaticMarkup(
      createElement(FairlightMixerConsole, {
        state: toggleTrackSolo(defaultState, "a1"),
        isPlaying: true,
        trackInputLevelsDb: { a1: -12, a3: -12 },
      }),
    );
    expect(soloHtml).toContain(
      'data-testid="mixer-track-strip-a3" data-strip-kind="track" data-track-id="a3" data-output-bus="bgm" data-effective-muted="true" data-solo-muted="true"',
    );
  });
});
