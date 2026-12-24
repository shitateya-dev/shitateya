/**
 * Pure 4-band Multiband Dynamics Compressor (LR4 crossover synthesis + C1 soft-knee)
 * & M/S Stereo Imager calculation, validation, strict JSON scanning, and 4-format export engine.
 *
 * ZERO-RUST frontend simulation module (Issue #1339).
 * All calculations are deterministic local comparison simulations not connected to real audio I/O.
 */

export const MBD_PACK_FORMAT = "shitateya-multiband-dynamics-pack" as const;
export const MBD_PACK_VERSION = 1 as const;
export const MBD_SIMULATION_NOTICE =
  "ローカル比較シミュレーション（実音声レンダリング非接続）" as const;

export const MBD_MAX_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MBD_MAX_PACK_NODES = 10_000;
export const MBD_MAX_JSON_DEPTH = 16;

export const MBD_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const MBD_MAX_STORAGE_NODES = 100_000;
export const MBD_MAX_STORAGE_DEPTH = 16;

export const MBD_XOVER_LOW_MIN_HZ = 40;
export const MBD_XOVER_LOW_MAX_HZ = 400;
export const MBD_XOVER_MID_MIN_HZ = 450;
export const MBD_XOVER_MID_MAX_HZ = 3_000;
export const MBD_XOVER_HIGH_MIN_HZ = 3_500;
export const MBD_XOVER_HIGH_MAX_HZ = 14_000;
export const MBD_MIN_XOVER_GAP_HZ = 50;

export const MBD_BAND_IDS = ["low", "low_mid", "high_mid", "high"] as const;
export type MultibandBandId = (typeof MBD_BAND_IDS)[number];

export const MBD_BAND_LABELS: Readonly<Record<MultibandBandId, string>> = {
  low: "低域 (LOW)",
  low_mid: "中低域 (LOW-MID)",
  high_mid: "中高域 (HI-MID)",
  high: "高域 (HIGH)",
};

export const MBD_PROGRAM_PROFILES = ["speech_dialogue", "modern_bgm", "cinema_sfx"] as const;
export type MultibandProgramProfileId = (typeof MBD_PROGRAM_PROFILES)[number];

export const MBD_PROGRAM_PROFILE_LABELS: Readonly<Record<MultibandProgramProfileId, string>> = {
  speech_dialogue: "会話・ナレーション",
  modern_bgm: "現代 BGM",
  cinema_sfx: "シネマ効果音",
};

export const MBD_POLLUTED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

export const MBD_PRESET_IDS = [
  "youtube_voice_clarity",
  "cinema_low_impact",
  "podcast_broadcast",
  "bgm_transparent_master",
  "mono_bass_wide_air",
  "deess_mud_control",
] as const;
export type MultibandPresetId = (typeof MBD_PRESET_IDS)[number];

export interface MultibandBandParams {
  thresholdDb: number; // -60..0
  ratio: number; // 1..20
  kneeDb: number; // 0..24
  attackMs: number; // 0.5..200
  releaseMs: number; // 10..1500
  makeupGainDb: number; // -12..12
  stereoWidthPct: number; // 0..200
  solo: boolean;
  bypass: boolean;
  mute: boolean;
}

export interface MultibandDynamicsConfig {
  label: string;
  presetId: MultibandPresetId | null;
  testProgramProfile: MultibandProgramProfileId;
  xoverLowHz: number; // 40..400
  xoverMidHz: number; // 450..3000
  xoverHighHz: number; // 3500..14000
  dryWetPct: number; // 0..100
  outputCeilingDb: number; // -6..0
  bands: Record<MultibandBandId, MultibandBandParams>;
}

export interface MultibandPreset {
  readonly id: MultibandPresetId;
  readonly label: string;
  readonly description: string;
  readonly config: MultibandDynamicsConfig;
}

export interface Lr4BandWeights {
  readonly low: number;
  readonly lowMid: number;
  readonly highMid: number;
  readonly high: number;
}

export interface BandCompressionResult {
  readonly outputDb: number;
  readonly gainReductionDb: number; // >= 0
}

export interface BandEvaluationResult {
  readonly id: MultibandBandId;
  readonly label: string;
  readonly audible: boolean;
  readonly bypassed: boolean;
  readonly muted: boolean;
  readonly solo: boolean;
  readonly inputDb: number;
  readonly gainReductionDb: number; // >= 0
  readonly effectiveGainDb: number;
  readonly outputDb: number;
  readonly stereoWidthPct: number;
  readonly bandCorrelation: number; // -1..1
}

export interface ResponseCurvePoint {
  readonly freqHz: number;
  readonly weights: Lr4BandWeights;
  readonly totalGainDb: number;
  readonly lowDb: number;
  readonly lowMidDb: number;
  readonly highMidDb: number;
  readonly highDb: number;
}

export interface MultibandEvaluationResult {
  readonly bands: Record<MultibandBandId, BandEvaluationResult>;
  readonly maxBandGrDb: number; // >= 0
  readonly dryTotalDb: number;
  readonly totalOutputDb: number;
  readonly outputPeakDb: number;
  readonly dynamicRangeReductionDb: number; // >= 0
  readonly lowMonoTightnessPct: number; // 0..100
  readonly stereoCorrelation: number; // -1..1
  readonly ceilingHit: boolean;
  readonly anySoloActive: boolean;
  readonly responseCurve: readonly ResponseCurvePoint[];
}

export interface ValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

// ---------------------------------------------------------------------------
// Numeric safety helpers
// ---------------------------------------------------------------------------

export function normalizeZero(value: number): number {
  return Object.is(value, -0) || value === 0 ? 0 : value;
}

export function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? normalizeZero(value) : fallback;
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return normalizeZero(Math.min(max, Math.max(min, value)));
}

function roundTo(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const f = 10 ** digits;
  return normalizeZero(Math.round(value * f) / f);
}

const UTF8_ENCODER = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

export function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

export function hasLoneSurrogates(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function stripUnsafeChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += text[i];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Defaults & 6 Presets
// ---------------------------------------------------------------------------

function makeBand(overrides: Partial<MultibandBandParams> = {}): MultibandBandParams {
  return {
    thresholdDb: -18,
    ratio: 2.0,
    kneeDb: 6,
    attackMs: 15,
    releaseMs: 160,
    makeupGainDb: 0,
    stereoWidthPct: 100,
    solo: false,
    bypass: false,
    mute: false,
    ...overrides,
  };
}

export function createDefaultMultibandConfig(): MultibandDynamicsConfig {
  return {
    label: "標準バランス",
    presetId: null,
    testProgramProfile: "speech_dialogue",
    xoverLowHz: 120,
    xoverMidHz: 1_200,
    xoverHighHz: 6_000,
    dryWetPct: 100,
    outputCeilingDb: -1.0,
    bands: {
      low: makeBand({ thresholdDb: -20, ratio: 2.0, attackMs: 25, releaseMs: 220 }),
      low_mid: makeBand({ thresholdDb: -18, ratio: 2.2, attackMs: 15, releaseMs: 180 }),
      high_mid: makeBand({ thresholdDb: -18, ratio: 2.4, attackMs: 8, releaseMs: 130 }),
      high: makeBand({ thresholdDb: -20, ratio: 2.0, attackMs: 5, releaseMs: 110 }),
    },
  };
}

export function cloneMultibandConfig(src: MultibandDynamicsConfig): MultibandDynamicsConfig {
  return {
    label: src.label,
    presetId: src.presetId,
    testProgramProfile: src.testProgramProfile,
    xoverLowHz: normalizeZero(src.xoverLowHz),
    xoverMidHz: normalizeZero(src.xoverMidHz),
    xoverHighHz: normalizeZero(src.xoverHighHz),
    dryWetPct: normalizeZero(src.dryWetPct),
    outputCeilingDb: normalizeZero(src.outputCeilingDb),
    bands: {
      low: { ...src.bands.low },
      low_mid: { ...src.bands.low_mid },
      high_mid: { ...src.bands.high_mid },
      high: { ...src.bands.high },
    },
  };
}

export function areMultibandConfigsEqual(
  a: MultibandDynamicsConfig,
  b: MultibandDynamicsConfig,
): boolean {
  if (
    a.label !== b.label ||
    a.presetId !== b.presetId ||
    a.testProgramProfile !== b.testProgramProfile ||
    a.xoverLowHz !== b.xoverLowHz ||
    a.xoverMidHz !== b.xoverMidHz ||
    a.xoverHighHz !== b.xoverHighHz ||
    a.dryWetPct !== b.dryWetPct ||
    a.outputCeilingDb !== b.outputCeilingDb
  ) {
    return false;
  }
  for (const id of MBD_BAND_IDS) {
    const ba = a.bands[id];
    const bb = b.bands[id];
    if (
      ba.thresholdDb !== bb.thresholdDb ||
      ba.ratio !== bb.ratio ||
      ba.kneeDb !== bb.kneeDb ||
      ba.attackMs !== bb.attackMs ||
      ba.releaseMs !== bb.releaseMs ||
      ba.makeupGainDb !== bb.makeupGainDb ||
      ba.stereoWidthPct !== bb.stereoWidthPct ||
      ba.solo !== bb.solo ||
      ba.bypass !== bb.bypass ||
      ba.mute !== bb.mute
    ) {
      return false;
    }
  }
  return true;
}

export const MBD_PRESETS: readonly MultibandPreset[] = [
  {
    id: "youtube_voice_clarity",
    label: "YouTubeナレーション明瞭化",
    description: "低域のもたつきを抑え、声の芯と高域の抜けを明るく整える配信向け設定",
    config: {
      label: "YouTubeナレーション明瞭化",
      presetId: "youtube_voice_clarity",
      testProgramProfile: "speech_dialogue",
      xoverLowHz: 110,
      xoverMidHz: 1_100,
      xoverHighHz: 5_800,
      dryWetPct: 100,
      outputCeilingDb: -1.0,
      bands: {
        low: makeBand({
          thresholdDb: -24,
          ratio: 3.0,
          kneeDb: 6,
          attackMs: 18,
          releaseMs: 180,
          makeupGainDb: -1.0,
          stereoWidthPct: 40,
        }),
        low_mid: makeBand({
          thresholdDb: -21,
          ratio: 2.8,
          kneeDb: 8,
          attackMs: 12,
          releaseMs: 140,
          makeupGainDb: 0.5,
          stereoWidthPct: 85,
        }),
        high_mid: makeBand({
          thresholdDb: -19,
          ratio: 3.2,
          kneeDb: 6,
          attackMs: 6,
          releaseMs: 110,
          makeupGainDb: 2.0,
          stereoWidthPct: 105,
        }),
        high: makeBand({
          thresholdDb: -22,
          ratio: 2.8,
          kneeDb: 6,
          attackMs: 4,
          releaseMs: 90,
          makeupGainDb: 1.5,
          stereoWidthPct: 120,
        }),
      },
    },
  },
  {
    id: "cinema_low_impact",
    label: "映画シネマ重低音バランス",
    description: "重低音の厚みを保ちつつ爆発音の暴れだけを整え、台詞帯域をクリアに確保",
    config: {
      label: "映画シネマ重低音バランス",
      presetId: "cinema_low_impact",
      testProgramProfile: "cinema_sfx",
      xoverLowHz: 90,
      xoverMidHz: 850,
      xoverHighHz: 5_200,
      dryWetPct: 95,
      outputCeilingDb: -2.0,
      bands: {
        low: makeBand({
          thresholdDb: -19,
          ratio: 3.6,
          kneeDb: 9,
          attackMs: 35,
          releaseMs: 320,
          makeupGainDb: 2.5,
          stereoWidthPct: 35,
        }),
        low_mid: makeBand({
          thresholdDb: -22,
          ratio: 2.5,
          kneeDb: 8,
          attackMs: 20,
          releaseMs: 220,
          makeupGainDb: 0,
          stereoWidthPct: 90,
        }),
        high_mid: makeBand({
          thresholdDb: -20,
          ratio: 2.4,
          kneeDb: 8,
          attackMs: 10,
          releaseMs: 160,
          makeupGainDb: 1.0,
          stereoWidthPct: 125,
        }),
        high: makeBand({
          thresholdDb: -21,
          ratio: 2.2,
          kneeDb: 6,
          attackMs: 8,
          releaseMs: 130,
          makeupGainDb: 1.0,
          stereoWidthPct: 145,
        }),
      },
    },
  },
  {
    id: "podcast_broadcast",
    label: "ポッドキャスト放送品質",
    description: "声量のばらつきを滑らかに均し、長時間聴いても疲れにくい安定した音圧感",
    config: {
      label: "ポッドキャスト放送品質",
      presetId: "podcast_broadcast",
      testProgramProfile: "speech_dialogue",
      xoverLowHz: 120,
      xoverMidHz: 1_400,
      xoverHighHz: 6_200,
      dryWetPct: 100,
      outputCeilingDb: -1.0,
      bands: {
        low: makeBand({
          thresholdDb: -25,
          ratio: 3.5,
          kneeDb: 8,
          attackMs: 15,
          releaseMs: 200,
          makeupGainDb: -0.5,
          stereoWidthPct: 20,
        }),
        low_mid: makeBand({
          thresholdDb: -22,
          ratio: 3.4,
          kneeDb: 10,
          attackMs: 10,
          releaseMs: 170,
          makeupGainDb: 1.2,
          stereoWidthPct: 60,
        }),
        high_mid: makeBand({
          thresholdDb: -20,
          ratio: 3.2,
          kneeDb: 8,
          attackMs: 7,
          releaseMs: 130,
          makeupGainDb: 1.5,
          stereoWidthPct: 80,
        }),
        high: makeBand({
          thresholdDb: -23,
          ratio: 3.0,
          kneeDb: 6,
          attackMs: 4,
          releaseMs: 95,
          makeupGainDb: 0.5,
          stereoWidthPct: 90,
        }),
      },
    },
  },
  {
    id: "bgm_transparent_master",
    label: "BGMマスタリング透明仕上げ",
    description: "原音の呼吸やダイナミクスを壊さない浅い圧縮比で全帯域を自然に結束",
    config: {
      label: "BGMマスタリング透明仕上げ",
      presetId: "bgm_transparent_master",
      testProgramProfile: "modern_bgm",
      xoverLowHz: 100,
      xoverMidHz: 1_000,
      xoverHighHz: 6_500,
      dryWetPct: 85,
      outputCeilingDb: -1.0,
      bands: {
        low: makeBand({
          thresholdDb: -18,
          ratio: 1.6,
          kneeDb: 12,
          attackMs: 30,
          releaseMs: 260,
          makeupGainDb: 0.5,
          stereoWidthPct: 85,
        }),
        low_mid: makeBand({
          thresholdDb: -17,
          ratio: 1.5,
          kneeDb: 12,
          attackMs: 22,
          releaseMs: 210,
          makeupGainDb: 0.3,
          stereoWidthPct: 100,
        }),
        high_mid: makeBand({
          thresholdDb: -17,
          ratio: 1.6,
          kneeDb: 10,
          attackMs: 14,
          releaseMs: 170,
          makeupGainDb: 0.4,
          stereoWidthPct: 112,
        }),
        high: makeBand({
          thresholdDb: -18,
          ratio: 1.5,
          kneeDb: 10,
          attackMs: 10,
          releaseMs: 140,
          makeupGainDb: 0.6,
          stereoWidthPct: 120,
        }),
      },
    },
  },
  {
    id: "mono_bass_wide_air",
    label: "低域モノラル引き締め＆ワイド高域",
    description: "低域を完全モノラル寄りに引き締めて芯を安定させ、高域をワイドに広げる設定",
    config: {
      label: "低域モノラル引き締め＆ワイド高域",
      presetId: "mono_bass_wide_air",
      testProgramProfile: "modern_bgm",
      xoverLowHz: 140,
      xoverMidHz: 1_300,
      xoverHighHz: 5_500,
      dryWetPct: 100,
      outputCeilingDb: -1.0,
      bands: {
        low: makeBand({
          thresholdDb: -21,
          ratio: 2.8,
          kneeDb: 8,
          attackMs: 24,
          releaseMs: 240,
          makeupGainDb: 0.8,
          stereoWidthPct: 0,
        }),
        low_mid: makeBand({
          thresholdDb: -19,
          ratio: 2.2,
          kneeDb: 8,
          attackMs: 16,
          releaseMs: 190,
          makeupGainDb: 0.2,
          stereoWidthPct: 75,
        }),
        high_mid: makeBand({
          thresholdDb: -18,
          ratio: 2.0,
          kneeDb: 8,
          attackMs: 10,
          releaseMs: 140,
          makeupGainDb: 0.8,
          stereoWidthPct: 145,
        }),
        high: makeBand({
          thresholdDb: -20,
          ratio: 2.0,
          kneeDb: 6,
          attackMs: 7,
          releaseMs: 120,
          makeupGainDb: 1.2,
          stereoWidthPct: 185,
        }),
      },
    },
  },
  {
    id: "deess_mud_control",
    label: "歯擦音＆こもり集中制御",
    description: "こもりやすい中低域と刺さりやすい中高域〜高域だけを素早く重点的に抑える設定",
    config: {
      label: "歯擦音＆こもり集中制御",
      presetId: "deess_mud_control",
      testProgramProfile: "speech_dialogue",
      xoverLowHz: 130,
      xoverMidHz: 950,
      xoverHighHz: 4_800,
      dryWetPct: 100,
      outputCeilingDb: -1.0,
      bands: {
        low: makeBand({
          thresholdDb: -16,
          ratio: 1.5,
          kneeDb: 8,
          attackMs: 25,
          releaseMs: 220,
          makeupGainDb: 0,
          stereoWidthPct: 90,
        }),
        low_mid: makeBand({
          thresholdDb: -29,
          ratio: 5.2,
          kneeDb: 6,
          attackMs: 6,
          releaseMs: 120,
          makeupGainDb: -1.0,
          stereoWidthPct: 85,
        }),
        high_mid: makeBand({
          thresholdDb: -32,
          ratio: 6.5,
          kneeDb: 4,
          attackMs: 1.5,
          releaseMs: 85,
          makeupGainDb: -1.5,
          stereoWidthPct: 100,
        }),
        high: makeBand({
          thresholdDb: -30,
          ratio: 5.8,
          kneeDb: 4,
          attackMs: 1.0,
          releaseMs: 70,
          makeupGainDb: -1.0,
          stereoWidthPct: 110,
        }),
      },
    },
  },
];

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isInRange(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
}

const ALLOWED_CONFIG_KEYS = new Set([
  "label",
  "presetId",
  "testProgramProfile",
  "xoverLowHz",
  "xoverMidHz",
  "xoverHighHz",
  "dryWetPct",
  "outputCeilingDb",
  "bands",
]);

const ALLOWED_BAND_KEYS = new Set([
  "thresholdDb",
  "ratio",
  "kneeDb",
  "attackMs",
  "releaseMs",
  "makeupGainDb",
  "stereoWidthPct",
  "solo",
  "bypass",
  "mute",
]);

export function validateMultibandLabel(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください。" };
  }
  if (hasControlChars(raw) || hasLoneSurrogates(raw)) {
    return { ok: false, error: "ラベルに制御文字または不正なサロゲート文字が含まれています。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "ラベルを空にはできません。" };
  }
  if (utf8ByteLength(trimmed) > 512) {
    return { ok: false, error: "ラベルが長すぎます（512 バイト以内）。" };
  }
  return { ok: true, value: trimmed };
}

export function validateMultibandConfig(raw: unknown): ValidationResult<MultibandDynamicsConfig> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "設定データ形式が不正です。" };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `未知の設定項目が含まれています: ${key}` };
    }
  }
  const labelRes = validateMultibandLabel(raw.label);
  if (!labelRes.ok || labelRes.value === undefined) {
    return { ok: false, error: labelRes.error };
  }
  if (
    raw.presetId !== null &&
    (typeof raw.presetId !== "string" ||
      !(MBD_PRESET_IDS as readonly string[]).includes(raw.presetId))
  ) {
    return { ok: false, error: "仕上げ見本 ID が不正です。" };
  }
  if (
    typeof raw.testProgramProfile !== "string" ||
    !(MBD_PROGRAM_PROFILES as readonly string[]).includes(raw.testProgramProfile)
  ) {
    return { ok: false, error: "評価プログラム音源が不正です。" };
  }
  if (!isInRange(raw.xoverLowHz, MBD_XOVER_LOW_MIN_HZ, MBD_XOVER_LOW_MAX_HZ)) {
    return {
      ok: false,
      error: `低域クロスオーバー周波数は ${MBD_XOVER_LOW_MIN_HZ}〜${MBD_XOVER_LOW_MAX_HZ} Hz の範囲で指定してください。`,
    };
  }
  if (!isInRange(raw.xoverMidHz, MBD_XOVER_MID_MIN_HZ, MBD_XOVER_MID_MAX_HZ)) {
    return {
      ok: false,
      error: `中域クロスオーバー周波数は ${MBD_XOVER_MID_MIN_HZ}〜${MBD_XOVER_MID_MAX_HZ} Hz の範囲で指定してください。`,
    };
  }
  if (!isInRange(raw.xoverHighHz, MBD_XOVER_HIGH_MIN_HZ, MBD_XOVER_HIGH_MAX_HZ)) {
    return {
      ok: false,
      error: `高域クロスオーバー周波数は ${MBD_XOVER_HIGH_MIN_HZ}〜${MBD_XOVER_HIGH_MAX_HZ} Hz の範囲で指定してください。`,
    };
  }
  if (
    !(raw.xoverLowHz < raw.xoverMidHz && raw.xoverMidHz < raw.xoverHighHz) ||
    raw.xoverMidHz - raw.xoverLowHz < MBD_MIN_XOVER_GAP_HZ ||
    raw.xoverHighHz - raw.xoverMidHz < MBD_MIN_XOVER_GAP_HZ
  ) {
    return {
      ok: false,
      error: `クロスオーバー周波数は昇順かつ最小間隔 ${MBD_MIN_XOVER_GAP_HZ} Hz 以上で指定してください。`,
    };
  }
  if (!isInRange(raw.dryWetPct, 0, 100)) {
    return { ok: false, error: "ブレンド（Dry/Wet）は 0〜100% の範囲で指定してください。" };
  }
  if (!isInRange(raw.outputCeilingDb, -6, 0)) {
    return { ok: false, error: "出力天井は -6〜0 dB の範囲で指定してください。" };
  }
  if (!isPlainObject(raw.bands)) {
    return { ok: false, error: "帯域設定が不足しています。" };
  }
  const bandKeys = Object.keys(raw.bands);
  for (const k of bandKeys) {
    if (!(MBD_BAND_IDS as readonly string[]).includes(k)) {
      return { ok: false, error: `未知の帯域キーが含まれています: ${k}` };
    }
  }
  const parsedBands = {} as Record<MultibandBandId, MultibandBandParams>;
  for (const id of MBD_BAND_IDS) {
    if (!Object.hasOwn(raw.bands, id)) {
      return { ok: false, error: `帯域 ${id} が不足しています。` };
    }
    const b = raw.bands[id];
    if (!isPlainObject(b)) {
      return { ok: false, error: `帯域 ${id} の形式が不正です。` };
    }
    for (const bk of Object.keys(b)) {
      if (!ALLOWED_BAND_KEYS.has(bk)) {
        return { ok: false, error: `帯域 ${id} に未知の項目があります: ${bk}` };
      }
    }
    if (
      !isInRange(b.thresholdDb, -60, 0) ||
      !isInRange(b.ratio, 1, 20) ||
      !isInRange(b.kneeDb, 0, 24) ||
      !isInRange(b.attackMs, 0.5, 200) ||
      !isInRange(b.releaseMs, 10, 1_500) ||
      !isInRange(b.makeupGainDb, -12, 12) ||
      !isInRange(b.stereoWidthPct, 0, 200) ||
      typeof b.solo !== "boolean" ||
      typeof b.bypass !== "boolean" ||
      typeof b.mute !== "boolean"
    ) {
      return { ok: false, error: `帯域 ${MBD_BAND_LABELS[id]} の数値またはフラグが範囲外です。` };
    }
    parsedBands[id] = {
      thresholdDb: normalizeZero(b.thresholdDb),
      ratio: normalizeZero(b.ratio),
      kneeDb: normalizeZero(b.kneeDb),
      attackMs: normalizeZero(b.attackMs),
      releaseMs: normalizeZero(b.releaseMs),
      makeupGainDb: normalizeZero(b.makeupGainDb),
      stereoWidthPct: normalizeZero(b.stereoWidthPct),
      solo: b.solo,
      bypass: b.bypass,
      mute: b.mute,
    };
  }

  return {
    ok: true,
    value: {
      label: labelRes.value,
      presetId: raw.presetId as MultibandPresetId | null,
      testProgramProfile: raw.testProgramProfile as MultibandProgramProfileId,
      xoverLowHz: normalizeZero(raw.xoverLowHz),
      xoverMidHz: normalizeZero(raw.xoverMidHz),
      xoverHighHz: normalizeZero(raw.xoverHighHz),
      dryWetPct: normalizeZero(raw.dryWetPct),
      outputCeilingDb: normalizeZero(raw.outputCeilingDb),
      bands: parsedBands,
    },
  };
}

// ---------------------------------------------------------------------------
// DSP Math: LR4 Crossover Synthesis, C1 Soft-Knee Compression, M/S Imager
// ---------------------------------------------------------------------------

/**
 * 4th-order Linkwitz-Riley (LR4) amplitude-complementary band split weights.
 * At each crossover f_c, L(f) = 1 / (1 + (f/f_c)^4) and H(f) = (f/f_c)^4 / (1 + (f/f_c)^4),
 * so L(f) + H(f) === 1 identically and L(f_c) = H(f_c) = 0.5 (-6.02 dB).
 * Nested 4-band split guarantees wLow + wLowMid + wHighMid + wHigh === 1.0 across 20 Hz..20 kHz.
 */
export function computeLr4BandWeights(
  freqHz: number,
  xoverLowHz: number,
  xoverMidHz: number,
  xoverHighHz: number,
): Lr4BandWeights {
  const f = Math.max(1e-3, finiteOr(freqHz, 1_000));
  const f1 = Math.max(1, finiteOr(xoverLowHz, 120));
  const f2 = Math.max(f1 + 1, finiteOr(xoverMidHz, 1_200));
  const f3 = Math.max(f2 + 1, finiteOr(xoverHighHz, 6_000));

  const lr4Pair = (fc: number): [number, number] => {
    const ratio = f / fc;
    if (ratio > 1e4) return [0, 1];
    if (ratio < 1e-4) return [1, 0];
    const r4 = ratio * ratio * ratio * ratio;
    const lp = 1 / (1 + r4);
    const hp = r4 / (1 + r4);
    return [lp, hp];
  };

  const [l1, h1] = lr4Pair(f1);
  const [l2, h2] = lr4Pair(f2);
  const [l3, h3] = lr4Pair(f3);

  return {
    low: normalizeZero(l1),
    lowMid: normalizeZero(h1 * l2),
    highMid: normalizeZero(h1 * h2 * l3),
    high: normalizeZero(h1 * h2 * h3),
  };
}

/**
 * C1-continuous, strictly monotonically increasing soft-knee compression transfer function.
 * Sign convention: `gainReductionDb >= 0` (positive dB reduction).
 */
export function evaluateBandCompression(
  inputDb: number,
  thresholdDb: number,
  ratio: number,
  kneeDb: number,
  bypass: boolean,
): BandCompressionResult {
  const x = finiteOr(inputDb, -120);
  if (bypass || !Number.isFinite(ratio) || ratio <= 1) {
    return { outputDb: x, gainReductionDb: 0 };
  }
  const t = clampFinite(thresholdDb, -60, 0, -18);
  const r = clampFinite(ratio, 1, 20, 1);
  const w = clampFinite(kneeDb, 0, 24, 0);
  const slopeDelta = 1 / r - 1; // negative

  let y: number;
  if (w <= 0) {
    y = x <= t ? x : t + (x - t) / r;
  } else if (x <= t - w / 2) {
    y = x;
  } else if (x >= t + w / 2) {
    y = t + (x - t) / r;
  } else {
    const d = x - t + w / 2;
    y = x + (slopeDelta * d * d) / (2 * w);
  }

  const outDb = finiteOr(y, x);
  const grDb = normalizeZero(Math.max(0, x - outDb));
  return { outputDb: outDb, gainReductionDb: grDb };
}

interface ProgramBandSpec {
  readonly rmsDb: number;
  readonly crestDb: number;
  readonly sideRatio: number; // S / M energy amplitude ratio (0 = mono, >0 = stereo)
}

const PROGRAM_PROFILES: Readonly<
  Record<
    MultibandProgramProfileId,
    {
      readonly peakOffsetDb: number;
      readonly bands: Readonly<Record<MultibandBandId, ProgramBandSpec>>;
    }
  >
> = {
  speech_dialogue: {
    peakOffsetDb: 8.5,
    bands: {
      low: { rmsDb: -19, crestDb: 7, sideRatio: 0.28 },
      low_mid: { rmsDb: -14, crestDb: 8.5, sideRatio: 0.34 },
      high_mid: { rmsDb: -16, crestDb: 10, sideRatio: 0.42 },
      high: { rmsDb: -21, crestDb: 11, sideRatio: 0.56 },
    },
  },
  modern_bgm: {
    peakOffsetDb: 6.0,
    bands: {
      low: { rmsDb: -12, crestDb: 6, sideRatio: 0.46 },
      low_mid: { rmsDb: -13, crestDb: 6.5, sideRatio: 0.62 },
      high_mid: { rmsDb: -14, crestDb: 7, sideRatio: 0.78 },
      high: { rmsDb: -16, crestDb: 8, sideRatio: 0.92 },
    },
  },
  cinema_sfx: {
    peakOffsetDb: 11.0,
    bands: {
      low: { rmsDb: -10, crestDb: 9.5, sideRatio: 0.52 },
      low_mid: { rmsDb: -14, crestDb: 9, sideRatio: 0.68 },
      high_mid: { rmsDb: -15, crestDb: 10.5, sideRatio: 0.86 },
      high: { rmsDb: -17, crestDb: 12, sideRatio: 1.02 },
    },
  },
};

function dbToPower(db: number): number {
  if (!Number.isFinite(db) || db <= -120) return 0;
  return 10 ** (db / 10);
}

function powerToDb(power: number): number {
  if (!Number.isFinite(power) || power <= 1e-12) return -120;
  return normalizeZero(10 * Math.log10(power));
}

function computeStereoStats(
  sideRatio: number,
  widthFactor: number,
): {
  correlation: number;
  monoTightnessPct: number;
  powerScale: number;
} {
  const m2 = 1;
  const baseS2 = Math.max(0, sideRatio * sideRatio);
  const s2 = baseS2 * widthFactor * widthFactor;
  const total = m2 + s2;
  if (total <= 1e-12) {
    return { correlation: 1, monoTightnessPct: 100, powerScale: 1 };
  }
  const correlation = clampFinite((m2 - s2) / total, -1, 1, 1);
  const monoTightnessPct = clampFinite((m2 / total) * 100, 0, 100, 100);
  const baseTotal = m2 + baseS2;
  const powerScale = baseTotal > 1e-12 ? total / baseTotal : 1;
  return { correlation, monoTightnessPct, powerScale };
}

const RESPONSE_CURVE_POINTS = 64;

export function buildLogFrequencies(count = RESPONSE_CURVE_POINTS): number[] {
  const minLog = Math.log10(20);
  const maxLog = Math.log10(20_000);
  const freqs: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = count <= 1 ? 0 : i / (count - 1);
    freqs.push(10 ** (minLog + (maxLog - minLog) * t));
  }
  return freqs;
}

export function evaluateMultibandDynamics(
  config: MultibandDynamicsConfig,
): MultibandEvaluationResult {
  const profile = PROGRAM_PROFILES[config.testProgramProfile] ?? PROGRAM_PROFILES.speech_dialogue;
  const dryWet = clampFinite(config.dryWetPct, 0, 100, 100) / 100;
  const ceilingDb = clampFinite(config.outputCeilingDb, -6, 0, -1);
  const anySoloActive = MBD_BAND_IDS.some((id) => config.bands[id].solo);

  const bandsOut = {} as Record<MultibandBandId, BandEvaluationResult>;
  let dryPowerSum = 0;
  let wetPowerSum = 0;
  let corrWeightedSum = 0;
  let corrWeightTotal = 0;
  let maxBandGrDb = 0;

  for (const id of MBD_BAND_IDS) {
    const p = config.bands[id];
    const spec = profile.bands[id];
    const dryPower = dbToPower(spec.rmsDb);
    dryPowerSum += dryPower;

    // Mute always beats solo. Solo + bypass passes dry band through with zero compression.
    const audible = anySoloActive ? p.solo && !p.mute : !p.mute;

    if (!audible) {
      bandsOut[id] = {
        id,
        label: MBD_BAND_LABELS[id],
        audible: false,
        bypassed: p.bypass,
        muted: p.mute,
        solo: p.solo,
        inputDb: spec.rmsDb,
        gainReductionDb: 0,
        effectiveGainDb: 0,
        outputDb: -120,
        stereoWidthPct: p.bypass ? 100 : clampFinite(p.stereoWidthPct, 0, 200, 100),
        bandCorrelation: 1,
      };
      continue;
    }

    const dryStats = computeStereoStats(spec.sideRatio, 1);

    if (p.bypass || dryWet === 0) {
      const effectiveGainDb = 0;
      const outDb = spec.rmsDb;
      wetPowerSum += dryPower;
      corrWeightedSum += dryStats.correlation * dryPower;
      corrWeightTotal += dryPower;
      bandsOut[id] = {
        id,
        label: MBD_BAND_LABELS[id],
        audible: true,
        bypassed: p.bypass,
        muted: p.mute,
        solo: p.solo,
        inputDb: spec.rmsDb,
        gainReductionDb: 0,
        effectiveGainDb,
        outputDb: roundTo(outDb, 2),
        stereoWidthPct: p.bypass || dryWet === 0 ? 100 : clampFinite(p.stereoWidthPct, 0, 200, 100),
        bandCorrelation: roundTo(dryStats.correlation, 3),
      };
      continue;
    }

    // Envelope ballistic factor: faster attack catches more peak energy -> higher GR;
    // longer release sustains gain reduction longer -> higher sustained GR.
    const attackCatch = 1 / (1 + clampFinite(p.attackMs, 0.5, 200, 15) / 55);
    const releaseHold = 1 - 0.32 * Math.exp(-clampFinite(p.releaseMs, 10, 1_500, 160) / 180);
    const ballisticScale = clampFinite(
      0.65 + 0.35 * attackCatch * (0.65 + 0.35 * releaseHold),
      0.3,
      1.0,
      0.85,
    );
    const detectorInputDb = spec.rmsDb + spec.crestDb * 0.4 * ballisticScale;

    const comp = evaluateBandCompression(
      detectorInputDb,
      p.thresholdDb,
      p.ratio,
      p.kneeDb,
      p.bypass,
    );
    const effectiveGrDb = normalizeZero(comp.gainReductionDb * ballisticScale * dryWet);
    const makeup = clampFinite(p.makeupGainDb, -12, 12, 0) * dryWet;
    const effectiveGainDb = normalizeZero(makeup - effectiveGrDb);

    const widthFactor = 1 + (clampFinite(p.stereoWidthPct, 0, 200, 100) / 100 - 1) * dryWet;
    const wetStats = computeStereoStats(spec.sideRatio, widthFactor);
    const wetOutDb = clampFinite(spec.rmsDb + effectiveGainDb, -120, 24, spec.rmsDb);
    const bandPower = dbToPower(wetOutDb) * wetStats.powerScale;

    wetPowerSum += bandPower;
    corrWeightedSum += wetStats.correlation * bandPower;
    corrWeightTotal += bandPower;
    if (effectiveGrDb > maxBandGrDb) maxBandGrDb = effectiveGrDb;

    bandsOut[id] = {
      id,
      label: MBD_BAND_LABELS[id],
      audible: true,
      bypassed: false,
      muted: p.mute,
      solo: p.solo,
      inputDb: spec.rmsDb,
      gainReductionDb: roundTo(effectiveGrDb, 2),
      effectiveGainDb: roundTo(effectiveGainDb, 2),
      outputDb: roundTo(wetOutDb, 2),
      stereoWidthPct: roundTo(widthFactor * 100, 1),
      bandCorrelation: roundTo(wetStats.correlation, 3),
    };
  }

  // Low mono tightness strictly reflects the LOW band only (never polluted by band 4 HIGH).
  const lowBand = bandsOut.low;
  const lowEffectiveWidth = lowBand.audible
    ? lowBand.bypassed || dryWet === 0
      ? 1
      : 1 + (clampFinite(config.bands.low.stereoWidthPct, 0, 200, 100) / 100 - 1) * dryWet
    : 0;
  const lowMonoTightnessPct = lowBand.audible
    ? roundTo(
        computeStereoStats(profile.bands.low.sideRatio, lowEffectiveWidth).monoTightnessPct,
        1,
      )
    : 100;

  const dryTotalDb = roundTo(powerToDb(dryPowerSum), 2);
  const rawTotalOutputDb = powerToDb(wetPowerSum);
  const rawPeakDb = rawTotalOutputDb <= -119 ? -120 : rawTotalOutputDb + profile.peakOffsetDb;
  const ceilingHit = rawPeakDb > ceilingDb + 1e-6;
  const outputPeakDb = roundTo(ceilingHit ? ceilingDb : rawPeakDb, 2);
  const totalOutputDb = roundTo(
    ceilingHit ? rawTotalOutputDb - (rawPeakDb - ceilingDb) : rawTotalOutputDb,
    2,
  );
  const stereoCorrelation =
    corrWeightTotal > 1e-12
      ? roundTo(clampFinite(corrWeightedSum / corrWeightTotal, -1, 1, 1), 3)
      : 1;

  // Dynamic range reduction (averaged weighted GR)
  let grWeighted = 0;
  let grActiveCount = 0;
  for (const id of MBD_BAND_IDS) {
    if (bandsOut[id].audible) {
      grWeighted += bandsOut[id].gainReductionDb;
      grActiveCount += 1;
    }
  }
  const dynamicRangeReductionDb =
    grActiveCount > 0 ? roundTo(normalizeZero(grWeighted / grActiveCount), 2) : 0;

  // Build 20 Hz..20 kHz log-axis LR4 synthesis curve
  const freqs = buildLogFrequencies(RESPONSE_CURVE_POINTS);
  const responseCurve: ResponseCurvePoint[] = freqs.map((freqHz) => {
    const weights = computeLr4BandWeights(
      freqHz,
      config.xoverLowHz,
      config.xoverMidHz,
      config.xoverHighHz,
    );
    const bandLinGain = (id: MultibandBandId): number => {
      const b = bandsOut[id];
      if (!b.audible) return 0;
      return 10 ** (b.effectiveGainDb / 20);
    };
    const gLow = bandLinGain("low");
    const gLowMid = bandLinGain("low_mid");
    const gHighMid = bandLinGain("high_mid");
    const gHigh = bandLinGain("high");
    const totalMag =
      weights.low * gLow +
      weights.lowMid * gLowMid +
      weights.highMid * gHighMid +
      weights.high * gHigh;
    const magToDb = (m: number): number =>
      m <= 1e-6 ? -60 : clampFinite(20 * Math.log10(m), -60, 24, 0);

    return {
      freqHz: roundTo(freqHz, 1),
      weights,
      totalGainDb: roundTo(magToDb(totalMag), 3),
      lowDb: roundTo(magToDb(weights.low * gLow), 2),
      lowMidDb: roundTo(magToDb(weights.lowMid * gLowMid), 2),
      highMidDb: roundTo(magToDb(weights.highMid * gHighMid), 2),
      highDb: roundTo(magToDb(weights.high * gHigh), 2),
    };
  });

  return {
    bands: bandsOut,
    maxBandGrDb: roundTo(maxBandGrDb, 2),
    dryTotalDb,
    totalOutputDb,
    outputPeakDb,
    dynamicRangeReductionDb,
    lowMonoTightnessPct,
    stereoCorrelation,
    ceilingHit,
    anySoloActive,
    responseCurve,
  };
}

// ---------------------------------------------------------------------------
// Strict O(N) JSON Scanner
// ---------------------------------------------------------------------------

export interface StrictJsonScanOptions {
  readonly maxBytes?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
}

export interface StrictJsonScanResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly nodes?: number;
  readonly error?: string;
}

export function scanStrictJson(
  raw: unknown,
  options: StrictJsonScanOptions = {},
): StrictJsonScanResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON 入力は文字列である必要があります。" };
  }
  const maxBytes = options.maxBytes ?? MBD_MAX_PACK_BYTES;
  const maxNodes = options.maxNodes ?? MBD_MAX_PACK_NODES;
  const maxDepth = options.maxDepth ?? MBD_MAX_JSON_DEPTH;

  if (raw.length === 0) {
    return { ok: false, error: "空の JSON データは読み込めません。" };
  }
  // Check UTF-8 byte length BEFORE stripping BOM!
  const byteLen = utf8ByteLength(raw);
  if (byteLen > maxBytes) {
    return { ok: false, error: `JSON サイズが上限（${maxBytes} バイト）を超えています。` };
  }

  let text = raw;
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
    if (text.length === 0) {
      return { ok: false, error: "BOM のみのデータは読み込めません。" };
    }
  }

  const n = text.length;
  let pos = 0;
  let nodes = 0;

  const fail = (error: string): never => {
    throw new Error(error);
  };

  const skipWs = () => {
    while (pos < n) {
      const c = text.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const bumpNode = () => {
    nodes += 1;
    if (nodes > maxNodes) fail(`JSON ノード数が上限（${maxNodes}）を超えています。`);
  };

  const parseHex4 = (): number => {
    if (pos + 4 > n) fail("不正な Unicode エスケープです。");
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const ch = text.charCodeAt(pos + i);
      let d = -1;
      if (ch >= 0x30 && ch <= 0x39) d = ch - 0x30;
      else if (ch >= 0x41 && ch <= 0x46) d = ch - 0x41 + 10;
      else if (ch >= 0x61 && ch <= 0x66) d = ch - 0x61 + 10;
      if (d < 0) fail("不正な Unicode エスケープです。");
      code = (code << 4) | d;
    }
    pos += 4;
    return code;
  };

  const parseString = (isKey: boolean): string => {
    if (text.charCodeAt(pos) !== 0x22) fail("文字列の開始引用符がありません。");
    pos += 1;
    let out = "";
    while (pos < n) {
      const c = text.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return out;
      }
      if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xfeff) {
        fail("文字列内に制御文字または BOM が含まれています。");
      }
      if (c === 0x5c) {
        pos += 1;
        if (pos >= n) fail("不完全なエスケープシーケンスです。");
        const esc = text.charCodeAt(pos);
        pos += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62) {
          if (isKey) fail("オブジェクトキー内の短縮エスケープは禁止されています。");
          out += "\b";
        } else if (esc === 0x66) {
          if (isKey) fail("オブジェクトキー内の短縮エスケープは禁止されています。");
          out += "\f";
        } else if (esc === 0x6e) {
          if (isKey) fail("オブジェクトキー内の短縮エスケープは禁止されています。");
          out += "\n";
        } else if (esc === 0x72) {
          if (isKey) fail("オブジェクトキー内の短縮エスケープは禁止されています。");
          out += "\r";
        } else if (esc === 0x74) {
          if (isKey) fail("オブジェクトキー内の短縮エスケープは禁止されています。");
          out += "\t";
        } else if (esc === 0x75) {
          const hi = parseHex4();
          if (hi <= 0x1f || (hi >= 0x7f && hi <= 0x9f) || hi === 0xfeff) {
            fail("制御文字または BOM の Unicode エスケープは禁止されています。");
          }
          if (hi >= 0xd800 && hi <= 0xdbff) {
            if (text.charCodeAt(pos) !== 0x5c || text.charCodeAt(pos + 1) !== 0x75) {
              fail("孤立サロゲートは禁止されています。");
            }
            pos += 2;
            const lo = parseHex4();
            if (lo < 0xdc00 || lo > 0xdfff) fail("孤立サロゲートは禁止されています。");
            out += String.fromCharCode(hi, lo);
          } else if (hi >= 0xdc00 && hi <= 0xdfff) {
            fail("孤立サロゲートは禁止されています。");
          } else {
            out += String.fromCharCode(hi);
          }
        } else {
          fail("不正なエスケープシーケンスです。");
        }
        continue;
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        const next = text.charCodeAt(pos + 1);
        if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) {
          fail("孤立サロゲートは禁止されています。");
        }
        out += text[pos] + text[pos + 1];
        pos += 2;
        continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) {
        fail("孤立サロゲートは禁止されています。");
      }
      out += text[pos];
      pos += 1;
    }
    fail("閉じられていない文字列があります。");
    return "";
  };

  const parseNumber = (): number => {
    const start = pos;
    if (text.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= n) fail("不正な数値です。");
    const first = text.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
      const next = text.charCodeAt(pos);
      if (next >= 0x30 && next <= 0x39) fail("先頭ゼロを含む数値は禁止されています。");
    } else if (first >= 0x31 && first <= 0x39) {
      while (pos < n) {
        const d = text.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    } else {
      fail("不正な数値です。");
    }
    if (text.charCodeAt(pos) === 0x2e) {
      pos += 1;
      const fracStart = pos;
      while (pos < n) {
        const d = text.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
      if (pos === fracStart) fail("不正な小数表記です。");
    }
    const expCh = text.charCodeAt(pos);
    if (expCh === 0x65 || expCh === 0x45) {
      pos += 1;
      const signCh = text.charCodeAt(pos);
      if (signCh === 0x2b || signCh === 0x2d) pos += 1;
      const expStart = pos;
      while (pos < n) {
        const d = text.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
      if (pos === expStart) fail("不正な指数表記です。");
    }
    const num = Number(text.slice(start, pos));
    if (!Number.isFinite(num)) fail("非有限数値（オーバーフロー）は禁止されています。");
    return normalizeZero(num);
  };

  const parseValue = (depth: number): unknown => {
    skipWs();
    if (pos >= n) fail("予期しない JSON の終端です。");
    const c = text.charCodeAt(pos);

    if (c === 0x7b) {
      const nextDepth = depth + 1;
      if (nextDepth > maxDepth) fail(`JSON の深さが上限（${maxDepth}）を超えています。`);
      bumpNode();
      pos += 1;
      skipWs();
      const obj = Object.create(null) as Record<string, unknown>;
      const seenKeys = new Set<string>();
      if (text.charCodeAt(pos) === 0x7d) {
        pos += 1;
        return obj;
      }
      while (pos < n) {
        skipWs();
        if (text.charCodeAt(pos) !== 0x22) fail("オブジェクトキーが文字列ではありません。");
        const key = parseString(true);
        if (MBD_POLLUTED_KEYS.has(key)) {
          fail(`危険なオブジェクトキー「${key}」は拒否されました。`);
        }
        if (key === "__quarantined") {
          fail("隔離マーカーキー __quarantined は拒否されました。");
        }
        if (seenKeys.has(key)) {
          fail(`重複するオブジェクトキー「${key}」は拒否されました。`);
        }
        seenKeys.add(key);
        skipWs();
        if (text.charCodeAt(pos) !== 0x3a) fail("オブジェクトキーの後にコロンがありません。");
        pos += 1;
        obj[key] = parseValue(nextDepth);
        skipWs();
        const sep = text.charCodeAt(pos);
        if (sep === 0x2c) {
          pos += 1;
          skipWs();
          if (text.charCodeAt(pos) === 0x7d) fail("末尾カンマは禁止されています。");
          continue;
        }
        if (sep === 0x7d) {
          pos += 1;
          return obj;
        }
        fail("オブジェクトの区切り文字が不正です。");
      }
      fail("閉じられていないオブジェクトがあります。");
    }

    if (c === 0x5b) {
      const nextDepth = depth + 1;
      if (nextDepth > maxDepth) fail(`JSON の深さが上限（${maxDepth}）を超えています。`);
      bumpNode();
      pos += 1;
      skipWs();
      const arr: unknown[] = [];
      if (text.charCodeAt(pos) === 0x5d) {
        pos += 1;
        return arr;
      }
      while (pos < n) {
        arr.push(parseValue(nextDepth));
        skipWs();
        const sep = text.charCodeAt(pos);
        if (sep === 0x2c) {
          pos += 1;
          skipWs();
          if (text.charCodeAt(pos) === 0x5d) fail("末尾カンマは禁止されています。");
          continue;
        }
        if (sep === 0x5d) {
          pos += 1;
          return arr;
        }
        fail("配列の区切り文字が不正です。");
      }
      fail("閉じられていない配列があります。");
    }

    if (c === 0x22) {
      bumpNode();
      return parseString(false);
    }
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) {
      bumpNode();
      return parseNumber();
    }
    if (text.startsWith("true", pos)) {
      bumpNode();
      pos += 4;
      return true;
    }
    if (text.startsWith("false", pos)) {
      bumpNode();
      pos += 5;
      return false;
    }
    if (text.startsWith("null", pos)) {
      bumpNode();
      pos += 4;
      return null;
    }
    fail("不正な JSON トークンが含まれています。");
  };

  try {
    const value = parseValue(0);
    skipWs();
    if (pos !== n) {
      return { ok: false, error: "JSON データの末尾に余分な文字があります。" };
    }
    return { ok: true, value, nodes };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 形式が不正です。",
    };
  }
}

// ---------------------------------------------------------------------------
// 4-Format Exporters & Strict Pack Importer
// ---------------------------------------------------------------------------

const ALLOWED_PACK_KEYS = new Set(["format", "version", "simulationNotice", "scopeKey", "config"]);

export function exportMultibandPackJson(
  config: MultibandDynamicsConfig,
  scopeKey: string,
): { ok: boolean; json?: string; error?: string } {
  const valid = validateMultibandConfig(config);
  if (!valid.ok || !valid.value) {
    return { ok: false, error: valid.error ?? "設定検証に失敗しました。" };
  }
  const safeScope = stripUnsafeChars(scopeKey).trim().slice(0, 256) || "__default__";
  const json = JSON.stringify(
    {
      format: MBD_PACK_FORMAT,
      version: MBD_PACK_VERSION,
      simulationNotice: MBD_SIMULATION_NOTICE,
      scopeKey: safeScope,
      config: valid.value,
    },
    null,
    2,
  );
  if (utf8ByteLength(json) > MBD_MAX_PACK_BYTES) {
    return { ok: false, error: "書き出し JSON が上限（1 MiB）を超えています。" };
  }
  return { ok: true, json };
}

export function importMultibandPackJson(raw: unknown): ValidationResult<MultibandDynamicsConfig> {
  const scan = scanStrictJson(raw, {
    maxBytes: MBD_MAX_PACK_BYTES,
    maxNodes: MBD_MAX_PACK_NODES,
    maxDepth: MBD_MAX_JSON_DEPTH,
  });
  if (!scan.ok) {
    return { ok: false, error: scan.error };
  }
  if (!isPlainObject(scan.value)) {
    return { ok: false, error: "設定パックはオブジェクト形式である必要があります。" };
  }
  const root = scan.value;
  for (const k of Object.keys(root)) {
    if (!ALLOWED_PACK_KEYS.has(k)) {
      return { ok: false, error: `設定パックに未知の項目があります: ${k}` };
    }
  }
  if (root.format !== MBD_PACK_FORMAT || root.version !== MBD_PACK_VERSION) {
    return { ok: false, error: "設定パックの形式またはバージョンが一致しません。" };
  }
  if (typeof root.simulationNotice !== "string" || hasControlChars(root.simulationNotice)) {
    return { ok: false, error: "シミュレーション注記が不正です。" };
  }
  if (typeof root.scopeKey !== "string" || hasControlChars(root.scopeKey)) {
    return { ok: false, error: "スコープ識別子が不正です。" };
  }
  return validateMultibandConfig(root.config);
}

// Single-pass regex protecting leading https?://... while scrubbing local paths
const SINGLE_PASS_PATH_SCRUB_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/(?:localhost)?\/[^\s"'<>]*|\/Users\/[^\s"'<>]*|\/home\/[^\s"'<>]*|[A-Za-z]:[\\/][^\s"'<>]*)/gi;

function scrubLocalPaths(text: string): string {
  return text.replace(SINGLE_PASS_PATH_SCRUB_RE, (_full, urlGroup: string | undefined) => {
    if (urlGroup) return urlGroup;
    return "[path]";
  });
}

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

function isInvisibleOrCtrlCode(code: number, includeExtendedMd: boolean): boolean {
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  if (
    code === 0x00a0 ||
    (code >= 0x200b && code <= 0x200d) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  ) {
    return true;
  }
  if (
    includeExtendedMd &&
    (code === 0x00ad ||
      code === 0x034f ||
      code === 0x1680 ||
      code === 0x180e ||
      (code >= 0x2061 && code <= 0x2064))
  ) {
    return true;
  }
  return false;
}

function stripLeadingInvisibleOrCtrl(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // Never skip TAB (0x09), LF (0x0a), or CR (0x0d) so formula guards catch them
    // even when preceded by NBSP / full-width space / zero-width chars / BOM.
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      break;
    }
    if (code === 0x20 || isInvisibleOrCtrlCode(code, false)) {
      idx += 1;
    } else {
      break;
    }
  }
  return text.slice(idx);
}

function stripMarkdownInvisibleChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (!isInvisibleOrCtrlCode(code, true)) {
      out += text[i];
    }
  }
  return out;
}

function formatCsvMetric(val: number, digits = 2): string {
  return Number.isFinite(val) ? String(roundTo(val, digits)) : "—";
}

function escapeCsvCell(raw: string): string {
  const withoutBom = raw.replace(/\uFEFF/g, "");
  const scrubbed = scrubLocalPaths(withoutBom);
  const needsFormulaGuard = (() => {
    if (scrubbed.length === 0) return false;
    if (PURE_NEGATIVE_NUMBER_RE.test(scrubbed)) return false;
    const lead = scrubbed[0];
    if (lead === "\t" || lead === "\r" || lead === "\n") return true;
    const stripped = stripLeadingInvisibleOrCtrl(scrubbed);
    if (stripped.length === 0) return false;
    const eff = stripped[0];
    return (
      eff === "\t" ||
      eff === "\r" ||
      eff === "\n" ||
      eff === "=" ||
      eff === "+" ||
      eff === "-" ||
      eff === "@"
    );
  })();
  const guarded = needsFormulaGuard ? `'${scrubbed}` : scrubbed;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function exportMultibandCsv(
  config: MultibandDynamicsConfig,
  evaluation: MultibandEvaluationResult,
  scopeKey: string,
): string {
  const rows: string[][] = [
    ["項目", "値", "単位 / 注記"],
    ["注記", MBD_SIMULATION_NOTICE, ""],
    ["スコープ", scopeKey, ""],
    ["設定ラベル", config.label, ""],
    ["評価音源", MBD_PROGRAM_PROFILE_LABELS[config.testProgramProfile], ""],
    ["クロスオーバー低-中低", formatCsvMetric(config.xoverLowHz, 0), "Hz"],
    ["クロスオーバー中低-中高", formatCsvMetric(config.xoverMidHz, 0), "Hz"],
    ["クロスオーバー中高-高", formatCsvMetric(config.xoverHighHz, 0), "Hz"],
    ["ドライ/ウェット", formatCsvMetric(config.dryWetPct, 0), "%"],
    ["出力天井", formatCsvMetric(config.outputCeilingDb, 1), "dB"],
    ["最大帯域圧縮量", formatCsvMetric(evaluation.maxBandGrDb, 2), "dB"],
    ["実効DR圧縮差", formatCsvMetric(evaluation.dynamicRangeReductionDb, 2), "dB"],
    ["総合出力レベル", formatCsvMetric(evaluation.totalOutputDb, 2), "dBFS"],
    ["推定出力ピーク", formatCsvMetric(evaluation.outputPeakDb, 2), "dBFS"],
    ["低域モノラル整合度", formatCsvMetric(evaluation.lowMonoTightnessPct, 1), "%"],
    ["ステレオ相関予測値", formatCsvMetric(evaluation.stereoCorrelation, 3), "-1..1"],
    ["天井到達", evaluation.ceilingHit ? "あり" : "なし", ""],
    [],
    [
      "帯域",
      "スレッショルド(dB)",
      "圧縮比",
      "ニー(dB)",
      "アタック(ms)",
      "リリース(ms)",
      "メイクアップ(dB)",
      "ステレオ幅(%)",
      "圧縮量(dB)",
      "出力(dBFS)",
      "相関",
      "状態",
    ],
  ];
  for (const id of MBD_BAND_IDS) {
    const p = config.bands[id];
    const b = evaluation.bands[id];
    const state = [p.solo ? "ソロ" : "", p.mute ? "ミュート" : "", p.bypass ? "バイパス" : ""]
      .filter(Boolean)
      .join("/");
    rows.push([
      MBD_BAND_LABELS[id],
      formatCsvMetric(p.thresholdDb, 1),
      formatCsvMetric(p.ratio, 2),
      formatCsvMetric(p.kneeDb, 1),
      formatCsvMetric(p.attackMs, 1),
      formatCsvMetric(p.releaseMs, 0),
      formatCsvMetric(p.makeupGainDb, 1),
      formatCsvMetric(p.stereoWidthPct, 0),
      formatCsvMetric(b.gainReductionDb, 2),
      formatCsvMetric(b.outputDb, 2),
      formatCsvMetric(b.bandCorrelation, 3),
      state || "有効",
    ]);
  }
  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n")}`;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  colon: ":",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const MD_DANGEROUS_SCHEME_RE = /(?:javascript|data|vbscript|file)\s*:/i;

function decodeEntitiesOnce(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    const lower = body.toLowerCase();
    return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower] : full;
  });
}

function sanitizeMarkdownText(
  raw: string,
): { ok: true; text: string } | { ok: false; error: string } {
  // 1. Scrub local paths FIRST
  let cur = scrubLocalPaths(raw);
  // 2. Iteratively decode HTML entities + strip invisible chars (max 8 iterations, fail-closed)
  let converged = false;
  for (let i = 0; i < 8; i += 1) {
    const decoded = decodeEntitiesOnce(cur);
    const cleaned = stripMarkdownInvisibleChars(decoded);
    if (MD_DANGEROUS_SCHEME_RE.test(cleaned)) {
      return {
        ok: false,
        error: "Markdown 書き出しで危険なスキームが検出されたため遮断しました。",
      };
    }
    if (cleaned === cur) {
      converged = true;
      break;
    }
    cur = cleaned;
  }
  if (!converged) {
    return {
      ok: false,
      error: "Markdown 書き出しの文字参照正規化が収束しなかったため遮断しました。",
    };
  }
  // 3. Neutralize newlines & single-pass escape markdown special chars
  const flat = cur.replace(/[\r\n]+/g, " ");
  const escaped = flat.replace(/[\\`*_{}[\]()#+\-.!|>]/g, (ch) => `\\${ch}`);
  return { ok: true, text: escaped };
}

function mdMetric(val: number, digits = 2): string {
  return Number.isFinite(val) ? String(roundTo(val, digits)) : "—";
}

export function exportMultibandMarkdown(
  config: MultibandDynamicsConfig,
  evaluation: MultibandEvaluationResult,
  scopeKey: string,
): { ok: boolean; markdown?: string; error?: string } {
  const safeLabel = sanitizeMarkdownText(config.label);
  if (!safeLabel.ok) return { ok: false, error: safeLabel.error };
  const safeScope = sanitizeMarkdownText(scopeKey);
  if (!safeScope.ok) return { ok: false, error: safeScope.error };

  const lines: string[] = [
    "# 4帯域マルチバンド・ダイナミクス＆M/Sステレオ幅 仕様レポート",
    "",
    `- 注記: ${MBD_SIMULATION_NOTICE}`,
    `- スコープ: ${safeScope.text}`,
    `- 設定ラベル: ${safeLabel.text}`,
    `- 評価プログラム音源: ${MBD_PROGRAM_PROFILE_LABELS[config.testProgramProfile]}`,
    `- クロスオーバー周波数: ${mdMetric(config.xoverLowHz, 0)} Hz / ${mdMetric(config.xoverMidHz, 0)} Hz / ${mdMetric(config.xoverHighHz, 0)} Hz`,
    `- ドライ/ウェット: ${mdMetric(config.dryWetPct, 0)}% / 出力天井: ${mdMetric(config.outputCeilingDb, 1)} dB`,
    `- 最大帯域圧縮量: ${mdMetric(evaluation.maxBandGrDb, 2)} dB / 実効DR圧縮差: ${mdMetric(evaluation.dynamicRangeReductionDb, 2)} dB`,
    `- 総合出力: ${mdMetric(evaluation.totalOutputDb, 2)} dBFS / 推定ピーク: ${mdMetric(evaluation.outputPeakDb, 2)} dBFS（天井到達: ${evaluation.ceilingHit ? "あり" : "なし"}）`,
    `- 低域モノラル整合度: ${mdMetric(evaluation.lowMonoTightnessPct, 1)}% / ステレオ相関予測値: ${mdMetric(evaluation.stereoCorrelation, 3)}`,
    "",
    "| 帯域 | しきい値(dB) | 圧縮比 | ニー(dB) | A/R(ms) | 補正(dB) | 幅(%) | GR(dB) | 出力(dBFS) | 状態 |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |",
  ];
  for (const id of MBD_BAND_IDS) {
    const p = config.bands[id];
    const b = evaluation.bands[id];
    const state = [p.solo ? "S" : "", p.mute ? "M" : "", p.bypass ? "B" : ""]
      .filter(Boolean)
      .join("/");
    lines.push(
      `| ${MBD_BAND_LABELS[id]} | ${mdMetric(p.thresholdDb, 1)} | ${mdMetric(p.ratio, 2)} | ${mdMetric(p.kneeDb, 1)} | ${mdMetric(p.attackMs, 1)}/${mdMetric(p.releaseMs, 0)} | ${mdMetric(p.makeupGainDb, 1)} | ${mdMetric(p.stereoWidthPct, 0)} | ${mdMetric(b.gainReductionDb, 2)} | ${mdMetric(b.outputDb, 2)} | ${state || "ON"} |`,
    );
  }
  return { ok: true, markdown: lines.join("\n") };
}

function escapeXml(raw: string): string {
  return stripUnsafeChars(scrubLocalPaths(raw))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export const MBD_SVG_WIDTH = 640;
export const MBD_SVG_HEIGHT = 220;
const SVG_PAD_L = 44;
const SVG_PAD_R = 16;
const SVG_PAD_T = 22;
const SVG_PAD_B = 28;

export function freqToSvgX(freqHz: number): number {
  const f = clampFinite(freqHz, 20, 20_000, 1_000);
  const t = (Math.log10(f) - Math.log10(20)) / (Math.log10(20_000) - Math.log10(20));
  return roundTo(SVG_PAD_L + t * (MBD_SVG_WIDTH - SVG_PAD_L - SVG_PAD_R), 2);
}

export function dbToSvgY(db: number): number {
  const clamped = clampFinite(db, -24, 18, 0);
  const t = (18 - clamped) / (18 - -24);
  return roundTo(SVG_PAD_T + t * (MBD_SVG_HEIGHT - SVG_PAD_T - SVG_PAD_B), 2);
}

export function buildSvgPath(points: ReadonlyArray<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  return points
    .map((pt, i) => `${i === 0 ? "M" : "L"}${roundTo(pt.x, 1)},${roundTo(pt.y, 1)}`)
    .join(" ");
}

export function exportMultibandResponseSvg(
  config: MultibandDynamicsConfig,
  evaluation: MultibandEvaluationResult,
  theme: "dark" | "light" = "dark",
): string {
  const palette =
    theme === "light"
      ? {
          bg: "#f6f8fb",
          grid: "#cbd5e1",
          axis: "#475569",
          text: "#0f172a",
          total: "#1d4ed8",
          low: "#b91c1c",
          lowMid: "#92400e",
          highMid: "#047857",
          high: "#6d28d9",
        }
      : {
          bg: "#101216",
          grid: "#2b2f37",
          axis: "#939aa9",
          text: "#e6e8ec",
          total: "#4b8df8",
          low: "#f07171",
          lowMid: "#ebb65a",
          highMid: "#4fd18b",
          high: "#c084fc",
        };

  const totalPath = buildSvgPath(
    evaluation.responseCurve.map((pt) => ({
      x: freqToSvgX(pt.freqHz),
      y: dbToSvgY(pt.totalGainDb),
    })),
  );
  const xLow = freqToSvgX(config.xoverLowHz);
  const xMid = freqToSvgX(config.xoverMidHz);
  const xHigh = freqToSvgX(config.xoverHighHz);
  const zeroY = dbToSvgY(0);

  const freqTicks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const dbTicks = [-18, -12, -6, 0, 6, 12];

  const bandStroke = (id: MultibandBandId, color: string) => {
    const pts = evaluation.responseCurve.map((pt) => {
      const yDb =
        id === "low"
          ? pt.lowDb
          : id === "low_mid"
            ? pt.lowMidDb
            : id === "high_mid"
              ? pt.highMidDb
              : pt.highDb;
      return { x: freqToSvgX(pt.freqHz), y: dbToSvgY(yDb) };
    });
    return `<path d="${buildSvgPath(pts)}" fill="none" stroke="${color}" stroke-width="1.2" opacity="0.7" />`;
  };

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MBD_SVG_WIDTH} ${MBD_SVG_HEIGHT}" width="${MBD_SVG_WIDTH}" height="${MBD_SVG_HEIGHT}" role="img" aria-label="${escapeXml(config.label)}">`,
    `<rect x="0" y="0" width="${MBD_SVG_WIDTH}" height="${MBD_SVG_HEIGHT}" fill="${palette.bg}" />`,
    ...dbTicks.map(
      (db) =>
        `<line x1="${SVG_PAD_L}" y1="${dbToSvgY(db)}" x2="${MBD_SVG_WIDTH - SVG_PAD_R}" y2="${dbToSvgY(db)}" stroke="${db === 0 ? palette.axis : palette.grid}" stroke-width="${db === 0 ? "1.2" : "1"}" /><text x="${SVG_PAD_L - 6}" y="${dbToSvgY(db) + 3}" text-anchor="end" fill="${palette.axis}" font-size="10" font-family="sans-serif">${db > 0 ? `+${db}` : db}</text>`,
    ),
    ...freqTicks.map((f) => {
      const label = f >= 1000 ? `${f / 1000}k` : String(f);
      return `<line x1="${freqToSvgX(f)}" y1="${SVG_PAD_T}" x2="${freqToSvgX(f)}" y2="${MBD_SVG_HEIGHT - SVG_PAD_B}" stroke="${palette.grid}" stroke-width="1" /><text x="${freqToSvgX(f)}" y="${MBD_SVG_HEIGHT - 8}" text-anchor="middle" fill="${palette.axis}" font-size="10" font-family="sans-serif">${label}</text>`;
    }),
    `<line x1="${xLow}" y1="${SVG_PAD_T}" x2="${xLow}" y2="${MBD_SVG_HEIGHT - SVG_PAD_B}" stroke="${palette.axis}" stroke-dasharray="3 3" />`,
    `<line x1="${xMid}" y1="${SVG_PAD_T}" x2="${xMid}" y2="${MBD_SVG_HEIGHT - SVG_PAD_B}" stroke="${palette.axis}" stroke-dasharray="3 3" />`,
    `<line x1="${xHigh}" y1="${SVG_PAD_T}" x2="${xHigh}" y2="${MBD_SVG_HEIGHT - SVG_PAD_B}" stroke="${palette.axis}" stroke-dasharray="3 3" />`,
    `<line x1="${SVG_PAD_L}" y1="${zeroY}" x2="${MBD_SVG_WIDTH - SVG_PAD_R}" y2="${zeroY}" stroke="${palette.axis}" stroke-width="1" />`,
    bandStroke("low", palette.low),
    bandStroke("low_mid", palette.lowMid),
    bandStroke("high_mid", palette.highMid),
    bandStroke("high", palette.high),
    `<path d="${totalPath}" fill="none" stroke="${palette.total}" stroke-width="2.2" />`,
    `<text x="${SVG_PAD_L}" y="14" fill="${palette.text}" font-size="11" font-family="sans-serif">${escapeXml(config.label)} - LR4 4帯域合成応答</text>`,
    `</svg>`,
  ].join("");
}
