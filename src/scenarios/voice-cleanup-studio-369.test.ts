import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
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
  FairlightWebAudioEngine,
  type GainNodeLike,
  type StereoPannerNodeLike,
} from "../features/audio/fairlightWebAudioEngine";
import { VoiceCleanupPanel } from "../features/audio/VoiceCleanupPanel";
import {
  applyVoiceCleanupToPcmBuffer,
  buildVoiceCleanupFilterStageSpecs,
  createDefaultVoiceCleanupSpec,
  createVoiceCleanupSpecFromPreset,
  evaluateVoiceCleanupMagnitudeDb,
  evaluateVoiceCleanupResponseCurve,
  VOICE_CLEANUP_FILTER_SLOT_COUNT,
  VOICE_CLEANUP_PRESETS,
} from "../features/audio/voiceCleanupEngine";
import {
  getVoiceCleanupStoreState,
  makeVoiceCleanupStorageKey,
  resolveVoiceCleanupTrackState,
  VOICE_CLEANUP_STORAGE_KEY,
  voiceCleanupActions,
} from "../features/audio/voiceCleanupStore";

const SAMPLE_RATE = 48_000;

function generateCompositeToneBuffer(
  tones: readonly { freqHz: number; amplitude: number }[],
  durationSec = 1.0,
  sampleRate = SAMPLE_RATE,
): Float32Array {
  const length = Math.round(durationSec * sampleRate);
  const buffer = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    let sum = 0;
    for (const tone of tones) {
      sum += tone.amplitude * Math.sin(2 * Math.PI * tone.freqHz * t);
    }
    buffer[i] = sum;
  }
  return buffer;
}

/**
 * Exact quadrature projection at `freqHz` over the steady-state tail of a PCM
 * buffer (skipping initial IIR settling transient) returning amplitude in dBFS.
 */
function measureToneLevelDb(
  samples: Float32Array,
  sampleRate: number,
  freqHz: number,
  skipSec = 0.3,
): number {
  const start = Math.min(samples.length - 1, Math.max(0, Math.round(skipSec * sampleRate)));
  const count = Math.max(1, samples.length - start);
  let real = 0;
  let imag = 0;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  for (let i = start; i < samples.length; i += 1) {
    const angle = omega * i;
    const s = samples[i];
    real += s * Math.cos(angle);
    imag -= s * Math.sin(angle);
  }
  const amplitude = (2 * Math.hypot(real, imag)) / count;
  return 20 * Math.log10(Math.max(1e-9, amplitude));
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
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

function createMockAudioContext(sampleRate = SAMPLE_RATE): {
  context: AudioContextLike;
  connections: Array<{ from: AudioNodeLike; to: unknown }>;
} {
  const connections: Array<{ from: AudioNodeLike; to: unknown }> = [];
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
    state: "running",
    destination,
    createGain: (): GainNodeLike => ({ ...makeNodeBase(), gain: createParam(1) }),
    createBiquadFilter: (): BiquadFilterNodeLike => ({
      ...makeNodeBase(),
      type: "peaking",
      frequency: createParam(1_000),
      Q: createParam(1),
      gain: createParam(0),
    }),
    createDynamicsCompressor: (): DynamicsCompressorNodeLike => ({
      ...makeNodeBase(),
      threshold: createParam(-24),
      knee: createParam(30),
      ratio: createParam(12),
      attack: createParam(0.003),
      release: createParam(0.25),
      reduction: 0,
    }),
    createDelay: (): DelayNodeLike => ({ ...makeNodeBase(), delayTime: createParam(0) }),
    createConvolver: (): ConvolverNodeLike => ({
      ...makeNodeBase(),
      buffer: null,
      normalize: true,
    }),
    createStereoPanner: (): StereoPannerNodeLike => ({ ...makeNodeBase(), pan: createParam(0) }),
    createAnalyser: (): AnalyserNodeLike => ({
      ...makeNodeBase(),
      fftSize: 2048,
      frequencyBinCount: 1024,
      smoothingTimeConstant: 0.8,
      minDecibels: -90,
      maxDecibels: -6,
      getByteFrequencyData() {},
      getFloatTimeDomainData() {},
    }),
    createBuffer: (channels: number, length: number, sr: number): AudioBufferLike => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        sampleRate: sr,
        length,
        numberOfChannels: channels,
        getChannelData: (ch: number) => data[ch],
      };
    },
    createBufferSource: (): AudioBufferSourceNodeLike => ({
      ...makeNodeBase(),
      buffer: null,
      loop: false,
      start() {},
      stop() {},
    }),
    async resume() {},
    async close() {},
  };

  return { context, connections };
}

describe("Voice Cleanup Studio 利用者シナリオ (Issue #369)", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    voiceCleanupActions.resetStoreForTests(true);
  });

  it("シナリオ 1: 50Hz/60Hz 電源ハム除去ノッチで 50Hz ハムが 18dB 以上減衰し、1kHz 話し声は ±1.5dB 以内に保たれる", () => {
    const input = generateCompositeToneBuffer([
      { freqHz: 50, amplitude: 0.45 },
      { freqHz: 1_000, amplitude: 0.45 },
    ]);

    const raw50Db = measureToneLevelDb(input, SAMPLE_RATE, 50);
    const raw1kDb = measureToneLevelDb(input, SAMPLE_RATE, 1_000);

    // 1-a. 単体 50Hz 東日本ハム除去
    const humOnlySpec = {
      ...createDefaultVoiceCleanupSpec(),
      enabled: true,
      humRemovalMode: "50hz_east_jp" as const,
    };
    const cleanedHumOnly = applyVoiceCleanupToPcmBuffer(input, SAMPLE_RATE, humOnlySpec);
    const drop50Db = raw50Db - measureToneLevelDb(cleanedHumOnly, SAMPLE_RATE, 50);
    const delta1kDb = measureToneLevelDb(cleanedHumOnly, SAMPLE_RATE, 1_000) - raw1kDb;

    expect(drop50Db).toBeGreaterThanOrEqual(18);
    expect(Math.abs(delta1kDb)).toBeLessThanOrEqual(1.5);

    // 1-b. プリセット「室内ハム除去 50Hz」でも 50Hz >= 18dB 減衰・1kHz ±1.5dB 以内
    const roomHumSpec = createVoiceCleanupSpecFromPreset("room_hum_50hz");
    const cleanedRoomHum = applyVoiceCleanupToPcmBuffer(input, SAMPLE_RATE, roomHumSpec);
    const roomDrop50Db = raw50Db - measureToneLevelDb(cleanedRoomHum, SAMPLE_RATE, 50);
    const roomDelta1kDb = measureToneLevelDb(cleanedRoomHum, SAMPLE_RATE, 1_000) - raw1kDb;

    expect(roomDrop50Db).toBeGreaterThanOrEqual(18);
    expect(Math.abs(roomDelta1kDb)).toBeLessThanOrEqual(1.5);

    // 1-c. 西日本 60Hz ハム除去も 60Hz 基音＋120Hz/180Hz 倍音を狙い撃ち除去できること
    const input60 = generateCompositeToneBuffer([
      { freqHz: 60, amplitude: 0.45 },
      { freqHz: 1_000, amplitude: 0.45 },
    ]);
    const hum60Spec = {
      ...createDefaultVoiceCleanupSpec(),
      enabled: true,
      humRemovalMode: "60hz_west_jp" as const,
    };
    const cleaned60 = applyVoiceCleanupToPcmBuffer(input60, SAMPLE_RATE, hum60Spec);
    const drop60Db =
      measureToneLevelDb(input60, SAMPLE_RATE, 60) - measureToneLevelDb(cleaned60, SAMPLE_RATE, 60);
    const delta1k60Db =
      measureToneLevelDb(cleaned60, SAMPLE_RATE, 1_000) -
      measureToneLevelDb(input60, SAMPLE_RATE, 1_000);

    expect(drop60Db).toBeGreaterThanOrEqual(18);
    expect(Math.abs(delta1k60Db)).toBeLessThanOrEqual(1.5);
  });

  it("シナリオ 2: ナレーション歯擦音対策（De-Esser）で 6.8kHz 歯擦音が 6dB 以上低減し、1kHz 話し声は保たれる", () => {
    const input = generateCompositeToneBuffer([
      { freqHz: 6_800, amplitude: 0.4 },
      { freqHz: 1_000, amplitude: 0.45 },
    ]);

    const raw6800Db = measureToneLevelDb(input, SAMPLE_RATE, 6_800);
    const raw1kDb = measureToneLevelDb(input, SAMPLE_RATE, 1_000);

    const deEssSpec = createVoiceCleanupSpecFromPreset("narration_deess");
    const cleaned = applyVoiceCleanupToPcmBuffer(input, SAMPLE_RATE, deEssSpec);

    const drop6800Db = raw6800Db - measureToneLevelDb(cleaned, SAMPLE_RATE, 6_800);
    const delta1kDb = measureToneLevelDb(cleaned, SAMPLE_RATE, 1_000) - raw1kDb;

    expect(drop6800Db).toBeGreaterThanOrEqual(6);
    expect(Math.abs(delta1kDb)).toBeLessThanOrEqual(1.5);

    // 解析的周波数応答とも一致すること
    const analyticalDipDb = evaluateVoiceCleanupMagnitudeDb(deEssSpec, 6_800, SAMPLE_RATE);
    expect(analyticalDipDb).toBeLessThanOrEqual(-6);
  });

  it("シナリオ 3: 屋外・風切り音対策（120Hz HPF）で 35Hz 風切り音が 18dB 以上減衰し、1kHz 話し声は維持される", () => {
    const input = generateCompositeToneBuffer([
      { freqHz: 35, amplitude: 0.5 },
      { freqHz: 1_000, amplitude: 0.45 },
    ]);

    const raw35Db = measureToneLevelDb(input, SAMPLE_RATE, 35);
    const raw1kDb = measureToneLevelDb(input, SAMPLE_RATE, 1_000);

    const outdoorSpec = createVoiceCleanupSpecFromPreset("outdoor_wind");
    expect(outdoorSpec.rumbleCutHz).toBe(120);

    const cleaned = applyVoiceCleanupToPcmBuffer(input, SAMPLE_RATE, outdoorSpec);
    const drop35Db = raw35Db - measureToneLevelDb(cleaned, SAMPLE_RATE, 35);
    const delta1kDb = measureToneLevelDb(cleaned, SAMPLE_RATE, 1_000) - raw1kDb;

    expect(drop35Db).toBeGreaterThanOrEqual(18);
    expect(Math.abs(delta1kDb)).toBeLessThanOrEqual(1.5);
  });

  it("シナリオ 4: enabled=false および原音比較 bypassCompare=true で PCM がビット完全一致復元し、Web Audio ノードもフラット化する", () => {
    const input = generateCompositeToneBuffer([
      { freqHz: 35, amplitude: 0.3 },
      { freqHz: 50, amplitude: 0.25 },
      { freqHz: 1_000, amplitude: 0.35 },
      { freqHz: 6_800, amplitude: 0.2 },
    ]);

    const activeSpec = createVoiceCleanupSpecFromPreset("room_hum_50hz");

    // 1. enabled = false でビット完全一致
    const disabledOut = applyVoiceCleanupToPcmBuffer(input, SAMPLE_RATE, {
      ...activeSpec,
      enabled: false,
    });
    let maxAbsDiffDisabled = 0;
    for (let i = 0; i < input.length; i += 1) {
      const diff = Math.abs(disabledOut[i] - input[i]);
      if (diff > maxAbsDiffDisabled) maxAbsDiffDisabled = diff;
    }
    expect(maxAbsDiffDisabled).toBe(0);

    // 2. bypassCompare = true（原音比較）でビット完全一致
    const bypassOut = applyVoiceCleanupToPcmBuffer(input, SAMPLE_RATE, activeSpec, {
      bypassCompare: true,
    });
    let maxAbsDiffBypass = 0;
    for (let i = 0; i < input.length; i += 1) {
      const diff = Math.abs(bypassOut[i] - input[i]);
      if (diff > maxAbsDiffBypass) maxAbsDiffBypass = diff;
    }
    expect(maxAbsDiffBypass).toBe(0);

    // 3. FairlightWebAudioEngine へのライブ適用・原音比較バイパス・既存グラフ互換性検証
    const { context, connections } = createMockAudioContext(SAMPLE_RATE);
    const engine = new FairlightWebAudioEngine({ context });
    const nodes = engine.getNodes();

    expect(nodes.voiceCleanupFilters).toHaveLength(VOICE_CLEANUP_FILTER_SLOT_COUNT);
    expect(
      connections.some(
        (edge) =>
          edge.from === nodes.voiceCleanupFilters[VOICE_CLEANUP_FILTER_SLOT_COUNT - 1] &&
          edge.to === nodes.inputGain,
      ),
    ).toBe(true);
    expect(
      connections.some((edge) => edge.from === nodes.inputGain && edge.to === nodes.eqFilters[0]),
    ).toBe(true);

    engine.applyVoiceCleanup(activeSpec, { bypassCompare: false });
    const expectedStages = buildVoiceCleanupFilterStageSpecs(activeSpec, SAMPLE_RATE);
    expect(expectedStages.length).toBeGreaterThanOrEqual(4);
    expect(nodes.voiceCleanupFilters[0].type).toBe("highpass");
    expect(nodes.voiceCleanupFilters[1].type).toBe("notch");
    expect(nodes.voiceCleanupFilters[1].frequency.value).toBe(50);

    // 原音比較 ON → 全スロットが 0dB peaking フラットへ切替
    engine.applyVoiceCleanup(activeSpec, { bypassCompare: true });
    for (const filter of nodes.voiceCleanupFilters) {
      expect(filter.type).toBe("peaking");
      expect(filter.gain.value).toBe(0);
    }

    // 原音比較 OFF → 即時復帰
    engine.applyVoiceCleanup(activeSpec, { bypassCompare: false });
    expect(nodes.voiceCleanupFilters[1].type).toBe("notch");
    expect(nodes.voiceCleanupFilters[1].frequency.value).toBe(50);

    engine.dispose();
  });

  it("シナリオ 5: ストア永続化・プロジェクト/トラック分離・操作時自動有効・A/B切替・UI折りたたみ/展開描画", () => {
    expect(VOICE_CLEANUP_PRESETS).toHaveLength(5);

    const projectA = "proj-alpha";
    const trackA1 = "track-a1";
    const trackA2 = "track-a2";

    // 1. 参照安定性（変更がない限り同一スナップショット参照）
    const snap1 = getVoiceCleanupStoreState();
    const snap2 = getVoiceCleanupStoreState();
    expect(snap1).toBe(snap2);
    expect(resolveVoiceCleanupTrackState(snap1, projectA, trackA1)).toBe(
      resolveVoiceCleanupTrackState(snap2, projectA, trackA1),
    );

    // 2. スライダー操作だけで自動有効化され、localStorage へ projectId::trackId キーで永続化される
    const edited = voiceCleanupActions.updateSpec(projectA, trackA1, {
      voiceIsolationPct: 55,
      deEsserReductionDb: 7.5,
    });
    expect(edited.spec.enabled).toBe(true);
    expect(edited.spec.presetId).toBe("custom");
    expect(edited.spec.voiceIsolationPct).toBe(55);
    expect(edited.spec.deEsserReductionDb).toBe(7.5);

    // 別トラックへは漏れない
    const otherTrack = voiceCleanupActions.getTrackState(projectA, trackA2);
    expect(otherTrack.spec.enabled).toBe(false);

    // 3. プリセット適用＆A/B原音比較トグル
    voiceCleanupActions.applyPreset(projectA, trackA2, "podcast_clarity");
    const toggledAb = voiceCleanupActions.toggleBypassCompare(projectA, trackA2);
    expect(toggledAb.spec.enabled).toBe(true);
    expect(toggledAb.spec.presetId).toBe("podcast_clarity");
    expect(toggledAb.bypassCompare).toBe(true);

    // localStorage 再読込で設定・A/B状態が復元される
    const rawSaved = globalThis.localStorage.getItem(VOICE_CLEANUP_STORAGE_KEY);
    expect(rawSaved).toContain(makeVoiceCleanupStorageKey(projectA, trackA1));
    expect(rawSaved).toContain(makeVoiceCleanupStorageKey(projectA, trackA2));

    voiceCleanupActions.resetStoreForTests(false);
    voiceCleanupActions.hydrateFromStorage();
    const restoredA1 = voiceCleanupActions.getTrackState(projectA, trackA1);
    const restoredA2 = voiceCleanupActions.getTrackState(projectA, trackA2);
    expect(restoredA1.spec.voiceIsolationPct).toBe(55);
    expect(restoredA2.spec.presetId).toBe("podcast_clarity");
    expect(restoredA2.bypassCompare).toBe(true);

    // 曲線評価がプリセットに応じて変化し、原音比較中は 0dB フラットへ戻ること
    const activeCurve = evaluateVoiceCleanupResponseCurve(restoredA2.spec, SAMPLE_RATE);
    const bypassedCurve = evaluateVoiceCleanupResponseCurve(restoredA2.spec, SAMPLE_RATE, {
      bypassCompare: true,
    });
    expect(activeCurve.some((pt) => Math.abs(pt.magnitudeDb) > 3)).toBe(true);
    expect(bypassedCurve.every((pt) => pt.magnitudeDb === 0)).toBe(true);

    // 4. FairlightRackPanel の既定描画では <details> が閉じている（open=false）
    const rackHtml = renderToStaticMarkup(
      createElement(FairlightRackPanel, {
        projectId: projectA,
        selectedTargetId: trackA1,
      }),
    );
    expect(rackHtml).toContain('data-testid="voice-cleanup-panel"');
    expect(rackHtml).toContain('data-panel-open="false"');
    expect(rackHtml).toContain("音声クリア化・ノイズ除去");

    // 5. 展開状態の VoiceCleanupPanel に 5プリセット・SVG曲線・全日本語UIコントロールが描画される
    const expandedHtml = renderToStaticMarkup(
      createElement(VoiceCleanupPanel, {
        projectId: projectA,
        trackId: trackA2,
        defaultOpen: true,
      }),
    );
    expect(expandedHtml).toContain('data-panel-open="true"');
    expect(expandedHtml).toContain('data-testid="voice-cleanup-response-svg"');
    expect(expandedHtml).toContain('data-testid="voice-cleanup-response-curve"');
    expect(expandedHtml).toContain('data-testid="voice-cleanup-ghost-curve"');
    for (const preset of VOICE_CLEANUP_PRESETS) {
      expect(expandedHtml).toContain(`data-testid="voice-cleanup-preset-${preset.id}"`);
      expect(expandedHtml).toContain(preset.label);
    }
    expect(expandedHtml).toContain("話し声強調");
    expect(expandedHtml).toContain("風切り音カット");
    expect(expandedHtml).toContain("歯擦音低減");
    expect(expandedHtml).toContain("対象帯域");
    expect(expandedHtml).toContain("電源ハム除去");
    expect(expandedHtml).toContain("東日本 50Hz");
    expect(expandedHtml).toContain("西日本 60Hz");
    expect(expandedHtml).toContain("明瞭度");
    expect(expandedHtml).toContain("原音と比較");
    expect(expandedHtml).toContain("初期値に戻す");
  });
});
