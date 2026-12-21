import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  applyFairlightPreset,
  BUTTERWORTH_Q,
  createDefaultFairlightChain,
  FAIRLIGHT_PRESETS,
  type FairlightPresetId,
  fromRustAudioDspChainDto,
  resetFairlightChain,
  toRustAudioDspChainDto,
  updateEqBandInChain,
} from "../features/audio/audioDspTypes";
import {
  buildCompressorTransferCurve,
  buildCompressorTransferSvgPath,
  buildEqResponseSvgPaths,
  dbToMeterRatio,
  estimateFairlightTelemetry,
  evaluateAutomationCurve,
  evaluateBandMagnitudeDb,
  evaluateCombinedEqResponse,
  evaluateCompressorTransferDb,
  frequencyToNormalizedX,
  gainReductionToMeterRatio,
  generateLogFrequencyGrid,
  normalizedXToFrequency,
} from "../features/audio/audioEqMath";
import {
  adjustEqBandQByWheel,
  computeEqBandFromPointer,
  FairlightRackPanel,
} from "../features/audio/FairlightRackPanel";
import { FAIRLIGHT_MASTERING_PRESETS } from "../features/audio/loudnessMasteringEngine";

describe("Fairlight 音響 DSP スタジオ UI 利用者シナリオ (Issue #88)", () => {
  it("シナリオ 1: 対数 20Hz〜20kHz 座標変換と 6バンド Parametric EQ（HPF/LowShelf/Peaking/HighShelf/LPF）の合成周波数応答", () => {
    // 対数 20Hz〜20kHz 座標変換（1デケードごとに等間隔: 20 -> 200 -> 2k -> 20k）
    expect(frequencyToNormalizedX(20)).toBeCloseTo(0, 6);
    expect(frequencyToNormalizedX(200)).toBeCloseTo(1 / 3, 4);
    expect(frequencyToNormalizedX(2_000)).toBeCloseTo(2 / 3, 4);
    expect(frequencyToNormalizedX(20_000)).toBeCloseTo(1, 6);
    expect(normalizedXToFrequency(0.5)).toBeCloseTo(Math.sqrt(20 * 20_000), 1);

    const grid = generateLogFrequencyGrid(64);
    expect(grid).toHaveLength(64);
    expect(grid[0]).toBeCloseTo(20, 4);
    expect(grid[grid.length - 1]).toBeCloseTo(20_000, 1);

    // 初期フラット状態では全帯域 0 dB
    let chain = createDefaultFairlightChain();
    const flatSamples = evaluateCombinedEqResponse(chain.eq.bands, [40, 120, 1_000, 4_500, 12_000]);
    for (const s of flatSamples) {
      expect(s.magnitudeDb).toBeCloseTo(0, 4);
    }

    // Band 1: HPF 100Hz を有効化 → 25Hz は大幅減衰し、4kHz はほぼ変化なし
    chain = updateEqBandInChain(chain, 0, {
      enabled: true,
      filterType: "high_pass",
      frequencyHz: 100,
      q: BUTTERWORTH_Q,
    });
    expect(evaluateBandMagnitudeDb(chain.eq.bands[0], 25)).toBeLessThan(-18);
    expect(Math.abs(evaluateBandMagnitudeDb(chain.eq.bands[0], 4_000))).toBeLessThan(0.2);

    // Band 4: Peaking +6 dB @ 1kHz → 1kHz で約 +6 dB、Q を狭めると隣接 500Hz への影響が減少
    const widePeak = updateEqBandInChain(chain, 3, {
      enabled: true,
      filterType: "peaking",
      frequencyHz: 1_000,
      gainDb: 6,
      q: 0.8,
    });
    const narrowPeak = updateEqBandInChain(chain, 3, {
      enabled: true,
      filterType: "peaking",
      frequencyHz: 1_000,
      gainDb: 6,
      q: 4.0,
    });
    expect(evaluateBandMagnitudeDb(widePeak.eq.bands[3], 1_000)).toBeCloseTo(6.0, 1);
    expect(evaluateBandMagnitudeDb(narrowPeak.eq.bands[3], 1_000)).toBeCloseTo(6.0, 1);
    expect(evaluateBandMagnitudeDb(narrowPeak.eq.bands[3], 500)).toBeLessThan(
      evaluateBandMagnitudeDb(widePeak.eq.bands[3], 500),
    );

    // Band 2: LowShelf (+4.5 dB @ 120Hz)、Band 6: HighShelf (+3 dB @ 10kHz) と LPF (3.5kHz)
    let sculpted = updateEqBandInChain(widePeak, 1, {
      enabled: true,
      filterType: "low_shelf",
      frequencyHz: 120,
      gainDb: 4.5,
    });
    sculpted = updateEqBandInChain(sculpted, 5, {
      enabled: true,
      filterType: "high_shelf",
      frequencyHz: 10_000,
      gainDb: 3.0,
    });
    expect(evaluateBandMagnitudeDb(sculpted.eq.bands[1], 40)).toBeGreaterThan(3.5);
    expect(evaluateBandMagnitudeDb(sculpted.eq.bands[5], 16_000)).toBeGreaterThan(2.0);

    const lpfChain = updateEqBandInChain(sculpted, 5, {
      enabled: true,
      filterType: "low_pass",
      frequencyHz: 3_500,
      q: BUTTERWORTH_Q,
    });
    expect(lpfChain.eq.bands[5].gainDb).toBe(0);
    expect(evaluateBandMagnitudeDb(lpfChain.eq.bands[5], 14_000)).toBeLessThan(-18);

    // 合成レスポンス SVG パス生成と、EQ バイパス時の 0 dB フラット復帰
    const combined = evaluateCombinedEqResponse(sculpted.eq.bands, grid);
    const { strokePath, fillPath } = buildEqResponseSvgPaths(combined, 520, 188);
    expect(strokePath.startsWith("M ")).toBe(true);
    expect(fillPath.endsWith("Z")).toBe(true);

    const bypassedEq = evaluateCombinedEqResponse(sculpted.eq.bands, [100, 1_000, 10_000], {
      eqEnabled: false,
    });
    expect(bypassedEq.every((pt) => pt.magnitudeDb === 0)).toBe(true);
  });

  it("シナリオ 2: コンプレッサー伝達曲線・ゲインリダクション計算・リミッター天井保護・VU/LUFS メーター変換", () => {
    const base = createDefaultFairlightChain();
    const hardComp = {
      ...base.dynamics.compressor,
      enabled: true,
      thresholdDb: -20,
      ratio: 4.0,
      kneeDb: 0,
      makeupGainDb: 0,
      mix: 1.0,
    };

    // スレッショルド未満 (-30 dB) は 1:1 で通過（GR = 0 dB）
    const below = evaluateCompressorTransferDb(-30, hardComp);
    expect(below.outputDb).toBeCloseTo(-30, 4);
    expect(below.gainReductionDb).toBeCloseTo(0, 4);

    // スレッショルド超過 (-8 dB = +12 dB over, 4:1) → 出力 -17 dB、ゲインリダクション 9 dB
    const above = evaluateCompressorTransferDb(-8, hardComp);
    expect(above.outputDb).toBeCloseTo(-17, 4);
    expect(above.gainReductionDb).toBeCloseTo(9, 4);

    // ソフトニー (knee 8 dB) ではスレッショルドちょうどでも穏やかな圧縮が始まる
    const softComp = { ...hardComp, kneeDb: 8 };
    const atThreshold = evaluateCompressorTransferDb(-20, softComp);
    expect(atThreshold.gainReductionDb).toBeGreaterThan(0);
    expect(atThreshold.gainReductionDb).toBeLessThan(2);

    // Makeup Gain (+18 dB) により出力が +2.5 dB へ超過するケースで、Limiter Ceiling (-1 dB) が天井保護する
    const boostedComp = { ...hardComp, makeupGainDb: 18 };
    const limiter = { enabled: true, ceilingDb: -1.0, attackMs: 3, releaseMs: 50 };
    const limited = evaluateCompressorTransferDb(-2, boostedComp, limiter);
    expect(limited.outputDb).toBeCloseTo(-1.0, 4);
    expect(limited.gainReductionDb).toBeCloseTo(17.0, 4);

    // 伝達曲線データと SVG パス生成
    const curve = buildCompressorTransferCurve(boostedComp, limiter);
    expect(curve).toHaveLength(61);
    const svgPath = buildCompressorTransferSvgPath(curve, 132);
    expect(svgPath.startsWith("M ")).toBe(true);

    // VU / GR メーター正規化変換
    expect(dbToMeterRatio(-60, -60, 0)).toBe(0);
    expect(dbToMeterRatio(-30, -60, 0)).toBeCloseTo(0.5, 4);
    expect(dbToMeterRatio(0, -60, 0)).toBe(1);
    expect(gainReductionToMeterRatio(0, 24)).toBe(0);
    expect(gainReductionToMeterRatio(12, 24)).toBeCloseTo(0.5, 4);
    expect(gainReductionToMeterRatio(30, 24)).toBe(1);

    // 全体バイパス時はゲインリダクション 0 dB
    const bypassedTelemetry = estimateFairlightTelemetry(-10, {
      ...applyFairlightPreset("podcast_warm"),
      enabled: false,
    });
    expect(bypassedTelemetry.gainReductionDb).toBe(0);
  });

  it("シナリオ 3: 6種スタジオプリセット適用・リセット・オートメーション評価・Rust audio_dsp DTO 互換往復", () => {
    const expectedIds: FairlightPresetId[] = [
      "voice_clear",
      "podcast_warm",
      "cinema_dialogue",
      "bgm_ducking",
      "concert_hall",
      "lo_fi_radio",
    ];
    expect(FAIRLIGHT_PRESETS.map((p) => p.id)).toEqual(expectedIds);

    // Voice Clear: 3.4kHz 周辺の声の抜けが持ち上がり、Denoise + Gate + Comp + Limiter が有効
    const voiceClear = applyFairlightPreset("voice_clear");
    expect(voiceClear.activePresetId).toBe("voice_clear");
    expect(voiceClear.denoise.enabled).toBe(true);
    expect(voiceClear.dynamics.compressor.enabled).toBe(true);
    const voiceResp = evaluateCombinedEqResponse(voiceClear.eq.bands, [30, 320, 3_400]);
    expect(voiceResp[0].magnitudeDb).toBeLessThan(-10); // HPF で低域カット
    expect(voiceResp[2].magnitudeDb).toBeGreaterThan(2.5); // 3.4kHz プレゼンス強化

    // BGM Ducking: 音量オートメーションカーブが有効になり、区間中間で -12 dB へダッキングされる
    const bgmDucking = applyFairlightPreset("bgm_ducking");
    expect(bgmDucking.volumeAutomation.enabled).toBe(true);
    expect(evaluateAutomationCurve(bgmDucking.volumeAutomation, 0, 0)).toBeCloseTo(-2, 2);
    expect(evaluateAutomationCurve(bgmDucking.volumeAutomation, 4_500, 0)).toBeCloseTo(-12, 2);
    expect(evaluateAutomationCurve(bgmDucking.volumeAutomation, 9_500, 0)).toBeCloseTo(-2, 2);

    // Concert Hall: 大ホール Reverb 有効
    const concertHall = applyFairlightPreset("concert_hall");
    expect(concertHall.spatial.reverb.enabled).toBe(true);
    expect(concertHall.spatial.reverb.roomPreset).toBe("large_hall");
    expect(concertHall.spatial.reverb.decaySec).toBeGreaterThan(2.0);

    // Lo-Fi Radio: HPF + LPF 帯域制限と Delay 有効
    const lofi = applyFairlightPreset("lo_fi_radio");
    expect(lofi.spatial.delay.enabled).toBe(true);
    expect(lofi.eq.bands[5].filterType).toBe("low_pass");

    // リセットで初期状態へ完全復帰
    const afterReset = resetFairlightChain();
    expect(afterReset.activePresetId).toBeNull();
    expect(afterReset.dynamics.compressor.enabled).toBe(false);
    expect(afterReset.spatial.reverb.enabled).toBe(false);
    expect(afterReset.eq.bands.every((b) => b.gainDb === 0)).toBe(true);

    // Rust `audio_dsp::domain::AudioDspChain` 互換 DTO 往復変換
    const customChain = {
      ...applyFairlightPreset("podcast_warm"),
      pitchTime: {
        enabled: true,
        pitchSemitones: 2,
        pitchCents: 25,
        timeStretch: 1.15,
        preservePitch: true,
      },
      outputGainDb: -1.5,
    };
    const dto = toRustAudioDspChainDto(customChain);
    expect(dto.sample_rate_hz).toBe(48_000);
    expect(dto.eq.bands).toHaveLength(6);
    expect(dto.eq.bands[0].band_type).toBe("high_pass");
    expect(dto.eq.bands[1].band_type).toBe("low_shelf");
    expect(dto.eq.bands[2].band_type).toBe("peak");
    expect(dto.eq.bands[5].band_type).toBe("high_shelf");
    expect(dto.pitch_time.pitch_semitones).toBeCloseTo(2.25, 4);
    expect(dto.pitch_time.time_stretch).toBeCloseTo(1.15, 4);
    expect(dto.noise_reduction.enabled).toBe(true);
    expect(dto.output_gain_db).toBeCloseTo(-1.5, 4);

    const restored = fromRustAudioDspChainDto(dto);
    expect(restored.pitchTime.pitchSemitones).toBe(2);
    expect(restored.pitchTime.pitchCents).toBe(25);
    expect(restored.pitchTime.timeStretch).toBeCloseTo(1.15, 4);
    expect(restored.dynamics.compressor.ratio).toBe(customChain.dynamics.compressor.ratio);
    expect(restored.outputGainDb).toBeCloseTo(-1.5, 4);
  });

  it("シナリオ 4: FairlightRackPanel の SSR 描画・ドラッグ/ホイール操作変換・プリセット＆バイパス反映確認", () => {
    // ポインタドラッグによる EQ 周波数/ゲイン算出（HPF はゲイン 0 固定、Peaking は上下ゲイン反映）
    const rect = { left: 0, top: 0, width: 520, height: 188 };
    const midRight = computeEqBandFromPointer(260, 48, rect, "peaking");
    expect(midRight.frequencyHz).toBeGreaterThan(200);
    expect(midRight.frequencyHz).toBeLessThan(2_000);
    expect(midRight.gainDb).toBeGreaterThan(0);

    const hpfDrag = computeEqBandFromPointer(100, 30, rect, "high_pass");
    expect(hpfDrag.gainDb).toBe(0);

    // マウスホイールによる Q 値調整（上スクロールで先鋭化、下スクロールで広帯域化、境界クランプ）
    expect(adjustEqBandQByWheel(1.0, -100)).toBeGreaterThan(1.0);
    expect(adjustEqBandQByWheel(1.0, 100)).toBeLessThan(1.0);
    expect(adjustEqBandQByWheel(18.0, -100)).toBe(18);
    expect(adjustEqBandQByWheel(0.1, 100)).toBe(0.1);

    // 既定状態での FairlightRackPanel SSR 描画（4大ラック・6バンド点・6プリセット・全モジュール表示）
    const defaultHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        targetLabel: "A1 ナレーション",
      }),
    );
    expect(defaultHtml).toContain('data-testid="fairlight-rack-panel"');
    expect(defaultHtml).toContain("A1 ナレーション");
    expect(defaultHtml).toContain('data-testid="fairlight-eq-svg"');
    expect(defaultHtml).toContain('data-testid="fairlight-eq-combined-curve"');
    for (let idx = 0; idx < 6; idx += 1) {
      expect(defaultHtml).toContain(`data-eq-band-node="${idx}"`);
      expect(defaultHtml).toContain(`data-eq-band-card="${idx}"`);
    }
    expect(defaultHtml).toContain('data-testid="fairlight-compressor-svg"');
    expect(defaultHtml).toContain('data-testid="fairlight-gr-meter"');
    expect(defaultHtml).toContain("6バンド パラメトリックEQ");
    expect(defaultHtml).toContain("コンプレッサー");
    expect(defaultHtml).toContain("リミッター");
    expect(defaultHtml).toContain("ノイズゲート");
    expect(defaultHtml).toContain("ノイズ除去");
    expect(defaultHtml).toContain("リバーブ");
    expect(defaultHtml).toContain("ディレイ");
    expect(defaultHtml).toContain('data-testid="fairlight-delay-pingpong"');
    expect(defaultHtml).toContain("音程・再生速度");
    expect(defaultHtml).toContain('data-testid="fairlight-preserve-pitch"');
    expect(defaultHtml).toContain('data-testid="fairlight-automation-svg"');
    expect(defaultHtml).toContain('data-testid="fairlight-global-bypass"');
    expect(defaultHtml).toContain('data-testid="fairlight-global-reset"');
    for (const preset of FAIRLIGHT_MASTERING_PRESETS) {
      expect(defaultHtml).toContain(`data-testid="mastering-preset-${preset.id}"`);
      expect(defaultHtml).toContain(preset.labelJa);
    }

    // プリセット適用状態（Podcast Warm）での SSR 描画反映：アクティブプリセットと EQ 曲線が変化
    const podcastChain = applyFairlightPreset("podcast_warm");
    const podcastHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: podcastChain,
        inputLevelDb: -12,
      }),
    );
    expect(podcastHtml).toContain('data-active-preset="podcast_warm"');
    expect(podcastHtml).not.toBe(defaultHtml);

    // 全体バイパス状態での SSR 描画反映：BYPASS バッジが表示される
    const bypassedHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: { ...podcastChain, enabled: false },
      }),
    );
    expect(bypassedHtml).toContain('data-chain-bypassed="true"');
    expect(bypassedHtml).toContain('data-testid="fairlight-bypass-badge"');
    expect(bypassedHtml).toContain("バイパス中");
  });
});
