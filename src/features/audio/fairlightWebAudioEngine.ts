/**
 * Real-time Web Audio API DSP preview engine for Fairlight Audio Studio (Issue #88).
 *
 * Signal topology:
 *   PreviewSource / External Input
 *     -> inputGain
 *     -> 6-Band Parametric EQ (BiquadFilterNode x 6)
 *     -> Compressor (DynamicsCompressorNode + Makeup Gain + Dry/Wet parallel mix)
 *     -> Delay (DelayNode + Feedback GainNode + Dry/Wet mix)
 *     -> Synthetic Impulse Reverb (ConvolverNode + Dry/Wet mix)
 *     -> Master Output Gain (GainNode)
 *     -> Stereo Panner (StereoPannerNode, optional fallback)
 *     -> AnalyserNode (real-time logarithmic FFT spectrum + Peak/RMS meter)
 *     -> AudioContext.destination
 *
 * Designed to run safely in Browser / Tauri WebView and remain 100% verifiable
 * under SSR / Node Vitest environments via injectable `AudioContextLike`.
 */

import {
  clampFinite,
  createDefaultFairlightChain,
  DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  type EqFilterType,
  type FairlightAudioChain,
  MAX_EQ_FREQ_HZ,
  MAX_EQ_GAIN_DB,
  MAX_EQ_Q,
  MAX_OUTPUT_GAIN_DB,
  MIN_EQ_FREQ_HZ,
  MIN_EQ_GAIN_DB,
  MIN_EQ_Q,
  MIN_OUTPUT_GAIN_DB,
  type ReverbSettings,
} from "./audioDspTypes";
import { dbToLinear, dbToMeterRatio, frequencyToNormalizedX, linearToDb } from "./audioEqMath";
import {
  buildVoiceCleanupFilterStageSpecs,
  createDefaultVoiceCleanupSpec,
  normalizeVoiceCleanupSpec,
  VOICE_CLEANUP_FILTER_SLOT_COUNT,
  type VoiceCleanupSpec,
} from "./voiceCleanupEngine";

export type FairlightPreviewSourceId = "vocal_formant" | "bgm_beat" | "noise_test";

export interface FairlightPreviewSourceOption {
  id: FairlightPreviewSourceId;
  label: string;
  shortLabel: string;
  description: string;
}

export const FAIRLIGHT_PREVIEW_SOURCES: readonly FairlightPreviewSourceOption[] = [
  {
    id: "vocal_formant",
    label: "ボーカル風",
    shortLabel: "ボーカル",
    description: "声帯ホルマントを模した音声テスト信号（EQ・コンプ・残響の確認向け）",
  },
  {
    id: "bgm_beat",
    label: "BGM ビート",
    shortLabel: "BGM",
    description: "キック・スネア・ハイハットとベースを重ねた 120 BPM リズム試聴信号",
  },
  {
    id: "noise_test",
    label: "ノイズ除去テスト",
    shortLabel: "ノイズ",
    description: "広帯域ホワイトノイズ＋低域ハム＋声帯域テスト信号（フィルタ・ノイズ対策確認向け）",
  },
] as const;

export interface AudioParamLike {
  value: number;
  setValueAtTime?: (value: number, startTime: number) => unknown;
  setTargetAtTime?: (target: number, startTime: number, timeConstant: number) => unknown;
}

export interface AudioNodeLike {
  connect: (
    destination: AudioNodeLike | unknown,
    outputIndex?: number,
    inputIndex?: number,
  ) => unknown;
  disconnect: () => void;
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike;
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType;
  frequency: AudioParamLike;
  Q: AudioParamLike;
  gain: AudioParamLike;
}

export interface DynamicsCompressorNodeLike extends AudioNodeLike {
  threshold: AudioParamLike;
  knee: AudioParamLike;
  ratio: AudioParamLike;
  attack: AudioParamLike;
  release: AudioParamLike;
  readonly reduction?: number;
}

export interface DelayNodeLike extends AudioNodeLike {
  delayTime: AudioParamLike;
}

export interface ConvolverNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  normalize?: boolean;
}

export interface StereoPannerNodeLike extends AudioNodeLike {
  pan: AudioParamLike;
}

export interface AnalyserNodeLike extends AudioNodeLike {
  fftSize: number;
  readonly frequencyBinCount: number;
  smoothingTimeConstant: number;
  minDecibels: number;
  maxDecibels: number;
  getByteFrequencyData: (array: Uint8Array<ArrayBuffer>) => void;
  getFloatFrequencyData?: (array: Float32Array<ArrayBuffer>) => void;
  getFloatTimeDomainData?: (array: Float32Array<ArrayBuffer>) => void;
  getByteTimeDomainData?: (array: Uint8Array<ArrayBuffer>) => void;
}

export interface AudioBufferLike {
  readonly sampleRate: number;
  readonly length: number;
  readonly numberOfChannels: number;
  getChannelData: (channel: number) => Float32Array;
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null;
  loop: boolean;
  start: (when?: number) => void;
  stop: (when?: number) => void;
}

export interface AudioContextLike {
  readonly sampleRate: number;
  readonly currentTime?: number;
  readonly state?: AudioContextState | string;
  readonly destination: AudioNodeLike | unknown;
  createGain: () => GainNodeLike;
  createBiquadFilter: () => BiquadFilterNodeLike;
  createDynamicsCompressor: () => DynamicsCompressorNodeLike;
  createDelay: (maxDelayTime?: number) => DelayNodeLike;
  createConvolver: () => ConvolverNodeLike;
  createStereoPanner?: () => StereoPannerNodeLike;
  createChannelSplitter?: (numberOfOutputs?: number) => AudioNodeLike;
  createAnalyser: () => AnalyserNodeLike;
  createBuffer: (numberOfChannels: number, length: number, sampleRate: number) => AudioBufferLike;
  createBufferSource: () => AudioBufferSourceNodeLike;
  resume?: () => Promise<void>;
  close?: () => Promise<void>;
}

export interface FairlightSpectrumBar {
  frequencyHz: number;
  normalizedX: number;
  /** Normalized amplitude in [0, 1] suitable for EQ background bar height */
  level: number;
  /** Estimated bin level in dBFS */
  db: number;
}

export interface FairlightLiveMeterReading {
  rmsDb: number;
  peakDb: number;
  vuRatio: number;
  gainReductionDb: number;
  clipping: boolean;
}

export interface FairlightWebAudioNodes {
  voiceCleanupFilters: readonly BiquadFilterNodeLike[];
  inputGain: GainNodeLike;
  eqFilters: readonly [
    BiquadFilterNodeLike,
    BiquadFilterNodeLike,
    BiquadFilterNodeLike,
    BiquadFilterNodeLike,
    BiquadFilterNodeLike,
    BiquadFilterNodeLike,
  ];
  compressor: DynamicsCompressorNodeLike;
  compressorMakeupGain: GainNodeLike;
  compressorDryGain: GainNodeLike;
  compressorWetGain: GainNodeLike;
  compressorSumGain: GainNodeLike;
  delay: DelayNodeLike;
  delayFeedbackGain: GainNodeLike;
  delayDryGain: GainNodeLike;
  delayWetGain: GainNodeLike;
  delaySumGain: GainNodeLike;
  reverb: ConvolverNodeLike;
  reverbDryGain: GainNodeLike;
  reverbWetGain: GainNodeLike;
  reverbSumGain: GainNodeLike;
  masterGain: GainNodeLike;
  panner: StereoPannerNodeLike | null;
  analyser: AnalyserNodeLike;
  channelSplitter: AudioNodeLike | null;
  leftAnalyser: AnalyserNodeLike | null;
  rightAnalyser: AnalyserNodeLike | null;
}

export interface FairlightWebAudioEngineOptions {
  context?: AudioContextLike;
  initialChain?: FairlightAudioChain;
  initialVoiceCleanup?: VoiceCleanupSpec;
  fftSize?: number;
}

const MAX_DELAY_SEC = 2.5;
const PREVIEW_LOOP_DURATION_SEC = 2.0;

/**
 * Deterministic PRNG (Mulberry32) so synthetic reverb impulse responses and test
 * noise sources produce reproducible audio across browsers and headless tests.
 */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export function mapEqFilterTypeToBiquad(filterType: EqFilterType): BiquadFilterType {
  switch (filterType) {
    case "high_pass":
      return "highpass";
    case "low_shelf":
      return "lowshelf";
    case "peaking":
      return "peaking";
    case "high_shelf":
      return "highshelf";
    case "low_pass":
      return "lowpass";
  }
}

export function isWebAudioSupported(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  return typeof win.AudioContext === "function" || typeof win.webkitAudioContext === "function";
}

export function createBrowserAudioContext(): AudioContextLike | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = win.AudioContext ?? win.webkitAudioContext;
  if (typeof Ctor !== "function") return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Generates a stereo synthetic room impulse response buffer for `ConvolverNode`
 * incorporating pre-delay, room-size early reflections, exponential decay, and
 * one-pole high-frequency damping.
 */
export function buildSyntheticReverbImpulse(
  ctx: AudioContextLike,
  reverb: Pick<ReverbSettings, "roomSize" | "decaySec" | "preDelayMs" | "damping">,
): AudioBufferLike {
  const sampleRate = Math.max(8_000, Math.round(ctx.sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ));
  const decaySec = clampFinite(reverb.decaySec, 0.1, 4.0, 1.2);
  const preDelaySec = clampFinite(reverb.preDelayMs, 0, 150, 20) / 1_000;
  const roomSize = clampFinite(reverb.roomSize, 0, 1, 0.45);
  const damping = clampFinite(reverb.damping, 0, 1, 0.4);

  const preDelaySamples = Math.round(preDelaySec * sampleRate);
  const tailSamples = Math.max(256, Math.round(decaySec * sampleRate));
  const totalSamples = Math.min(sampleRate * 5, preDelaySamples + tailSamples);

  const buffer = ctx.createBuffer(2, totalSamples, sampleRate);
  const decayPower = 1.6 + damping * 2.4;
  const lowPassAlpha = clampFinite(1 - damping * 0.82, 0.08, 1.0, 0.6);

  for (let ch = 0; ch < 2; ch += 1) {
    const channelData = buffer.getChannelData(ch);
    const rand = createSeededRandom(ch === 0 ? 0x517cc1b7 : 0x9e3779b9);

    // Subtle early reflections scaled by roomSize
    const earlyTapMs = [9, 17, 29, 43];
    for (let tapIdx = 0; tapIdx < earlyTapMs.length; tapIdx += 1) {
      const offsetMs = earlyTapMs[tapIdx] * (0.45 + roomSize * 0.9) + (ch === 1 ? 3 : 0);
      const sampleIdx = preDelaySamples + Math.round((offsetMs / 1_000) * sampleRate);
      if (sampleIdx >= 0 && sampleIdx < totalSamples) {
        const sign = (tapIdx + ch) % 2 === 0 ? 1 : -1;
        channelData[sampleIdx] += sign * (0.42 / (tapIdx + 1));
      }
    }

    let lpState = 0;
    for (let i = preDelaySamples; i < totalSamples; i += 1) {
      const t = (i - preDelaySamples) / Math.max(1, totalSamples - preDelaySamples);
      const white = rand() * 2 - 1;
      lpState += lowPassAlpha * (white - lpState);
      const envelope = (1 - t) ** decayPower * Math.exp(-2.6 * t);
      const densityGain = 0.35 + roomSize * 0.45;
      channelData[i] += lpState * envelope * densityGain;
    }
  }

  return buffer;
}

/**
 * Generates a 2-second seamless stereo preview test buffer for auditioning
 * Fairlight EQ, Dynamics, Delay, and Reverb without needing external audio files.
 */
export function buildPreviewTestBuffer(
  ctx: AudioContextLike,
  sourceId: FairlightPreviewSourceId,
): AudioBufferLike {
  const sampleRate = Math.max(8_000, Math.round(ctx.sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ));
  const length = Math.max(1_024, Math.round(sampleRate * PREVIEW_LOOP_DURATION_SEC));
  const buffer = ctx.createBuffer(2, length, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  if (sourceId === "vocal_formant") {
    // Formant-shaped voiced speech cadence with natural syllable envelope & breath harmonics
    const rand = createSeededRandom(0x2026a110);
    let phaseF0 = 0;
    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      const phrasePos = (t % 1.0) / 1.0;
      const syllableEnv =
        Math.sin(Math.PI * Math.min(1, phrasePos / 0.85)) ** 1.4 *
        (0.55 + 0.45 * Math.sin(2 * Math.PI * 3.0 * t) ** 2);
      const f0 = 148 + 18 * Math.sin(2 * Math.PI * 0.5 * t) + 2.5 * Math.sin(2 * Math.PI * 5.2 * t);
      phaseF0 += (2 * Math.PI * f0) / sampleRate;

      // Fundamental + vocal formants around 520 Hz (F1), 1550 Hz (F2), 2950 Hz (F3)
      const glottal =
        0.48 * Math.sin(phaseF0) +
        0.3 * Math.sin(2 * phaseF0) +
        0.22 * Math.sin(3 * phaseF0) +
        0.16 * Math.sin(4 * phaseF0);
      const formant1 = 0.34 * Math.sin(2 * Math.PI * 520 * t) * (0.6 + 0.4 * Math.sin(phaseF0));
      const formant2 = 0.24 * Math.sin(2 * Math.PI * 1_550 * t) * (0.5 + 0.5 * Math.sin(phaseF0));
      const formant3 = 0.14 * Math.sin(2 * Math.PI * 2_950 * t) * (0.5 + 0.5 * Math.sin(phaseF0));
      const breath = (rand() * 2 - 1) * 0.035;

      const sample = (glottal + formant1 + formant2 + formant3 + breath) * syllableEnv * 0.42;
      left[i] = sample;
      right[i] = sample * 0.98 + formant2 * syllableEnv * 0.02;
    }
    return buffer;
  }

  if (sourceId === "bgm_beat") {
    // 120 BPM 4-beat loop: kick on 1 & 3, snare on 2 & 4, 8th hi-hats, warm bass/pad chord
    const rand = createSeededRandom(0x2026b3a7);
    const beatDur = 0.5;
    for (let i = 0; i < length; i += 1) {
      const t = i / sampleRate;
      const beatIndex = Math.floor(t / beatDur);
      const beatT = t - beatIndex * beatDur;
      const eighthT = t % (beatDur * 0.5);

      // Punchy kick on beats 0 and 2
      let kick = 0;
      if (beatIndex % 2 === 0 && beatT < 0.22) {
        const kickFreq = 48 + 115 * Math.exp(-beatT * 28);
        kick = Math.sin(2 * Math.PI * kickFreq * beatT) * Math.exp(-beatT * 14) * 0.65;
      }

      // Snare on beats 1 and 3
      let snare = 0;
      if (beatIndex % 2 === 1 && beatT < 0.18) {
        const body = Math.sin(2 * Math.PI * 190 * beatT) * Math.exp(-beatT * 24);
        const snap = (rand() * 2 - 1) * Math.exp(-beatT * 26);
        snare = (body * 0.35 + snap * 0.45) * 0.7;
      }

      // 8th-note hi-hat tick
      const hat =
        eighthT < 0.045
          ? (rand() * 2 - 1) * Math.exp(-eighthT * 85) * 0.16 * (i % 2 === 0 ? 1 : -1)
          : 0;

      // Warm musical bass + stereo chord pad (A2 / E3 / C#4 / A4)
      const bass = Math.sin(2 * Math.PI * 110 * t) * 0.22 + Math.sin(2 * Math.PI * 220 * t) * 0.08;
      const padL =
        0.1 * Math.sin(2 * Math.PI * 329.63 * t) + 0.08 * Math.sin(2 * Math.PI * 440 * t);
      const padR =
        0.1 * Math.sin(2 * Math.PI * 331.0 * t) + 0.08 * Math.sin(2 * Math.PI * 554.37 * t);

      left[i] = clampFinite((kick + snare + hat + bass + padL) * 0.58, -0.95, 0.95, 0);
      right[i] = clampFinite((kick + snare - hat * 0.8 + bass + padR) * 0.58, -0.95, 0.95, 0);
    }
    return buffer;
  }

  // "noise_test": Broadband white noise + 60Hz hum + voice-band test tone pulse
  const randL = createSeededRandom(0x2026c0de);
  const randR = createSeededRandom(0x2026d00d);
  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const whiteL = (randL() * 2 - 1) * 0.24;
    const whiteR = (randR() * 2 - 1) * 0.24;
    const hum = 0.12 * Math.sin(2 * Math.PI * 60 * t) + 0.06 * Math.sin(2 * Math.PI * 120 * t);
    const pulseEnv = Math.sin(Math.PI * ((t % 1.0) / 1.0)) ** 4;
    const midTone =
      (0.22 * Math.sin(2 * Math.PI * 880 * t) + 0.14 * Math.sin(2 * Math.PI * 2_400 * t)) *
      pulseEnv;

    left[i] = clampFinite((whiteL + hum + midTone) * 0.72, -0.95, 0.95, 0);
    right[i] = clampFinite((whiteR + hum + midTone) * 0.72, -0.95, 0.95, 0);
  }
  return buffer;
}

function setParamValue(param: AudioParamLike, value: number): void {
  const safe = Number.isFinite(value) ? value : 0;
  param.value = safe;
}

function computeReverbSignature(reverb: ReverbSettings, sampleRate: number): string {
  return [
    sampleRate,
    reverb.roomSize.toFixed(3),
    reverb.decaySec.toFixed(3),
    Math.round(reverb.preDelayMs),
    reverb.damping.toFixed(3),
  ].join("|");
}

function evaluateStaticPanFromChain(chain: FairlightAudioChain): number {
  if (!chain.panAutomation.enabled || chain.panAutomation.points.length === 0) {
    return 0;
  }
  const sorted = [...chain.panAutomation.points].sort((a, b) => a.timeMs - b.timeMs);
  return clampFinite(sorted[0].value, -1, 1, 0);
}

/**
 * Real-time Fairlight Web Audio DSP engine.
 * Owns the full Web Audio node graph, live chain synchronization, A/B bypass,
 * synthetic test-source auditioning, and logarithmic FFT spectrum / meter reads.
 */
export class FairlightWebAudioEngine {
  private readonly ctx: AudioContextLike;
  private readonly ownsContext: boolean;
  private readonly nodes: FairlightWebAudioNodes;
  private readonly previewBuffers = new Map<FairlightPreviewSourceId, AudioBufferLike>();

  private currentChain: FairlightAudioChain;
  private currentVoiceCleanup: VoiceCleanupSpec;
  private voiceCleanupBypassCompare = false;
  private abBypassed = false;
  private activeSourceId: FairlightPreviewSourceId = "vocal_formant";
  private activeSourceNode: AudioBufferSourceNodeLike | null = null;
  private playing = false;
  private disposed = false;
  private reverbSignature = "";
  private freqDataBuffer: Uint8Array<ArrayBuffer>;
  private freqFloatBuffer: Float32Array<ArrayBuffer>;
  private timeDataFloatBuffer: Float32Array<ArrayBuffer>;
  private timeDataByteBuffer: Uint8Array<ArrayBuffer>;
  private stereoLeftFloatBuffer: Float32Array<ArrayBuffer>;
  private stereoRightFloatBuffer: Float32Array<ArrayBuffer>;

  constructor(options: FairlightWebAudioEngineOptions = {}) {
    if (options.context) {
      this.ctx = options.context;
      this.ownsContext = false;
    } else {
      const browserCtx = createBrowserAudioContext();
      if (!browserCtx) {
        throw new Error("Web Audio API AudioContext is not available in this environment.");
      }
      this.ctx = browserCtx;
      this.ownsContext = true;
    }

    const voiceCleanupFilters: BiquadFilterNodeLike[] = Array.from(
      { length: VOICE_CLEANUP_FILTER_SLOT_COUNT },
      () => this.ctx.createBiquadFilter(),
    );

    const inputGain = this.ctx.createGain();
    inputGain.gain.value = 1;

    const eqFilters = [
      this.ctx.createBiquadFilter(),
      this.ctx.createBiquadFilter(),
      this.ctx.createBiquadFilter(),
      this.ctx.createBiquadFilter(),
      this.ctx.createBiquadFilter(),
      this.ctx.createBiquadFilter(),
    ] as const;

    const compressor = this.ctx.createDynamicsCompressor();
    const compressorMakeupGain = this.ctx.createGain();
    const compressorDryGain = this.ctx.createGain();
    const compressorWetGain = this.ctx.createGain();
    const compressorSumGain = this.ctx.createGain();

    const delay = this.ctx.createDelay(MAX_DELAY_SEC);
    const delayFeedbackGain = this.ctx.createGain();
    const delayDryGain = this.ctx.createGain();
    const delayWetGain = this.ctx.createGain();
    const delaySumGain = this.ctx.createGain();

    const reverb = this.ctx.createConvolver();
    const reverbDryGain = this.ctx.createGain();
    const reverbWetGain = this.ctx.createGain();
    const reverbSumGain = this.ctx.createGain();

    const masterGain = this.ctx.createGain();
    const panner =
      typeof this.ctx.createStereoPanner === "function" ? this.ctx.createStereoPanner() : null;

    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = options.fftSize ?? 2048;
    analyser.smoothingTimeConstant = 0.78;
    analyser.minDecibels = -90;
    analyser.maxDecibels = -6;

    // Wire DSP graph:
    // 0. Pre-EQ Dialogue Cleanup biquad bank -> inputGain
    for (let i = 0; i < voiceCleanupFilters.length - 1; i += 1) {
      voiceCleanupFilters[i].connect(voiceCleanupFilters[i + 1]);
    }
    voiceCleanupFilters[voiceCleanupFilters.length - 1].connect(inputGain);

    // 1. Input -> 6-band EQ in series
    inputGain.connect(eqFilters[0]);
    for (let i = 0; i < eqFilters.length - 1; i += 1) {
      eqFilters[i].connect(eqFilters[i + 1]);
    }
    const eqOut = eqFilters[eqFilters.length - 1];

    // 2. EQ -> Compressor (parallel dry/wet with makeup gain)
    eqOut.connect(compressorDryGain);
    compressorDryGain.connect(compressorSumGain);
    eqOut.connect(compressor);
    compressor.connect(compressorMakeupGain);
    compressorMakeupGain.connect(compressorWetGain);
    compressorWetGain.connect(compressorSumGain);

    // 3. Compressor -> Delay (dry/wet + feedback loop)
    compressorSumGain.connect(delayDryGain);
    delayDryGain.connect(delaySumGain);
    compressorSumGain.connect(delay);
    delay.connect(delayFeedbackGain);
    delayFeedbackGain.connect(delay);
    delay.connect(delayWetGain);
    delayWetGain.connect(delaySumGain);

    // 4. Delay -> Synthetic Impulse Reverb (dry/wet)
    delaySumGain.connect(reverbDryGain);
    reverbDryGain.connect(reverbSumGain);
    delaySumGain.connect(reverb);
    reverb.connect(reverbWetGain);
    reverbWetGain.connect(reverbSumGain);

    // 5. Reverb -> Master Gain -> Stereo Panner -> Analyser -> Destination
    reverbSumGain.connect(masterGain);
    const meterTapSource: AudioNodeLike = panner ?? masterGain;
    if (panner) {
      masterGain.connect(panner);
      panner.connect(analyser);
    } else {
      masterGain.connect(analyser);
    }
    analyser.connect(this.ctx.destination);

    // Optional stereo channel splitter tap for real-time L/R phase correlation metering
    let channelSplitter: AudioNodeLike | null = null;
    let leftAnalyser: AnalyserNodeLike | null = null;
    let rightAnalyser: AnalyserNodeLike | null = null;
    if (typeof this.ctx.createChannelSplitter === "function") {
      try {
        channelSplitter = this.ctx.createChannelSplitter(2);
        leftAnalyser = this.ctx.createAnalyser();
        rightAnalyser = this.ctx.createAnalyser();
        leftAnalyser.fftSize = 1024;
        rightAnalyser.fftSize = 1024;
        leftAnalyser.smoothingTimeConstant = 0.6;
        rightAnalyser.smoothingTimeConstant = 0.6;
        meterTapSource.connect(channelSplitter);
        channelSplitter.connect(leftAnalyser, 0);
        channelSplitter.connect(rightAnalyser, 1);
      } catch {
        channelSplitter = null;
        leftAnalyser = null;
        rightAnalyser = null;
      }
    }

    this.nodes = {
      voiceCleanupFilters,
      inputGain,
      eqFilters,
      compressor,
      compressorMakeupGain,
      compressorDryGain,
      compressorWetGain,
      compressorSumGain,
      delay,
      delayFeedbackGain,
      delayDryGain,
      delayWetGain,
      delaySumGain,
      reverb,
      reverbDryGain,
      reverbWetGain,
      reverbSumGain,
      masterGain,
      panner,
      analyser,
      channelSplitter,
      leftAnalyser,
      rightAnalyser,
    };

    const binCount = Math.max(16, analyser.frequencyBinCount || analyser.fftSize / 2);
    this.freqDataBuffer = new Uint8Array(new ArrayBuffer(binCount));
    this.freqFloatBuffer = new Float32Array(new ArrayBuffer(binCount * 4));
    this.timeDataFloatBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
    this.timeDataByteBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    const stereoSize = leftAnalyser?.fftSize ?? 1024;
    this.stereoLeftFloatBuffer = new Float32Array(new ArrayBuffer(stereoSize * 4));
    this.stereoRightFloatBuffer = new Float32Array(new ArrayBuffer(stereoSize * 4));

    this.currentChain = options.initialChain ?? createDefaultFairlightChain();
    this.currentVoiceCleanup = normalizeVoiceCleanupSpec(
      options.initialVoiceCleanup ?? createDefaultVoiceCleanupSpec(),
    );
    this.applyChain(this.currentChain);
    this.syncVoiceCleanupNodes();
  }

  getNodes(): FairlightWebAudioNodes {
    return this.nodes;
  }

  getAudioContext(): AudioContextLike {
    return this.ctx;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  isAbBypassed(): boolean {
    return this.abBypassed;
  }

  isEffectivelyBypassed(): boolean {
    return !this.currentChain.enabled || this.abBypassed;
  }

  getActiveSourceId(): FairlightPreviewSourceId {
    return this.activeSourceId;
  }

  getSampleRate(): number {
    return Math.max(8_000, Math.round(this.ctx.sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ));
  }

  /**
   * Returns a fresh copy of the current live `AnalyserNode` time-domain float
   * samples for downstream ITU-R BS.1770-4 loudness & True Peak analysis.
   */
  getTimeDomainSamples(): Float32Array {
    const analyser = this.nodes.analyser;
    if (typeof analyser.getFloatTimeDomainData === "function") {
      if (this.timeDataFloatBuffer.length !== analyser.fftSize) {
        this.timeDataFloatBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      }
      analyser.getFloatTimeDomainData(this.timeDataFloatBuffer);
      return new Float32Array(this.timeDataFloatBuffer);
    }
    if (typeof analyser.getByteTimeDomainData === "function") {
      if (this.timeDataByteBuffer.length !== analyser.fftSize) {
        this.timeDataByteBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      }
      analyser.getByteTimeDomainData(this.timeDataByteBuffer);
      const out = new Float32Array(this.timeDataByteBuffer.length);
      for (let i = 0; i < out.length; i += 1) {
        out[i] = (this.timeDataByteBuffer[i] - 128) / 128;
      }
      return out;
    }
    return new Float32Array(0);
  }

  /**
   * Connects an external audio source node (e.g. HTMLMediaElement or decoded clip)
   * into the Fairlight pre-EQ dialogue cleanup / DSP input bus.
   */
  connectExternalSource(sourceNode: AudioNodeLike): void {
    if (this.disposed) return;
    sourceNode.connect(this.nodes.voiceCleanupFilters[0] ?? this.nodes.inputGain);
  }

  getVoiceCleanupSpec(): VoiceCleanupSpec {
    return this.currentVoiceCleanup;
  }

  /**
   * Synchronizes Dialogue Cleanup (Voice Isolation, Rumble HPF, 50/60Hz Hum Notch,
   * De-Esser, Clarity) onto the pre-EQ biquad filter bank without disrupting the
   * downstream 6-band EQ / Dynamics / Spatial chain.
   */
  applyVoiceCleanup(spec: VoiceCleanupSpec, options?: { bypassCompare?: boolean }): void {
    if (this.disposed) return;
    this.currentVoiceCleanup = normalizeVoiceCleanupSpec(spec);
    if (options?.bypassCompare !== undefined) {
      this.voiceCleanupBypassCompare = options.bypassCompare;
    }
    this.syncVoiceCleanupNodes();
  }

  private syncVoiceCleanupNodes(): void {
    const sampleRate = Math.max(8_000, this.ctx.sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ);
    const active =
      this.currentChain.enabled &&
      !this.abBypassed &&
      this.currentVoiceCleanup.enabled &&
      !this.voiceCleanupBypassCompare;
    const stages = active
      ? buildVoiceCleanupFilterStageSpecs(this.currentVoiceCleanup, sampleRate)
      : [];

    for (let i = 0; i < this.nodes.voiceCleanupFilters.length; i += 1) {
      const node = this.nodes.voiceCleanupFilters[i];
      const stage = stages[i];
      if (!stage) {
        node.type = "peaking";
        setParamValue(node.frequency, 1_000);
        setParamValue(node.Q, 1.0);
        setParamValue(node.gain, 0);
      } else {
        node.type = stage.type;
        setParamValue(node.frequency, stage.frequencyHz);
        setParamValue(node.Q, stage.q);
        setParamValue(
          node.gain,
          stage.type === "highpass" || stage.type === "lowpass" || stage.type === "notch"
            ? 0
            : stage.gainDb,
        );
      }
    }
  }

  /**
   * Toggles A/B comparison bypass without mutating the user's DSP chain settings.
   */
  setAbBypass(bypassed: boolean): void {
    this.abBypassed = bypassed;
    this.applyChain(this.currentChain);
  }

  /**
   * Synchronizes the entire FairlightAudioChain onto Web Audio DSP nodes immediately.
   * When bypassed (`!chain.enabled` or A/B bypass active), all 6 EQ filters flatten
   * to 0 dB peaking, dynamics/spatial FX switch to pure dry unity, and master gain
   * resets to 0 dB (linear 1.0) with centered pan.
   */
  applyChain(chain: FairlightAudioChain): void {
    if (this.disposed) return;
    this.currentChain = chain;

    const sampleRate = Math.max(8_000, this.ctx.sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ);
    const maxSafeFreq = Math.min(MAX_EQ_FREQ_HZ, sampleRate * 0.49);
    const active = chain.enabled && !this.abBypassed;

    // 1. 6-Band Parametric EQ
    for (let i = 0; i < this.nodes.eqFilters.length; i += 1) {
      const filter = this.nodes.eqFilters[i];
      const band = chain.eq.bands[i];
      if (!band) continue;

      const freq = clampFinite(band.frequencyHz, MIN_EQ_FREQ_HZ, maxSafeFreq, 1_000);
      const q = clampFinite(band.q, MIN_EQ_Q, MAX_EQ_Q, 1.0);
      const bandActive = active && chain.eq.enabled && band.enabled;

      if (!bandActive) {
        // Flat 0 dB peaking pass-through (zero gain, zero high/low-pass attenuation)
        filter.type = "peaking";
        setParamValue(filter.frequency, freq);
        setParamValue(filter.Q, q);
        setParamValue(filter.gain, 0);
      } else {
        const supportsGain = band.filterType !== "high_pass" && band.filterType !== "low_pass";
        filter.type = mapEqFilterTypeToBiquad(band.filterType);
        setParamValue(filter.frequency, freq);
        setParamValue(filter.Q, q);
        setParamValue(
          filter.gain,
          supportsGain ? clampFinite(band.gainDb, MIN_EQ_GAIN_DB, MAX_EQ_GAIN_DB, 0) : 0,
        );
      }
    }

    // 2. Compressor (DynamicsCompressorNode + Makeup + Dry/Wet Mix)
    const comp = chain.dynamics.compressor;
    const compActive = active && comp.enabled;
    if (compActive) {
      setParamValue(this.nodes.compressor.threshold, clampFinite(comp.thresholdDb, -100, 0, -18));
      setParamValue(this.nodes.compressor.ratio, clampFinite(comp.ratio, 1, 20, 3));
      setParamValue(this.nodes.compressor.knee, clampFinite(comp.kneeDb, 0, 40, 6));
      setParamValue(
        this.nodes.compressor.attack,
        clampFinite(comp.attackMs / 1_000, 0.0001, 1.0, 0.01),
      );
      setParamValue(
        this.nodes.compressor.release,
        clampFinite(comp.releaseMs / 1_000, 0.005, 1.0, 0.12),
      );
      setParamValue(
        this.nodes.compressorMakeupGain.gain,
        dbToLinear(clampFinite(comp.makeupGainDb, 0, 24, 0)),
      );
      const mix = clampFinite(comp.mix, 0, 1, 1);
      setParamValue(this.nodes.compressorWetGain.gain, mix);
      setParamValue(this.nodes.compressorDryGain.gain, 1 - mix);
    } else {
      setParamValue(this.nodes.compressor.threshold, 0);
      setParamValue(this.nodes.compressor.ratio, 1);
      setParamValue(this.nodes.compressor.knee, 0);
      setParamValue(this.nodes.compressor.attack, 0.003);
      setParamValue(this.nodes.compressor.release, 0.25);
      setParamValue(this.nodes.compressorMakeupGain.gain, 1);
      setParamValue(this.nodes.compressorWetGain.gain, 0);
      setParamValue(this.nodes.compressorDryGain.gain, 1);
    }

    // 3. Delay (DelayNode + Feedback + Dry/Wet)
    const delayCfg = chain.spatial.delay;
    const delayActive = active && delayCfg.enabled;
    if (delayActive) {
      setParamValue(
        this.nodes.delay.delayTime,
        clampFinite(delayCfg.delayMs / 1_000, 0.005, 2.0, 0.24),
      );
      setParamValue(
        this.nodes.delayFeedbackGain.gain,
        clampFinite(delayCfg.feedback, 0, 0.9, 0.35),
      );
      const wet = clampFinite(delayCfg.wetMix, 0, 1, 0.25);
      setParamValue(this.nodes.delayWetGain.gain, wet);
      setParamValue(this.nodes.delayDryGain.gain, 1 - wet);
    } else {
      setParamValue(
        this.nodes.delay.delayTime,
        clampFinite(delayCfg.delayMs / 1_000, 0.005, 2.0, 0.24),
      );
      setParamValue(this.nodes.delayFeedbackGain.gain, 0);
      setParamValue(this.nodes.delayWetGain.gain, 0);
      setParamValue(this.nodes.delayDryGain.gain, 1);
    }

    // 4. Synthetic Impulse Reverb (ConvolverNode + Dry/Wet)
    const reverbCfg = chain.spatial.reverb;
    const reverbActive = active && reverbCfg.enabled;
    if (reverbActive) {
      const nextSig = computeReverbSignature(reverbCfg, Math.round(sampleRate));
      if (nextSig !== this.reverbSignature || !this.nodes.reverb.buffer) {
        this.nodes.reverb.buffer = buildSyntheticReverbImpulse(this.ctx, reverbCfg);
        this.reverbSignature = nextSig;
      }
      const wet = clampFinite(reverbCfg.wetMix, 0, 1, 0.28);
      setParamValue(this.nodes.reverbWetGain.gain, wet);
      setParamValue(this.nodes.reverbDryGain.gain, 1 - wet);
    } else {
      setParamValue(this.nodes.reverbWetGain.gain, 0);
      setParamValue(this.nodes.reverbDryGain.gain, 1);
    }

    // 5. Master Gain & Stereo Pan
    if (active) {
      const outputGainDb = clampFinite(
        chain.outputGainDb,
        MIN_OUTPUT_GAIN_DB,
        MAX_OUTPUT_GAIN_DB,
        0,
      );
      setParamValue(this.nodes.masterGain.gain, dbToLinear(outputGainDb));
      if (this.nodes.panner) {
        setParamValue(this.nodes.panner.pan, evaluateStaticPanFromChain(chain));
      }
    } else {
      // Exact 0 dB flat unity gain and centered pan on bypass
      setParamValue(this.nodes.masterGain.gain, 1);
      if (this.nodes.panner) {
        setParamValue(this.nodes.panner.pan, 0);
      }
    }

    this.syncVoiceCleanupNodes();
  }

  /**
   * Starts looping playback of the selected built-in test signal through the live DSP graph.
   */
  async startPreview(sourceId?: FairlightPreviewSourceId): Promise<void> {
    if (this.disposed) return;
    const targetSource = sourceId ?? this.activeSourceId;
    this.activeSourceId = targetSource;

    this.stopPreview();

    if (this.ctx.state === "suspended" && typeof this.ctx.resume === "function") {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore autoplay suspension errors in restricted contexts
      }
    }

    let buffer = this.previewBuffers.get(targetSource);
    if (!buffer) {
      buffer = buildPreviewTestBuffer(this.ctx, targetSource);
      this.previewBuffers.set(targetSource, buffer);
    }

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(this.nodes.voiceCleanupFilters[0] ?? this.nodes.inputGain);
    source.start(0);

    this.activeSourceNode = source;
    this.playing = true;
  }

  /**
   * Switches the test source; if currently auditioning, restarts immediately with the new source.
   */
  async setPreviewSource(sourceId: FairlightPreviewSourceId): Promise<void> {
    this.activeSourceId = sourceId;
    if (this.playing) {
      await this.startPreview(sourceId);
    }
  }

  stopPreview(): void {
    if (this.activeSourceNode) {
      try {
        this.activeSourceNode.stop(0);
      } catch {
        // Already stopped
      }
      try {
        this.activeSourceNode.disconnect();
      } catch {
        // Already disconnected
      }
      this.activeSourceNode = null;
    }
    this.playing = false;
  }

  /**
   * Reads raw FFT bin magnitudes in dBFS directly from `AnalyserNode` for
   * high-resolution ISO 1/3-octave 31-band spectrum analysis.
   */
  getFftMagnitudesDb(): { magnitudesDb: Float32Array; sampleRate: number; fftSize: number } {
    const analyser = this.nodes.analyser;
    const binCount = Math.max(1, analyser.frequencyBinCount || Math.floor(analyser.fftSize / 2));
    const sampleRate = this.getSampleRate();
    const fftSize = Math.max(16, analyser.fftSize || binCount * 2);

    if (typeof analyser.getFloatFrequencyData === "function") {
      if (this.freqFloatBuffer.length !== binCount) {
        this.freqFloatBuffer = new Float32Array(new ArrayBuffer(binCount * 4));
      }
      analyser.getFloatFrequencyData(this.freqFloatBuffer);
      return {
        magnitudesDb: new Float32Array(this.freqFloatBuffer),
        sampleRate,
        fftSize,
      };
    }

    if (this.freqDataBuffer.length !== binCount) {
      this.freqDataBuffer = new Uint8Array(new ArrayBuffer(binCount));
    }
    analyser.getByteFrequencyData(this.freqDataBuffer);
    const minDb = Number.isFinite(analyser.minDecibels) ? analyser.minDecibels : -90;
    const maxDb = Number.isFinite(analyser.maxDecibels) ? analyser.maxDecibels : -6;
    const out = new Float32Array(binCount);
    for (let i = 0; i < binCount; i += 1) {
      out[i] = minDb + (this.freqDataBuffer[i] / 255) * (maxDb - minDb);
    }
    return {
      magnitudesDb: out,
      sampleRate,
      fftSize,
    };
  }

  /**
   * Returns synchronized left/right time-domain float buffers for real-time stereo
   * phase correlation and L/R balance metering.
   */
  getStereoTimeDomainSamples(): { left: Float32Array; right: Float32Array } {
    const leftAnalyser = this.nodes.leftAnalyser;
    const rightAnalyser = this.nodes.rightAnalyser;

    if (
      leftAnalyser &&
      rightAnalyser &&
      typeof leftAnalyser.getFloatTimeDomainData === "function" &&
      typeof rightAnalyser.getFloatTimeDomainData === "function"
    ) {
      const size = Math.max(16, Math.min(leftAnalyser.fftSize, rightAnalyser.fftSize));
      if (this.stereoLeftFloatBuffer.length !== size) {
        this.stereoLeftFloatBuffer = new Float32Array(new ArrayBuffer(size * 4));
      }
      if (this.stereoRightFloatBuffer.length !== size) {
        this.stereoRightFloatBuffer = new Float32Array(new ArrayBuffer(size * 4));
      }
      leftAnalyser.getFloatTimeDomainData(this.stereoLeftFloatBuffer);
      rightAnalyser.getFloatTimeDomainData(this.stereoRightFloatBuffer);
      return {
        left: new Float32Array(this.stereoLeftFloatBuffer),
        right: new Float32Array(this.stereoRightFloatBuffer),
      };
    }

    const mono = this.getTimeDomainSamples();
    if (mono.length === 0) {
      return { left: new Float32Array(0), right: new Float32Array(0) };
    }
    const pan = clampFinite(this.nodes.panner?.pan.value ?? 0, -1, 1, 0);
    const angle = ((pan + 1) * Math.PI) / 4;
    const gainL = Math.cos(angle);
    const gainR = Math.sin(angle);
    const left = new Float32Array(mono.length);
    const right = new Float32Array(mono.length);
    for (let i = 0; i < mono.length; i += 1) {
      left[i] = mono[i] * gainL;
      right[i] = mono[i] * gainR;
    }
    return { left, right };
  }

  /**
   * Reads real-time FFT magnitude data from `AnalyserNode` and aggregates bins onto
   * logarithmically spaced frequency bars (20 Hz .. 20 kHz) aligned with the EQ graph.
   */
  getSpectrumBins(barCount = 48): FairlightSpectrumBar[] {
    const count = Math.max(8, Math.min(128, Math.round(barCount)));
    const analyser = this.nodes.analyser;
    const binCount = Math.max(1, analyser.frequencyBinCount || this.freqDataBuffer.length);
    if (this.freqDataBuffer.length !== binCount) {
      this.freqDataBuffer = new Uint8Array(new ArrayBuffer(binCount));
    }

    analyser.getByteFrequencyData(this.freqDataBuffer);

    const sampleRate = Math.max(8_000, this.ctx.sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ);
    const nyquist = sampleRate * 0.5;
    const minLog = Math.log10(MIN_EQ_FREQ_HZ);
    const maxLog = Math.log10(MAX_EQ_FREQ_HZ);
    const minDb = Number.isFinite(analyser.minDecibels) ? analyser.minDecibels : -90;
    const maxDb = Number.isFinite(analyser.maxDecibels) ? analyser.maxDecibels : -6;

    const bars: FairlightSpectrumBar[] = [];
    for (let i = 0; i < count; i += 1) {
      const fStart = 10 ** (minLog + ((maxLog - minLog) * i) / count);
      const fEnd = 10 ** (minLog + ((maxLog - minLog) * (i + 1)) / count);
      const fCenter = Math.sqrt(fStart * fEnd);

      const startIdx = Math.max(
        0,
        Math.min(binCount - 1, Math.floor((fStart / nyquist) * binCount)),
      );
      const endIdx = Math.max(
        startIdx,
        Math.min(binCount - 1, Math.ceil((fEnd / nyquist) * binCount)),
      );

      let peakByte = 0;
      for (let b = startIdx; b <= endIdx; b += 1) {
        if (this.freqDataBuffer[b] > peakByte) {
          peakByte = this.freqDataBuffer[b];
        }
      }

      const level = clampFinite(peakByte / 255, 0, 1, 0);
      const db = minDb + level * (maxDb - minDb);
      bars.push({
        frequencyHz: fCenter,
        normalizedX: frequencyToNormalizedX(fCenter),
        level,
        db: Number(db.toFixed(1)),
      });
    }

    return bars;
  }

  /**
   * Computes real-time RMS dBFS, Peak dBFS, VU meter ratio, and compressor gain reduction
   * from the live `AnalyserNode` and `DynamicsCompressorNode`.
   */
  getMeterReading(): FairlightLiveMeterReading {
    const analyser = this.nodes.analyser;
    let peak = 0;
    let sumSq = 0;
    let sampleCount = 0;

    if (typeof analyser.getFloatTimeDomainData === "function") {
      if (this.timeDataFloatBuffer.length !== analyser.fftSize) {
        this.timeDataFloatBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      }
      analyser.getFloatTimeDomainData(this.timeDataFloatBuffer);
      sampleCount = this.timeDataFloatBuffer.length;
      for (let i = 0; i < sampleCount; i += 1) {
        const s = this.timeDataFloatBuffer[i];
        const abs = Math.abs(s);
        if (abs > peak) peak = abs;
        sumSq += s * s;
      }
    } else if (typeof analyser.getByteTimeDomainData === "function") {
      if (this.timeDataByteBuffer.length !== analyser.fftSize) {
        this.timeDataByteBuffer = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      }
      analyser.getByteTimeDomainData(this.timeDataByteBuffer);
      sampleCount = this.timeDataByteBuffer.length;
      for (let i = 0; i < sampleCount; i += 1) {
        const s = (this.timeDataByteBuffer[i] - 128) / 128;
        const abs = Math.abs(s);
        if (abs > peak) peak = abs;
        sumSq += s * s;
      }
    }

    const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;
    const rmsDb = Number(clampFinite(linearToDb(rms), -96, 6, -96).toFixed(1));
    const peakDb = Number(clampFinite(linearToDb(peak), -96, 6, -96).toFixed(1));
    const rawReduction =
      typeof this.nodes.compressor.reduction === "number" &&
      Number.isFinite(this.nodes.compressor.reduction)
        ? this.nodes.compressor.reduction
        : 0;
    const gainReductionDb = this.isEffectivelyBypassed()
      ? 0
      : Number(Math.max(0, -rawReduction).toFixed(1));

    return {
      rmsDb,
      peakDb,
      vuRatio: dbToMeterRatio(rmsDb, -60, 0),
      gainReductionDb,
      clipping: peakDb > -0.1,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.stopPreview();
    this.disposed = true;
    this.previewBuffers.clear();

    const allNodes: Array<AudioNodeLike | null> = [
      ...this.nodes.voiceCleanupFilters,
      this.nodes.inputGain,
      ...this.nodes.eqFilters,
      this.nodes.compressor,
      this.nodes.compressorMakeupGain,
      this.nodes.compressorDryGain,
      this.nodes.compressorWetGain,
      this.nodes.compressorSumGain,
      this.nodes.delay,
      this.nodes.delayFeedbackGain,
      this.nodes.delayDryGain,
      this.nodes.delayWetGain,
      this.nodes.delaySumGain,
      this.nodes.reverb,
      this.nodes.reverbDryGain,
      this.nodes.reverbWetGain,
      this.nodes.reverbSumGain,
      this.nodes.masterGain,
      this.nodes.panner,
      this.nodes.analyser,
      this.nodes.channelSplitter,
      this.nodes.leftAnalyser,
      this.nodes.rightAnalyser,
    ];
    for (const node of allNodes) {
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors during teardown
      }
    }

    if (this.ownsContext && typeof this.ctx.close === "function") {
      void this.ctx.close().catch(() => {});
    }
  }
}
