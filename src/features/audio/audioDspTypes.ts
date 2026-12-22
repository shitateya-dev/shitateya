/**
 * DaVinci Resolve Fairlight-grade non-destructive audio DSP data model.
 *
 * Designed to map 1:1 to `crates/shitateya-core/src/features/audio_dsp/domain`
 * (`AudioDspChain`) while exposing full interactive studio controls for the UI.
 */

export const DEFAULT_AUDIO_SAMPLE_RATE_HZ = 48_000;
export const MIN_EQ_FREQ_HZ = 20;
export const MAX_EQ_FREQ_HZ = 20_000;
export const MIN_EQ_GAIN_DB = -24;
export const MAX_EQ_GAIN_DB = 24;
export const MIN_EQ_Q = 0.1;
export const MAX_EQ_Q = 18.0;
export const BUTTERWORTH_Q = Math.SQRT1_2;

export const MIN_OUTPUT_GAIN_DB = -48;
export const MAX_OUTPUT_GAIN_DB = 24;
export const MIN_PITCH_SEMITONES = -12;
export const MAX_PITCH_SEMITONES = 12;
export const MIN_PITCH_CENTS = -100;
export const MAX_PITCH_CENTS = 100;
export const MIN_TIME_STRETCH = 0.5;
export const MAX_TIME_STRETCH = 2.0;

export type EqFilterType = "high_pass" | "low_shelf" | "peaking" | "high_shelf" | "low_pass";

export interface EqFilterTypeOption {
  id: EqFilterType;
  label: string;
  shortLabel: string;
  supportsGain: boolean;
}

export const EQ_FILTER_TYPE_OPTIONS: readonly EqFilterTypeOption[] = [
  { id: "high_pass", label: "ハイパス (HPF)", shortLabel: "HPF", supportsGain: false },
  { id: "low_shelf", label: "ローシェルフ", shortLabel: "LS", supportsGain: true },
  { id: "peaking", label: "ピーキング (Bell)", shortLabel: "BELL", supportsGain: true },
  { id: "high_shelf", label: "ハイシェルフ", shortLabel: "HS", supportsGain: true },
  { id: "low_pass", label: "ローパス (LPF)", shortLabel: "LPF", supportsGain: false },
] as const;

export interface EqBandConfig {
  id: string;
  index: number;
  label: string;
  colorHex: string;
  enabled: boolean;
  filterType: EqFilterType;
  frequencyHz: number;
  gainDb: number;
  q: number;
}

export type SixBandEqTuple = [
  EqBandConfig,
  EqBandConfig,
  EqBandConfig,
  EqBandConfig,
  EqBandConfig,
  EqBandConfig,
];

export interface ParametricEq6BandState {
  enabled: boolean;
  bands: SixBandEqTuple;
}

export interface CompressorSettings {
  enabled: boolean;
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  kneeDb: number;
  makeupGainDb: number;
  mix: number;
}

export interface LimiterSettings {
  enabled: boolean;
  ceilingDb: number;
  attackMs: number;
  releaseMs: number;
}

export interface NoiseGateSettings {
  enabled: boolean;
  thresholdDb: number;
  holdMs: number;
  releaseMs: number;
  attackMs: number;
  ratio: number;
  rangeDb: number;
}

export interface DynamicsRackState {
  compressor: CompressorSettings;
  limiter: LimiterSettings;
  noiseGate: NoiseGateSettings;
}

export type DenoiseBandMode = "broadband" | "voice_focus" | "hum_low" | "hiss_high";

export interface DenoiseBandModeOption {
  id: DenoiseBandMode;
  label: string;
  description: string;
}

export const DENOISE_BAND_MODE_OPTIONS: readonly DenoiseBandModeOption[] = [
  { id: "broadband", label: "広帯域", description: "全帯域の定常ノイズを均一に抑制" },
  { id: "voice_focus", label: "声重視", description: "人の声の帯域を守りつつ周囲雑音を低減" },
  { id: "hum_low", label: "低域ハム", description: "電源ハム・空調の低い唸りを重点抑制" },
  { id: "hiss_high", label: "高域ヒス", description: "マイクのサーッという高域ノイズを低減" },
] as const;

export interface DenoiseSettings {
  enabled: boolean;
  reductionDb: number;
  bandMode: DenoiseBandMode;
  noiseFloorDb: number;
  trackNoise: boolean;
}

export type ReverbRoomPresetId =
  "studio_booth" | "small_room" | "medium_chamber" | "large_hall" | "cathedral";

export interface ReverbRoomPresetOption {
  id: ReverbRoomPresetId;
  label: string;
  roomSize: number;
  decaySec: number;
  preDelayMs: number;
  damping: number;
}

export const REVERB_ROOM_PRESETS: readonly ReverbRoomPresetOption[] = [
  {
    id: "studio_booth",
    label: "ブース",
    roomSize: 0.2,
    decaySec: 0.45,
    preDelayMs: 8,
    damping: 0.65,
  },
  {
    id: "small_room",
    label: "小部屋",
    roomSize: 0.4,
    decaySec: 0.9,
    preDelayMs: 16,
    damping: 0.5,
  },
  {
    id: "medium_chamber",
    label: "スタジオ",
    roomSize: 0.6,
    decaySec: 1.4,
    preDelayMs: 24,
    damping: 0.42,
  },
  {
    id: "large_hall",
    label: "ホール",
    roomSize: 0.85,
    decaySec: 2.4,
    preDelayMs: 32,
    damping: 0.35,
  },
  {
    id: "cathedral",
    label: "大聖堂",
    roomSize: 0.98,
    decaySec: 3.6,
    preDelayMs: 48,
    damping: 0.25,
  },
] as const;

export type BackendReverbPresetId = "room" | "hall" | "plate" | "ambient";

export interface BackendReverbPresetOption {
  id: BackendReverbPresetId;
  labelJa: string;
  roomPreset: ReverbRoomPresetId;
  roomSize: number;
  decaySec: number;
  damping: number;
  preDelayMs: number;
  wetMix: number;
}

export const BACKEND_REVERB_PRESETS: readonly BackendReverbPresetOption[] = [
  {
    id: "room",
    labelJa: "ルーム",
    roomPreset: "small_room",
    roomSize: 0.4,
    decaySec: 1.0,
    damping: 0.5,
    preDelayMs: 12,
    wetMix: 0.25,
  },
  {
    id: "hall",
    labelJa: "ホール",
    roomPreset: "large_hall",
    roomSize: 0.85,
    decaySec: 2.4,
    damping: 0.35,
    preDelayMs: 28,
    wetMix: 0.38,
  },
  {
    id: "plate",
    labelJa: "プレート",
    roomPreset: "medium_chamber",
    roomSize: 0.6,
    decaySec: 1.6,
    damping: 0.3,
    preDelayMs: 8,
    wetMix: 0.32,
  },
  {
    id: "ambient",
    labelJa: "アンビエント",
    roomPreset: "cathedral",
    roomSize: 0.98,
    decaySec: 4.2,
    damping: 0.25,
    preDelayMs: 42,
    wetMix: 0.52,
  },
] as const;

export type AudioPanEasing = "linear" | "smooth" | "ease_in" | "ease_out" | "ease_in_out";

export interface AudioPanEasingOption {
  id: AudioPanEasing;
  labelJa: string;
}

export const AUDIO_PAN_EASING_OPTIONS: readonly AudioPanEasingOption[] = [
  { id: "linear", labelJa: "直線" },
  { id: "smooth", labelJa: "なめらか" },
  { id: "ease_in", labelJa: "ゆっくり開始" },
  { id: "ease_out", labelJa: "ゆっくり減速" },
  { id: "ease_in_out", labelJa: "なめらか加減速" },
] as const;

export type PanSweepPresetId =
  "center_hold" | "left_to_right" | "right_to_left" | "lr_sway" | "clear";

export interface ReverbSettings {
  enabled: boolean;
  roomPreset: ReverbRoomPresetId;
  backendPreset?: BackendReverbPresetId;
  roomSize: number;
  decaySec: number;
  preDelayMs: number;
  damping: number;
  wetMix: number;
}

export interface DelaySettings {
  enabled: boolean;
  delayMs: number;
  feedback: number;
  wetMix: number;
  pingPong: boolean;
}

export interface SpatialFxState {
  reverb: ReverbSettings;
  delay: DelaySettings;
}

export interface PitchTimeSettings {
  enabled: boolean;
  pitchSemitones: number;
  pitchCents: number;
  timeStretch: number;
  preservePitch: boolean;
}

export interface AutomationKeyframe {
  timeMs: number;
  value: number;
  easing?: AudioPanEasing;
}

export interface AutomationLane {
  enabled: boolean;
  points: AutomationKeyframe[];
}

export type FairlightPresetId =
  | "voice_clear"
  | "podcast_warm"
  | "cinema_dialogue"
  | "bgm_ducking"
  | "concert_hall"
  | "lo_fi_radio";

export interface FairlightAudioChain {
  enabled: boolean;
  sampleRateHz: number;
  activePresetId: FairlightPresetId | null;
  eq: ParametricEq6BandState;
  dynamics: DynamicsRackState;
  denoise: DenoiseSettings;
  spatial: SpatialFxState;
  pitchTime: PitchTimeSettings;
  volumeAutomation: AutomationLane;
  panAutomation: AutomationLane;
  outputGainDb: number;
}

export interface FairlightPresetDefinition {
  id: FairlightPresetId;
  name: string;
  labelJa: string;
  description: string;
  buildChain: () => FairlightAudioChain;
}

/**
 * Snake_case DTO mirror of Rust `audio_dsp::domain::AudioDspChain` for zero-friction
 * Tauri IPC / CLI / MCP integration.
 */
export type RustEqBandTypeDto = "high_pass" | "low_shelf" | "peak" | "high_shelf";

export interface RustEqBandDto {
  enabled: boolean;
  band_type: RustEqBandTypeDto;
  frequency_hz: number;
  gain_db: number;
  q: number;
}

export interface RustAudioDspChainDto {
  enabled: boolean;
  sample_rate_hz: number;
  eq: {
    enabled: boolean;
    bands: [
      RustEqBandDto,
      RustEqBandDto,
      RustEqBandDto,
      RustEqBandDto,
      RustEqBandDto,
      RustEqBandDto,
    ];
  };
  noise_reduction: {
    enabled: boolean;
    reduction_db: number;
    noise_floor_db: number;
    track_noise: boolean;
  };
  dynamics: {
    noise_gate: {
      enabled: boolean;
      threshold_db: number;
      ratio: number;
      attack_ms: number;
      release_ms: number;
      range_db: number;
    };
    compressor: {
      enabled: boolean;
      threshold_db: number;
      ratio: number;
      attack_ms: number;
      release_ms: number;
      knee_db: number;
      makeup_gain_db: number;
      mix: number;
    };
    limiter: {
      enabled: boolean;
      ceiling_db: number;
      attack_ms: number;
      release_ms: number;
    };
  };
  spatial: {
    reverb: {
      enabled: boolean;
      room_size: number;
      decay_sec: number;
      pre_delay_ms: number;
      damping: number;
      wet_mix: number;
    };
    delay: {
      enabled: boolean;
      delay_ms: number;
      feedback: number;
      wet_mix: number;
    };
  };
  pitch_time: {
    enabled: boolean;
    pitch_semitones: number;
    time_stretch: number;
  };
  volume_automation: {
    enabled: boolean;
    points: Array<{ time_ms: number; value: number }>;
  };
  pan_automation: {
    enabled: boolean;
    points: Array<{ time_ms: number; value: number }>;
  };
  output_gain_db: number;
}

export const BAND_DEFAULT_PALETTE: readonly string[] = [
  "#e05a5a",
  "#e58b57",
  "#d9a441",
  "#3fb97a",
  "#3a9cb5",
  "#ab87e3",
] as const;

export const BAND_DEFAULT_LABELS: readonly string[] = [
  "HPF",
  "LOW",
  "LO-MID",
  "MID",
  "HI-MID",
  "HIGH",
] as const;

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function createDefaultEqBands(): SixBandEqTuple {
  return [
    {
      id: "band-1",
      index: 0,
      label: BAND_DEFAULT_LABELS[0],
      colorHex: BAND_DEFAULT_PALETTE[0],
      enabled: false,
      filterType: "high_pass",
      frequencyHz: 80,
      gainDb: 0,
      q: BUTTERWORTH_Q,
    },
    {
      id: "band-2",
      index: 1,
      label: BAND_DEFAULT_LABELS[1],
      colorHex: BAND_DEFAULT_PALETTE[1],
      enabled: true,
      filterType: "low_shelf",
      frequencyHz: 120,
      gainDb: 0,
      q: BUTTERWORTH_Q,
    },
    {
      id: "band-3",
      index: 2,
      label: BAND_DEFAULT_LABELS[2],
      colorHex: BAND_DEFAULT_PALETTE[2],
      enabled: true,
      filterType: "peaking",
      frequencyHz: 400,
      gainDb: 0,
      q: 1.0,
    },
    {
      id: "band-4",
      index: 3,
      label: BAND_DEFAULT_LABELS[3],
      colorHex: BAND_DEFAULT_PALETTE[3],
      enabled: true,
      filterType: "peaking",
      frequencyHz: 1_500,
      gainDb: 0,
      q: 1.0,
    },
    {
      id: "band-5",
      index: 4,
      label: BAND_DEFAULT_LABELS[4],
      colorHex: BAND_DEFAULT_PALETTE[4],
      enabled: true,
      filterType: "peaking",
      frequencyHz: 4_500,
      gainDb: 0,
      q: 1.0,
    },
    {
      id: "band-6",
      index: 5,
      label: BAND_DEFAULT_LABELS[5],
      colorHex: BAND_DEFAULT_PALETTE[5],
      enabled: true,
      filterType: "high_shelf",
      frequencyHz: 10_000,
      gainDb: 0,
      q: BUTTERWORTH_Q,
    },
  ];
}

export function createDefaultFairlightChain(): FairlightAudioChain {
  return {
    enabled: true,
    sampleRateHz: DEFAULT_AUDIO_SAMPLE_RATE_HZ,
    activePresetId: null,
    eq: {
      enabled: true,
      bands: createDefaultEqBands(),
    },
    dynamics: {
      compressor: {
        enabled: false,
        thresholdDb: -18,
        ratio: 3.0,
        attackMs: 10,
        releaseMs: 120,
        kneeDb: 6,
        makeupGainDb: 0,
        mix: 1.0,
      },
      limiter: {
        enabled: false,
        ceilingDb: -1.0,
        attackMs: 5,
        releaseMs: 50,
      },
      noiseGate: {
        enabled: false,
        thresholdDb: -42,
        holdMs: 40,
        releaseMs: 100,
        attackMs: 5,
        ratio: 4.0,
        rangeDb: -24,
      },
    },
    denoise: {
      enabled: false,
      reductionDb: 12,
      bandMode: "broadband",
      noiseFloorDb: -45,
      trackNoise: false,
    },
    spatial: {
      reverb: {
        enabled: false,
        roomPreset: "small_room",
        roomSize: 0.45,
        decaySec: 1.2,
        preDelayMs: 20,
        damping: 0.4,
        wetMix: 0.28,
      },
      delay: {
        enabled: false,
        delayMs: 240,
        feedback: 0.35,
        wetMix: 0.25,
        pingPong: false,
      },
    },
    pitchTime: {
      enabled: false,
      pitchSemitones: 0,
      pitchCents: 0,
      timeStretch: 1.0,
      preservePitch: true,
    },
    volumeAutomation: {
      enabled: false,
      points: [
        { timeMs: 0, value: 0 },
        { timeMs: 10_000, value: 0 },
      ],
    },
    panAutomation: {
      enabled: false,
      points: [
        { timeMs: 0, value: 0 },
        { timeMs: 10_000, value: 0 },
      ],
    },
    outputGainDb: 0,
  };
}

function withBandOverrides(
  overrides: Array<Partial<Omit<EqBandConfig, "id" | "index" | "label" | "colorHex">>>,
): SixBandEqTuple {
  const defaults = createDefaultEqBands();
  return defaults.map((band, idx) => ({
    ...band,
    ...(overrides[idx] ?? {}),
  })) as SixBandEqTuple;
}

export const FAIRLIGHT_PRESETS: readonly FairlightPresetDefinition[] = [
  {
    id: "voice_clear",
    name: "Voice Clear",
    labelJa: "声の明瞭化",
    description: "低域のこもりと不要ノイズを抑え、ナレーションの輪郭と抜けを引き立てます。",
    buildChain: () => {
      const base = createDefaultFairlightChain();
      return {
        ...base,
        activePresetId: "voice_clear",
        eq: {
          enabled: true,
          bands: withBandOverrides([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 90,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 140,
              gainDb: -1.5,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 320, gainDb: -3.0, q: 1.4 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_600, gainDb: 1.0, q: 1.1 },
            { enabled: true, filterType: "peaking", frequencyHz: 3_400, gainDb: 3.5, q: 1.2 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 9_500,
              gainDb: 2.0,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        denoise: {
          enabled: true,
          reductionDb: 10,
          bandMode: "voice_focus",
          noiseFloorDb: -48,
          trackNoise: false,
        },
        dynamics: {
          compressor: {
            enabled: true,
            thresholdDb: -20,
            ratio: 3.0,
            attackMs: 8,
            releaseMs: 110,
            kneeDb: 6,
            makeupGainDb: 2.0,
            mix: 1.0,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 5,
            releaseMs: 50,
          },
          noiseGate: {
            enabled: true,
            thresholdDb: -46,
            holdMs: 45,
            releaseMs: 90,
            attackMs: 5,
            ratio: 3.0,
            rangeDb: -18,
          },
        },
      };
    },
  },
  {
    id: "podcast_warm",
    name: "Podcast Warm",
    labelJa: "ポッドキャスト温かみ",
    description: "豊かな低域の厚みと放送基準の安定コンプレッションで聞き疲れしない声へ整えます。",
    buildChain: () => {
      const base = createDefaultFairlightChain();
      return {
        ...base,
        activePresetId: "podcast_warm",
        eq: {
          enabled: true,
          bands: withBandOverrides([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 80,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 120,
              gainDb: 2.5,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 350, gainDb: -2.5, q: 1.5 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_200, gainDb: 0.5, q: 1.0 },
            { enabled: true, filterType: "peaking", frequencyHz: 3_200, gainDb: 2.5, q: 1.2 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 10_000,
              gainDb: 1.5,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        denoise: {
          enabled: true,
          reductionDb: 12,
          bandMode: "voice_focus",
          noiseFloorDb: -45,
          trackNoise: true,
        },
        dynamics: {
          compressor: {
            enabled: true,
            thresholdDb: -22,
            ratio: 4.0,
            attackMs: 6,
            releaseMs: 140,
            kneeDb: 6,
            makeupGainDb: 3.5,
            mix: 1.0,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 3,
            releaseMs: 60,
          },
          noiseGate: {
            enabled: true,
            thresholdDb: -42,
            holdMs: 60,
            releaseMs: 120,
            attackMs: 4,
            ratio: 4.0,
            rangeDb: -24,
          },
        },
      };
    },
  },
  {
    id: "cinema_dialogue",
    name: "Cinema Dialogue",
    labelJa: "シネマ対話",
    description: "映画のセリフ向けに温かみのある中低域・穏やかな高域・微細な室内残響を与えます。",
    buildChain: () => {
      const base = createDefaultFairlightChain();
      return {
        ...base,
        activePresetId: "cinema_dialogue",
        eq: {
          enabled: true,
          bands: withBandOverrides([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 65,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 115,
              gainDb: 1.5,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 260, gainDb: -1.0, q: 1.0 },
            { enabled: true, filterType: "peaking", frequencyHz: 2_200, gainDb: 2.0, q: 1.1 },
            { enabled: true, filterType: "peaking", frequencyHz: 5_200, gainDb: -0.5, q: 1.2 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 9_000,
              gainDb: -1.5,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        denoise: {
          enabled: true,
          reductionDb: 8,
          bandMode: "hum_low",
          noiseFloorDb: -50,
          trackNoise: false,
        },
        dynamics: {
          compressor: {
            enabled: true,
            thresholdDb: -16,
            ratio: 2.2,
            attackMs: 18,
            releaseMs: 180,
            kneeDb: 9,
            makeupGainDb: 1.0,
            mix: 0.85,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 5,
            releaseMs: 80,
          },
          noiseGate: {
            enabled: false,
            thresholdDb: -48,
            holdMs: 50,
            releaseMs: 120,
            attackMs: 5,
            ratio: 3.0,
            rangeDb: -18,
          },
        },
        spatial: {
          reverb: {
            enabled: true,
            roomPreset: "small_room",
            roomSize: 0.35,
            decaySec: 0.85,
            preDelayMs: 18,
            damping: 0.55,
            wetMix: 0.14,
          },
          delay: base.spatial.delay,
        },
      };
    },
  },
  {
    id: "bgm_ducking",
    name: "BGM Ducking",
    labelJa: "BGM ダッキング",
    description:
      "声の帯域（1〜3kHz）を控えめに抜き、場面に応じた音量ダッキングカーブを適用します。",
    buildChain: () => {
      const base = createDefaultFairlightChain();
      return {
        ...base,
        activePresetId: "bgm_ducking",
        eq: {
          enabled: true,
          bands: withBandOverrides([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 40,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 95,
              gainDb: 1.5,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 420, gainDb: -1.0, q: 1.0 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_800, gainDb: -4.0, q: 1.1 },
            { enabled: true, filterType: "peaking", frequencyHz: 3_600, gainDb: -2.5, q: 1.2 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 10_000,
              gainDb: 1.0,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        dynamics: {
          compressor: {
            enabled: true,
            thresholdDb: -24,
            ratio: 4.5,
            attackMs: 12,
            releaseMs: 220,
            kneeDb: 6,
            makeupGainDb: 0,
            mix: 1.0,
          },
          limiter: {
            enabled: true,
            ceilingDb: -2.0,
            attackMs: 5,
            releaseMs: 60,
          },
          noiseGate: base.dynamics.noiseGate,
        },
        volumeAutomation: {
          enabled: true,
          points: [
            { timeMs: 0, value: -2 },
            { timeMs: 1_500, value: -12 },
            { timeMs: 7_500, value: -12 },
            { timeMs: 9_000, value: -2 },
            { timeMs: 10_000, value: -2 },
          ],
        },
        outputGainDb: -3,
      };
    },
  },
  {
    id: "concert_hall",
    name: "Concert Hall",
    labelJa: "コンサートホール",
    description: "豊かなホール残響と開放的な高域で音楽・楽器に奥行きと広がりを与えます。",
    buildChain: () => {
      const base = createDefaultFairlightChain();
      return {
        ...base,
        activePresetId: "concert_hall",
        eq: {
          enabled: true,
          bands: withBandOverrides([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 45,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 120,
              gainDb: 1.0,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 380, gainDb: -1.0, q: 1.0 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_500, gainDb: 0.5, q: 0.9 },
            { enabled: true, filterType: "peaking", frequencyHz: 5_000, gainDb: 1.5, q: 1.0 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 11_000,
              gainDb: 2.0,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        dynamics: {
          compressor: {
            enabled: true,
            thresholdDb: -18,
            ratio: 1.8,
            attackMs: 25,
            releaseMs: 240,
            kneeDb: 10,
            makeupGainDb: 0.5,
            mix: 0.7,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 5,
            releaseMs: 70,
          },
          noiseGate: base.dynamics.noiseGate,
        },
        spatial: {
          reverb: {
            enabled: true,
            roomPreset: "large_hall",
            roomSize: 0.85,
            decaySec: 2.4,
            preDelayMs: 32,
            damping: 0.35,
            wetMix: 0.45,
          },
          delay: {
            enabled: false,
            delayMs: 320,
            feedback: 0.25,
            wetMix: 0.12,
            pingPong: true,
          },
        },
      };
    },
  },
  {
    id: "lo_fi_radio",
    name: "Lo-Fi Radio",
    labelJa: "ローファイラジオ",
    description: "上下の帯域を大胆に切り、中域強調・強圧縮・スラップエコーでレトロな質感にします。",
    buildChain: () => {
      const base = createDefaultFairlightChain();
      return {
        ...base,
        activePresetId: "lo_fi_radio",
        eq: {
          enabled: true,
          bands: withBandOverrides([
            { enabled: true, filterType: "high_pass", frequencyHz: 320, gainDb: 0, q: 0.85 },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 250,
              gainDb: -8.0,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 700, gainDb: 2.0, q: 1.2 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_500, gainDb: 5.5, q: 1.4 },
            { enabled: true, filterType: "peaking", frequencyHz: 3_400, gainDb: -4.0, q: 1.0 },
            { enabled: true, filterType: "low_pass", frequencyHz: 4_200, gainDb: 0, q: 0.85 },
          ]),
        },
        dynamics: {
          compressor: {
            enabled: true,
            thresholdDb: -24,
            ratio: 6.0,
            attackMs: 5,
            releaseMs: 85,
            kneeDb: 3,
            makeupGainDb: 4.0,
            mix: 1.0,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.5,
            attackMs: 3,
            releaseMs: 50,
          },
          noiseGate: base.dynamics.noiseGate,
        },
        spatial: {
          reverb: base.spatial.reverb,
          delay: {
            enabled: true,
            delayMs: 95,
            feedback: 0.22,
            wetMix: 0.18,
            pingPong: false,
          },
        },
      };
    },
  },
] as const;

export function applyFairlightPreset(presetId: FairlightPresetId): FairlightAudioChain {
  const found = FAIRLIGHT_PRESETS.find((preset) => preset.id === presetId);
  if (!found) {
    return createDefaultFairlightChain();
  }
  return found.buildChain();
}

export function resetFairlightChain(): FairlightAudioChain {
  return createDefaultFairlightChain();
}

export interface UpdateEqBandOptions {
  readonly autoEnableEq?: boolean;
}

export function updateEqBandInChain(
  chain: FairlightAudioChain,
  bandIndex: number,
  patch: Partial<Pick<EqBandConfig, "enabled" | "filterType" | "frequencyHz" | "gainDb" | "q">>,
  options?: UpdateEqBandOptions,
): FairlightAudioChain {
  if (bandIndex < 0 || bandIndex >= 6) return chain;
  const nextBands = chain.eq.bands.map((band, idx) => {
    if (idx !== bandIndex) return band;
    const nextType = patch.filterType ?? band.filterType;
    const supportsGain = nextType !== "high_pass" && nextType !== "low_pass";
    return {
      ...band,
      enabled: patch.enabled ?? band.enabled,
      filterType: nextType,
      frequencyHz:
        patch.frequencyHz !== undefined
          ? clampFinite(patch.frequencyHz, MIN_EQ_FREQ_HZ, MAX_EQ_FREQ_HZ, band.frequencyHz)
          : band.frequencyHz,
      gainDb: supportsGain
        ? patch.gainDb !== undefined
          ? clampFinite(patch.gainDb, MIN_EQ_GAIN_DB, MAX_EQ_GAIN_DB, band.gainDb)
          : band.gainDb
        : 0,
      q: patch.q !== undefined ? clampFinite(patch.q, MIN_EQ_Q, MAX_EQ_Q, band.q) : band.q,
    };
  }) as SixBandEqTuple;

  return {
    ...chain,
    activePresetId: null,
    eq: {
      ...chain.eq,
      enabled: options?.autoEnableEq ? true : chain.eq.enabled,
      bands: nextBands,
    },
  };
}

/**
 * Interactive EQ edit helper (node drag, slider adjustment, filter-type switch, wheel Q, keyboard):
 * automatically enables the EQ module and the edited band so freshly bound flat clips respond
 * immediately on the very first gesture.
 */
export function applyInteractiveEqBandEdit(
  chain: FairlightAudioChain,
  bandIndex: number,
  patch: Partial<Pick<EqBandConfig, "enabled" | "filterType" | "frequencyHz" | "gainDb" | "q">>,
): FairlightAudioChain {
  const effectivePatch = {
    enabled: patch.enabled ?? true,
    ...patch,
  };
  return updateEqBandInChain(chain, bandIndex, effectivePatch, { autoEnableEq: true });
}

export function normalizeBackendReverbPreset(
  value: string | null | undefined,
): BackendReverbPresetId {
  switch (value) {
    case "hall":
    case "plate":
    case "ambient":
    case "room":
      return value;
    default:
      return "room";
  }
}

export function roomPresetToBackendReverbPreset(
  roomPreset: ReverbRoomPresetId,
): BackendReverbPresetId {
  switch (roomPreset) {
    case "large_hall":
      return "hall";
    case "medium_chamber":
      return "plate";
    case "cathedral":
      return "ambient";
    default:
      return "room";
  }
}

export function backendReverbPresetToRoomPreset(preset: BackendReverbPresetId): ReverbRoomPresetId {
  switch (preset) {
    case "hall":
      return "large_hall";
    case "plate":
      return "medium_chamber";
    case "ambient":
      return "cathedral";
    default:
      return "small_room";
  }
}

export function resolveBackendReverbPreset(
  reverb: Pick<ReverbSettings, "backendPreset" | "roomPreset">,
): BackendReverbPresetId {
  if (reverb.backendPreset) {
    return normalizeBackendReverbPreset(reverb.backendPreset);
  }
  return roomPresetToBackendReverbPreset(reverb.roomPreset);
}

export function normalizeAudioPanEasing(value: string | null | undefined): AudioPanEasing {
  switch (value) {
    case "smooth":
    case "ease_in":
    case "ease_out":
    case "ease_in_out":
    case "linear":
      return value;
    default:
      return "linear";
  }
}

export function applyBackendReverbPresetToChain(
  chain: FairlightAudioChain,
  presetId: BackendReverbPresetId,
): FairlightAudioChain {
  const preset =
    BACKEND_REVERB_PRESETS.find((item) => item.id === presetId) ?? BACKEND_REVERB_PRESETS[0];
  return {
    ...chain,
    activePresetId: null,
    spatial: {
      ...chain.spatial,
      reverb: {
        ...chain.spatial.reverb,
        enabled: true,
        backendPreset: preset.id,
        roomPreset: preset.roomPreset,
        roomSize: preset.roomSize,
        decaySec: preset.decaySec,
        damping: preset.damping,
        preDelayMs: preset.preDelayMs,
        wetMix: preset.wetMix,
      },
    },
  };
}

export function applyInteractiveReverbEdit(
  chain: FairlightAudioChain,
  patch: Partial<ReverbSettings>,
): FairlightAudioChain {
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : true;
  const nextBackendPreset =
    patch.backendPreset !== undefined
      ? normalizeBackendReverbPreset(patch.backendPreset)
      : patch.roomPreset !== undefined
        ? roomPresetToBackendReverbPreset(patch.roomPreset)
        : resolveBackendReverbPreset(chain.spatial.reverb);
  const nextRoomPreset =
    patch.roomPreset !== undefined
      ? patch.roomPreset
      : patch.backendPreset !== undefined
        ? backendReverbPresetToRoomPreset(nextBackendPreset)
        : chain.spatial.reverb.roomPreset;
  return {
    ...chain,
    activePresetId: null,
    spatial: {
      ...chain.spatial,
      reverb: {
        ...chain.spatial.reverb,
        ...patch,
        enabled: nextEnabled,
        backendPreset: nextBackendPreset,
        roomPreset: nextRoomPreset,
        wetMix: clampFinite(
          patch.wetMix ?? chain.spatial.reverb.wetMix,
          0,
          1,
          chain.spatial.reverb.wetMix,
        ),
        decaySec: clampFinite(
          patch.decaySec ?? chain.spatial.reverb.decaySec,
          0.1,
          6.0,
          chain.spatial.reverb.decaySec,
        ),
        damping: clampFinite(
          patch.damping ?? chain.spatial.reverb.damping,
          0,
          1,
          chain.spatial.reverb.damping,
        ),
        preDelayMs: clampFinite(
          patch.preDelayMs ?? chain.spatial.reverb.preDelayMs,
          0,
          120,
          chain.spatial.reverb.preDelayMs,
        ),
      },
    },
  };
}

export function applyInteractiveEchoEdit(
  chain: FairlightAudioChain,
  patch: Partial<DelaySettings>,
): FairlightAudioChain {
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : true;
  return {
    ...chain,
    activePresetId: null,
    spatial: {
      ...chain.spatial,
      delay: {
        ...chain.spatial.delay,
        ...patch,
        enabled: nextEnabled,
        delayMs: clampFinite(
          patch.delayMs ?? chain.spatial.delay.delayMs,
          40,
          1_500,
          chain.spatial.delay.delayMs,
        ),
        feedback: clampFinite(
          patch.feedback ?? chain.spatial.delay.feedback,
          0,
          0.85,
          chain.spatial.delay.feedback,
        ),
        wetMix: clampFinite(
          patch.wetMix ?? chain.spatial.delay.wetMix,
          0,
          1,
          chain.spatial.delay.wetMix,
        ),
        pingPong:
          patch.pingPong !== undefined ? Boolean(patch.pingPong) : chain.spatial.delay.pingPong,
      },
    },
  };
}

export function applyInteractivePitchEdit(
  chain: FairlightAudioChain,
  semitones: number,
  options?: { enabled?: boolean },
): FairlightAudioChain {
  const clamped = Number(
    clampFinite(semitones, MIN_PITCH_SEMITONES, MAX_PITCH_SEMITONES, 0).toFixed(2),
  );
  const normalized = Object.is(clamped, -0) ? 0 : clamped;
  const nextEnabled =
    options?.enabled !== undefined ? options.enabled : Math.abs(normalized) > 1e-4;
  return {
    ...chain,
    activePresetId: null,
    pitchTime: {
      ...chain.pitchTime,
      enabled: nextEnabled,
      pitchSemitones: normalized,
      pitchCents: 0,
      preservePitch: true,
    },
  };
}

export function buildPanSweepAutomationLane(
  presetId: PanSweepPresetId,
  durationMs: number,
): AutomationLane {
  const safeDuration = Math.max(
    1_000,
    Math.round(Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 10_000),
  );
  switch (presetId) {
    case "center_hold":
      return {
        enabled: true,
        points: [
          { timeMs: 0, value: 0, easing: "linear" },
          { timeMs: safeDuration, value: 0, easing: "linear" },
        ],
      };
    case "left_to_right":
      return {
        enabled: true,
        points: [
          { timeMs: 0, value: -1, easing: "smooth" },
          { timeMs: safeDuration, value: 1, easing: "smooth" },
        ],
      };
    case "right_to_left":
      return {
        enabled: true,
        points: [
          { timeMs: 0, value: 1, easing: "smooth" },
          { timeMs: safeDuration, value: -1, easing: "smooth" },
        ],
      };
    case "lr_sway":
      return {
        enabled: true,
        points: [
          { timeMs: 0, value: -0.8, easing: "smooth" },
          { timeMs: Math.round(safeDuration * 0.25), value: 0.8, easing: "smooth" },
          { timeMs: Math.round(safeDuration * 0.5), value: -0.8, easing: "smooth" },
          { timeMs: Math.round(safeDuration * 0.75), value: 0.8, easing: "smooth" },
          { timeMs: safeDuration, value: 0, easing: "smooth" },
        ],
      };
    case "clear":
      return {
        enabled: false,
        points: [
          { timeMs: 0, value: 0, easing: "linear" },
          { timeMs: safeDuration, value: 0, easing: "linear" },
        ],
      };
  }
}

export function evaluatePanAutomationAt(
  points: readonly AutomationKeyframe[],
  timeMs: number,
): number {
  if (points.length === 0) return 0;
  const sorted = [...points]
    .filter((pt) => Number.isFinite(pt.timeMs) && Number.isFinite(pt.value))
    .sort((a, b) => a.timeMs - b.timeMs);
  if (sorted.length === 0) return 0;
  if (sorted.length === 1 || timeMs <= sorted[0].timeMs) {
    return clampFinite(sorted[0].value, -1, 1, 0);
  }
  const last = sorted[sorted.length - 1];
  if (timeMs >= last.timeMs) {
    return clampFinite(last.value, -1, 1, 0);
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (timeMs >= start.timeMs && timeMs <= end.timeMs) {
      const span = Math.max(1e-6, end.timeMs - start.timeMs);
      const rawT = clampFinite((timeMs - start.timeMs) / span, 0, 1, 0);
      const easing = normalizeAudioPanEasing(end.easing ?? start.easing);
      let easedT = rawT;
      if (easing === "smooth" || easing === "ease_in_out") {
        easedT = rawT * rawT * (3 - 2 * rawT);
      } else if (easing === "ease_in") {
        easedT = rawT * rawT;
      } else if (easing === "ease_out") {
        easedT = 1 - (1 - rawT) * (1 - rawT);
      }
      return clampFinite(start.value + (end.value - start.value) * easedT, -1, 1, 0);
    }
  }
  return 0;
}

function toRustBandType(filterType: EqFilterType, index: number): RustEqBandTypeDto {
  if (index === 0) return "high_pass";
  if (index === 1) return "low_shelf";
  if (index === 5) return "high_shelf";
  switch (filterType) {
    case "high_pass":
      return "high_pass";
    case "low_shelf":
      return "low_shelf";
    case "high_shelf":
      return "high_shelf";
    default:
      return "peak";
  }
}

function fromRustBandType(bandType: RustEqBandTypeDto): EqFilterType {
  switch (bandType) {
    case "high_pass":
      return "high_pass";
    case "low_shelf":
      return "low_shelf";
    case "high_shelf":
      return "high_shelf";
    default:
      return "peaking";
  }
}

/**
 * Converts UI `FairlightAudioChain` into the exact snake_case DTO expected by
 * Rust `crates/shitateya-core/src/features/audio_dsp/domain::AudioDspChain`.
 */
export function toRustAudioDspChainDto(chain: FairlightAudioChain): RustAudioDspChainDto {
  const bands = chain.eq.bands.map((band, idx) => ({
    enabled: band.enabled,
    band_type: toRustBandType(band.filterType, idx),
    frequency_hz: clampFinite(band.frequencyHz, MIN_EQ_FREQ_HZ, MAX_EQ_FREQ_HZ, 1_000),
    gain_db:
      band.filterType === "low_pass" && idx === 5
        ? -12
        : clampFinite(band.gainDb, MIN_EQ_GAIN_DB, MAX_EQ_GAIN_DB, 0),
    q: clampFinite(band.q, MIN_EQ_Q, MAX_EQ_Q, 1.0),
  })) as RustAudioDspChainDto["eq"]["bands"];

  const combinedSemitones = clampFinite(
    chain.pitchTime.pitchSemitones + chain.pitchTime.pitchCents / 100,
    MIN_PITCH_SEMITONES,
    MAX_PITCH_SEMITONES,
    0,
  );

  return {
    enabled: chain.enabled,
    sample_rate_hz: Math.round(clampFinite(chain.sampleRateHz, 8_000, 192_000, 48_000)),
    eq: {
      enabled: chain.eq.enabled,
      bands,
    },
    noise_reduction: {
      enabled: chain.denoise.enabled,
      reduction_db: clampFinite(chain.denoise.reductionDb, 0.01, 48, 12),
      noise_floor_db: clampFinite(chain.denoise.noiseFloorDb, -80, -20, -45),
      track_noise: chain.denoise.trackNoise,
    },
    dynamics: {
      noise_gate: {
        enabled: chain.dynamics.noiseGate.enabled,
        threshold_db: clampFinite(chain.dynamics.noiseGate.thresholdDb, -80, 0, -42),
        ratio: clampFinite(chain.dynamics.noiseGate.ratio, 1, 20, 4),
        attack_ms: clampFinite(chain.dynamics.noiseGate.attackMs, 0.1, 500, 5),
        release_ms: clampFinite(chain.dynamics.noiseGate.releaseMs, 5, 5_000, 100),
        range_db: clampFinite(chain.dynamics.noiseGate.rangeDb, -90, 0, -24),
      },
      compressor: {
        enabled: chain.dynamics.compressor.enabled,
        threshold_db: clampFinite(chain.dynamics.compressor.thresholdDb, -60, 0, -18),
        ratio: clampFinite(chain.dynamics.compressor.ratio, 1, 20, 3),
        attack_ms: clampFinite(chain.dynamics.compressor.attackMs, 0.1, 500, 10),
        release_ms: clampFinite(chain.dynamics.compressor.releaseMs, 5, 5_000, 120),
        knee_db: clampFinite(chain.dynamics.compressor.kneeDb, 0, 18, 6),
        makeup_gain_db: clampFinite(chain.dynamics.compressor.makeupGainDb, 0, 24, 0),
        mix: clampFinite(chain.dynamics.compressor.mix, 0, 1, 1),
      },
      limiter: {
        enabled: chain.dynamics.limiter.enabled,
        ceiling_db: clampFinite(chain.dynamics.limiter.ceilingDb, -24, 0, -1),
        attack_ms: clampFinite(chain.dynamics.limiter.attackMs, 0.1, 80, 5),
        release_ms: clampFinite(chain.dynamics.limiter.releaseMs, 1, 2_000, 50),
      },
    },
    spatial: {
      reverb: {
        enabled: chain.spatial.reverb.enabled,
        room_size: clampFinite(chain.spatial.reverb.roomSize, 0, 1, 0.45),
        decay_sec: clampFinite(chain.spatial.reverb.decaySec, 0.1, 4, 1.2),
        pre_delay_ms: clampFinite(chain.spatial.reverb.preDelayMs, 0, 150, 20),
        damping: clampFinite(chain.spatial.reverb.damping, 0, 1, 0.4),
        wet_mix: clampFinite(chain.spatial.reverb.wetMix, 0, 1, 0.28),
      },
      delay: {
        enabled: chain.spatial.delay.enabled,
        delay_ms: clampFinite(chain.spatial.delay.delayMs, 5, 2_000, 240),
        feedback: clampFinite(chain.spatial.delay.feedback, 0, 0.9, 0.35),
        wet_mix: clampFinite(chain.spatial.delay.wetMix, 0, 1, 0.25),
      },
    },
    pitch_time: {
      enabled: chain.pitchTime.enabled,
      pitch_semitones: combinedSemitones,
      time_stretch: clampFinite(
        chain.pitchTime.timeStretch,
        MIN_TIME_STRETCH,
        MAX_TIME_STRETCH,
        1.0,
      ),
    },
    volume_automation: {
      enabled: chain.volumeAutomation.enabled,
      points: chain.volumeAutomation.points.map((pt) => ({
        time_ms: Math.max(0, Math.round(pt.timeMs)),
        value: clampFinite(pt.value, -96, 24, 0),
      })),
    },
    pan_automation: {
      enabled: chain.panAutomation.enabled,
      points: chain.panAutomation.points.map((pt) => ({
        time_ms: Math.max(0, Math.round(pt.timeMs)),
        value: clampFinite(pt.value, -1, 1, 0),
      })),
    },
    output_gain_db: clampFinite(chain.outputGainDb, MIN_OUTPUT_GAIN_DB, MAX_OUTPUT_GAIN_DB, 0),
  };
}

function inferReverbRoomPreset(roomSize: number): ReverbRoomPresetId {
  if (roomSize <= 0.28) return "studio_booth";
  if (roomSize <= 0.5) return "small_room";
  if (roomSize <= 0.72) return "medium_chamber";
  if (roomSize <= 0.92) return "large_hall";
  return "cathedral";
}

/**
 * Hydrates a UI `FairlightAudioChain` from a Rust `AudioDspChain` DTO.
 */
export function fromRustAudioDspChainDto(dto: RustAudioDspChainDto): FairlightAudioChain {
  const defaults = createDefaultFairlightChain();
  const wholeSemitones = Math.trunc(dto.pitch_time.pitch_semitones);
  const cents = Math.round((dto.pitch_time.pitch_semitones - wholeSemitones) * 100);

  const bands = defaults.eq.bands.map((baseBand, idx) => {
    const src = dto.eq.bands[idx];
    if (!src) return baseBand;
    return {
      ...baseBand,
      enabled: src.enabled,
      filterType: fromRustBandType(src.band_type),
      frequencyHz: clampFinite(
        src.frequency_hz,
        MIN_EQ_FREQ_HZ,
        MAX_EQ_FREQ_HZ,
        baseBand.frequencyHz,
      ),
      gainDb: clampFinite(src.gain_db, MIN_EQ_GAIN_DB, MAX_EQ_GAIN_DB, baseBand.gainDb),
      q: clampFinite(src.q, MIN_EQ_Q, MAX_EQ_Q, baseBand.q),
    };
  }) as SixBandEqTuple;

  return {
    enabled: dto.enabled,
    sampleRateHz: dto.sample_rate_hz,
    activePresetId: null,
    eq: {
      enabled: dto.eq.enabled,
      bands,
    },
    denoise: {
      enabled: dto.noise_reduction.enabled,
      reductionDb: dto.noise_reduction.reduction_db,
      bandMode: "broadband",
      noiseFloorDb: dto.noise_reduction.noise_floor_db,
      trackNoise: dto.noise_reduction.track_noise,
    },
    dynamics: {
      compressor: {
        enabled: dto.dynamics.compressor.enabled,
        thresholdDb: dto.dynamics.compressor.threshold_db,
        ratio: dto.dynamics.compressor.ratio,
        attackMs: dto.dynamics.compressor.attack_ms,
        releaseMs: dto.dynamics.compressor.release_ms,
        kneeDb: dto.dynamics.compressor.knee_db,
        makeupGainDb: dto.dynamics.compressor.makeup_gain_db,
        mix: dto.dynamics.compressor.mix,
      },
      limiter: {
        enabled: dto.dynamics.limiter.enabled,
        ceilingDb: dto.dynamics.limiter.ceiling_db,
        attackMs: dto.dynamics.limiter.attack_ms,
        releaseMs: dto.dynamics.limiter.release_ms,
      },
      noiseGate: {
        enabled: dto.dynamics.noise_gate.enabled,
        thresholdDb: dto.dynamics.noise_gate.threshold_db,
        holdMs: defaults.dynamics.noiseGate.holdMs,
        releaseMs: dto.dynamics.noise_gate.release_ms,
        attackMs: dto.dynamics.noise_gate.attack_ms,
        ratio: dto.dynamics.noise_gate.ratio,
        rangeDb: dto.dynamics.noise_gate.range_db,
      },
    },
    spatial: {
      reverb: {
        enabled: dto.spatial.reverb.enabled,
        roomPreset: inferReverbRoomPreset(dto.spatial.reverb.room_size),
        roomSize: dto.spatial.reverb.room_size,
        decaySec: dto.spatial.reverb.decay_sec,
        preDelayMs: dto.spatial.reverb.pre_delay_ms,
        damping: dto.spatial.reverb.damping,
        wetMix: dto.spatial.reverb.wet_mix,
      },
      delay: {
        enabled: dto.spatial.delay.enabled,
        delayMs: dto.spatial.delay.delay_ms,
        feedback: dto.spatial.delay.feedback,
        wetMix: dto.spatial.delay.wet_mix,
        pingPong: false,
      },
    },
    pitchTime: {
      enabled: dto.pitch_time.enabled,
      pitchSemitones: clampFinite(wholeSemitones, MIN_PITCH_SEMITONES, MAX_PITCH_SEMITONES, 0),
      pitchCents: clampFinite(cents, MIN_PITCH_CENTS, MAX_PITCH_CENTS, 0),
      timeStretch: clampFinite(
        dto.pitch_time.time_stretch,
        MIN_TIME_STRETCH,
        MAX_TIME_STRETCH,
        1.0,
      ),
      preservePitch: true,
    },
    volumeAutomation: {
      enabled: dto.volume_automation.enabled,
      points: dto.volume_automation.points.map((pt) => ({
        timeMs: pt.time_ms,
        value: pt.value,
      })),
    },
    panAutomation: {
      enabled: dto.pan_automation.enabled,
      points: dto.pan_automation.points.map((pt) => ({
        timeMs: pt.time_ms,
        value: pt.value,
      })),
    },
    outputGainDb: dto.output_gain_db,
  };
}
