/**
 * Pure-TypeScript Dialogue Cleanup DSP Engine (Issue #369).
 *
 * Provides DaVinci Fairlight-style Voice Isolation, Wind/Rumble Butterworth HPF,
 * 50Hz/60Hz AC Hum Harmonic Notch Bank, Sibilance De-Esser, and Vocal Clarity
 * enhancement with:
 * - Web Audio `BiquadFilterNode`-compatible stage descriptors
 * - Analytical RBJ biquad frequency response evaluation (20 Hz .. 20 kHz)
 * - Deterministic offline PCM buffer processing via Direct Form II Transposed biquads
 */

import { clampFinite, DEFAULT_AUDIO_SAMPLE_RATE_HZ } from "./audioDspTypes";
import {
  type BiquadCoefficients,
  evaluateBiquadMagnitudeDb,
  type FrequencyResponseSample,
  generateLogFrequencyGrid,
} from "./audioEqMath";

export type VoiceCleanupPresetId =
  "interview_indoor" | "outdoor_wind" | "narration_deess" | "room_hum_50hz" | "podcast_clarity";

export type HumRemovalMode = "off" | "50hz_east_jp" | "60hz_west_jp";

export type RumbleCutHz = 0 | 60 | 80 | 100 | 120 | 150;

export const RUMBLE_CUT_OPTIONS: readonly RumbleCutHz[] = [0, 60, 80, 100, 120, 150] as const;

export const HUM_REMOVAL_OPTIONS: readonly {
  readonly id: HumRemovalMode;
  readonly label: string;
  readonly fundamentalHz: number | null;
}[] = [
  { id: "off", label: "切", fundamentalHz: null },
  { id: "50hz_east_jp", label: "東日本 50Hz", fundamentalHz: 50 },
  { id: "60hz_west_jp", label: "西日本 60Hz", fundamentalHz: 60 },
] as const;

export const MIN_DEESSER_FREQ_HZ = 5_000;
export const MAX_DEESSER_FREQ_HZ = 9_500;
export const DEFAULT_DEESSER_FREQ_HZ = 6_800;
export const MAX_DEESSER_REDUCTION_DB = 12;
export const MAX_CLARITY_BOOST_DB = 6;

/**
 * Maximum number of cascaded biquad filter stages emitted by
 * `buildVoiceCleanupFilterStageSpecs`. Matches the fixed biquad slot bank in
 * `FairlightWebAudioEngine` (1 HPF + 3 Hum Notches + 3 Voice Isolation + 1 De-Esser + 1 Clarity).
 */
export const VOICE_CLEANUP_FILTER_SLOT_COUNT = 9;

export interface VoiceCleanupSpec {
  enabled: boolean;
  presetId: VoiceCleanupPresetId | "custom";
  voiceIsolationPct: number;
  rumbleCutHz: RumbleCutHz;
  deEsserReductionDb: number;
  deEsserFreqHz: number;
  humRemovalMode: HumRemovalMode;
  clarityBoostDb: number;
}

export type VoiceCleanupParams = Omit<VoiceCleanupSpec, "enabled" | "presetId">;

export interface VoiceCleanupPreset {
  readonly id: VoiceCleanupPresetId;
  readonly label: string;
  readonly description: string;
  readonly spec: Omit<VoiceCleanupSpec, "enabled" | "presetId">;
}

export type VoiceCleanupBiquadType =
  "highpass" | "lowpass" | "peaking" | "lowshelf" | "highshelf" | "notch";

export interface VoiceCleanupFilterStageSpec {
  readonly id: string;
  readonly label: string;
  readonly type: VoiceCleanupBiquadType;
  readonly frequencyHz: number;
  readonly q: number;
  readonly gainDb: number;
}

export const VOICE_CLEANUP_PRESETS: readonly VoiceCleanupPreset[] = [
  {
    id: "interview_indoor",
    label: "会議・インタビュー音声",
    description: "室内の空調・反響を抑えつつ話し声の帯域を自然に前へ出します",
    spec: {
      voiceIsolationPct: 60,
      rumbleCutHz: 80,
      deEsserReductionDb: 3.5,
      deEsserFreqHz: 6_800,
      humRemovalMode: "off",
      clarityBoostDb: 2.0,
    },
  },
  {
    id: "outdoor_wind",
    label: "屋外・風切り音対策",
    description: "120Hz ローカットと話し声強調で風切り音や低音ノイズを強力に抑えます",
    spec: {
      voiceIsolationPct: 65,
      rumbleCutHz: 120,
      deEsserReductionDb: 2.5,
      deEsserFreqHz: 7_000,
      humRemovalMode: "off",
      clarityBoostDb: 2.5,
    },
  },
  {
    id: "narration_deess",
    label: "ナレーション歯擦音対策",
    description: "6.8kHz 付近のサ行・歯擦音の耳障りな刺さりを狭帯域で滑らかに抑えます",
    spec: {
      voiceIsolationPct: 30,
      rumbleCutHz: 80,
      deEsserReductionDb: 8.5,
      deEsserFreqHz: 6_800,
      humRemovalMode: "off",
      clarityBoostDb: 1.5,
    },
  },
  {
    id: "room_hum_50hz",
    label: "室内ハム除去 50Hz",
    description: "東日本 50Hz の電源ハム（基音・2倍音・3倍音）を狭帯域ノッチで狙い撃ち除去します",
    spec: {
      voiceIsolationPct: 35,
      rumbleCutHz: 60,
      deEsserReductionDb: 2.0,
      deEsserFreqHz: 6_800,
      humRemovalMode: "50hz_east_jp",
      clarityBoostDb: 1.5,
    },
  },
  {
    id: "podcast_clarity",
    label: "ポッドキャスト明瞭化",
    description:
      "低域のボワつき整理・歯擦音ケア・2.8kHz の明瞭度補正で聴きやすい配信音声に整えます",
    spec: {
      voiceIsolationPct: 45,
      rumbleCutHz: 100,
      deEsserReductionDb: 5.0,
      deEsserFreqHz: 7_200,
      humRemovalMode: "off",
      clarityBoostDb: 4.0,
    },
  },
] as const;

export function createDefaultVoiceCleanupSpec(): VoiceCleanupSpec {
  return {
    enabled: false,
    presetId: "custom",
    voiceIsolationPct: 0,
    rumbleCutHz: 0,
    deEsserReductionDb: 0,
    deEsserFreqHz: DEFAULT_DEESSER_FREQ_HZ,
    humRemovalMode: "off",
    clarityBoostDb: 0,
  };
}

export function normalizeRumbleCutHz(raw: unknown): RumbleCutHz {
  const num = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  let closest: RumbleCutHz = 0;
  let bestDist = Infinity;
  for (const candidate of RUMBLE_CUT_OPTIONS) {
    const dist = Math.abs(candidate - num);
    if (dist < bestDist) {
      bestDist = dist;
      closest = candidate;
    }
  }
  return closest;
}

export function normalizeHumRemovalMode(raw: unknown): HumRemovalMode {
  if (raw === "50hz_east_jp" || raw === "60hz_west_jp") {
    return raw;
  }
  return "off";
}

export function normalizeVoiceCleanupPresetId(raw: unknown): VoiceCleanupPresetId | "custom" {
  if (
    raw === "interview_indoor" ||
    raw === "outdoor_wind" ||
    raw === "narration_deess" ||
    raw === "room_hum_50hz" ||
    raw === "podcast_clarity"
  ) {
    return raw;
  }
  return "custom";
}

export function normalizeVoiceCleanupSpec(raw: unknown): VoiceCleanupSpec {
  if (!raw || typeof raw !== "object") {
    return createDefaultVoiceCleanupSpec();
  }
  const obj = raw as Partial<VoiceCleanupSpec>;
  return {
    enabled: Boolean(obj.enabled),
    presetId: normalizeVoiceCleanupPresetId(obj.presetId),
    voiceIsolationPct: Math.round(clampFinite(obj.voiceIsolationPct ?? 0, 0, 100, 0)),
    rumbleCutHz: normalizeRumbleCutHz(obj.rumbleCutHz),
    deEsserReductionDb: Number(
      clampFinite(obj.deEsserReductionDb ?? 0, 0, MAX_DEESSER_REDUCTION_DB, 0).toFixed(1),
    ),
    deEsserFreqHz: Math.round(
      clampFinite(
        obj.deEsserFreqHz ?? DEFAULT_DEESSER_FREQ_HZ,
        MIN_DEESSER_FREQ_HZ,
        MAX_DEESSER_FREQ_HZ,
        DEFAULT_DEESSER_FREQ_HZ,
      ),
    ),
    humRemovalMode: normalizeHumRemovalMode(obj.humRemovalMode),
    clarityBoostDb: Number(
      clampFinite(obj.clarityBoostDb ?? 0, 0, MAX_CLARITY_BOOST_DB, 0).toFixed(1),
    ),
  };
}

export function extractVoiceCleanupParams(spec: VoiceCleanupSpec): VoiceCleanupParams {
  const normalized = normalizeVoiceCleanupSpec(spec);
  return {
    voiceIsolationPct: normalized.voiceIsolationPct,
    rumbleCutHz: normalized.rumbleCutHz,
    deEsserReductionDb: normalized.deEsserReductionDb,
    deEsserFreqHz: normalized.deEsserFreqHz,
    humRemovalMode: normalized.humRemovalMode,
    clarityBoostDb: normalized.clarityBoostDb,
  };
}

export function cloneVoiceCleanupParams(params: VoiceCleanupParams): VoiceCleanupParams {
  return {
    voiceIsolationPct: params.voiceIsolationPct,
    rumbleCutHz: params.rumbleCutHz,
    deEsserReductionDb: params.deEsserReductionDb,
    deEsserFreqHz: params.deEsserFreqHz,
    humRemovalMode: params.humRemovalMode,
    clarityBoostDb: params.clarityBoostDb,
  };
}

export function areVoiceCleanupSpecsEqual(a: VoiceCleanupSpec, b: VoiceCleanupSpec): boolean {
  return (
    a.enabled === b.enabled &&
    a.presetId === b.presetId &&
    a.voiceIsolationPct === b.voiceIsolationPct &&
    a.rumbleCutHz === b.rumbleCutHz &&
    a.deEsserReductionDb === b.deEsserReductionDb &&
    a.deEsserFreqHz === b.deEsserFreqHz &&
    a.humRemovalMode === b.humRemovalMode &&
    a.clarityBoostDb === b.clarityBoostDb
  );
}

export function countVoiceCleanupSpecDiffFields(a: VoiceCleanupSpec, b: VoiceCleanupSpec): number {
  let count = 0;
  if (a.enabled !== b.enabled) count += 1;
  if (a.voiceIsolationPct !== b.voiceIsolationPct) count += 1;
  if (a.rumbleCutHz !== b.rumbleCutHz) count += 1;
  if (a.humRemovalMode !== b.humRemovalMode) count += 1;
  if (Math.abs(a.deEsserReductionDb - b.deEsserReductionDb) > 1e-6) count += 1;
  if (a.deEsserFreqHz !== b.deEsserFreqHz) count += 1;
  if (Math.abs(a.clarityBoostDb - b.clarityBoostDb) > 1e-6) count += 1;
  return count;
}

export function sanitizeVoiceCleanupParamsWithAudit(raw: unknown): {
  params: VoiceCleanupParams;
  adjusted: boolean;
} {
  if (!raw || typeof raw !== "object") {
    return {
      params: extractVoiceCleanupParams(createDefaultVoiceCleanupSpec()),
      adjusted: true,
    };
  }
  const obj = raw as Record<string, unknown>;
  let adjusted = false;

  const rawIso = obj.voiceIsolationPct;
  const isoNum = typeof rawIso === "number" && Number.isFinite(rawIso) ? rawIso : null;
  if (isoNum === null || isoNum < 0 || isoNum > 100 || !Number.isInteger(isoNum)) {
    adjusted = true;
  }
  const voiceIsolationPct = Math.round(clampFinite(isoNum ?? 0, 0, 100, 0));

  const rawRumble = obj.rumbleCutHz;
  const isValidRumble =
    typeof rawRumble === "number" &&
    Number.isFinite(rawRumble) &&
    RUMBLE_CUT_OPTIONS.includes(rawRumble as RumbleCutHz);
  if (!isValidRumble) {
    adjusted = true;
  }
  const rumbleCutHz = normalizeRumbleCutHz(rawRumble);

  const rawHum = obj.humRemovalMode;
  const isValidHum = rawHum === "off" || rawHum === "50hz_east_jp" || rawHum === "60hz_west_jp";
  if (!isValidHum) {
    adjusted = true;
  }
  const humRemovalMode = normalizeHumRemovalMode(rawHum);

  const rawDeEssDb = obj.deEsserReductionDb;
  const deEssDbNum =
    typeof rawDeEssDb === "number" && Number.isFinite(rawDeEssDb) ? rawDeEssDb : null;
  if (deEssDbNum === null || deEssDbNum < 0 || deEssDbNum > MAX_DEESSER_REDUCTION_DB) {
    adjusted = true;
  }
  const deEsserReductionDb = Number(
    clampFinite(deEssDbNum ?? 0, 0, MAX_DEESSER_REDUCTION_DB, 0).toFixed(1),
  );

  const rawDeEssFreq = obj.deEsserFreqHz;
  const deEssFreqNum =
    typeof rawDeEssFreq === "number" && Number.isFinite(rawDeEssFreq) ? rawDeEssFreq : null;
  if (
    deEssFreqNum === null ||
    deEssFreqNum < MIN_DEESSER_FREQ_HZ ||
    deEssFreqNum > MAX_DEESSER_FREQ_HZ
  ) {
    adjusted = true;
  }
  const deEsserFreqHz = Math.round(
    clampFinite(
      deEssFreqNum ?? DEFAULT_DEESSER_FREQ_HZ,
      MIN_DEESSER_FREQ_HZ,
      MAX_DEESSER_FREQ_HZ,
      DEFAULT_DEESSER_FREQ_HZ,
    ),
  );

  const rawClarity = obj.clarityBoostDb;
  const clarityNum =
    typeof rawClarity === "number" && Number.isFinite(rawClarity) ? rawClarity : null;
  if (clarityNum === null || clarityNum < 0 || clarityNum > MAX_CLARITY_BOOST_DB) {
    adjusted = true;
  }
  const clarityBoostDb = Number(
    clampFinite(clarityNum ?? 0, 0, MAX_CLARITY_BOOST_DB, 0).toFixed(1),
  );

  return {
    params: {
      voiceIsolationPct,
      rumbleCutHz,
      deEsserReductionDb,
      deEsserFreqHz,
      humRemovalMode,
      clarityBoostDb,
    },
    adjusted,
  };
}

export function getVoiceCleanupPreset(presetId: VoiceCleanupPresetId): VoiceCleanupPreset {
  const found = VOICE_CLEANUP_PRESETS.find((item) => item.id === presetId);
  return found ?? VOICE_CLEANUP_PRESETS[0];
}

export function createVoiceCleanupSpecFromPreset(presetId: VoiceCleanupPresetId): VoiceCleanupSpec {
  const preset = getVoiceCleanupPreset(presetId);
  return normalizeVoiceCleanupSpec({
    enabled: true,
    presetId: preset.id,
    ...preset.spec,
  });
}

/**
 * Builds the exact ordered Web Audio compatible biquad filter bank for a
 * `VoiceCleanupSpec`. Returns an empty list when disabled or all controls are neutral.
 */
export function buildVoiceCleanupFilterStageSpecs(
  spec: VoiceCleanupSpec,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
): VoiceCleanupFilterStageSpec[] {
  const normalized = normalizeVoiceCleanupSpec(spec);
  if (!normalized.enabled) {
    return [];
  }

  const sr = Math.max(8_000, sampleRateHz);
  const maxSafeFreq = sr * 0.48;
  const stages: VoiceCleanupFilterStageSpec[] = [];

  // 1. Wind / Rumble 2nd-order Butterworth High-Pass Filter (Q = 1/sqrt(2))
  if (normalized.rumbleCutHz > 0 && normalized.rumbleCutHz < maxSafeFreq) {
    stages.push({
      id: "rumble_hpf",
      label: `風切り音カット ${normalized.rumbleCutHz}Hz`,
      type: "highpass",
      frequencyHz: normalized.rumbleCutHz,
      q: Math.SQRT1_2,
      gainDb: 0,
    });
  }

  // 2. AC Power Hum Harmonic Notch Bank (fundamental + 2nd + 3rd harmonics)
  if (normalized.humRemovalMode !== "off") {
    const f0 = normalized.humRemovalMode === "50hz_east_jp" ? 50 : 60;
    const harmonicConfigs: readonly { harmonic: number; q: number }[] = [
      { harmonic: 1, q: 10 },
      { harmonic: 2, q: 14 },
      { harmonic: 3, q: 18 },
    ];
    for (const cfg of harmonicConfigs) {
      const freq = f0 * cfg.harmonic;
      if (freq < maxSafeFreq) {
        stages.push({
          id: `hum_notch_h${cfg.harmonic}`,
          label: `電源ハム除去 ${freq}Hz`,
          type: "notch",
          frequencyHz: freq,
          q: cfg.q,
          gainDb: 0,
        });
      }
    }
  }

  // 3. Voice Isolation (enhances 250Hz–3.8kHz vocal formants while suppressing rumble & HF hiss)
  const iso = normalized.voiceIsolationPct / 100;
  if (iso > 0.001) {
    // Low-end rumble/HVAC suppression below vocal fundamentals
    stages.push({
      id: "voice_iso_low_cut",
      label: "話し声強調（低域ノイズ抑制）",
      type: "lowshelf",
      frequencyHz: Math.min(210, maxSafeFreq),
      q: Math.SQRT1_2,
      gainDb: Number((-8.0 * iso).toFixed(2)),
    });
    // Vocal formant presence lift centered inside 250Hz–3.8kHz
    stages.push({
      id: "voice_iso_formant",
      label: "話し声強調（声帯域フォーカス）",
      type: "peaking",
      frequencyHz: Math.min(1_850, maxSafeFreq),
      q: 1.0,
      gainDb: Number((2.2 * iso).toFixed(2)),
    });
    // High-frequency hiss suppression above vocal formant upper edge
    stages.push({
      id: "voice_iso_hf_hiss",
      label: "話し声強調（高域ヒス抑制）",
      type: "highshelf",
      frequencyHz: Math.min(5_200, maxSafeFreq),
      q: Math.SQRT1_2,
      gainDb: Number((-9.0 * iso).toFixed(2)),
    });
  }

  // 4. De-Esser narrow high-Q bell dip targeting sibilance (5.0kHz–9.5kHz)
  if (normalized.deEsserReductionDb > 0.05) {
    stages.push({
      id: "de_esser_dip",
      label: `歯擦音低減 ${(normalized.deEsserFreqHz / 1_000).toFixed(1)}kHz`,
      type: "peaking",
      frequencyHz: Math.min(normalized.deEsserFreqHz, maxSafeFreq),
      q: 3.6,
      gainDb: -normalized.deEsserReductionDb,
    });
  }

  // 5. Gentle Vocal Clarity presence boost around 2.8kHz
  if (normalized.clarityBoostDb > 0.05) {
    stages.push({
      id: "clarity_presence",
      label: "明瞭度 2.8kHz",
      type: "peaking",
      frequencyHz: Math.min(2_800, maxSafeFreq),
      q: 1.35,
      gainDb: normalized.clarityBoostDb,
    });
  }

  return stages;
}

/**
 * Computes normalized RBJ digital biquad coefficients matching Web Audio
 * `BiquadFilterNode` for highpass, lowpass, peaking, lowshelf, highshelf, and notch.
 */
export function computeVoiceCleanupBiquadCoefficients(
  stage: Pick<VoiceCleanupFilterStageSpec, "type" | "frequencyHz" | "q" | "gainDb">,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
): BiquadCoefficients | null {
  const sr = Math.max(8_000, sampleRateHz);
  const nyquist = sr * 0.5;
  if (
    !Number.isFinite(stage.frequencyHz) ||
    stage.frequencyHz <= 0 ||
    stage.frequencyHz >= nyquist ||
    !Number.isFinite(stage.q) ||
    stage.q <= 0
  ) {
    return null;
  }

  const w0 = (2 * Math.PI * stage.frequencyHz) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * stage.q);
  const a = 10 ** (stage.gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (stage.type) {
    case "highpass": {
      b0 = (1 + cosW0) * 0.5;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case "lowpass": {
      b0 = (1 - cosW0) * 0.5;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case "notch": {
      b0 = 1;
      b1 = -2 * cosW0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case "peaking": {
      b0 = 1 + alpha * a;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * a;
      a0 = 1 + alpha / a;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / a;
      break;
    }
    case "lowshelf": {
      const twoSqrtAAlpha = 2 * Math.sqrt(a) * alpha;
      b0 = a * (a + 1 - (a - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * a * (a - 1 - (a + 1) * cosW0);
      b2 = a * (a + 1 - (a - 1) * cosW0 - twoSqrtAAlpha);
      a0 = a + 1 + (a - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (a - 1 + (a + 1) * cosW0);
      a2 = a + 1 + (a - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case "highshelf": {
      const twoSqrtAAlpha = 2 * Math.sqrt(a) * alpha;
      b0 = a * (a + 1 + (a - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * a * (a - 1 + (a + 1) * cosW0);
      b2 = a * (a + 1 + (a - 1) * cosW0 - twoSqrtAAlpha);
      a0 = a + 1 - (a - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (a - 1 - (a + 1) * cosW0);
      a2 = a + 1 - (a - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
  }

  if (Math.abs(a0) < 1e-12) return null;
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

/**
 * Evaluates the exact combined analytical magnitude response (in dB) of the
 * Voice Cleanup filter chain at `freqHz`.
 */
export function evaluateVoiceCleanupMagnitudeDb(
  spec: VoiceCleanupSpec,
  freqHz: number,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  options?: { bypassCompare?: boolean },
): number {
  if (!spec.enabled || options?.bypassCompare) {
    return 0;
  }
  const stages = buildVoiceCleanupFilterStageSpecs(spec, sampleRateHz);
  if (stages.length === 0) {
    return 0;
  }

  let totalDb = 0;
  for (const stage of stages) {
    const coeffs = computeVoiceCleanupBiquadCoefficients(stage, sampleRateHz);
    if (!coeffs) continue;
    totalDb += evaluateBiquadMagnitudeDb(coeffs, freqHz, sampleRateHz);
  }
  return totalDb;
}

/**
 * Generates a logarithmic 20 Hz .. 20 kHz frequency grid enriched with critical
 * notch and De-Esser anchor points so narrow dips render crisply in SVG charts.
 */
export function buildVoiceCleanupPreviewFrequencyGrid(
  spec: VoiceCleanupSpec,
  basePoints = 128,
): number[] {
  const base = generateLogFrequencyGrid(basePoints, 20, 20_000);
  const anchors: number[] = [
    35,
    50,
    60,
    80,
    100,
    120,
    150,
    180,
    250,
    1_000,
    2_800,
    spec.deEsserFreqHz,
  ];
  if (spec.humRemovalMode !== "off") {
    const f0 = spec.humRemovalMode === "50hz_east_jp" ? 50 : 60;
    for (const h of [1, 2, 3]) {
      const center = f0 * h;
      anchors.push(center * 0.96, center * 0.99, center, center * 1.01, center * 1.04);
    }
  }
  if (spec.deEsserReductionDb > 0.05) {
    const df = spec.deEsserFreqHz;
    anchors.push(df * 0.9, df * 0.96, df, df * 1.04, df * 1.1);
  }

  const merged = [...base, ...anchors]
    .filter((f) => Number.isFinite(f) && f >= 20 && f <= 20_000)
    .sort((a, b) => a - b);

  const deduped: number[] = [];
  for (const freq of merged) {
    const prev = deduped[deduped.length - 1];
    if (prev === undefined || Math.abs(freq - prev) / prev > 1e-4) {
      deduped.push(freq);
    }
  }
  return deduped;
}

/**
 * Evaluates the full 20 Hz .. 20 kHz response curve for SVG visualization.
 */
export function evaluateVoiceCleanupResponseCurve(
  spec: VoiceCleanupSpec,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  options?: { bypassCompare?: boolean; frequenciesHz?: readonly number[] },
): FrequencyResponseSample[] {
  const frequencies = options?.frequenciesHz ?? buildVoiceCleanupPreviewFrequencyGrid(spec);
  if (!spec.enabled || options?.bypassCompare) {
    return frequencies.map((frequencyHz) => ({ frequencyHz, magnitudeDb: 0 }));
  }

  const stages = buildVoiceCleanupFilterStageSpecs(spec, sampleRateHz);
  const biquads: BiquadCoefficients[] = [];
  for (const stage of stages) {
    const coeffs = computeVoiceCleanupBiquadCoefficients(stage, sampleRateHz);
    if (coeffs) {
      biquads.push(coeffs);
    }
  }

  if (biquads.length === 0) {
    return frequencies.map((frequencyHz) => ({ frequencyHz, magnitudeDb: 0 }));
  }

  return frequencies.map((frequencyHz) => {
    let totalDb = 0;
    for (const biquad of biquads) {
      totalDb += evaluateBiquadMagnitudeDb(biquad, frequencyHz, sampleRateHz);
    }
    return { frequencyHz, magnitudeDb: totalDb };
  });
}

/**
 * Deterministically processes a mono PCM `Float32Array` buffer through the
 * cascaded Voice Cleanup biquad bank using Direct Form II Transposed filters.
 *
 * When `spec.enabled === false` or `options?.bypassCompare === true`, returns a
 * bit-identical copy of `samples` (`maxAbsDiff === 0`).
 */
export function applyVoiceCleanupToPcmBuffer(
  samples: Float32Array,
  sampleRate: number,
  spec: VoiceCleanupSpec,
  options?: { bypassCompare?: boolean },
): Float32Array {
  const output = new Float32Array(samples);
  if (!spec.enabled || options?.bypassCompare || output.length === 0) {
    return output;
  }

  const stages = buildVoiceCleanupFilterStageSpecs(spec, sampleRate);
  if (stages.length === 0) {
    return output;
  }

  for (const stage of stages) {
    const coeffs = computeVoiceCleanupBiquadCoefficients(stage, sampleRate);
    if (!coeffs) continue;
    const { b0, b1, b2, a1, a2 } = coeffs;
    let z1 = 0;
    let z2 = 0;
    for (let i = 0; i < output.length; i += 1) {
      const x = output[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      output[i] = y;
    }
  }

  return output;
}
