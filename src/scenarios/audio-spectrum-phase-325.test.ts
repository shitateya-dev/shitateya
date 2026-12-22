import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AudioSpectrumPhasePanel } from "../features/audio/AudioSpectrumPhasePanel";
import {
  BUTTERWORTH_Q,
  createDefaultFairlightChain,
  updateEqBandInChain,
} from "../features/audio/audioDspTypes";
import {
  buildEqOverlaySvgPaths,
  compute31BandSpectrumFromFft,
  computeStereoPhaseCorrelation,
  evaluateEqCurve31Bands,
  evaluateEqFrequencyResponseDb,
  formatStereoBalanceLabel,
  ISO_31_BAND_CENTERS_HZ,
  resetPeakHoldBands,
  SPECTRUM_MIN_DB,
  synthesizePreviewSpectrumFromRack,
  updatePeakHoldBands,
} from "../features/audio/audioSpectrumPhaseEngine";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import { clipDspToFairlightRackState } from "../features/audio/fairlightBackendBridge";
import {
  type AnalyserNodeLike,
  type AudioBufferLike,
  type AudioContextLike,
  type AudioNodeLike,
  type AudioParamLike,
  FairlightWebAudioEngine,
} from "../features/audio/fairlightWebAudioEngine";

function createMockStereoAudioContext(
  fftDb: Float32Array,
  leftWave: Float32Array,
  rightWave: Float32Array,
  sampleRate = 48_000,
): AudioContextLike {
  const makeParam = (initial = 0): AudioParamLike => ({
    value: initial,
    setValueAtTime(val) {
      this.value = val;
    },
    setTargetAtTime(val) {
      this.value = val;
    },
  });
  const makeNode = (): AudioNodeLike => ({
    connect(dest) {
      return dest;
    },
    disconnect() {},
  });

  let analyserCallIndex = 0;

  return {
    sampleRate,
    currentTime: 0,
    state: "running",
    destination: makeNode(),
    createGain: () => ({ ...makeNode(), gain: makeParam(1) }),
    createBiquadFilter: () => ({
      ...makeNode(),
      type: "peaking",
      frequency: makeParam(1_000),
      Q: makeParam(1),
      gain: makeParam(0),
    }),
    createDynamicsCompressor: () => ({
      ...makeNode(),
      threshold: makeParam(-18),
      knee: makeParam(6),
      ratio: makeParam(4),
      attack: makeParam(0.01),
      release: makeParam(0.12),
      reduction: 0,
    }),
    createDelay: () => ({ ...makeNode(), delayTime: makeParam(0) }),
    createConvolver: () => ({ ...makeNode(), buffer: null, normalize: true }),
    createStereoPanner: () => ({ ...makeNode(), pan: makeParam(0) }),
    createChannelSplitter: () => makeNode(),
    createAnalyser: (): AnalyserNodeLike => {
      const idx = analyserCallIndex;
      analyserCallIndex += 1;
      const analyser: AnalyserNodeLike = {
        ...makeNode(),
        fftSize: idx === 0 ? fftDb.length * 2 : leftWave.length,
        get frequencyBinCount() {
          return Math.floor(analyser.fftSize / 2);
        },
        smoothingTimeConstant: 0.78,
        minDecibels: -90,
        maxDecibels: -6,
        getByteFrequencyData(target) {
          for (let i = 0; i < target.length; i += 1) {
            const db = fftDb[i] ?? -90;
            const norm = Math.max(0, Math.min(1, (db - -90) / (-6 - -90)));
            target[i] = Math.round(norm * 255);
          }
        },
        getFloatFrequencyData(target) {
          for (let i = 0; i < target.length; i += 1) {
            target[i] = fftDb[i] ?? -90;
          }
        },
        getFloatTimeDomainData(target) {
          const src = idx === 1 ? leftWave : idx === 2 ? rightWave : leftWave;
          for (let i = 0; i < target.length; i += 1) {
            target[i] = src[i % src.length] ?? 0;
          }
        },
      };
      return analyser;
    },
    createBuffer(channels, length, sr): AudioBufferLike {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        sampleRate: sr,
        length,
        numberOfChannels: channels,
        getChannelData(ch) {
          return data[ch];
        },
      };
    },
    createBufferSource() {
      return {
        ...makeNode(),
        buffer: null,
        loop: false,
        start() {},
        stop() {},
      };
    },
    async resume() {},
    async close() {},
  };
}

function extractEqCurvePathD(markup: string): string {
  const match = markup.match(/data-testid="spectrum-eq-overlay-curve"[^>]*d="([^"]+)"/);
  return match?.[1] ?? "";
}

describe("Fairlight 31バンド周波数スペクトラム解析・ライブEQカーブ重ね表示・ステレオ位相相関計 利用者シナリオ (Issue #325)", () => {
  it("シナリオ 1: 31バンド ISO 1/3オクターブ FFT ビニング・ピークホールド減衰およびリセット計算", () => {
    expect(ISO_31_BAND_CENTERS_HZ).toHaveLength(31);
    expect(ISO_31_BAND_CENTERS_HZ[0]).toBe(20);
    expect(ISO_31_BAND_CENTERS_HZ[17]).toBe(1_000);
    expect(ISO_31_BAND_CENTERS_HZ[30]).toBe(20_000);

    const sampleRate = 48_000;
    const fftSize = 2048;
    const binWidthHz = sampleRate / fftSize;
    const fftBins = new Float32Array(fftSize / 2).fill(-72);

    // 100 Hz (-6 dB), 1 kHz (-3 dB), 8 kHz (-12 dB) に強いエネルギーを注入
    fftBins[Math.round(100 / binWidthHz)] = -6;
    fftBins[Math.round(1_000 / binWidthHz)] = -3;
    fftBins[Math.round(8_000 / binWidthHz)] = -12;

    const bands = compute31BandSpectrumFromFft(fftBins, sampleRate, fftSize);
    expect(bands).toHaveLength(31);

    const band100 = bands.find((b) => b.centerHz === 100);
    const band1k = bands.find((b) => b.centerHz === 1_000);
    const band8k = bands.find((b) => b.centerHz === 8_000);
    const band400 = bands.find((b) => b.centerHz === 400);

    expect(band100?.levelDb).toBeCloseTo(-6, 1);
    expect(band1k?.levelDb).toBeCloseTo(-3, 1);
    expect(band8k?.levelDb).toBeCloseTo(-12, 1);
    expect(band400?.levelDb).toBeCloseTo(-72, 1);
    expect(
      bands.every((b) => b.levelDb >= -72 && b.levelDb <= 0 && b.level >= 0 && b.level <= 1),
    ).toBe(true);

    // ピークホールド: 立ち上がりを保持し、音量低下時は指定速度で滑らかに減衰、リセットで即時復帰
    const levelsDb = bands.map((b) => b.levelDb);
    const initialPeaks = updatePeakHoldBands(levelsDb, null);
    expect(initialPeaks[17]).toBeCloseTo(-3, 1);

    const quietLevels = new Array<number>(31).fill(-72);
    const decayedHalfSec = updatePeakHoldBands(quietLevels, initialPeaks, {
      dtSec: 0.5,
      decayDbPerSec: 12,
    });
    expect(decayedHalfSec[17]).toBeCloseTo(-9, 1);
    expect(decayedHalfSec[17]).toBeGreaterThan(quietLevels[17]);

    const resetToCurrent = resetPeakHoldBands(quietLevels);
    expect(resetToCurrent).toHaveLength(31);
    expect(resetToCurrent.every((v) => v === SPECTRUM_MIN_DB)).toBe(true);
  });

  it("シナリオ 2: Rust audio_dsp.rs 互換の解析的 RBJ バイカッド EQ 周波数応答（Low/Mid/High・低域カットHPF・6バンド連動）", () => {
    // フラット時は全 31 バンド 0 dB
    const flatCurve = evaluateEqCurve31Bands({
      enabled: true,
      lowCutHz: null,
      lowGainDb: 0,
      midGainDb: 0,
      highGainDb: 0,
    });
    expect(flatCurve).toHaveLength(31);
    expect(flatCurve.every((pt) => Math.abs(pt.magnitudeDb) < 1e-6)).toBe(true);

    // Low-Shelf +6 dB (120Hz): 63Hz〜125Hz を確実に持ち上げ、2kHz 付近はほぼ無影響
    const lowBoost63 = evaluateEqFrequencyResponseDb(63, { lowGainDb: 6 });
    const lowBoost125 = evaluateEqFrequencyResponseDb(125, { lowGainDb: 6 });
    const lowBoost2k = evaluateEqFrequencyResponseDb(2_000, { lowGainDb: 6 });
    expect(lowBoost63).toBeGreaterThan(4.5);
    expect(lowBoost125).toBeGreaterThan(2.5);
    expect(Math.abs(lowBoost2k)).toBeLessThan(0.25);

    // Butterworth Low-Cut HPF 160Hz: 80Hz 未満を急峻に減衰させ、160Hz で約 -3 dB、2kHz は無減衰
    const hpf40 = evaluateEqFrequencyResponseDb(40, { lowCutHz: 160 });
    const hpf63 = evaluateEqFrequencyResponseDb(63, { lowCutHz: 160 });
    const hpf80 = evaluateEqFrequencyResponseDb(80, { lowCutHz: 160 });
    const hpf160 = evaluateEqFrequencyResponseDb(160, { lowCutHz: 160 });
    const hpf2k = evaluateEqFrequencyResponseDb(2_000, { lowCutHz: 160 });
    expect(hpf40).toBeLessThan(-20);
    expect(hpf63).toBeLessThan(-14);
    expect(hpf80).toBeLessThan(-10);
    expect(hpf160).toBeCloseTo(-3.0, 0);
    expect(Math.abs(hpf2k)).toBeLessThan(0.1);

    // Peaking Mid +5 dB (1.2kHz) & High-Shelf -6 dB (6.5kHz): 8k〜16kHz を確実に減衰
    const mid1200 = evaluateEqFrequencyResponseDb(1_200, { midGainDb: 5 });
    expect(mid1200).toBeCloseTo(5.0, 1);

    const highCut8k = evaluateEqFrequencyResponseDb(8_000, { highGainDb: -6 });
    const highCut12k5 = evaluateEqFrequencyResponseDb(12_500, { highGainDb: -6 });
    const highCut16k = evaluateEqFrequencyResponseDb(16_000, { highGainDb: -6 });
    const highCut250 = evaluateEqFrequencyResponseDb(250, { highGainDb: -6 });
    expect(highCut8k).toBeLessThan(-3.2);
    expect(highCut12k5).toBeLessThan(-4.8);
    expect(highCut16k).toBeLessThan(-5.2);
    expect(Math.abs(highCut250)).toBeLessThan(0.2);

    // バックエンド 3バンド EQ 仕様から復元した FairlightAudioChain でも完全一致する応答カーブが得られる
    const hydrated = clipDspToFairlightRackState(
      {
        volumeKeyframes: [],
        eq: {
          enabled: true,
          lowCutHz: 160,
          lowGainDb: 6,
          midGainDb: -3,
          highGainDb: -6,
        },
        compressor: {
          enabled: false,
          thresholdDb: -18,
          ratio: 4,
          attackMs: 10,
          releaseMs: 120,
          makeupGainDb: 0,
        },
        noiseReduction: {
          enabled: false,
          strength: 0.5,
          floorDb: -40,
        },
        crossfadeInMs: 0,
        crossfadeOutMs: 0,
      },
      10_000,
    );

    for (const testHz of [40, 80, 125, 1_200, 8_000, 16_000]) {
      const fromThreeBand = evaluateEqFrequencyResponseDb(testHz, {
        enabled: true,
        lowCutHz: 160,
        lowGainDb: 6,
        midGainDb: -3,
        highGainDb: -6,
      });
      const fromChain = evaluateEqFrequencyResponseDb(testHz, hydrated.chain);
      expect(fromChain).toBeCloseTo(fromThreeBand, 2);
    }

    // 64点 SVG カーブ生成とバイパス時のフラット復帰
    const activeOverlay = buildEqOverlaySvgPaths(hydrated.chain, 640, 168, { numPoints: 64 });
    expect(activeOverlay.samples).toHaveLength(64);
    expect(activeOverlay.isFlat).toBe(false);
    expect(activeOverlay.strokePath.startsWith("M ")).toBe(true);

    const bypassedOverlay = buildEqOverlaySvgPaths(
      { ...hydrated.chain, enabled: false },
      640,
      168,
      { numPoints: 64 },
    );
    expect(bypassedOverlay.isFlat).toBe(true);
  });

  it("シナリオ 3: ステレオ位相相関（同相 +1.0・逆相 -1.0・無相関 0.0・左右パン・Mid/Side）の厳密判定", () => {
    const n = 512;
    const sine = new Float32Array(n);
    const cosine = new Float32Array(n);
    const inverted = new Float32Array(n);
    const zeros = new Float32Array(n);
    const rightStrong = new Float32Array(n);

    for (let i = 0; i < n; i += 1) {
      const angle = (2 * Math.PI * 8 * i) / n;
      sine[i] = 0.5 * Math.sin(angle);
      cosine[i] = 0.5 * Math.cos(angle);
      inverted[i] = -sine[i];
      rightStrong[i] = sine[i] * 3;
    }

    // 1. 完全同相 L = R -> +1.0 モノラル良好・中央バランス・Mid 優勢
    const mono = computeStereoPhaseCorrelation(sine, sine);
    expect(mono.correlation).toBeCloseTo(1.0, 3);
    expect(mono.monoStatus).toBe("モノラル良好");
    expect(mono.balanceLR).toBeCloseTo(0, 3);
    expect(mono.midEnergyDb).toBeGreaterThan(mono.sideEnergyDb + 40);

    // 2. 完全逆相 L = -R -> -1.0 逆相注意・Side 優勢
    const outOfPhase = computeStereoPhaseCorrelation(sine, inverted);
    expect(outOfPhase.correlation).toBeCloseTo(-1.0, 3);
    expect(outOfPhase.monoStatus).toBe("逆相注意");
    expect(outOfPhase.balanceLR).toBeCloseTo(0, 3);
    expect(outOfPhase.sideEnergyDb).toBeGreaterThan(outOfPhase.midEnergyDb + 40);

    // 3. 直交（無相関）sin/cos -> 0.0 広がり広め
    const uncorrelated = computeStereoPhaseCorrelation(sine, cosine);
    expect(uncorrelated.correlation).toBeCloseTo(0, 2);
    expect(uncorrelated.monoStatus).toBe("広がり広め");
    expect(uncorrelated.balanceLR).toBeCloseTo(0, 2);

    // 4. 左片側パン（L のみ、R = 0） -> 相関 0.0、バランス -1.0（左 100%）
    const hardLeft = computeStereoPhaseCorrelation(sine, zeros);
    expect(hardLeft.correlation).toBe(0);
    expect(hardLeft.monoStatus).toBe("広がり広め");
    expect(hardLeft.balanceLR).toBeCloseTo(-1.0, 3);
    expect(formatStereoBalanceLabel(hardLeft.balanceLR)).toBe("左 100%");

    // 5. 右寄り（R が L の 3倍） -> バランス +0.5（右 50%）
    const rightBiased = computeStereoPhaseCorrelation(sine, rightStrong);
    expect(rightBiased.correlation).toBeCloseTo(1.0, 3);
    expect(rightBiased.balanceLR).toBeCloseTo(0.5, 3);
    expect(formatStereoBalanceLabel(rightBiased.balanceLR)).toBe("右 50%");

    // 6. 完全無音 -> 警告を出さず安全な初期値
    const silent = computeStereoPhaseCorrelation(zeros, zeros);
    expect(silent.isSilent).toBe(true);
    expect(silent.monoStatus).toBe("モノラル良好");
    expect(silent.correlation).toBe(0);
    expect(silent.balanceLR).toBe(0);
  });

  it("シナリオ 4: Web Audio FFT/ステレオ連動・UI描画（バー/曲線表示切替・EQ操作の即時カーブ追従・FairlightRackPanel 統合）", () => {
    // 1. Web Audio エンジンから 31バンド FFT & ステレオ位相サンプルを直接取得できる
    const fftDb = new Float32Array(1024).fill(-68);
    fftDb[Math.round(1_000 / (48_000 / 2048))] = -8;
    const leftWave = new Float32Array(1024);
    const rightWave = new Float32Array(1024);
    for (let i = 0; i < 1024; i += 1) {
      const s = 0.4 * Math.sin((2 * Math.PI * 12 * i) / 1024);
      leftWave[i] = s;
      rightWave[i] = -s; // 意図的に逆相テスト
    }
    const ctx = createMockStereoAudioContext(fftDb, leftWave, rightWave, 48_000);
    const engine = new FairlightWebAudioEngine({ context: ctx });
    const rawFft = engine.getFftMagnitudesDb();
    const liveBands = compute31BandSpectrumFromFft(
      rawFft.magnitudesDb,
      rawFft.sampleRate,
      rawFft.fftSize,
    );
    const stereo = engine.getStereoTimeDomainSamples();
    const livePhase = computeStereoPhaseCorrelation(stereo.left, stereo.right);
    expect(liveBands.find((b) => b.centerHz === 1_000)?.levelDb).toBeCloseTo(-8, 1);
    expect(livePhase.correlation).toBeCloseTo(-1.0, 2);
    expect(livePhase.monoStatus).toBe("逆相注意");
    engine.dispose();

    // 2. FairlightRackPanel 既定描画では折りたたみ状態の「スペクトラム解析・位相計」が配置されレイアウトを圧迫しない
    const flatChain = createDefaultFairlightChain();
    const rackHtml = renderToStaticMarkup(createElement(FairlightRackPanel, { chain: flatChain }));
    expect(rackHtml).toContain('data-testid="audio-spectrum-phase-panel"');
    expect(rackHtml).toContain('data-panel-open="false"');
    expect(rackHtml).toContain("スペクトラム解析・位相計");
    expect(rackHtml).toContain("モノラル良好");

    // 3. 展開・バー表示モードで 31本のバー・31個のシアンピークキャップ・目盛・EQカーブ・位相計が描画される
    const barsHtml = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain: flatChain,
        defaultOpen: true,
        initialDisplayMode: "bars",
      }),
    );
    expect(barsHtml).toContain('data-display-mode="bars"');
    expect(barsHtml).toContain("バー表示");
    expect(barsHtml).toContain("曲線表示");
    expect(barsHtml).toContain("ピークリセット");
    expect((barsHtml.match(/data-testid="spectrum-band-bar"/g) ?? []).length).toBe(31);
    expect((barsHtml.match(/data-testid="spectrum-peak-cap"/g) ?? []).length).toBe(31);
    for (const label of ["31", "125", "500", "2k", "8k", "16k"]) {
      expect(barsHtml).toContain(`>${label}</text>`);
    }
    for (const dbTick of ["-60", "-36", "-18", "-6", "0"]) {
      expect(barsHtml).toContain(`>${dbTick}</text>`);
    }

    // 4. 曲線表示モードへ切替えると連続スペクトラムパスと 31 帯域ポイントが描かれる
    const curveHtml = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain: flatChain,
        defaultOpen: true,
        initialDisplayMode: "curve",
      }),
    );
    expect(curveHtml).toContain('data-display-mode="curve"');
    expect(curveHtml).toContain('data-testid="spectrum-curve-path"');
    expect(curveHtml).toContain('data-testid="spectrum-peak-curve-path"');
    expect((curveHtml.match(/data-testid="spectrum-band-point"/g) ?? []).length).toBe(31);

    // 5. Fairlight EQ / 低域カットを動かすと重ね表示の EQ SVG パスとプレビュー帯域が即座に変化する
    let sculptedChain = updateEqBandInChain(flatChain, 0, {
      enabled: true,
      filterType: "high_pass",
      frequencyHz: 160,
      q: BUTTERWORTH_Q,
    });
    sculptedChain = updateEqBandInChain(sculptedChain, 1, {
      enabled: true,
      filterType: "low_shelf",
      frequencyHz: 120,
      gainDb: 6,
      q: BUTTERWORTH_Q,
    });
    sculptedChain = updateEqBandInChain(sculptedChain, 5, {
      enabled: true,
      filterType: "high_shelf",
      frequencyHz: 6_500,
      gainDb: -6,
      q: BUTTERWORTH_Q,
    });

    const flatOverlayD = extractEqCurvePathD(barsHtml);
    const sculptedHtml = renderToStaticMarkup(
      createElement(AudioSpectrumPhasePanel, {
        chain: sculptedChain,
        defaultOpen: true,
        livePhaseResult: livePhase,
      }),
    );
    const sculptedOverlayD = extractEqCurvePathD(sculptedHtml);
    expect(flatOverlayD.length).toBeGreaterThan(20);
    expect(sculptedOverlayD.length).toBeGreaterThan(20);
    expect(sculptedOverlayD).not.toBe(flatOverlayD);
    expect(sculptedHtml).toContain('data-eq-flat="false"');
    expect(sculptedHtml).toContain("逆相注意");

    // 決定論プレビューシンセサイザも EQ 変更を帯域レベルへ反映する
    const flatPreview = synthesizePreviewSpectrumFromRack(flatChain);
    const sculptedPreview = synthesizePreviewSpectrumFromRack(sculptedChain);
    const flat16k = flatPreview.bands.find((b) => b.centerHz === 16_000)?.levelDb ?? 0;
    const sculpted16k = sculptedPreview.bands.find((b) => b.centerHz === 16_000)?.levelDb ?? 0;
    expect(sculpted16k).toBeLessThan(flat16k - 4);
  });
});
