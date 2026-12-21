import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  applyFairlightPreset,
  createDefaultFairlightChain,
  updateEqBandInChain,
} from "../features/audio/audioDspTypes";
import { dbToLinear } from "../features/audio/audioEqMath";
import { FairlightRackPanel } from "../features/audio/FairlightRackPanel";
import {
  type AnalyserNodeLike,
  type AudioBufferLike,
  type AudioBufferSourceNodeLike,
  type AudioContextLike,
  type AudioNodeLike,
  type AudioParamLike,
  type BiquadFilterNodeLike,
  type ConvolverNodeLike,
  type DelayNodeLike,
  type DynamicsCompressorNodeLike,
  FAIRLIGHT_PREVIEW_SOURCES,
  type FairlightPreviewSourceId,
  FairlightWebAudioEngine,
  type GainNodeLike,
  type StereoPannerNodeLike,
} from "../features/audio/fairlightWebAudioEngine";

interface MockConnectionEdge {
  from: AudioNodeLike;
  to: unknown;
}

interface MockAudioContextHarness {
  context: AudioContextLike;
  connections: MockConnectionEdge[];
  createdSources: Array<
    AudioBufferSourceNodeLike & { started: boolean; stopped: boolean; disconnected: boolean }
  >;
  resumedCount: () => number;
  setAnalyserSpectrumByte: (binIndex: number, value: number) => void;
  setAnalyserTimeDomainSine: (amplitude: number) => void;
  setCompressorReductionDb: (negativeDb: number) => void;
}

function createParam(initial = 0): AudioParamLike {
  return {
    value: initial,
    setValueAtTime(val: number) {
      this.value = val;
    },
    setTargetAtTime(val: number) {
      this.value = val;
    },
  };
}

function createMockAudioContext(sampleRate = 48_000): MockAudioContextHarness {
  const connections: MockConnectionEdge[] = [];
  const createdSources: MockAudioContextHarness["createdSources"] = [];
  const spectrumBytes = new Uint8Array(1024);
  const timeDomainFloats = new Float32Array(2048);
  let resumeCalls = 0;
  let mockCompressorReduction = 0;
  let state: AudioContextState = "suspended";

  const makeNodeBase = (): AudioNodeLike => ({
    connect(this: AudioNodeLike, destination: unknown) {
      connections.push({ from: this, to: destination });
      return destination;
    },
    disconnect() {},
  });

  const destination = makeNodeBase();

  const context: AudioContextLike = {
    sampleRate,
    currentTime: 0,
    get state() {
      return state;
    },
    destination,
    createGain(): GainNodeLike {
      return {
        ...makeNodeBase(),
        gain: createParam(1),
      };
    },
    createBiquadFilter(): BiquadFilterNodeLike {
      return {
        ...makeNodeBase(),
        type: "peaking",
        frequency: createParam(350),
        Q: createParam(1),
        gain: createParam(0),
      };
    },
    createDynamicsCompressor(): DynamicsCompressorNodeLike {
      return {
        ...makeNodeBase(),
        threshold: createParam(-24),
        knee: createParam(30),
        ratio: createParam(12),
        attack: createParam(0.003),
        release: createParam(0.25),
        get reduction() {
          return mockCompressorReduction;
        },
      };
    },
    createDelay(): DelayNodeLike {
      return {
        ...makeNodeBase(),
        delayTime: createParam(0),
      };
    },
    createConvolver(): ConvolverNodeLike {
      return {
        ...makeNodeBase(),
        buffer: null,
        normalize: true,
      };
    },
    createStereoPanner(): StereoPannerNodeLike {
      return {
        ...makeNodeBase(),
        pan: createParam(0),
      };
    },
    createAnalyser(): AnalyserNodeLike {
      const analyser: AnalyserNodeLike = {
        ...makeNodeBase(),
        fftSize: 2048,
        get frequencyBinCount() {
          return Math.floor(analyser.fftSize / 2);
        },
        smoothingTimeConstant: 0.8,
        minDecibels: -90,
        maxDecibels: -6,
        getByteFrequencyData(target) {
          for (let i = 0; i < target.length; i += 1) {
            target[i] = spectrumBytes[i] ?? 0;
          }
        },
        getFloatTimeDomainData(target) {
          for (let i = 0; i < target.length; i += 1) {
            target[i] = timeDomainFloats[i] ?? 0;
          }
        },
      };
      return analyser;
    },
    createBuffer(numberOfChannels: number, length: number, sr: number): AudioBufferLike {
      const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      return {
        sampleRate: sr,
        length,
        numberOfChannels,
        getChannelData(channel: number) {
          return channels[channel];
        },
      };
    },
    createBufferSource() {
      const base = makeNodeBase();
      const source = {
        ...base,
        buffer: null as AudioBufferLike | null,
        loop: false,
        started: false,
        stopped: false,
        disconnected: false,
        start() {
          source.started = true;
        },
        stop() {
          source.stopped = true;
        },
        disconnect() {
          source.disconnected = true;
        },
      };
      source.connect = (destinationNode: unknown) => {
        connections.push({ from: source, to: destinationNode });
        return destinationNode;
      };
      createdSources.push(source);
      return source;
    },
    async resume() {
      resumeCalls += 1;
      state = "running";
    },
    async close() {
      state = "closed";
    },
  };

  return {
    context,
    connections,
    createdSources,
    resumedCount: () => resumeCalls,
    setAnalyserSpectrumByte(binIndex: number, value: number) {
      if (binIndex >= 0 && binIndex < spectrumBytes.length) {
        spectrumBytes[binIndex] = value;
      }
    },
    setAnalyserTimeDomainSine(amplitude: number) {
      for (let i = 0; i < timeDomainFloats.length; i += 1) {
        timeDomainFloats[i] =
          amplitude * Math.sin((2 * Math.PI * 16 * i) / timeDomainFloats.length);
      }
    },
    setCompressorReductionDb(negativeDb: number) {
      mockCompressorReduction = negativeDb;
    },
  };
}

function hasEdge(edges: readonly MockConnectionEdge[], from: AudioNodeLike, to: unknown): boolean {
  return edges.some((edge) => edge.from === from && edge.to === to);
}

describe("Fairlight リアルタイム Web Audio DSP 試聴＆FFT スペクトラム連動 利用者シナリオ (Issue #88)", () => {
  it("シナリオ 1: 6バンド EQ・コンプレッサー・ディレイ・リバーブ・出力ゲイン/パンのパラメータ変更が即座に Web Audio ノードへ反映される", () => {
    const harness = createMockAudioContext(48_000);
    const engine = new FairlightWebAudioEngine({ context: harness.context });
    const nodes = engine.getNodes();

    // グラフ接続トポロジー検証: Input -> EQ(0..5) -> Comp -> Delay(feedback含む) -> Reverb -> Master -> Panner -> Analyser -> Destination
    expect(hasEdge(harness.connections, nodes.inputGain, nodes.eqFilters[0])).toBe(true);
    for (let i = 0; i < 5; i += 1) {
      expect(hasEdge(harness.connections, nodes.eqFilters[i], nodes.eqFilters[i + 1])).toBe(true);
    }
    expect(hasEdge(harness.connections, nodes.eqFilters[5], nodes.compressor)).toBe(true);
    expect(hasEdge(harness.connections, nodes.compressor, nodes.compressorMakeupGain)).toBe(true);
    expect(hasEdge(harness.connections, nodes.compressorSumGain, nodes.delay)).toBe(true);
    expect(hasEdge(harness.connections, nodes.delay, nodes.delayFeedbackGain)).toBe(true);
    expect(hasEdge(harness.connections, nodes.delayFeedbackGain, nodes.delay)).toBe(true);
    expect(hasEdge(harness.connections, nodes.delaySumGain, nodes.reverb)).toBe(true);
    expect(hasEdge(harness.connections, nodes.reverbSumGain, nodes.masterGain)).toBe(true);
    expect(nodes.panner).not.toBeNull();
    if (nodes.panner) {
      expect(hasEdge(harness.connections, nodes.masterGain, nodes.panner)).toBe(true);
      expect(hasEdge(harness.connections, nodes.panner, nodes.analyser)).toBe(true);
    }
    expect(hasEdge(harness.connections, nodes.analyser, harness.context.destination)).toBe(true);

    // 6バンド EQ + コンプレッサー + ディレイ + リバーブ + 出力ゲイン/パンを設定し即座反映を検証
    let chain = createDefaultFairlightChain();
    chain = updateEqBandInChain(chain, 0, {
      enabled: true,
      filterType: "high_pass",
      frequencyHz: 95,
      q: 0.71,
    });
    chain = updateEqBandInChain(chain, 1, {
      enabled: true,
      filterType: "low_shelf",
      frequencyHz: 140,
      gainDb: 3.5,
      q: 0.71,
    });
    chain = updateEqBandInChain(chain, 3, {
      enabled: true,
      filterType: "peaking",
      frequencyHz: 2_400,
      gainDb: 5.0,
      q: 1.8,
    });
    chain = updateEqBandInChain(chain, 5, {
      enabled: true,
      filterType: "high_shelf",
      frequencyHz: 10_500,
      gainDb: -2.5,
      q: 0.71,
    });
    chain = {
      ...chain,
      dynamics: {
        ...chain.dynamics,
        compressor: {
          enabled: true,
          thresholdDb: -22,
          ratio: 4.5,
          attackMs: 12,
          releaseMs: 180,
          kneeDb: 8,
          makeupGainDb: 3.0,
          mix: 0.8,
        },
      },
      spatial: {
        delay: {
          enabled: true,
          delayMs: 320,
          feedback: 0.42,
          wetMix: 0.3,
          pingPong: false,
        },
        reverb: {
          enabled: true,
          roomPreset: "large_hall",
          roomSize: 0.85,
          decaySec: 2.2,
          preDelayMs: 30,
          damping: 0.35,
          wetMix: 0.4,
        },
      },
      panAutomation: {
        enabled: true,
        points: [{ timeMs: 0, value: -0.35 }],
      },
      outputGainDb: -3.0,
    };

    engine.applyChain(chain);

    // 6バンド EQ ノード検証
    expect(nodes.eqFilters[0].type).toBe("highpass");
    expect(nodes.eqFilters[0].frequency.value).toBeCloseTo(95, 2);
    expect(nodes.eqFilters[0].gain.value).toBe(0);

    expect(nodes.eqFilters[1].type).toBe("lowshelf");
    expect(nodes.eqFilters[1].frequency.value).toBeCloseTo(140, 2);
    expect(nodes.eqFilters[1].gain.value).toBeCloseTo(3.5, 2);

    expect(nodes.eqFilters[3].type).toBe("peaking");
    expect(nodes.eqFilters[3].frequency.value).toBeCloseTo(2_400, 2);
    expect(nodes.eqFilters[3].gain.value).toBeCloseTo(5.0, 2);
    expect(nodes.eqFilters[3].Q.value).toBeCloseTo(1.8, 2);

    expect(nodes.eqFilters[5].type).toBe("highshelf");
    expect(nodes.eqFilters[5].gain.value).toBeCloseTo(-2.5, 2);

    // コンプレッサーノード検証
    expect(nodes.compressor.threshold.value).toBeCloseTo(-22, 2);
    expect(nodes.compressor.ratio.value).toBeCloseTo(4.5, 2);
    expect(nodes.compressor.knee.value).toBeCloseTo(8, 2);
    expect(nodes.compressor.attack.value).toBeCloseTo(0.012, 4);
    expect(nodes.compressor.release.value).toBeCloseTo(0.18, 4);
    expect(nodes.compressorMakeupGain.gain.value).toBeCloseTo(dbToLinear(3.0), 4);
    expect(nodes.compressorWetGain.gain.value).toBeCloseTo(0.8, 4);
    expect(nodes.compressorDryGain.gain.value).toBeCloseTo(0.2, 4);

    // ディレイノード検証
    expect(nodes.delay.delayTime.value).toBeCloseTo(0.32, 4);
    expect(nodes.delayFeedbackGain.gain.value).toBeCloseTo(0.42, 4);
    expect(nodes.delayWetGain.gain.value).toBeCloseTo(0.3, 4);
    expect(nodes.delayDryGain.gain.value).toBeCloseTo(0.7, 4);

    // リバーブ（ConvolverNode 合成インパルス応答）検証
    expect(nodes.reverb.buffer).not.toBeNull();
    const firstIr = nodes.reverb.buffer;
    expect(firstIr?.numberOfChannels).toBe(2);
    expect(firstIr?.length).toBeGreaterThan(48_000 * 2);
    const irEnergy = firstIr
      ? Array.from(firstIr.getChannelData(0)).reduce((acc, s) => acc + Math.abs(s), 0)
      : 0;
    expect(irEnergy).toBeGreaterThan(10);
    expect(nodes.reverbWetGain.gain.value).toBeCloseTo(0.4, 4);
    expect(nodes.reverbDryGain.gain.value).toBeCloseTo(0.6, 4);

    // Decay を変更すると合成 IR バッファが再生成されること
    engine.applyChain({
      ...chain,
      spatial: {
        ...chain.spatial,
        reverb: { ...chain.spatial.reverb, decaySec: 0.6 },
      },
    });
    expect(nodes.reverb.buffer).not.toBe(firstIr);
    expect(nodes.reverb.buffer?.length).toBeLessThan(firstIr?.length ?? Infinity);

    // マスターゲイン＆ステレオパン検証
    expect(nodes.masterGain.gain.value).toBeCloseTo(dbToLinear(-3.0), 4);
    expect(nodes.panner?.pan.value).toBeCloseTo(-0.35, 4);

    engine.dispose();
  });

  it("シナリオ 2: 全体バイパスおよび A/B バイパス聴き比べ切替時に全 DSP ゲインが 0dB フラットへ切り替わり、解除で即時復帰する", () => {
    const harness = createMockAudioContext(48_000);
    const concertChain = {
      ...applyFairlightPreset("concert_hall"),
      spatial: {
        ...applyFairlightPreset("concert_hall").spatial,
        delay: {
          enabled: true,
          delayMs: 250,
          feedback: 0.4,
          wetMix: 0.25,
          pingPong: false,
        },
      },
      outputGainDb: 4.5,
    };

    const engine = new FairlightWebAudioEngine({
      context: harness.context,
      initialChain: concertChain,
    });
    const nodes = engine.getNodes();

    // 有効状態ではプリセットのゲイン・リバーブ・ディレイ・出力ゲインが反映されている
    expect(nodes.eqFilters[5].gain.value).toBeCloseTo(2.0, 2);
    expect(nodes.reverbWetGain.gain.value).toBeGreaterThan(0.3);
    expect(nodes.delayWetGain.gain.value).toBeCloseTo(0.25, 2);
    expect(nodes.masterGain.gain.value).toBeCloseTo(dbToLinear(4.5), 3);

    // 1. 全体バイパス (chain.enabled = false) → 全 6 バンド 0 dB フラット・各 FX ウェット 0・マスターゲイン 1.0 (0 dB)
    engine.applyChain({ ...concertChain, enabled: false });
    expect(engine.isEffectivelyBypassed()).toBe(true);
    for (const filter of nodes.eqFilters) {
      expect(filter.type).toBe("peaking");
      expect(filter.gain.value).toBe(0);
    }
    expect(nodes.compressorWetGain.gain.value).toBe(0);
    expect(nodes.compressorDryGain.gain.value).toBe(1);
    expect(nodes.compressorMakeupGain.gain.value).toBe(1);
    expect(nodes.delayWetGain.gain.value).toBe(0);
    expect(nodes.delayFeedbackGain.gain.value).toBe(0);
    expect(nodes.delayDryGain.gain.value).toBe(1);
    expect(nodes.reverbWetGain.gain.value).toBe(0);
    expect(nodes.reverbDryGain.gain.value).toBe(1);
    expect(nodes.masterGain.gain.value).toBe(1);
    expect(nodes.panner?.pan.value).toBe(0);

    // 2. 全体バイパス解除 → 元の DSP 設定へ即時復帰
    engine.applyChain(concertChain);
    expect(engine.isEffectivelyBypassed()).toBe(false);
    expect(nodes.eqFilters[0].type).toBe("highpass");
    expect(nodes.eqFilters[5].gain.value).toBeCloseTo(2.0, 2);
    expect(nodes.masterGain.gain.value).toBeCloseTo(dbToLinear(4.5), 3);

    // 3. A/B バイパス聴き比べトグルでもチェーン設定を壊さず 0 dB フラットへ切替・復帰できる
    engine.setAbBypass(true);
    expect(engine.isAbBypassed()).toBe(true);
    expect(nodes.eqFilters.every((f) => f.gain.value === 0 && f.type === "peaking")).toBe(true);
    expect(nodes.masterGain.gain.value).toBe(1);
    expect(nodes.reverbWetGain.gain.value).toBe(0);

    engine.setAbBypass(false);
    expect(engine.isAbBypassed()).toBe(false);
    expect(nodes.eqFilters[5].gain.value).toBeCloseTo(2.0, 2);
    expect(nodes.masterGain.gain.value).toBeCloseTo(dbToLinear(4.5), 3);

    engine.dispose();
  });

  it("シナリオ 3: 内蔵試聴音源 3 種（ボーカル風 / BGM ビート / ノイズ除去テスト）の再生切替と FFT スペクトラム＆ピーク/RMS メーター取得", async () => {
    const harness = createMockAudioContext(48_000);
    const engine = new FairlightWebAudioEngine({
      context: harness.context,
      initialChain: applyFairlightPreset("voice_clear"),
    });

    // 3 種すべての内蔵試聴音源を順次再生・切替できること
    const expectedSources: FairlightPreviewSourceId[] = ["vocal_formant", "bgm_beat", "noise_test"];
    expect(FAIRLIGHT_PREVIEW_SOURCES.map((s) => s.id)).toEqual(expectedSources);

    await engine.startPreview("vocal_formant");
    expect(harness.resumedCount()).toBe(1);
    expect(engine.isPlaying()).toBe(true);
    expect(engine.getActiveSourceId()).toBe("vocal_formant");
    expect(harness.createdSources).toHaveLength(1);
    expect(harness.createdSources[0].started).toBe(true);
    expect(harness.createdSources[0].loop).toBe(true);
    expect(harness.createdSources[0].buffer?.numberOfChannels).toBe(2);

    // 各音源バッファが非無音かつ安全な [-1, 1] 振幅内に収まっていること
    for (const sourceId of expectedSources) {
      await engine.setPreviewSource(sourceId);
      const latest = harness.createdSources[harness.createdSources.length - 1];
      const left = latest.buffer?.getChannelData(0);
      expect(left).toBeDefined();
      let maxAbs = 0;
      if (left) {
        for (let i = 0; i < left.length; i += 1) {
          const abs = Math.abs(left[i]);
          if (abs > maxAbs) maxAbs = abs;
        }
      }
      expect(maxAbs).toBeGreaterThan(0.05);
      expect(maxAbs).toBeLessThanOrEqual(1.0);
    }
    // 音源切替時に前のソースが確実に停止されていること
    expect(harness.createdSources[0].stopped).toBe(true);
    expect(harness.createdSources[1].stopped).toBe(true);

    // AnalyserNode から対数 20Hz〜20kHz FFT スペクトラムバーとピーク/RMS・GR メーターを取得
    // 1kHz 付近の FFT bin (1000 / 24000 * 1024 ≈ 43) に強いエネルギーを設定
    harness.setAnalyserSpectrumByte(43, 220);
    const bars = engine.getSpectrumBins(48);
    expect(bars).toHaveLength(48);
    expect(bars[0].frequencyHz).toBeGreaterThanOrEqual(20);
    expect(bars[bars.length - 1].frequencyHz).toBeLessThanOrEqual(20_000);
    const midBar = bars.reduce((best, cur) =>
      Math.abs(cur.frequencyHz - 1_000) < Math.abs(best.frequencyHz - 1_000) ? cur : best,
    );
    expect(midBar.level).toBeGreaterThan(0.8);

    // Peak/RMS メーター＆コンプレッサー GR 実測
    harness.setAnalyserTimeDomainSine(0.5);
    harness.setCompressorReductionDb(-6.5);
    const liveMeter = engine.getMeterReading();
    expect(liveMeter.peakDb).toBeCloseTo(-6.0, 0);
    expect(liveMeter.rmsDb).toBeCloseTo(-9.0, 0);
    expect(liveMeter.vuRatio).toBeGreaterThan(0.75);
    expect(liveMeter.gainReductionDb).toBeCloseTo(6.5, 1);
    expect(liveMeter.clipping).toBe(false);

    // バイパス中は GR 読み取りが 0 dB になる
    engine.setAbBypass(true);
    expect(engine.getMeterReading().gainReductionDb).toBe(0);

    // 試聴停止でアクティブソースが停止・解放される
    engine.stopPreview();
    expect(engine.isPlaying()).toBe(false);
    expect(harness.createdSources[harness.createdSources.length - 1].stopped).toBe(true);

    engine.dispose();
  });

  it("シナリオ 4: 拡張後の FairlightRackPanel が SSR でエラーなく描画され、試聴バー・3種音源・A/B トグル・FFT オーバーレイを備える", () => {
    const harness = createMockAudioContext(48_000);
    harness.setAnalyserSpectrumByte(43, 204);
    const engine = new FairlightWebAudioEngine({ context: harness.context });
    const spectrumBars = engine.getSpectrumBins(32);
    engine.dispose();

    // 1. 既定 props（停止・無音時）の SSR 描画：ダミー緑点灯せず -∞ / 0% 消灯表示になること（Issue #124）
    const defaultHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        targetLabel: "A1 ボーカル試聴トラック",
      }),
    );
    expect(defaultHtml).toContain('data-testid="fairlight-rack-panel"');
    expect(defaultHtml).toContain(
      'data-testid="fairlight-telemetry-bar" data-meter-active="false"',
    );
    expect(defaultHtml).toContain('data-testid="fairlight-lufs-readout"');
    expect(defaultHtml).toContain(">-∞<");
    expect(defaultHtml).toContain(">-∞ dB<");
    expect(defaultHtml).toContain('data-testid="fairlight-vu-left"');
    expect(defaultHtml).toContain('style="width:0%"');
    expect(defaultHtml).toContain('data-testid="fairlight-preview-bar"');
    expect(defaultHtml).toContain('data-preview-source="vocal_formant"');
    expect(defaultHtml).toContain('data-preview-source="bgm_beat"');
    expect(defaultHtml).toContain('data-preview-source="noise_test"');
    expect(defaultHtml).toContain("ボーカル風");
    expect(defaultHtml).toContain("BGM ビート");
    expect(defaultHtml).toContain("ノイズ除去テスト");
    expect(defaultHtml).toContain('data-testid="fairlight-preview-toggle"');
    expect(defaultHtml).toContain("試聴再生");
    expect(defaultHtml).toContain('data-testid="mastering-ab-compare-toggle"');
    expect(defaultHtml).not.toContain('data-testid="fairlight-ab-bypass-toggle"');
    expect(defaultHtml).toContain('data-testid="fairlight-preview-status"');
    expect(defaultHtml).toContain('data-testid="fairlight-eq-spectrum-overlay"');
    expect(defaultHtml).toContain('data-spectrum-active="false"');

    // 2. 実信号レベル（inputLevelDb）および FFT スペクトラムバーが与えられた場合はメーターが点灯し EQ 背景へ実測バーが重ね描画されること
    const onChange = vi.fn();
    const withSpectrumHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        chain: applyFairlightPreset("voice_clear"),
        onChange,
        inputLevelDb: -12,
        initialSpectrumBars: spectrumBars,
      }),
    );
    expect(withSpectrumHtml).toContain(
      'data-testid="fairlight-telemetry-bar" data-meter-active="true"',
    );
    expect(withSpectrumHtml).not.toContain(">-∞<");
    expect(withSpectrumHtml).toContain('data-spectrum-active="true"');
    expect(withSpectrumHtml).toContain('data-testid="fairlight-fft-bar"');
    expect(withSpectrumHtml).toContain('data-testid="fairlight-eq-combined-curve"');
  });
});
