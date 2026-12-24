/**
 * Pure TypeScript domain engine for DaVinci Resolve Fairlight Elastic Wave /
 * Adobe Audition-class Warp Marker, Pitch-Independent Time-Stretch &
 * Length-Independent Pitch-Shift Studio (Issue #1310).
 *
 * Strictly side-effect free (zero React / DOM / storage / Tauri / WebAudio I/O).
 *
 * Canonical units & definitions:
 * - `timeStretchRatio` (`0.25..4.0`): playback speed multiplier.
 *   `> 1.0` speeds up (shortens duration), `< 1.0` slows down (lengthens duration).
 *   `baseOutputDurationSec = sourceDurationSec / timeStretchRatio`.
 * - Warp markers use an implicit origin anchor `(0, 0)`. Every user marker MUST satisfy
 *   `0 < sourceTimeSec <= sourceDurationSec`, `0 < targetTimeSec <= sourceDurationSec * 4.0`,
 *   strict ascending order on BOTH axes, and minimum gap `MIN_WARP_GAP_SEC = 0.001` sec
 *   from `(0, 0)`, adjacent markers, and the trailing end anchor when present.
 * - `localSpeedRate = ΔsourceTimeSec / ΔtargetTimeSec` (always strictly positive & finite).
 */

export const ELASTIC_SIMULATION_LABEL = "ローカル比較シミュレーション（実音声レンダリング非接続）";
export const ELASTIC_REF_FREQ_HZ = 440;
export const ELASTIC_MIN_STRETCH = 0.25;
export const ELASTIC_MAX_STRETCH = 4.0;
export const ELASTIC_MIN_PITCH_ST = -24;
export const ELASTIC_MAX_PITCH_ST = 24;
export const ELASTIC_MIN_FINE_CENTS = -50;
export const ELASTIC_MAX_FINE_CENTS = 50;
export const ELASTIC_MIN_PCT = 0;
export const ELASTIC_MAX_PCT = 100;
export const ELASTIC_MIN_DURATION_SEC = 0.5;
export const ELASTIC_MAX_DURATION_SEC = 3600;
export const ELASTIC_MAX_WARP_MARKERS = 32;
export const MIN_WARP_GAP_SEC = 0.001;
export const ELASTIC_WAVEFORM_SAMPLES = 96;
export const ELASTIC_HARMONIC_COUNT = 8;
export const ELASTIC_WINDOW_SIZES = [1024, 2048, 4096] as const;
export const MAX_ELASTIC_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_ELASTIC_PACK_NODES = 10_000;
export const MAX_ELASTIC_JSON_DEPTH = 16;

const MAX_MARKER_ID_LEN = 64;
const MAX_MARKER_LABEL_LEN = 48;
const ENDPOINT_SNAP_EPS = 1e-9;

export type ElasticAlgorithm = "phase_vocoder_locked" | "wsola";
export type StereoCoherenceMode = "linked_ms" | "phase_locked" | "independent";
export type ElasticWindowSize = (typeof ELASTIC_WINDOW_SIZES)[number];
export type ElasticPresetId =
  | "narration_fit"
  | "adr_lipsync"
  | "bgm_transpose"
  | "slowmo_cinematic"
  | "fast_digest"
  | "voice_character"
  | "custom";

export interface WarpMarker {
  readonly id: string;
  readonly sourceTimeSec: number;
  readonly targetTimeSec: number;
  readonly label: string;
  readonly locked: boolean;
}

export interface ElasticWavePitchParams {
  readonly presetId: ElasticPresetId;
  readonly algorithm: ElasticAlgorithm;
  readonly timeStretchRatio: number; // 0.25..4.0 (playback speed multiplier)
  readonly pitchShiftSemitones: number; // -24..24
  readonly fineCents: number; // -50..50
  readonly formantPreservePct: number; // 0..100
  readonly transientSensitivityPct: number; // 0..100
  readonly stereoCoherenceMode: StereoCoherenceMode;
  readonly windowSize: ElasticWindowSize;
  readonly dryWetPct: number; // 0..100
  readonly sourceDurationSec: number; // 0.5..3600
  readonly warpMarkers: readonly WarpMarker[];
}

export interface ElasticPresetDefinition {
  readonly id: Exclude<ElasticPresetId, "custom">;
  readonly labelJa: string;
  readonly descriptionJa: string;
  readonly params: ElasticWavePitchParams;
}

export interface WarpSegment {
  readonly index: number;
  readonly sourceStartSec: number;
  readonly sourceEndSec: number;
  readonly targetStartSec: number;
  readonly targetEndSec: number;
  readonly localSpeedRate: number; // Δsource / Δtarget (> 0, finite)
}

export interface ElasticHarmonicPoint {
  readonly harmonicIndex: number;
  readonly sourceFreqHz: number;
  readonly targetFreqHz: number;
  readonly sourceAmp: number;
  readonly targetAmp: number;
}

export interface ElasticMetrics {
  readonly outputDurationSec: number;
  readonly baseOutputDurationSec: number;
  readonly totalCents: number;
  readonly pitchRatio: number;
  readonly shiftedRefFreqHz: number;
  readonly minLocalSpeedRate: number;
  readonly maxLocalSpeedRate: number;
  readonly transientPreservationPct: number;
  readonly stereoCoherencePct: number;
  readonly estimatedPeak: number;
  readonly clippingRisk: boolean;
  readonly isIdentity: boolean;
}

export interface ElasticComparisonResult {
  readonly sourceEnvelope: readonly number[];
  readonly processedEnvelope: readonly number[];
  readonly sourceSigned: readonly number[];
  readonly processedSigned: readonly number[];
  readonly segments: readonly WarpSegment[];
  readonly harmonics: readonly ElasticHarmonicPoint[];
  readonly metrics: ElasticMetrics;
  readonly maxWaveformDelta: number;
}

export type ElasticValidationResult<T> =
  | { readonly ok: true; readonly value: T; readonly error: null }
  | { readonly ok: false; readonly value?: undefined; readonly error: string };

export interface StrictJsonScanLimits {
  readonly maxBytes?: number;
  readonly maxNodes?: number;
  readonly maxDepth?: number;
}

export interface StrictJsonScanResult {
  readonly ok: boolean;
  readonly byteLength: number;
  readonly nodeCount: number;
  readonly maxDepth: number;
  readonly error: string | null;
}

export interface ElasticSvgPalette {
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly text: string;
  readonly muted: string;
  readonly sourceWave: string;
  readonly processedWave: string;
  readonly marker: string;
  readonly warn: string;
}

const textEncoder = new TextEncoder();

export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function normalizeFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return normalizeZero(fallback);
  return normalizeZero(value);
}

export function clampFinite(value: number, min: number, max: number, fallback = min): number {
  if (!Number.isFinite(value)) return normalizeZero(fallback);
  return normalizeZero(Math.min(max, Math.max(min, value)));
}

export function formatFiniteOrDash(value: number, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const safeDigits = Math.max(0, Math.min(6, Math.trunc(digits)));
  const fixed = normalizeZero(value).toFixed(safeDigits);
  return fixed === `-0.${"0".repeat(safeDigits)}` || fixed === "-0"
    ? (0).toFixed(safeDigits)
    : fixed;
}

export function getElasticUtf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= value.length) return true;
      const next = value.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export const ELASTIC_PRESETS: readonly ElasticPresetDefinition[] = [
  {
    id: "narration_fit",
    labelJa: "ナレーション尺合わせ",
    descriptionJa: "声の自然さを保ちながら 1.15 倍速でカット尺へ収めます",
    params: {
      presetId: "narration_fit",
      algorithm: "wsola",
      timeStretchRatio: 1.15,
      pitchShiftSemitones: 0,
      fineCents: 0,
      formantPreservePct: 70,
      transientSensitivityPct: 60,
      stereoCoherenceMode: "linked_ms",
      windowSize: 2048,
      dryWetPct: 100,
      sourceDurationSec: 10,
      warpMarkers: [],
    },
  },
  {
    id: "adr_lipsync",
    labelJa: "アフレコ微調整",
    descriptionJa: "0.92 倍速と 2 点のワープマーカーで口元タイミングを合わせます",
    params: {
      presetId: "adr_lipsync",
      algorithm: "wsola",
      timeStretchRatio: 0.92,
      pitchShiftSemitones: 0,
      fineCents: 0,
      formantPreservePct: 80,
      transientSensitivityPct: 75,
      stereoCoherenceMode: "linked_ms",
      windowSize: 2048,
      dryWetPct: 100,
      sourceDurationSec: 10,
      warpMarkers: [
        {
          id: "adr-m1",
          sourceTimeSec: 3.0,
          targetTimeSec: 3.25,
          label: "語頭合わせ",
          locked: false,
        },
        {
          id: "adr-m2",
          sourceTimeSec: 7.0,
          targetTimeSec: 7.55,
          label: "語尾合わせ",
          locked: false,
        },
      ],
    },
  },
  {
    id: "bgm_transpose",
    labelJa: "BGM キー変更",
    descriptionJa: "尺を維持したまま位相ロック方式で +3 半音移調します",
    params: {
      presetId: "bgm_transpose",
      algorithm: "phase_vocoder_locked",
      timeStretchRatio: 1.0,
      pitchShiftSemitones: 3,
      fineCents: 0,
      formantPreservePct: 35,
      transientSensitivityPct: 65,
      stereoCoherenceMode: "phase_locked",
      windowSize: 4096,
      dryWetPct: 100,
      sourceDurationSec: 10,
      warpMarkers: [],
    },
  },
  {
    id: "slowmo_cinematic",
    labelJa: "スローモーション演出",
    descriptionJa: "立ち上がりを保護しつつ 0.5 倍速へ滑らかに引き伸ばします",
    params: {
      presetId: "slowmo_cinematic",
      algorithm: "phase_vocoder_locked",
      timeStretchRatio: 0.5,
      pitchShiftSemitones: 0,
      fineCents: 0,
      formantPreservePct: 45,
      transientSensitivityPct: 90,
      stereoCoherenceMode: "phase_locked",
      windowSize: 4096,
      dryWetPct: 100,
      sourceDurationSec: 10,
      warpMarkers: [],
    },
  },
  {
    id: "fast_digest",
    labelJa: "倍速ダイジェスト",
    descriptionJa: "短い窓サイズと WSOLA で明瞭な 1.5 倍速にまとめます",
    params: {
      presetId: "fast_digest",
      algorithm: "wsola",
      timeStretchRatio: 1.5,
      pitchShiftSemitones: 0,
      fineCents: 0,
      formantPreservePct: 65,
      transientSensitivityPct: 70,
      stereoCoherenceMode: "linked_ms",
      windowSize: 1024,
      dryWetPct: 100,
      sourceDurationSec: 10,
      warpMarkers: [],
    },
  },
  {
    id: "voice_character",
    labelJa: "声質チェンジ",
    descriptionJa: "フォルマントを強く保護して -5 半音のキャラクター声を作ります",
    params: {
      presetId: "voice_character",
      algorithm: "phase_vocoder_locked",
      timeStretchRatio: 1.0,
      pitchShiftSemitones: -5,
      fineCents: 0,
      formantPreservePct: 95,
      transientSensitivityPct: 55,
      stereoCoherenceMode: "linked_ms",
      windowSize: 2048,
      dryWetPct: 100,
      sourceDurationSec: 10,
      warpMarkers: [],
    },
  },
];

export function cloneElasticParams(params: ElasticWavePitchParams): ElasticWavePitchParams {
  return {
    ...params,
    warpMarkers: params.warpMarkers.map((m) => ({ ...m })),
  };
}

export function getElasticPreset(id: Exclude<ElasticPresetId, "custom">): ElasticPresetDefinition {
  return ELASTIC_PRESETS.find((p) => p.id === id) ?? ELASTIC_PRESETS[0];
}

export function createDefaultElasticParams(): ElasticWavePitchParams {
  return cloneElasticParams(ELASTIC_PRESETS[0].params);
}

export function paramsEqual(a: ElasticWavePitchParams, b: ElasticWavePitchParams): boolean {
  if (
    a.presetId !== b.presetId ||
    a.algorithm !== b.algorithm ||
    a.timeStretchRatio !== b.timeStretchRatio ||
    a.pitchShiftSemitones !== b.pitchShiftSemitones ||
    a.fineCents !== b.fineCents ||
    a.formantPreservePct !== b.formantPreservePct ||
    a.transientSensitivityPct !== b.transientSensitivityPct ||
    a.stereoCoherenceMode !== b.stereoCoherenceMode ||
    a.windowSize !== b.windowSize ||
    a.dryWetPct !== b.dryWetPct ||
    a.sourceDurationSec !== b.sourceDurationSec ||
    a.warpMarkers.length !== b.warpMarkers.length
  ) {
    return false;
  }
  for (let i = 0; i < a.warpMarkers.length; i += 1) {
    const ma = a.warpMarkers[i];
    const mb = b.warpMarkers[i];
    if (
      ma.id !== mb.id ||
      ma.sourceTimeSec !== mb.sourceTimeSec ||
      ma.targetTimeSec !== mb.targetTimeSec ||
      ma.label !== mb.label ||
      ma.locked !== mb.locked
    ) {
      return false;
    }
  }
  return true;
}

const VALID_ALGORITHMS = new Set<string>(["phase_vocoder_locked", "wsola"]);
const VALID_STEREO_MODES = new Set<string>(["linked_ms", "phase_locked", "independent"]);
const VALID_WINDOWS = new Set<number>(ELASTIC_WINDOW_SIZES);
const VALID_PRESET_IDS = new Set<string>([
  "narration_fit",
  "adr_lipsync",
  "bgm_transpose",
  "slowmo_cinematic",
  "fast_digest",
  "voice_character",
  "custom",
]);
const ALLOWED_MARKER_KEYS = new Set(["id", "sourceTimeSec", "targetTimeSec", "label", "locked"]);
const ALLOWED_PARAM_KEYS = new Set([
  "presetId",
  "algorithm",
  "timeStretchRatio",
  "pitchShiftSemitones",
  "fineCents",
  "formantPreservePct",
  "transientSensitivityPct",
  "stereoCoherenceMode",
  "windowSize",
  "dryWetPct",
  "sourceDurationSec",
  "warpMarkers",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validateWarpMarkers(
  rawMarkers: unknown,
  sourceDurationSec: number,
  timeStretchRatio: number,
): ElasticValidationResult<readonly WarpMarker[]> {
  if (!Array.isArray(rawMarkers)) {
    return { ok: false, error: "ワープマーカーは配列形式で指定してください。" };
  }
  if (rawMarkers.length > ELASTIC_MAX_WARP_MARKERS) {
    return {
      ok: false,
      error: `ワープマーカーは最大 ${ELASTIC_MAX_WARP_MARKERS} 点までです。`,
    };
  }
  if (!Number.isFinite(sourceDurationSec) || sourceDurationSec < ELASTIC_MIN_DURATION_SEC) {
    return { ok: false, error: "元尺が不正です。" };
  }
  if (
    !Number.isFinite(timeStretchRatio) ||
    timeStretchRatio < ELASTIC_MIN_STRETCH ||
    timeStretchRatio > ELASTIC_MAX_STRETCH
  ) {
    return { ok: false, error: "再生速度倍率が不正です。" };
  }

  const maxTargetSec = sourceDurationSec * ELASTIC_MAX_STRETCH;
  const seenIds = new Set<string>();
  const validated: WarpMarker[] = [];

  for (let i = 0; i < rawMarkers.length; i += 1) {
    const item = rawMarkers[i];
    if (!isPlainRecord(item)) {
      return { ok: false, error: `マーカー #${i + 1} の形式が不正です。` };
    }
    const keys = Object.keys(item);
    for (const k of keys) {
      if (!ALLOWED_MARKER_KEYS.has(k)) {
        return { ok: false, error: `マーカー #${i + 1} に未知の項目があります。` };
      }
    }
    if (
      typeof item.id !== "string" ||
      item.id.trim().length === 0 ||
      item.id.length > MAX_MARKER_ID_LEN ||
      hasControlChar(item.id) ||
      hasLoneSurrogate(item.id)
    ) {
      return { ok: false, error: `マーカー #${i + 1} の識別子が不正です。` };
    }
    if (seenIds.has(item.id)) {
      return { ok: false, error: `マーカー識別子「${item.id}」が重複しています。` };
    }
    seenIds.add(item.id);

    if (
      typeof item.label !== "string" ||
      item.label.length > MAX_MARKER_LABEL_LEN ||
      hasControlChar(item.label) ||
      hasLoneSurrogate(item.label)
    ) {
      return { ok: false, error: `マーカー #${i + 1} のラベルが不正です。` };
    }
    if (typeof item.locked !== "boolean") {
      return { ok: false, error: `マーカー #${i + 1} のロック状態が不正です。` };
    }
    if (typeof item.sourceTimeSec !== "number" || !Number.isFinite(item.sourceTimeSec)) {
      return { ok: false, error: `マーカー #${i + 1} の元時刻が有限値ではありません。` };
    }
    if (typeof item.targetTimeSec !== "number" || !Number.isFinite(item.targetTimeSec)) {
      return { ok: false, error: `マーカー #${i + 1} の先時刻が有限値ではありません。` };
    }

    const s = normalizeZero(item.sourceTimeSec);
    const t = normalizeZero(item.targetTimeSec);
    if (s <= 0 || s > sourceDurationSec + ENDPOINT_SNAP_EPS) {
      return {
        ok: false,
        error: `マーカー #${i + 1} の元時刻は 0 より大きく元尺（${sourceDurationSec.toFixed(2)} 秒）以下にしてください。`,
      };
    }
    if (t <= 0 || t > maxTargetSec + ENDPOINT_SNAP_EPS) {
      return {
        ok: false,
        error: `マーカー #${i + 1} の先時刻は 0 より大きく ${maxTargetSec.toFixed(2)} 秒以下にしてください。`,
      };
    }
    const clampedS = Math.abs(s - sourceDurationSec) <= ENDPOINT_SNAP_EPS ? sourceDurationSec : s;
    const clampedT = Math.abs(t - maxTargetSec) <= ENDPOINT_SNAP_EPS ? maxTargetSec : t;

    const prevS = i === 0 ? 0 : validated[i - 1].sourceTimeSec;
    const prevT = i === 0 ? 0 : validated[i - 1].targetTimeSec;
    if (clampedS - prevS < MIN_WARP_GAP_SEC - 1e-12) {
      return {
        ok: false,
        error: `マーカー #${i + 1} の元時刻が直前の点と重複・逆転、または最小間隔 ${MIN_WARP_GAP_SEC} 秒未満です。`,
      };
    }
    if (clampedT - prevT < MIN_WARP_GAP_SEC - 1e-12) {
      return {
        ok: false,
        error: `マーカー #${i + 1} の先時刻が直前の点と重複・交差、または最小間隔 ${MIN_WARP_GAP_SEC} 秒未満です。`,
      };
    }

    validated.push({
      id: item.id,
      sourceTimeSec: clampedS,
      targetTimeSec: clampedT,
      label: item.label.trim(),
      locked: item.locked,
    });
  }

  // Trailing anchor gap check when last marker sits strictly before sourceDurationSec
  if (validated.length > 0) {
    const last = validated[validated.length - 1];
    if (last.sourceTimeSec < sourceDurationSec) {
      if (sourceDurationSec - last.sourceTimeSec < MIN_WARP_GAP_SEC - 1e-12) {
        return {
          ok: false,
          error: `最終マーカーは元尺の終端に合わせるか、終端から ${MIN_WARP_GAP_SEC} 秒以上離してください。`,
        };
      }
    }
  }

  return { ok: true, value: validated, error: null };
}

function validateFiniteRange(
  raw: unknown,
  min: number,
  max: number,
  labelJa: string,
): ElasticValidationResult<number> {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${labelJa}は有限な数値で指定してください。` };
  }
  const normalized = normalizeZero(raw);
  if (normalized < min || normalized > max) {
    return { ok: false, error: `${labelJa}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalized, error: null };
}

export function validateElasticParams(
  raw: unknown,
  options?: { strictKeys?: boolean },
): ElasticValidationResult<ElasticWavePitchParams> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "設定データの形式が不正です。" };
  }
  if (options?.strictKeys) {
    const keys = Object.keys(raw);
    for (const k of keys) {
      if (!ALLOWED_PARAM_KEYS.has(k)) {
        return { ok: false, error: `未知の設定項目「${k}」が含まれています。` };
      }
    }
    for (const req of ALLOWED_PARAM_KEYS) {
      if (!Object.hasOwn(raw, req)) {
        return { ok: false, error: `必須の設定項目「${req}」が不足しています。` };
      }
    }
  }

  if (typeof raw.presetId !== "string" || !VALID_PRESET_IDS.has(raw.presetId)) {
    return { ok: false, error: "用途別見本 ID が不正です。" };
  }
  if (typeof raw.algorithm !== "string" || !VALID_ALGORITHMS.has(raw.algorithm)) {
    return { ok: false, error: "処理方式の指定が不正です。" };
  }
  if (
    typeof raw.stereoCoherenceMode !== "string" ||
    !VALID_STEREO_MODES.has(raw.stereoCoherenceMode)
  ) {
    return { ok: false, error: "ステレオ定位モードが不正です。" };
  }
  if (
    typeof raw.windowSize !== "number" ||
    !Number.isFinite(raw.windowSize) ||
    !VALID_WINDOWS.has(raw.windowSize)
  ) {
    return { ok: false, error: "窓サイズは 1024 / 2048 / 4096 から選択してください。" };
  }

  const stretch = validateFiniteRange(
    raw.timeStretchRatio,
    ELASTIC_MIN_STRETCH,
    ELASTIC_MAX_STRETCH,
    "再生速度倍率",
  );
  if (!stretch.ok) return { ok: false, error: stretch.error };

  const pitchSt = validateFiniteRange(
    raw.pitchShiftSemitones,
    ELASTIC_MIN_PITCH_ST,
    ELASTIC_MAX_PITCH_ST,
    "音程（半音）",
  );
  if (!pitchSt.ok) return { ok: false, error: pitchSt.error };

  const cents = validateFiniteRange(
    raw.fineCents,
    ELASTIC_MIN_FINE_CENTS,
    ELASTIC_MAX_FINE_CENTS,
    "微調整（セント）",
  );
  if (!cents.ok) return { ok: false, error: cents.error };

  const formant = validateFiniteRange(
    raw.formantPreservePct,
    ELASTIC_MIN_PCT,
    ELASTIC_MAX_PCT,
    "フォルマント保護",
  );
  if (!formant.ok) return { ok: false, error: formant.error };

  const transient = validateFiniteRange(
    raw.transientSensitivityPct,
    ELASTIC_MIN_PCT,
    ELASTIC_MAX_PCT,
    "トランジェント保護",
  );
  if (!transient.ok) return { ok: false, error: transient.error };

  const dryWet = validateFiniteRange(
    raw.dryWetPct,
    ELASTIC_MIN_PCT,
    ELASTIC_MAX_PCT,
    "Dry/Wet ミックス",
  );
  if (!dryWet.ok) return { ok: false, error: dryWet.error };

  const duration = validateFiniteRange(
    raw.sourceDurationSec,
    ELASTIC_MIN_DURATION_SEC,
    ELASTIC_MAX_DURATION_SEC,
    "元尺（秒）",
  );
  if (!duration.ok) return { ok: false, error: duration.error };

  const markersRes = validateWarpMarkers(raw.warpMarkers, duration.value, stretch.value);
  if (!markersRes.ok) return { ok: false, error: markersRes.error };

  return {
    ok: true,
    error: null,
    value: {
      presetId: raw.presetId as ElasticPresetId,
      algorithm: raw.algorithm as ElasticAlgorithm,
      timeStretchRatio: stretch.value,
      pitchShiftSemitones: pitchSt.value,
      fineCents: cents.value,
      formantPreservePct: formant.value,
      transientSensitivityPct: transient.value,
      stereoCoherenceMode: raw.stereoCoherenceMode as StereoCoherenceMode,
      windowSize: raw.windowSize as ElasticWindowSize,
      dryWetPct: dryWet.value,
      sourceDurationSec: duration.value,
      warpMarkers: markersRes.value,
    },
  };
}

export function addWarpMarker(
  params: ElasticWavePitchParams,
  candidate: WarpMarker,
): ElasticValidationResult<ElasticWavePitchParams> {
  if (params.warpMarkers.length >= ELASTIC_MAX_WARP_MARKERS) {
    return {
      ok: false,
      error: `ワープマーカーは最大 ${ELASTIC_MAX_WARP_MARKERS} 点までです。`,
    };
  }
  const nextRaw = [...params.warpMarkers, candidate].sort(
    (a, b) => a.sourceTimeSec - b.sourceTimeSec,
  );
  const check = validateWarpMarkers(nextRaw, params.sourceDurationSec, params.timeStretchRatio);
  if (!check.ok) return { ok: false, error: check.error };
  return {
    ok: true,
    error: null,
    value: {
      ...params,
      presetId: "custom",
      warpMarkers: check.value,
    },
  };
}

export function moveWarpMarker(
  params: ElasticWavePitchParams,
  id: string,
  nextSourceTimeSec: number,
  nextTargetTimeSec: number,
): ElasticValidationResult<ElasticWavePitchParams> {
  const idx = params.warpMarkers.findIndex((m) => m.id === id);
  if (idx < 0) return { ok: false, error: "対象マーカーが見つかりません。" };
  const target = params.warpMarkers[idx];
  if (target.locked) {
    return {
      ok: false,
      error: "ロック中のマーカーは移動できません。先にロックを解除してください。",
    };
  }
  const nextRaw = params.warpMarkers.map((m) =>
    m.id === id
      ? {
          ...m,
          sourceTimeSec: nextSourceTimeSec,
          targetTimeSec: nextTargetTimeSec,
        }
      : m,
  );
  const check = validateWarpMarkers(nextRaw, params.sourceDurationSec, params.timeStretchRatio);
  if (!check.ok) return { ok: false, error: check.error };
  return {
    ok: true,
    error: null,
    value: {
      ...params,
      presetId: "custom",
      warpMarkers: check.value,
    },
  };
}

export function toggleWarpMarkerLock(
  params: ElasticWavePitchParams,
  id: string,
): ElasticValidationResult<ElasticWavePitchParams> {
  const idx = params.warpMarkers.findIndex((m) => m.id === id);
  if (idx < 0) return { ok: false, error: "対象マーカーが見つかりません。" };
  return {
    ok: true,
    error: null,
    value: {
      ...params,
      presetId: "custom",
      warpMarkers: params.warpMarkers.map((m) => (m.id === id ? { ...m, locked: !m.locked } : m)),
    },
  };
}

export function removeWarpMarker(
  params: ElasticWavePitchParams,
  id: string,
): ElasticValidationResult<ElasticWavePitchParams> {
  const target = params.warpMarkers.find((m) => m.id === id);
  if (!target) return { ok: false, error: "対象マーカーが見つかりません。" };
  if (target.locked) {
    return {
      ok: false,
      error: "ロック中のマーカーは削除できません。先にロックを解除してください。",
    };
  }
  return {
    ok: true,
    error: null,
    value: {
      ...params,
      presetId: "custom",
      warpMarkers: params.warpMarkers.filter((m) => m.id !== id),
    },
  };
}

export function resetWarpMarkers(params: ElasticWavePitchParams): ElasticWavePitchParams {
  if (params.warpMarkers.length === 0) return params;
  return {
    ...params,
    presetId: "custom",
    warpMarkers: [],
  };
}

export function updateSourceDurationWithMarkers(
  params: ElasticWavePitchParams,
  nextDurationSec: number,
): ElasticValidationResult<ElasticWavePitchParams> {
  const durCheck = validateFiniteRange(
    nextDurationSec,
    ELASTIC_MIN_DURATION_SEC,
    ELASTIC_MAX_DURATION_SEC,
    "元尺（秒）",
  );
  if (!durCheck.ok) return { ok: false, error: durCheck.error };
  const nextDur = durCheck.value;
  if (params.warpMarkers.length === 0) {
    return {
      ok: true,
      error: null,
      value: {
        ...params,
        presetId: "custom",
        sourceDurationSec: nextDur,
      },
    };
  }
  const scale = nextDur / params.sourceDurationSec;
  const scaled = params.warpMarkers.map((m) => {
    const isEndpoint = Math.abs(m.sourceTimeSec - params.sourceDurationSec) <= ENDPOINT_SNAP_EPS;
    const nextS = isEndpoint ? nextDur : normalizeZero(m.sourceTimeSec * scale);
    const nextT = normalizeZero(m.targetTimeSec * scale);
    return { ...m, sourceTimeSec: nextS, targetTimeSec: nextT };
  });
  const check = validateWarpMarkers(scaled, nextDur, params.timeStretchRatio);
  if (!check.ok) {
    return {
      ok: false,
      error: `尺変更によりマーカー間隔が ${MIN_WARP_GAP_SEC} 秒未満になります: ${check.error}`,
    };
  }
  return {
    ok: true,
    error: null,
    value: {
      ...params,
      presetId: "custom",
      sourceDurationSec: nextDur,
      warpMarkers: check.value,
    },
  };
}

export function computeOutputDurationSec(
  markers: readonly WarpMarker[],
  sourceDurationSec: number,
  timeStretchRatio: number,
): number {
  const safeDur = clampFinite(
    sourceDurationSec,
    ELASTIC_MIN_DURATION_SEC,
    ELASTIC_MAX_DURATION_SEC,
    10,
  );
  const safeRatio = clampFinite(timeStretchRatio, ELASTIC_MIN_STRETCH, ELASTIC_MAX_STRETCH, 1);
  if (markers.length === 0) {
    return normalizeZero(safeDur / safeRatio);
  }
  const last = markers[markers.length - 1];
  if (!Number.isFinite(last.sourceTimeSec) || !Number.isFinite(last.targetTimeSec)) {
    return normalizeZero(safeDur / safeRatio);
  }
  if (last.sourceTimeSec >= safeDur - ENDPOINT_SNAP_EPS) {
    return normalizeZero(Math.max(MIN_WARP_GAP_SEC, last.targetTimeSec));
  }
  const tailTarget = Math.max(MIN_WARP_GAP_SEC, (safeDur - last.sourceTimeSec) / safeRatio);
  return normalizeZero(last.targetTimeSec + tailTarget);
}

export function buildWarpSegments(
  markers: readonly WarpMarker[],
  sourceDurationSec: number,
  timeStretchRatio: number,
): readonly WarpSegment[] {
  const safeDur = clampFinite(
    sourceDurationSec,
    ELASTIC_MIN_DURATION_SEC,
    ELASTIC_MAX_DURATION_SEC,
    10,
  );
  const safeRatio = clampFinite(timeStretchRatio, ELASTIC_MIN_STRETCH, ELASTIC_MAX_STRETCH, 1);
  const outDur = computeOutputDurationSec(markers, safeDur, safeRatio);

  if (markers.length === 0) {
    return [
      {
        index: 0,
        sourceStartSec: 0,
        sourceEndSec: safeDur,
        targetStartSec: 0,
        targetEndSec: outDur,
        localSpeedRate: normalizeZero(safeRatio),
      },
    ];
  }

  const segments: WarpSegment[] = [];
  let prevS = 0;
  let prevT = 0;

  for (let i = 0; i < markers.length; i += 1) {
    const m = markers[i];
    const ds = Math.max(MIN_WARP_GAP_SEC, m.sourceTimeSec - prevS);
    const dt = Math.max(MIN_WARP_GAP_SEC, m.targetTimeSec - prevT);
    segments.push({
      index: segments.length,
      sourceStartSec: prevS,
      sourceEndSec: m.sourceTimeSec,
      targetStartSec: prevT,
      targetEndSec: m.targetTimeSec,
      localSpeedRate: normalizeZero(ds / dt),
    });
    prevS = m.sourceTimeSec;
    prevT = m.targetTimeSec;
  }

  if (prevS < safeDur - ENDPOINT_SNAP_EPS) {
    const ds = Math.max(MIN_WARP_GAP_SEC, safeDur - prevS);
    const dt = Math.max(MIN_WARP_GAP_SEC, outDur - prevT);
    segments.push({
      index: segments.length,
      sourceStartSec: prevS,
      sourceEndSec: safeDur,
      targetStartSec: prevT,
      targetEndSec: outDur,
      localSpeedRate: normalizeZero(ds / dt),
    });
  }

  return segments;
}

export function mapSourceToTargetTime(
  sourceTimeSec: number,
  markers: readonly WarpMarker[],
  sourceDurationSec: number,
  timeStretchRatio: number,
): number {
  const safeDur = clampFinite(
    sourceDurationSec,
    ELASTIC_MIN_DURATION_SEC,
    ELASTIC_MAX_DURATION_SEC,
    10,
  );
  const s = clampFinite(sourceTimeSec, 0, safeDur, 0);
  if (s === 0) return 0;
  const segs = buildWarpSegments(markers, safeDur, timeStretchRatio);
  for (const seg of segs) {
    if (s <= seg.sourceEndSec + ENDPOINT_SNAP_EPS) {
      const span = Math.max(MIN_WARP_GAP_SEC, seg.sourceEndSec - seg.sourceStartSec);
      const frac = Math.min(1, Math.max(0, (s - seg.sourceStartSec) / span));
      return normalizeZero(seg.targetStartSec + frac * (seg.targetEndSec - seg.targetStartSec));
    }
  }
  return segs[segs.length - 1].targetEndSec;
}

export function evaluateLocalStretchRate(
  sourceTimeSec: number,
  markers: readonly WarpMarker[],
  sourceDurationSec: number,
  timeStretchRatio: number,
): number {
  const safeDur = clampFinite(
    sourceDurationSec,
    ELASTIC_MIN_DURATION_SEC,
    ELASTIC_MAX_DURATION_SEC,
    10,
  );
  const s = clampFinite(sourceTimeSec, 0, safeDur, 0);
  const segs = buildWarpSegments(markers, safeDur, timeStretchRatio);
  for (const seg of segs) {
    if (s <= seg.sourceEndSec + ENDPOINT_SNAP_EPS) {
      return seg.localSpeedRate;
    }
  }
  return segs[segs.length - 1].localSpeedRate;
}

function sampleDeterministicSource(normT: number): number {
  const t = Math.max(0, Math.min(1, normT));
  const transientA = Math.exp(-(((t - 0.12) / 0.018) ** 2)) * 0.92;
  const transientB = Math.exp(-(((t - 0.46) / 0.022) ** 2)) * 0.85;
  const transientC = Math.exp(-(((t - 0.78) / 0.02) ** 2)) * 0.78;
  const syllable =
    0.42 * (0.5 + 0.5 * Math.sin(t * Math.PI * 5.0)) +
    0.18 * Math.sin(t * Math.PI * 19.0) * Math.sin(t * Math.PI);
  const env = Math.min(
    0.95,
    Math.max(0.06, 0.2 + 0.52 * syllable + transientA * 0.5 + transientB * 0.45 + transientC * 0.4),
  );
  const carrier = Math.sin(t * Math.PI * 46.0 + 0.35 * Math.sin(t * Math.PI * 12.0));
  return clampFinite(env * carrier, -0.96, 0.96, 0);
}

export function computeElasticComparison(params: ElasticWavePitchParams): ElasticComparisonResult {
  const safeRatio = clampFinite(
    params.timeStretchRatio,
    ELASTIC_MIN_STRETCH,
    ELASTIC_MAX_STRETCH,
    1,
  );
  const safeDur = clampFinite(
    params.sourceDurationSec,
    ELASTIC_MIN_DURATION_SEC,
    ELASTIC_MAX_DURATION_SEC,
    10,
  );
  const safePitchSt = clampFinite(
    params.pitchShiftSemitones,
    ELASTIC_MIN_PITCH_ST,
    ELASTIC_MAX_PITCH_ST,
    0,
  );
  const safeCents = clampFinite(
    params.fineCents,
    ELASTIC_MIN_FINE_CENTS,
    ELASTIC_MAX_FINE_CENTS,
    0,
  );
  const safeFormant = clampFinite(params.formantPreservePct, 0, 100, 50);
  const safeTransient = clampFinite(params.transientSensitivityPct, 0, 100, 50);
  const safeDryWet = clampFinite(params.dryWetPct, 0, 100, 100) / 100;

  const baseOutputDurationSec = normalizeZero(safeDur / safeRatio);
  const outputDurationSec = computeOutputDurationSec(params.warpMarkers, safeDur, safeRatio);
  const segments = buildWarpSegments(params.warpMarkers, safeDur, safeRatio);

  let minLocalSpeedRate = Number.POSITIVE_INFINITY;
  let maxLocalSpeedRate = 0;
  for (const seg of segments) {
    if (seg.localSpeedRate < minLocalSpeedRate) minLocalSpeedRate = seg.localSpeedRate;
    if (seg.localSpeedRate > maxLocalSpeedRate) maxLocalSpeedRate = seg.localSpeedRate;
  }
  if (!Number.isFinite(minLocalSpeedRate)) minLocalSpeedRate = safeRatio;
  if (!Number.isFinite(maxLocalSpeedRate) || maxLocalSpeedRate <= 0) maxLocalSpeedRate = safeRatio;

  const totalCents = normalizeZero(safePitchSt * 100 + safeCents);
  const pitchRatio = normalizeZero(2 ** (totalCents / 1200));
  const shiftedRefFreqHz = normalizeZero(ELASTIC_REF_FREQ_HZ * pitchRatio);

  const isIdentity =
    Math.abs(safeRatio - 1.0) < 1e-9 &&
    Math.abs(totalCents) < 1e-9 &&
    params.warpMarkers.length === 0;

  const algoTransientBase = params.algorithm === "wsola" ? 64 : 52;
  const windowBonus = params.windowSize === 1024 ? 10 : params.windowSize === 2048 ? 4 : -4;
  const stretchPenalty = Math.abs(Math.log2(Math.max(0.25, maxLocalSpeedRate))) * 14;
  const transientPreservationPct = clampFinite(
    algoTransientBase + safeTransient * 0.34 + windowBonus - stretchPenalty,
    8,
    99,
    50,
  );

  const stereoBase =
    params.stereoCoherenceMode === "phase_locked"
      ? 92
      : params.stereoCoherenceMode === "linked_ms"
        ? 84
        : 60;
  const algoStereoAdj = params.algorithm === "phase_vocoder_locked" ? 5 : -4;
  const stereoCoherencePct = clampFinite(
    stereoBase + algoStereoAdj - Math.abs(safePitchSt) * 0.35,
    20,
    99.5,
    75,
  );

  // Waveform comparison (deterministic synthetic signal mapped through piecewise warp)
  const sourceSigned: number[] = [];
  const processedSigned: number[] = [];
  const sourceEnvelope: number[] = [];
  const processedEnvelope: number[] = [];
  let maxWaveformDelta = 0;
  let maxPeak = 0;

  for (let i = 0; i < ELASTIC_WAVEFORM_SAMPLES; i += 1) {
    const normT = i / (ELASTIC_WAVEFORM_SAMPLES - 1);
    const srcTime = normT * safeDur;
    const srcSample = sampleDeterministicSource(normT);
    const srcEnv = Math.abs(srcSample);

    let wetSample = srcSample;
    if (!isIdentity) {
      const targetPos = mapSourceToTargetTime(srcTime, params.warpMarkers, safeDur, safeRatio);
      const warpedNorm = clampFinite(
        targetPos / Math.max(MIN_WARP_GAP_SEC, outputDurationSec),
        0,
        1,
        normT,
      );
      const localRate = evaluateLocalStretchRate(srcTime, params.warpMarkers, safeDur, safeRatio);
      const phaseScale = Math.min(2.6, Math.max(0.45, pitchRatio ** 0.55));
      const algoShape =
        params.algorithm === "wsola"
          ? 0.92 + 0.08 * Math.cos(normT * Math.PI * 16 + params.windowSize / 512)
          : 0.95 + 0.09 * Math.sin(normT * Math.PI * 12 + params.windowSize / 1024);
      const formantGain = 0.92 + (safeFormant / 100) * 0.14;
      const compressionGain = localRate > 1.5 ? 1 + (localRate - 1.5) * 0.22 : 1;
      const pitchBoost = Math.abs(totalCents) > 600 ? 1 + (Math.abs(totalCents) - 600) / 5500 : 1;
      const transientPunch = 0.9 + (safeTransient / 100) * 0.12;
      const baseSample = sampleDeterministicSource(warpedNorm);
      const harmonicRipple =
        0.18 *
        Math.sin(warpedNorm * Math.PI * 46 * phaseScale) *
        (params.algorithm === "phase_vocoder_locked" ? 1.15 : 0.72);
      wetSample =
        (baseSample * algoShape + harmonicRipple * 0.35) *
        formantGain *
        compressionGain *
        pitchBoost *
        transientPunch;
    }

    const blended = normalizeZero(srcSample * (1 - safeDryWet) + wetSample * safeDryWet);
    const rawAbs = Math.abs(blended);
    if (rawAbs > maxPeak) maxPeak = rawAbs;

    const clampedSigned = clampFinite(blended, -1, 1, 0);
    const clampedEnv = Math.abs(clampedSigned);
    const delta = Math.abs(clampedEnv - srcEnv);
    if (delta > maxWaveformDelta) maxWaveformDelta = delta;

    sourceSigned.push(srcSample);
    processedSigned.push(clampedSigned);
    sourceEnvelope.push(srcEnv);
    processedEnvelope.push(clampedEnv);
  }

  const estimatedPeak = normalizeZero(maxPeak);
  const clippingRisk = !isIdentity && safeDryWet >= 0.4 && estimatedPeak > 0.98;

  // Harmonics series (440 Hz reference + 7 overtones)
  const harmonics: ElasticHarmonicPoint[] = [];
  for (let h = 1; h <= ELASTIC_HARMONIC_COUNT; h += 1) {
    const sourceFreqHz = ELASTIC_REF_FREQ_HZ * h;
    const targetFreqHz = normalizeZero(sourceFreqHz * pitchRatio);
    const sourceAmp = normalizeZero(1 / h ** 0.72);
    const formantTilt = 0.75 + (safeFormant / 100) * 0.35;
    const ampScale =
      params.algorithm === "phase_vocoder_locked"
        ? 0.95 + 0.05 * Math.cos(h)
        : 0.9 + 0.1 * (1 / Math.sqrt(h));
    const targetAmp = clampFinite(
      sourceAmp * (1 - safeDryWet + safeDryWet * formantTilt * ampScale),
      0.05,
      1.0,
      sourceAmp,
    );
    harmonics.push({
      harmonicIndex: h,
      sourceFreqHz,
      targetFreqHz,
      sourceAmp,
      targetAmp,
    });
  }

  return {
    sourceEnvelope,
    processedEnvelope,
    sourceSigned,
    processedSigned,
    segments,
    harmonics,
    metrics: {
      outputDurationSec,
      baseOutputDurationSec,
      totalCents,
      pitchRatio,
      shiftedRefFreqHz,
      minLocalSpeedRate: normalizeZero(minLocalSpeedRate),
      maxLocalSpeedRate: normalizeZero(maxLocalSpeedRate),
      transientPreservationPct: normalizeZero(transientPreservationPct),
      stereoCoherencePct: normalizeZero(stereoCoherencePct),
      estimatedPeak,
      clippingRisk,
      isIdentity,
    },
    maxWaveformDelta: normalizeZero(maxWaveformDelta),
  };
}

// ---------------------------------------------------------------------------
// Security & Sanitization (Single-pass regexes, zero double-escaping)
// ---------------------------------------------------------------------------

const PATH_AND_URL_REGEX =
  /(https?:\/\/[^\s"'<>]+)|(file:\/\/(?:localhost)?\/[^\s"'<>]+|\/(?:Users|home|etc|var|tmp|opt|mnt|Volumes)\/[^\s"'<>]+|[A-Za-z]:[\\/][^\s"'<>]+|\\\\[A-Za-z0-9_.-]+[\\/][^\s"'<>]+)/g;

export function stripLocalAbsolutePaths(text: string): string {
  return text.replace(PATH_AND_URL_REGEX, (match, httpUrl?: string) => {
    if (httpUrl) return httpUrl;
    return match ? "[ローカルパス除外]" : "";
  });
}

function isInvisibleLeadingChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  // IMPORTANT: Do NOT skip '\t' (0x09) or '\r' (0x0d) so leading invisible chars
  // followed by '\t'/'\r' are caught as formula-injection risk.
  if (ch === "\t" || ch === "\r") return false;
  return (
    ch === " " ||
    ch === "\n" ||
    ch === "\u00a0" ||
    ch === "\u3000" ||
    ch === "\ufeff" ||
    (c >= 0x200b && c <= 0x200d) ||
    c <= 0x1f ||
    (c >= 0x7f && c <= 0x9f)
  );
}

const STRICT_PURE_NEGATIVE_RE = /^-\d+(?:\.\d+)?$/;

export function sanitizeCsvCell(value: unknown): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "—";
    return String(normalizeZero(value));
  }
  const raw = typeof value === "string" ? value : String(value ?? "");
  const stripped = stripLocalAbsolutePaths(raw.replaceAll("\ufeff", ""));
  if (STRICT_PURE_NEGATIVE_RE.test(stripped)) {
    return stripped;
  }

  let start = 0;
  while (start < stripped.length && isInvisibleLeadingChar(stripped[start])) {
    start += 1;
  }
  const firstVisible = start < stripped.length ? stripped[start] : "";
  const firstRaw = stripped.length > 0 ? stripped[0] : "";
  const isFormulaRisk =
    firstVisible === "=" ||
    firstVisible === "+" ||
    firstVisible === "-" ||
    firstVisible === "@" ||
    firstVisible === "|" ||
    firstVisible === "\t" ||
    firstVisible === "\r" ||
    firstRaw === "\t" ||
    firstRaw === "\r" ||
    firstRaw === "=" ||
    firstRaw === "+" ||
    firstRaw === "-" ||
    firstRaw === "@" ||
    firstRaw === "|";

  const safe = isFormulaRisk ? `'${stripped}` : stripped;
  if (
    safe.includes(",") ||
    safe.includes('"') ||
    safe.includes("\n") ||
    safe.includes("\r") ||
    isFormulaRisk
  ) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

function stripMdInvisibleChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200d) || c === 0xfeff) {
      continue;
    }
    out += input[i];
  }
  return out;
}
const MD_ESCAPE_RE = /[\\|<>[\]()\x60*_]/g;

export function sanitizeMarkdownText(value: unknown): string {
  if (typeof value === "number") {
    return formatFiniteOrDash(value, 2);
  }
  const raw = typeof value === "string" ? value : String(value ?? "");
  // 1. Strip local paths first
  let text = stripLocalAbsolutePaths(raw);
  // 2. Normalize newlines to space
  text = text.replace(/[\r\n]+/g, " ");
  // 3. Block dangerous schemes even with invisible characters interspersed
  const compact = stripMdInvisibleChars(text);
  if (/(?:javascript|data|vbscript|file)\s*:/i.test(compact)) {
    text = compact.replace(/(?:javascript|data|vbscript|file)\s*:/gi, "[危険スキーム除外]:");
  } else {
    text = compact;
  }
  // 4. Single-pass Markdown escaping (no double escaping)
  return text.replace(MD_ESCAPE_RE, (ch) => `\\${ch}`);
}

export function sanitizeXmlText(value: unknown): string {
  const raw = typeof value === "string" ? value : String(value ?? "");
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) {
      cleaned += raw[i];
    }
  }
  return stripLocalAbsolutePaths(cleaned)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

// ---------------------------------------------------------------------------
// Strict iterative O(N) JSON scanner (runs BEFORE JSON.parse)
// ---------------------------------------------------------------------------

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function scanStrictJson(raw: string, limits?: StrictJsonScanLimits): StrictJsonScanResult {
  const maxBytes = limits?.maxBytes ?? MAX_ELASTIC_PACK_BYTES;
  const maxNodes = limits?.maxNodes ?? MAX_ELASTIC_PACK_NODES;
  const maxDepth = limits?.maxDepth ?? MAX_ELASTIC_JSON_DEPTH;

  if (typeof raw !== "string") {
    return {
      ok: false,
      byteLength: 0,
      nodeCount: 0,
      maxDepth: 0,
      error: "JSON が文字列ではありません。",
    };
  }
  const byteLength = getElasticUtf8ByteLength(raw);
  if (byteLength === 0) {
    return { ok: false, byteLength: 0, nodeCount: 0, maxDepth: 0, error: "JSON データが空です。" };
  }
  if (byteLength > maxBytes) {
    return {
      ok: false,
      byteLength,
      nodeCount: 0,
      maxDepth: 0,
      error: `JSON サイズ上限（${maxBytes} B）を超えています（${byteLength} B）。`,
    };
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    return {
      ok: false,
      byteLength,
      nodeCount: 0,
      maxDepth: 0,
      error: "先頭 BOM 付き JSON は受け付けません。",
    };
  }

  let pos = 0;
  const len = raw.length;
  let nodeCount = 0;
  let peakDepth = 0;

  const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
  const skipWs = () => {
    while (pos < len && isWs(raw.charCodeAt(pos))) pos += 1;
  };
  const fail = (error: string): StrictJsonScanResult => ({
    ok: false,
    byteLength,
    nodeCount,
    maxDepth: peakDepth,
    error,
  });

  const parseHex4 = (): number | null => {
    if (pos + 4 > len) return null;
    let val = 0;
    for (let i = 0; i < 4; i += 1) {
      const code = raw.charCodeAt(pos + i);
      let digit = -1;
      if (code >= 0x30 && code <= 0x39) digit = code - 0x30;
      else if (code >= 0x41 && code <= 0x46) digit = code - 0x41 + 10;
      else if (code >= 0x61 && code <= 0x66) digit = code - 0x61 + 10;
      else return null;
      val = (val << 4) | digit;
    }
    pos += 4;
    return val;
  };

  const scanString = (isKey: boolean): { ok: boolean; value: string; error: string | null } => {
    if (raw.charCodeAt(pos) !== 0x22)
      return { ok: false, value: "", error: "文字列開始引用符がありません。" };
    pos += 1;
    let out = "";
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return { ok: true, value: out, error: null };
      }
      if (c < 0x20) {
        return { ok: false, value: "", error: "文字列内に生の制御文字が含まれています。" };
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        if (pos + 1 >= len)
          return { ok: false, value: "", error: "孤立サロゲートが含まれています。" };
        const next = raw.charCodeAt(pos + 1);
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, value: "", error: "孤立サロゲートが含まれています。" };
        }
        out += raw[pos] + raw[pos + 1];
        pos += 2;
        continue;
      }
      if (c >= 0xdc00 && c <= 0xdfff) {
        return { ok: false, value: "", error: "孤立サロゲートが含まれています。" };
      }
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len)
          return { ok: false, value: "", error: "エスケープが途中で終了しています。" };
        const esc = raw.charCodeAt(pos);
        pos += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62 || esc === 0x66 || esc === 0x6e || esc === 0x72 || esc === 0x74) {
          if (isKey) {
            return { ok: false, value: "", error: "キー内に制御文字エスケープが含まれています。" };
          }
          if (esc === 0x62) out += "\b";
          else if (esc === 0x66) out += "\f";
          else if (esc === 0x6e) out += "\n";
          else if (esc === 0x72) out += "\r";
          else out += "\t";
        } else if (esc === 0x75) {
          const codeUnit = parseHex4();
          if (codeUnit === null)
            return { ok: false, value: "", error: "不正な \\u エスケープです。" };
          if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
            if (raw.charCodeAt(pos) !== 0x5c || raw.charCodeAt(pos + 1) !== 0x75) {
              return { ok: false, value: "", error: "孤立上位サロゲートエスケープです。" };
            }
            pos += 2;
            const low = parseHex4();
            if (low === null || low < 0xdc00 || low > 0xdfff) {
              return { ok: false, value: "", error: "不正なサロゲートペアエスケープです。" };
            }
            out += String.fromCharCode(codeUnit, low);
          } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
            return { ok: false, value: "", error: "孤立下位サロゲートエスケープです。" };
          } else {
            if (
              isKey &&
              (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f) || codeUnit === 0xfeff)
            ) {
              return { ok: false, value: "", error: "キー内に制御文字が含まれています。" };
            }
            out += String.fromCharCode(codeUnit);
          }
        } else {
          return { ok: false, value: "", error: "未定義のエスケープ文字が含まれています。" };
        }
        continue;
      }
      if (isKey && (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0xfeff)) {
        return { ok: false, value: "", error: "キー内に制御文字が含まれています。" };
      }
      out += raw[pos];
      pos += 1;
    }
    return { ok: false, value: "", error: "文字列が閉じられていません。" };
  };

  const scanNumber = (): string | null => {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2b) return "先頭 '+' 付き数値は許可されません。";
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) return "数値が不正です。";
    const first = raw.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
      if (pos < len) {
        const next = raw.charCodeAt(pos);
        if (next >= 0x30 && next <= 0x39) return "先頭ゼロ付き数値は許可されません。";
      }
    } else if (first >= 0x31 && first <= 0x39) {
      pos += 1;
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    } else {
      return "数値が不正です。";
    }
    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        return "小数部が不正です。";
      }
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    }
    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) {
        pos += 1;
      }
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        return "指数部が不正です。";
      }
      while (pos < len) {
        const d = raw.charCodeAt(pos);
        if (d >= 0x30 && d <= 0x39) pos += 1;
        else break;
      }
    }
    const token = raw.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return "有限範囲外の数値（オーバーフロー）は許可されません。";
    }
    return null;
  };

  type Frame =
    | {
        kind: "obj";
        state: "first_or_end" | "key" | "colon" | "val" | "comma_or_end";
        keys: Set<string>;
      }
    | { kind: "arr"; state: "first_or_end" | "val" | "comma_or_end" };

  const stack: Frame[] = [];
  let expectValue = true;
  let rootDone = false;

  while (true) {
    skipWs();
    if (expectValue) {
      if (pos >= len) return fail("値が途中で終了しています。");
      nodeCount += 1;
      if (nodeCount > maxNodes) {
        return fail(`JSON ノード数上限（${maxNodes}）を超えています。`);
      }
      const ch = raw.charCodeAt(pos);
      if (ch === 0x7b) {
        if (stack.length + 1 > maxDepth) {
          return fail(`JSON ネスト深さ上限（${maxDepth}）を超えています。`);
        }
        pos += 1;
        stack.push({ kind: "obj", state: "first_or_end", keys: new Set() });
        if (stack.length > peakDepth) peakDepth = stack.length;
        expectValue = false;
        continue;
      }
      if (ch === 0x5b) {
        if (stack.length + 1 > maxDepth) {
          return fail(`JSON ネスト深さ上限（${maxDepth}）を超えています。`);
        }
        pos += 1;
        stack.push({ kind: "arr", state: "first_or_end" });
        if (stack.length > peakDepth) peakDepth = stack.length;
        expectValue = false;
        continue;
      }
      if (ch === 0x22) {
        const s = scanString(false);
        if (!s.ok) return fail(s.error ?? "文字列が不正です。");
      } else if (ch === 0x74) {
        if (raw.slice(pos, pos + 4) !== "true") return fail("不正なトークンです。");
        pos += 4;
      } else if (ch === 0x66) {
        if (raw.slice(pos, pos + 5) !== "false") return fail("不正なトークンです。");
        pos += 5;
      } else if (ch === 0x6e) {
        if (raw.slice(pos, pos + 4) !== "null") return fail("不正なトークンです。");
        pos += 4;
      } else if (ch === 0x2d || ch === 0x2b || (ch >= 0x30 && ch <= 0x39)) {
        const err = scanNumber();
        if (err) return fail(err);
      } else {
        return fail("不正な JSON 値です。");
      }
      expectValue = false;
      if (stack.length === 0) {
        rootDone = true;
        break;
      }
      const parent = stack[stack.length - 1];
      parent.state = "comma_or_end";
      continue;
    }

    if (stack.length === 0) {
      rootDone = true;
      break;
    }

    const frame = stack[stack.length - 1];
    if (pos >= len) return fail("閉じ括弧が不足しています。");
    const ch = raw.charCodeAt(pos);

    if (frame.kind === "arr") {
      if (frame.state === "first_or_end") {
        if (ch === 0x5d) {
          pos += 1;
          stack.pop();
          if (stack.length === 0) {
            rootDone = true;
            break;
          }
          stack[stack.length - 1].state = "comma_or_end";
        } else {
          expectValue = true;
        }
      } else if (frame.state === "comma_or_end") {
        if (ch === 0x2c) {
          pos += 1;
          skipWs();
          if (pos < len && raw.charCodeAt(pos) === 0x5d) {
            return fail("末尾カンマは許可されません。");
          }
          frame.state = "val";
          expectValue = true;
        } else if (ch === 0x5d) {
          pos += 1;
          stack.pop();
          if (stack.length === 0) {
            rootDone = true;
            break;
          }
          stack[stack.length - 1].state = "comma_or_end";
        } else {
          return fail("配列要素の区切りが不正です。");
        }
      }
    } else {
      if (frame.state === "first_or_end") {
        if (ch === 0x7d) {
          pos += 1;
          stack.pop();
          if (stack.length === 0) {
            rootDone = true;
            break;
          }
          stack[stack.length - 1].state = "comma_or_end";
        } else {
          frame.state = "key";
        }
      } else if (frame.state === "key") {
        if (ch !== 0x22) return fail("オブジェクトのキーは文字列である必要があります。");
        const k = scanString(true);
        if (!k.ok) return fail(k.error ?? "キー文字列が不正です。");
        if (FORBIDDEN_JSON_KEYS.has(k.value)) {
          return fail(`危険なキー「${k.value}」は受け付けません。`);
        }
        if (frame.keys.has(k.value)) {
          return fail(`重複キー「${k.value}」が検出されました。`);
        }
        frame.keys.add(k.value);
        frame.state = "colon";
      } else if (frame.state === "colon") {
        if (ch !== 0x3a) return fail("キーの後にコロンがありません。");
        pos += 1;
        frame.state = "val";
        expectValue = true;
      } else if (frame.state === "comma_or_end") {
        if (ch === 0x2c) {
          pos += 1;
          skipWs();
          if (pos < len && raw.charCodeAt(pos) === 0x7d) {
            return fail("末尾カンマは許可されません。");
          }
          frame.state = "key";
        } else if (ch === 0x7d) {
          pos += 1;
          stack.pop();
          if (stack.length === 0) {
            rootDone = true;
            break;
          }
          stack[stack.length - 1].state = "comma_or_end";
        } else {
          return fail("オブジェクト要素の区切りが不正です。");
        }
      }
    }
  }

  skipWs();
  if (!rootDone || pos !== len) {
    return fail("単一ルートの後ろに余分なデータがあります。");
  }

  return { ok: true, byteLength, nodeCount, maxDepth: peakDepth, error: null };
}

// ---------------------------------------------------------------------------
// Exporters (CSV / Markdown / SVG)
// ---------------------------------------------------------------------------

export function getElasticSvgPalette(theme: "dark" | "light"): ElasticSvgPalette {
  if (theme === "light") {
    return {
      bg: "#f6f8fb",
      surface: "#ffffff",
      border: "#cbd5e1",
      text: "#0f172a",
      muted: "#475569",
      sourceWave: "#64748b",
      processedWave: "#1d4ed8",
      marker: "#b45309",
      warn: "#991b1b",
    };
  }
  return {
    bg: "#141518",
    surface: "#1e2024",
    border: "#343841",
    text: "#e6e8ec",
    muted: "#939aa9",
    sourceWave: "#939aa9",
    processedWave: "#4b8df8",
    marker: "#d9a441",
    warn: "#e05a5a",
  };
}

function resolveHexColor(candidate: string | undefined, fallback: string): string {
  if (typeof candidate === "string" && /^#[0-9a-fA-F]{3,8}$/.test(candidate.trim())) {
    return candidate.trim();
  }
  return fallback;
}

export function exportElasticReportCsv(
  params: ElasticWavePitchParams,
  result: ElasticComparisonResult,
  scopeKey: string,
): string {
  const rows: unknown[][] = [
    ["項目", "値", "補足"],
    ["前提", ELASTIC_SIMULATION_LABEL, "フロントエンド可視化"],
    ["スコープ", scopeKey, "分離キー"],
    ["見本", params.presetId, "用途別プリセット"],
    [
      "処理方式",
      params.algorithm === "wsola" ? "WSOLA（声向け）" : "位相ロック周波数解析（音楽向け）",
      params.algorithm,
    ],
    ["元尺(秒)", params.sourceDurationSec, "0.5〜3600"],
    ["再生速度倍率", params.timeStretchRatio, ">1.0 で尺短縮 / <1.0 で尺延長"],
    ["出力尺(秒)", Number(result.metrics.outputDurationSec.toFixed(4)), "マーカー反映後"],
    ["半音移調", params.pitchShiftSemitones, "-24〜24"],
    ["セント微調整", params.fineCents, "-50〜50"],
    ["総セント差", result.metrics.totalCents, "st*100 + cents"],
    ["音程倍率", Number(result.metrics.pitchRatio.toFixed(5)), "2^(cents/1200)"],
    ["基準440Hz移調先(Hz)", Number(result.metrics.shiftedRefFreqHz.toFixed(2)), "440 * 音程倍率"],
    ["最小局所速度倍率", Number(result.metrics.minLocalSpeedRate.toFixed(3)), "Δsource/Δtarget"],
    ["最大局所速度倍率", Number(result.metrics.maxLocalSpeedRate.toFixed(3)), "Δsource/Δtarget"],
    [
      "トランジェント保護度(%)",
      Number(result.metrics.transientPreservationPct.toFixed(1)),
      "推定値",
    ],
    [
      "ステレオ定位保持度(%)",
      Number(result.metrics.stereoCoherencePct.toFixed(1)),
      params.stereoCoherenceMode,
    ],
    [
      "クリッピング危険",
      result.metrics.clippingRisk ? "危険あり" : "問題なし",
      `ピーク推定 ${formatFiniteOrDash(result.metrics.estimatedPeak, 2)}`,
    ],
    ["窓サイズ", params.windowSize, "1024/2048/4096"],
    ["Dry/Wet(%)", params.dryWetPct, "原音/処理後ミックス"],
  ];

  for (const m of params.warpMarkers) {
    rows.push([
      `マーカー:${m.label || m.id}`,
      `${formatFiniteOrDash(m.sourceTimeSec, 3)}s -> ${formatFiniteOrDash(m.targetTimeSec, 3)}s`,
      m.locked ? "ロック中" : "編集可",
    ]);
  }

  return `\uFEFF${rows.map((r) => r.map((c) => sanitizeCsvCell(c)).join(",")).join("\n")}`;
}

export function exportElasticReportMarkdown(
  params: ElasticWavePitchParams,
  result: ElasticComparisonResult,
  scopeKey: string,
): string {
  const m = result.metrics;
  const lines = [
    "# 波形伸縮・音程スタジオ 検品レポート",
    "",
    `- 前提: ${sanitizeMarkdownText(ELASTIC_SIMULATION_LABEL)}`,
    `- スコープ: ${sanitizeMarkdownText(scopeKey)}`,
    `- 見本: ${sanitizeMarkdownText(params.presetId)}`,
    `- 処理方式: ${sanitizeMarkdownText(params.algorithm === "wsola" ? "WSOLA（波形類似重ね合わせ）" : "位相ロック周波数解析")}`,
    `- 再生速度倍率: ${formatFiniteOrDash(params.timeStretchRatio, 2)}x（>1.0 で尺短縮 / <1.0 で尺延長）`,
    `- 元尺 / 出力尺: ${formatFiniteOrDash(params.sourceDurationSec, 2)} 秒 / ${formatFiniteOrDash(m.outputDurationSec, 2)} 秒`,
    `- 音程移調: ${formatFiniteOrDash(params.pitchShiftSemitones, 1)} 半音 / ${formatFiniteOrDash(params.fineCents, 0)} セント（総 ${formatFiniteOrDash(m.totalCents, 0)} セント・倍率 ${formatFiniteOrDash(m.pitchRatio, 3)}x）`,
    `- 440Hz 基準移調先: ${formatFiniteOrDash(m.shiftedRefFreqHz, 2)} Hz`,
    `- 局所速度倍率（最小 / 最大）: ${formatFiniteOrDash(m.minLocalSpeedRate, 2)}x / ${formatFiniteOrDash(m.maxLocalSpeedRate, 2)}x`,
    `- トランジェント保護度: ${formatFiniteOrDash(m.transientPreservationPct, 1)}%`,
    `- ステレオ定位保持度: ${formatFiniteOrDash(m.stereoCoherencePct, 1)}%`,
    `- クリッピング危険: ${m.clippingRisk ? "あり" : "なし"}（推定ピーク ${formatFiniteOrDash(m.estimatedPeak, 2)}）`,
    "",
    "## ワープマーカー",
    "",
    "| 識別子 | ラベル | 元時刻(秒) | 先時刻(秒) | 状態 |",
    "| :--- | :--- | ---: | ---: | :--- |",
  ];

  if (params.warpMarkers.length === 0) {
    lines.push("| — | なし | — | — | 等倍写像 |");
  } else {
    for (const mk of params.warpMarkers) {
      lines.push(
        `| ${sanitizeMarkdownText(mk.id)} | ${sanitizeMarkdownText(mk.label)} | ${formatFiniteOrDash(mk.sourceTimeSec, 3)} | ${formatFiniteOrDash(mk.targetTimeSec, 3)} | ${mk.locked ? "ロック中" : "編集可"} |`,
      );
    }
  }
  return lines.join("\n");
}

export function exportElasticReportSvg(
  params: ElasticWavePitchParams,
  result: ElasticComparisonResult,
  scopeKey: string,
  theme: "dark" | "light" = "dark",
  paletteOverride?: Partial<ElasticSvgPalette>,
): string {
  const base = getElasticSvgPalette(theme);
  const p: ElasticSvgPalette = {
    bg: resolveHexColor(paletteOverride?.bg, base.bg),
    surface: resolveHexColor(paletteOverride?.surface, base.surface),
    border: resolveHexColor(paletteOverride?.border, base.border),
    text: resolveHexColor(paletteOverride?.text, base.text),
    muted: resolveHexColor(paletteOverride?.muted, base.muted),
    sourceWave: resolveHexColor(paletteOverride?.sourceWave, base.sourceWave),
    processedWave: resolveHexColor(paletteOverride?.processedWave, base.processedWave),
    marker: resolveHexColor(paletteOverride?.marker, base.marker),
    warn: resolveHexColor(paletteOverride?.warn, base.warn),
  };

  const w = 720;
  const h = 300;
  const padX = 24;
  const plotW = w - padX * 2;
  const midY = 112;
  const ampH = 54;

  const toPoly = (samples: readonly number[], baseline: number, scale: number) =>
    samples
      .map((v, i) => {
        const x = padX + (i / Math.max(1, samples.length - 1)) * plotW;
        const y = baseline - clampFinite(v, -1, 1, 0) * scale;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  const srcPoly = toPoly(result.sourceSigned, midY, ampH);
  const dstPoly = toPoly(result.processedSigned, midY, ampH);

  const markerLines = params.warpMarkers
    .map((mk) => {
      const x =
        padX +
        clampFinite(mk.sourceTimeSec / Math.max(0.5, params.sourceDurationSec), 0, 1, 0) * plotW;
      return `<line x1="${x.toFixed(1)}" y1="54" x2="${x.toFixed(1)}" y2="170" stroke="${p.marker}" stroke-width="1.5" stroke-dasharray="3 2" />`;
    })
    .join("");

  const maxFreq = Math.max(
    1000,
    ...result.harmonics.map((pt) => pt.targetFreqHz),
    ...result.harmonics.map((pt) => pt.sourceFreqHz),
  );
  const hBaseY = 268;
  const hPlotH = 62;
  const harmonicBars = result.harmonics
    .map((pt, i) => {
      const groupX = padX + (i / result.harmonics.length) * plotW + 10;
      const sx = groupX;
      const sh = clampFinite(pt.sourceAmp, 0, 1, 0) * hPlotH;
      const dx = groupX + 14;
      const dh = clampFinite(pt.targetAmp, 0, 1, 0) * hPlotH;
      return (
        `<rect x="${sx.toFixed(1)}" y="${(hBaseY - sh).toFixed(1)}" width="10" height="${sh.toFixed(1)}" fill="${p.sourceWave}" />` +
        `<rect x="${dx.toFixed(1)}" y="${(hBaseY - dh).toFixed(1)}" width="10" height="${dh.toFixed(1)}" fill="${p.processedWave}" />` +
        `<text x="${(groupX + 11).toFixed(1)}" y="${(hBaseY + 14).toFixed(1)}" fill="${p.muted}" font-size="10" text-anchor="middle">H${pt.harmonicIndex}</text>`
      );
    })
    .join("");

  const title = sanitizeXmlText(
    `波形伸縮・音程比較 (${scopeKey}) / ${formatFiniteOrDash(params.timeStretchRatio, 2)}x / ${formatFiniteOrDash(result.metrics.totalCents, 0)} cents`,
  );
  const notice = sanitizeXmlText(ELASTIC_SIMULATION_LABEL);
  const summary = sanitizeXmlText(
    `出力尺 ${formatFiniteOrDash(result.metrics.outputDurationSec, 2)}s / 440Hz->${formatFiniteOrDash(result.metrics.shiftedRefFreqHz, 1)}Hz / 最大基準${formatFiniteOrDash(maxFreq, 0)}Hz`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${p.bg}" />`,
    `<rect x="12" y="12" width="${w - 24}" height="${h - 24}" rx="4" fill="${p.surface}" stroke="${p.border}" />`,
    `<text x="${padX}" y="34" fill="${p.text}" font-size="12" font-family="sans-serif" font-weight="600">${title}</text>`,
    `<text x="${w - padX}" y="34" fill="${p.muted}" font-size="10" font-family="sans-serif" text-anchor="end">${notice}</text>`,
    `<line x1="${padX}" y1="${midY}" x2="${w - padX}" y2="${midY}" stroke="${p.border}" />`,
    `<polyline points="${srcPoly}" fill="none" stroke="${p.sourceWave}" stroke-width="1.2" />`,
    `<polyline points="${dstPoly}" fill="none" stroke="${p.processedWave}" stroke-width="1.6" />`,
    markerLines,
    `<text x="${padX}" y="192" fill="${p.muted}" font-size="10" font-family="sans-serif">${summary}</text>`,
    harmonicBars,
    `</svg>`,
  ].join("");
}
