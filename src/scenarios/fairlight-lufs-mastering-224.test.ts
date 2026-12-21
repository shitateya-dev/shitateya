import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../App";
import { createBrowserStudioClient } from "../app/studioClient";
import { createDefaultFairlightChain, updateEqBandInChain } from "../features/audio/audioDspTypes";
import { evaluateCombinedEqResponse } from "../features/audio/audioEqMath";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import { fairlightStudioActions } from "../features/audio/fairlightStudioStore";
import {
  computeLoudnessScaleTickPositions,
  LOUDNESS_METER_SCALE_TICKS,
  resolveAutoNormalizeMeasurement,
} from "../features/audio/LoudnessMasteringPanel";
import {
  analyzeLoudness,
  applyMasteringPresetToChain,
  captureMasteringAbSnapshot,
  computeLoudnessNormalizePlan,
  computeNormalizeGainDb,
  createInitialMasteringAbState,
  FAIRLIGHT_MASTERING_PRESETS,
  type FairlightMasteringPresetId,
  LOUDNESS_STANDARDS,
  RollingLoudnessAccumulator,
  toggleMasteringAbCompare,
} from "../features/audio/loudnessMasteringEngine";

function generateSineBuffer(
  frequencyHz: number,
  amplitude: number,
  sampleRate: number,
  durationSec: number,
  phaseOffsetRad = 0,
): Float32Array {
  const length = Math.round(sampleRate * durationSec);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    out[i] = amplitude * Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate + phaseOffsetRad);
  }
  return out;
}

function generateSpeechLikeBuffer(
  amplitudeScale: number,
  sampleRate: number,
  durationSec: number,
): Float32Array {
  const length = Math.round(sampleRate * durationSec);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    // Dynamic phrase envelope (louder sentences + softer pauses) so LRA > 0
    const phraseMod = 0.35 + 0.65 * Math.sin(Math.PI * ((t % 1.5) / 1.5)) ** 2;
    const syllable = 0.65 + 0.35 * Math.sin(2 * Math.PI * 3.5 * t);
    const wave =
      0.5 * Math.sin(2 * Math.PI * 170 * t) +
      0.3 * Math.sin(2 * Math.PI * 550 * t) +
      0.22 * Math.sin(2 * Math.PI * 1_400 * t) +
      0.14 * Math.sin(2 * Math.PI * 2_900 * t);
    out[i] = wave * phraseMod * syllable * amplitudeScale;
  }
  return out;
}

describe("Fairlight LUFS / True Peak ラウドネス計器・6種マスタリングプリセット・A/B比較・自動正規化 利用者シナリオ (Issue #224)", () => {
  beforeEach(() => {
    fairlightStudioActions.resetForTesting();
  });

  afterEach(() => {
    fairlightStudioActions.resetForTesting();
  });

  it("シナリオ 1: ITU-R BS.1770-4 計器が静かな音声と大きな音声の瞬間(M)・短期(S)・総合(I) LUFS と LRA・トゥルーピークを正確に計測し、-1.0 dBTP 超過でクリップ警告を発する", () => {
    const sampleRate = 48_000;

    // 1. 4種の配信基準（YouTube / Podcast / 放送 EBU R128 / シネマ）が仕様通り定義されている
    expect(LOUDNESS_STANDARDS.map((s) => [s.id, s.targetLufs, s.maxTruePeakDbtp])).toEqual([
      ["youtube", -14.0, -1.0],
      ["podcast", -16.0, -1.0],
      ["broadcast", -23.0, -1.0],
      ["cinema", -24.0, -2.0],
    ]);

    // 2. 静かな 1kHz サイン波 (振幅 0.05 ≈ -26 dBFS Peak / -29 dBFS RMS) vs 大きな 1kHz サイン波 (振幅 0.5 ≈ -6 dBFS Peak / -9 dBFS RMS)
    const quietSine = generateSineBuffer(1_000, 0.05, sampleRate, 3.5);
    const loudSine = generateSineBuffer(1_000, 0.5, sampleRate, 3.5);

    const quietRes = analyzeLoudness(quietSine, sampleRate);
    const loudRes = analyzeLoudness(loudSine, sampleRate);

    // 10倍の振幅差 = 正確に +20 dB のラウドネス・ピーク差
    expect(quietRes.isSilent).toBe(false);
    expect(loudRes.isSilent).toBe(false);
    expect(loudRes.integratedLufs - quietRes.integratedLufs).toBeCloseTo(20.0, 0);
    expect(loudRes.momentaryLufs - quietRes.momentaryLufs).toBeCloseTo(20.0, 0);
    expect(loudRes.shortTermLufs - quietRes.shortTermLufs).toBeCloseTo(20.0, 0);
    expect(loudRes.truePeakDbtp - quietRes.truePeakDbtp).toBeCloseTo(20.0, 0);

    // 1kHz サイン波振幅 0.5 の ITU-R BS.1770-4 理論値（約 -9.7 LUFS, True Peak 約 -6.0 dBTP）に一致
    expect(loudRes.integratedLufs).toBeGreaterThan(-10.5);
    expect(loudRes.integratedLufs).toBeLessThan(-8.8);
    expect(loudRes.truePeakDbtp).toBeCloseTo(-6.02, 0);
    expect(quietRes.isClipping).toBe(false);
    expect(loudRes.isClipping).toBe(false);

    // 3. 抑揚のあるナレーション風バッファで Momentary / Short-Term / Integrated / LRA が算出される
    const speechQuiet = generateSpeechLikeBuffer(0.18, sampleRate, 4.0);
    const speechLoud = generateSpeechLikeBuffer(0.65, sampleRate, 4.0);
    const speechQuietRes = analyzeLoudness(speechQuiet, sampleRate);
    const speechLoudRes = analyzeLoudness(speechLoud, sampleRate);

    expect(speechLoudRes.integratedLufs).toBeGreaterThan(speechQuietRes.integratedLufs + 10);
    expect(speechLoudRes.lraLu).toBeGreaterThan(0);

    // 4. -1.0 dBTP を超える過大信号（振幅 0.95 ≈ -0.45 dBTP）で isClipping = true が立つ
    const clippingSine = generateSineBuffer(1_000, 0.95, sampleRate, 1.0);
    const clipRes = analyzeLoudness(clippingSine, sampleRate);
    expect(clipRes.truePeakDbtp).toBeGreaterThan(-1.0);
    expect(clipRes.isClipping).toBe(true);

    // 5. サンプル間ピーク (Fs/4 を π/4 位相シフト: 各サンプル最大は 0.7071 = -3.01 dBFS だが連続波形は 1.0 = 0 dBTP)
    //    振幅 0.94 * cos(n*π/2 + π/4) → サンプル最大は 0.665 (-3.54 dBFS) だが 4x True Peak は -0.5 dBTP 超でクリップ検知
    const interSamplePeakBuf = new Float32Array(sampleRate / 4);
    for (let i = 0; i < interSamplePeakBuf.length; i += 1) {
      interSamplePeakBuf[i] = 0.94 * Math.cos((Math.PI / 2) * i + Math.PI / 4);
    }
    const ispRes = analyzeLoudness(interSamplePeakBuf, sampleRate);
    expect(ispRes.truePeakDbtp).toBeGreaterThan(-1.0);
    expect(ispRes.isClipping).toBe(true);

    // 6. ライブ配信用 RollingLoudnessAccumulator へ分割フレームを流し込み、リセットで無音へ戻る
    const accumulator = new RollingLoudnessAccumulator(sampleRate, 4.0);
    const frameSize = 2048;
    for (let offset = 0; offset < 24_000; offset += frameSize) {
      accumulator.pushFrame(loudSine.subarray(offset, offset + frameSize));
    }
    const liveMeasured = accumulator.measure(-1.0);
    expect(liveMeasured.isSilent).toBe(false);
    expect(liveMeasured.integratedLufs).toBeCloseTo(loudRes.integratedLufs, 0);
    accumulator.reset();
    expect(accumulator.measure(-1.0).isSilent).toBe(true);

    // 7. クリップ超過バッファを与えた FairlightRackPanel SSR で赤クリップ警告バッジと計器が表示される
    const clipHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        analysisSamples: clippingSine,
      }),
    );
    expect(clipHtml).toContain('data-testid="fairlight-loudness-mastering-panel"');
    expect(clipHtml).toContain('data-clipping="true"');
    expect(clipHtml).toContain('data-testid="loudness-clip-warning"');
    expect(clipHtml).toContain("CLIP 超過");
  });

  it("シナリオ 2: 6種マスタリングプリセット（narration_clear / podcast_warm 等）の適用で EQ・コンプ・リミッターが切り替わり、A/B 比較でドリフトなく原音⇔適用後を往復できる", () => {
    const projectId = "proj_mastering_ab_224";

    // 1. 仕様通りの 6 種マスタリングプリセットが揃っている
    const expectedPresetIds: FairlightMasteringPresetId[] = [
      "narration_clear",
      "podcast_warm",
      "youtube_loud",
      "cinema_punch",
      "vocal_deesser",
      "radio_voice",
    ];
    expect(FAIRLIGHT_MASTERING_PRESETS.map((p) => p.id)).toEqual(expectedPresetIds);

    // 2. ユーザーがプリセット適用前にカスタム調整した原音チェーンをストアへ設定
    const customOriginalChain = {
      ...updateEqBandInChain(createDefaultFairlightChain(), 2, {
        enabled: true,
        filterType: "peaking",
        frequencyHz: 520,
        gainDb: 1.8,
        q: 1.5,
      }),
      outputGainDb: -2.2,
    };
    fairlightStudioActions.setAudioChain(projectId, "master", customOriginalChain);

    // 3. `narration_clear` を適用 → ローカット HPF + 3kHz プレゼンス強化 + 軽コンプ + -1.0 dB リミッターが有効化
    const afterNarration = fairlightStudioActions.applyMasteringPreset(
      projectId,
      "narration_clear",
      "master",
    );
    const narrationChain = afterNarration.audioChainsByTarget.master;
    expect(afterNarration.activeMasteringPresetId).toBe("narration_clear");
    expect(narrationChain.eq.bands[0].enabled).toBe(true);
    expect(narrationChain.eq.bands[0].filterType).toBe("high_pass");
    expect(narrationChain.eq.bands[4].frequencyHz).toBe(3_000);
    expect(narrationChain.eq.bands[4].gainDb).toBeGreaterThan(2.5);
    expect(narrationChain.dynamics.compressor.enabled).toBe(true);
    expect(narrationChain.dynamics.compressor.ratio).toBeLessThanOrEqual(3.0);
    expect(narrationChain.dynamics.limiter.enabled).toBe(true);
    expect(narrationChain.dynamics.limiter.ceilingDb).toBe(-1.0);

    // 4. `podcast_warm` へ切替 → 低域ボトム補強 (+3.0 dB) と強めの安定コンプへ更新される
    const afterPodcast = fairlightStudioActions.applyMasteringPreset(
      projectId,
      "podcast_warm",
      "master",
    );
    const podcastChain = afterPodcast.audioChainsByTarget.master;
    expect(afterPodcast.activeMasteringPresetId).toBe("podcast_warm");
    expect(podcastChain.eq.bands[1].gainDb).toBeGreaterThan(narrationChain.eq.bands[1].gainDb);
    expect(podcastChain.dynamics.compressor.ratio).toBeGreaterThan(
      narrationChain.dynamics.compressor.ratio,
    );
    const podcastLowResp = evaluateCombinedEqResponse(podcastChain.eq.bands, [110])[0].magnitudeDb;
    const narrationLowResp = evaluateCombinedEqResponse(narrationChain.eq.bands, [110])[0]
      .magnitudeDb;
    expect(podcastLowResp).toBeGreaterThan(narrationLowResp);

    // 5. A/B 比較を原音 (B) へ切替 → プリセット適用前のカスタム原音チェーンへドリフトゼロで完全復帰
    const toggledOriginal = fairlightStudioActions.toggleMasteringAbCompare(projectId, "master");
    expect(toggledOriginal.masteringAbCompare.mode).toBe("original");
    expect(toggledOriginal.audioChainsByTarget.master).toEqual(customOriginalChain);

    // 6. 再び A/B 比較を適用後 (A) へ切替 → `podcast_warm` マスタリング済み状態が 1bit のドリフトもなく復元される
    const toggledRestored = fairlightStudioActions.toggleMasteringAbCompare(projectId, "master");
    expect(toggledRestored.masteringAbCompare.mode).toBe("mastered");
    expect(toggledRestored.audioChainsByTarget.master).toEqual(podcastChain);

    // 7. 純粋ヘルパー単体でも複数回トグルして一切ドリフトしないことを検証
    const purePreset = applyMasteringPresetToChain(customOriginalChain, "vocal_deesser");
    expect(purePreset.eq.bands[4].frequencyHz).toBe(7_000);
    expect(purePreset.eq.bands[4].gainDb).toBeLessThan(-3.0);
    let ab = captureMasteringAbSnapshot(
      createInitialMasteringAbState(),
      customOriginalChain,
      purePreset,
    );
    const toB = toggleMasteringAbCompare(ab, purePreset);
    expect(toB.nextChain).toEqual(customOriginalChain);
    ab = toB.nextAb;
    const backToA = toggleMasteringAbCompare(ab, toB.nextChain);
    expect(backToA.nextChain).toEqual(purePreset);

    // 8. App 経由で Audio スタジオを描画しても PR #199 の 2 段コンパクトヘッダーを維持しつつ全 6 プリセットと A/B ボタンが並ぶ
    const client = createBrowserStudioClient();
    const appHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(appHtml).toContain('data-testid="fairlight-studio-header" data-header-rows="2"');
    expect(appHtml).toContain('data-testid="fairlight-loudness-mastering-panel"');
    expect(appHtml).toContain('data-testid="mastering-ab-compare-toggle"');
    for (const preset of FAIRLIGHT_MASTERING_PRESETS) {
      expect(appHtml).toContain(`data-testid="mastering-preset-${preset.id}"`);
      expect(appHtml).toContain(preset.labelJa);
    }
  });

  it("シナリオ 3: 目標音圧への自動正規化が YouTube -14 LUFS 向けの正確なゲインを算出し、トゥルーピーク天井 (-1.0 dBTP) 超過時は安全にクランプしてストアへ反映・永続化する", () => {
    const projectId = "proj_auto_normalize_224";

    // 1. 十分なヘッドルームがある場合: 総合 -20.5 LUFS, True Peak -10.0 dBTP → YouTube -14.0 LUFS へ正確に +6.5 dB
    const cleanBoost = computeNormalizeGainDb(-20.5, -14.0, -10.0, -1.0);
    expect(cleanBoost).toBeCloseTo(6.5, 2);

    const cleanPlan = computeLoudnessNormalizePlan(-20.5, -14.0, -10.0, -1.0);
    expect(cleanPlan.gainDb).toBeCloseTo(6.5, 2);
    expect(cleanPlan.ceilingLimited).toBe(false);
    expect(cleanPlan.predictedIntegratedLufs).toBeCloseTo(-14.0, 1);
    expect(cleanPlan.predictedTruePeakDbtp).toBeCloseTo(-3.5, 1);

    // 2. ヘッドルーム不足でトゥルーピーク天井 (-1.0 dBTP) を超える場合:
    //    総合 -20.0 LUFS に対しそのまま +6.0 dB 上げると True Peak -4.0 -> +2.0 dBTP で音割れするため +3.0 dB へ安全クランプ
    const clampedBoost = computeNormalizeGainDb(-20.0, -14.0, -4.0, -1.0);
    expect(clampedBoost).toBeCloseTo(3.0, 2);

    const clampedPlan = computeLoudnessNormalizePlan(-20.0, -14.0, -4.0, -1.0);
    expect(clampedPlan.gainDb).toBeCloseTo(3.0, 2);
    expect(clampedPlan.rawGainDb).toBeCloseTo(6.0, 2);
    expect(clampedPlan.ceilingLimited).toBe(true);
    expect(clampedPlan.predictedTruePeakDbtp).toBeCloseTo(-1.0, 1);

    // 3. 既にピーク超過 (+0.5 dBTP) の場合は負のゲイン (-1.5 dB) で天井へ引き下げる
    expect(computeNormalizeGainDb(-14.0, -14.0, 0.5, -1.0)).toBeCloseTo(-1.5, 2);

    // 4. ストアの自動正規化アクションを実行 → Master DSP 出力ゲインとミキサー Master バスゲインが正確に更新される
    fairlightStudioActions.setMasteringStandard(projectId, "youtube");
    const { session: normalizedSession, plan } = fairlightStudioActions.applyAutoLoudnessNormalize(
      projectId,
      {
        targetId: "master",
        integratedLufs: -20.0,
        truePeakDbtp: -10.0,
      },
    );
    expect(plan.gainDb).toBeCloseTo(6.0, 2);
    expect(plan.ceilingLimited).toBe(false);
    expect(normalizedSession.audioChainsByTarget.master.outputGainDb).toBeCloseTo(6.0, 2);
    expect(normalizedSession.mixerState.buses.master.gainDb).toBeCloseTo(6.0, 1);
    expect(normalizedSession.lastNormalizeDeltaDb).toBeCloseTo(6.0, 2);

    // 5. さらに天井保護ケース（放送 -23 LUFS / シネマ -24 LUFS 天井 -2.0 dBTP）でクランプ付き更新を確認
    fairlightStudioActions.setMasteringStandard(projectId, "cinema");
    const { session: cinemaSession, plan: cinemaPlan } =
      fairlightStudioActions.applyAutoLoudnessNormalize(projectId, {
        targetId: "master",
        integratedLufs: -30.0,
        truePeakDbtp: -4.5,
      });
    // raw = +6.0 dB だが ceiling -2.0 - (-4.5) = +2.5 dB へ安全クランプ
    expect(cinemaPlan.gainDb).toBeCloseTo(2.5, 2);
    expect(cinemaPlan.ceilingLimited).toBe(true);
    expect(cinemaSession.audioChainsByTarget.master.outputGainDb).toBeCloseTo(8.5, 2);
    expect(cinemaSession.lastNormalizeCeilingLimited).toBe(true);

    // 6. localStorage 経由のリロード再水和をシミュレートしても基準・プリセット・正規化済みゲインが保持される
    const persistedStorage = new Map<string, string>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (k: string) => persistedStorage.get(k) ?? null,
          setItem: (k: string, v: string) => {
            persistedStorage.set(k, v);
          },
          removeItem: (k: string) => {
            persistedStorage.delete(k);
          },
        },
      },
    });
    try {
      fairlightStudioActions.applyMasteringPreset(projectId, "youtube_loud", "master");
      fairlightStudioActions.setMasteringStandard(projectId, "youtube");
      fairlightStudioActions.applyAutoLoudnessNormalize(projectId, {
        targetId: "master",
        integratedLufs: -18.0,
        truePeakDbtp: -8.0,
      });

      // メモリを破棄してストレージから再読込
      fairlightStudioActions.reloadFromStorageForTesting();
      const reloaded = fairlightStudioActions.getSession(projectId);
      expect(reloaded.masteringStandardId).toBe("youtube");
      expect(reloaded.activeMasteringPresetId).toBe("youtube_loud");
      // youtube_loud base outputGainDb (0.5) + normalize delta (+4.0) = +4.5 dB
      expect(reloaded.audioChainsByTarget.master.outputGainDb).toBeCloseTo(4.5, 2);
      expect(reloaded.lastNormalizeDeltaDb).toBeCloseTo(4.0, 2);
    } finally {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: prevWindow,
      });
    }

    // 7. 自動正規化デルタ表示付きの FairlightRackPanel SSR 描画確認
    const normHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        inputLevelDb: -18,
        loudnessStandardId: "youtube",
        lastNormalizeDeltaDb: 4.0,
        lastNormalizeCeilingLimited: true,
      }),
    );
    expect(normHtml).toContain('data-testid="loudness-auto-normalize-btn"');
    expect(normHtml).toContain("目標音圧へ自動正規化");
    expect(normHtml).toContain('data-testid="loudness-normalize-delta"');
    expect(normHtml).toContain("+4.0 dB 適用（天井保護）");
    expect(normHtml).toContain('data-testid="loudness-target-marker"');
  });

  it("シナリオ 4 (Issue #232): DSP・ミキサー両表示で Flex 潰れ防止 (shrink-0)・目盛り非重複・日本語表記統一・プリセット＆A/B一本化・停止時の自動正規化動作を満たす", () => {
    // 1. ラウドネス計器目盛りの横位置が物理衝突せず、右端の -1 と 0 が重ならない（最小間隔 >= 12%）
    const ticks = computeLoudnessScaleTickPositions();
    expect(ticks.map((t) => t.tick)).toEqual([...LOUDNESS_METER_SCALE_TICKS]);
    expect(ticks.map((t) => t.tick)).not.toContain(-1);
    expect(ticks[0]).toMatchObject({ tick: -48, leftPct: 0, align: "left" });
    expect(ticks[ticks.length - 1]).toMatchObject({ tick: 0, leftPct: 100, align: "right" });
    for (let i = 1; i < ticks.length; i += 1) {
      expect(ticks[i].leftPct - ticks[i - 1].leftPct).toBeGreaterThanOrEqual(12.0);
    }

    // 2. DSP ビュー描画: 全スクロール直下カードに shrink-0 が付与され、2段ヘッダーを維持しつつ重複プリセット・重複 A/B・生英語見出しが排除されている
    const client = createBrowserStudioClient();
    const dspHtml = renderToStaticMarkup(
      createElement(App, { client, initialStudioMode: "audio" }),
    );
    expect(dspHtml).toContain('data-testid="fairlight-studio-header" data-header-rows="2"');
    expect(dspHtml).toMatch(
      /data-testid="fairlight-loudness-mastering-panel"[^>]*class="[^"]*\bshrink-0\b/,
    );
    expect(dspHtml).toMatch(/data-testid="fairlight-eq-rack"[^>]*class="[^"]*\bshrink-0\b/);
    expect(dspHtml).toMatch(/data-testid="fairlight-dynamics-rack"[^>]*class="[^"]*\bshrink-0\b/);
    expect(dspHtml).toMatch(/data-testid="fairlight-fx-rack"[^>]*class="[^"]*\bshrink-0\b/);
    expect(dspHtml).toMatch(
      /data-testid="fairlight-pitch-automation-rack"[^>]*class="[^"]*\bshrink-0\b/,
    );

    // 目盛り HTML に -1 衝突がなく全 6 ティックが出力される
    expect(dspHtml).toContain('data-testid="loudness-scale-ticks"');
    for (const tick of LOUDNESS_METER_SCALE_TICKS) {
      expect(dspHtml).toContain(`data-scale-tick="${tick}"`);
    }
    expect(dspHtml).not.toContain('data-scale-tick="-1"');

    // A/B 比較ボタンとマスタリングプリセットが一本化され、旧英語プリセット帯・重複 A/B ボタンが消滅している
    const abToggleOccurrences =
      dspHtml.split('data-testid="mastering-ab-compare-toggle"').length - 1;
    expect(abToggleOccurrences).toBe(1);
    expect(dspHtml).not.toContain('data-testid="fairlight-ab-bypass-toggle"');
    expect(dspHtml).not.toContain('data-fairlight-preset="voice_clear"');
    expect(dspHtml).not.toContain("Voice Clear");
    expect(dspHtml).not.toContain("Cinema Dialogue");
    expect(dspHtml).not.toContain("Concert Hall");
    expect(dspHtml).not.toContain("Lo-Fi Radio");

    // 日本語見出しに統一され、生の英語セクション見出しが混在しない
    expect(dspHtml).toContain("ラウドネス計器・マスタリング");
    expect(dspHtml).toContain("放送規格 BS.1770-4");
    expect(dspHtml).toContain("6バンド パラメトリックEQ");
    expect(dspHtml).toContain("コンプレッサー");
    expect(dspHtml).toContain("リミッター");
    expect(dspHtml).toContain("ノイズゲート");
    expect(dspHtml).toContain("ノイズ除去");
    expect(dspHtml).toContain("リバーブ");
    expect(dspHtml).toContain("ディレイ");
    expect(dspHtml).toContain("音程・再生速度");
    expect(dspHtml).toContain("オートメーション曲線");
    expect(dspHtml).not.toContain("LOUDNESS &amp; MASTERING");
    expect(dspHtml).not.toContain("ITU-R BS.1770-4");
    expect(dspHtml).not.toContain("6-BAND PARAMETRIC EQ");
    expect(dspHtml).not.toContain("PITCH &amp; TIME STRETCH");
    expect(dspHtml).not.toContain("AUTOMATION CURVE");

    // 3. 停止中の自動正規化ボタンは無言 disabled にならず、案内文を表示しつつ基準プローブで即時適用できる
    expect(dspHtml).toMatch(
      /data-testid="loudness-auto-normalize-btn"[^>]*data-probe-fallback="true"/,
    );
    expect(dspHtml).not.toMatch(/data-testid="loudness-auto-normalize-btn"[^>]*\bdisabled\b/);
    expect(dspHtml).toContain('data-testid="loudness-normalize-hint"');
    expect(dspHtml).toContain("試聴再生");

    const silentMeasurement = {
      momentaryLufs: Number.NEGATIVE_INFINITY,
      shortTermLufs: Number.NEGATIVE_INFINITY,
      integratedLufs: Number.NEGATIVE_INFINITY,
      lraLu: 0,
      truePeakDbtp: Number.NEGATIVE_INFINITY,
      truePeakLinear: 0,
      isClipping: false,
      isSilent: true,
      sampleRate: 48_000,
      durationSec: 0,
    };
    const defaultChain = createDefaultFairlightChain();
    const resolvedProbe = resolveAutoNormalizeMeasurement(
      silentMeasurement,
      defaultChain,
      48_000,
      -1.0,
    );
    expect(resolvedProbe.usedProbeFallback).toBe(true);
    expect(resolvedProbe.measurement.isSilent).toBe(false);
    expect(Number.isFinite(resolvedProbe.measurement.integratedLufs)).toBe(true);

    const projectId = "proj_stopped_probe_normalize_232";
    fairlightStudioActions.setMasteringStandard(projectId, "youtube");
    const { session: probeNormalizedSession, plan: probePlan } =
      fairlightStudioActions.applyAutoLoudnessNormalize(projectId, {
        targetId: "master",
        integratedLufs: resolvedProbe.measurement.integratedLufs,
        truePeakDbtp: resolvedProbe.measurement.truePeakDbtp,
      });
    expect(Math.abs(probePlan.gainDb)).toBeGreaterThan(0.1);
    expect(probeNormalizedSession.audioChainsByTarget.master.outputGainDb).toBeCloseTo(
      probePlan.gainDb,
      2,
    );
    // 適用後チェーンで再プローブすると目標 -14.0 LUFS 付近へ収束している
    const afterProbe = resolveAutoNormalizeMeasurement(
      silentMeasurement,
      probeNormalizedSession.audioChainsByTarget.master,
      48_000,
      -1.0,
    );
    expect(Math.abs(afterProbe.measurement.integratedLufs - -14.0)).toBeLessThan(1.5);

    // 4. ミキサー表示でもコンソールとラウドネス計器の両方に shrink-0 が付与され、日本語見出しで描画される
    const mixerHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        view: "mixer",
      }),
    );
    expect(mixerHtml).toMatch(/data-testid="fairlight-mixer-console"[^>]*class="[^"]*\bshrink-0\b/);
    expect(mixerHtml).toMatch(
      /data-testid="fairlight-loudness-mastering-panel"[^>]*class="[^"]*\bshrink-0\b/,
    );
    expect(mixerHtml).toContain("ミキサーコンソール");
    expect(mixerHtml).toContain("音声トラック");
    expect(mixerHtml).toContain("サブバス（声・BGM・効果音）＆自動ダッキング");
    expect(mixerHtml).toContain("マスターバス");
    expect(mixerHtml).not.toContain("FAIRLIGHT MIXER");
    expect(mixerHtml).not.toContain("AUDIO TRACKS");
    expect(mixerHtml).not.toContain("MASTER BUS");
  });
});
