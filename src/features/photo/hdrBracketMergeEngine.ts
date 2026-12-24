/**
 * Pure 32-bit Multi-Exposure Bracket HDR Merge, Mertens Exposure Fusion,
 * Tone Compression (ACES Filmic / Reinhard Extended), Motion Deghosting &
 * Halo Risk Preflight Engine (Issue #1387).
 *
 * ZERO-RUST front-end domain module.
 */

export const HDR_MERGE_FORMAT = "shitateya.hdrBracketMerge";
export const HDR_MERGE_SCHEMA_VERSION = 1;

export const HDR_SINGLE_MAX_UTF8_BYTES = 1_048_576; // 1 MiB
export const HDR_SINGLE_MAX_NODES = 10_000;
export const HDR_STORAGE_MAX_UTF8_BYTES = 4_194_304; // 4 MiB
export const HDR_STORAGE_MAX_NODES = 100_000;
export const HDR_MAX_DEPTH = 16;

export const HDR_EV_STEP_MIN = 0.5;
export const HDR_EV_STEP_MAX = 3.0;
export const HDR_EV_GAP_THRESHOLD = 2.5;
export const HDR_SENSOR_STOPS_MIN = 8.0;
export const HDR_SENSOR_STOPS_MAX = 14.0;
export const HDR_WHITE_POINT_MIN = 1.5;
export const HDR_WHITE_POINT_MAX = 16.0;
export const HDR_WEIGHT_MIN = 0.0;
export const HDR_WEIGHT_MAX = 2.0;
export const HDR_LOCAL_CONTRAST_MIN = 0.0;
export const HDR_LOCAL_CONTRAST_MAX = 1.5;
export const HDR_PCT_MIN = 0;
export const HDR_PCT_MAX = 100;
export const HDR_LABEL_MAX_CHARS = 64;

export const HDR_CURVE_SVG_WIDTH = 340;
export const HDR_CURVE_SVG_HEIGHT = 176;
export const HDR_AUDIT_SVG_WIDTH = 340;
export const HDR_AUDIT_SVG_HEIGHT = 152;

export const HDR_THRESHOLD_GHOST_WARN = 10;
export const HDR_THRESHOLD_GHOST_FAIL = 25;
export const HDR_THRESHOLD_HALO_WARN = 20;
export const HDR_THRESHOLD_HALO_FAIL = 45;
export const HDR_THRESHOLD_CLIP_WARN = 5;
export const HDR_THRESHOLD_CLIP_FAIL = 15;
export const HDR_THRESHOLD_CRUSH_WARN = 8;
export const HDR_THRESHOLD_CRUSH_FAIL = 20;

export type HdrBracketCount = 3 | 5;
export type HdrToneMapMode = "aces_filmic" | "reinhard_extended" | "mertens_fusion";
export type HdrAuditStatus = "pass" | "warn" | "fail";
export type HdrSampleId =
  | "arch_interior_3ev_pass"
  | "sunset_landscape_5ev_pass"
  | "night_city_reinhard_pass"
  | "moving_crowd_deghost_pass"
  | "overcooked_halo_warn"
  | "severe_ghost_clip_fail";

export interface HdrBracketMergeConfig {
  readonly sampleId: HdrSampleId;
  readonly jobLabel: string;
  readonly bracketCount: HdrBracketCount;
  readonly evStep: number;
  readonly baseSensorStops: number;
  readonly toneMapMode: HdrToneMapMode;
  readonly whitePointLinear: number;
  readonly contrastWeight: number;
  readonly saturationWeight: number;
  readonly wellExposedWeight: number;
  readonly localContrastStrength: number;
  readonly shadowLiftPct: number;
  readonly highlightRollOffPct: number;
  readonly sceneMotionLevelPct: number;
  readonly deghostStrengthPct: number;
}

export interface HdrSampleSpec {
  readonly id: HdrSampleId;
  readonly label: string;
  readonly summary: string;
  readonly config: HdrBracketMergeConfig;
}

export interface HdrCurveSample {
  readonly inputLinear: number;
  readonly inputStops: number;
  readonly outputSdr: number;
  readonly rawToneMap: number;
}

export interface HdrBracketProfile {
  readonly index: number;
  readonly evOffset: number;
  readonly label: string;
  readonly peakLinear: number;
  readonly weights: readonly number[];
}

export interface HdrEvaluation {
  readonly evOffsets: readonly number[];
  readonly evSpanStops: number;
  readonly mergedDynamicRangeStops: number;
  readonly evSpanGaps: number;
  readonly curve: readonly HdrCurveSample[];
  readonly bracketProfiles: readonly HdrBracketProfile[];
  readonly residualGhostPct: number;
  readonly haloRiskPct: number;
  readonly highlightClipPct: number;
  readonly shadowCrushPct: number;
  readonly darkOutputAt005: number;
  readonly brightOutputAt12: number;
  readonly status: HdrAuditStatus;
  readonly reasons: readonly string[];
}

export const HDR_POLLUTED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

const QUARANTINED_KEY = "__quarantined";

export function isHdrPollutedKey(key: string): boolean {
  return HDR_POLLUTED_KEYS.has(key);
}

export const HDR_TONE_MAP_OPTIONS: readonly {
  readonly id: HdrToneMapMode;
  readonly label: string;
  readonly shortLabel: string;
}[] = Object.freeze([
  { id: "aces_filmic", label: "ACES Filmic 圧縮", shortLabel: "ACES Filmic" },
  { id: "reinhard_extended", label: "拡張 Reinhard 圧縮", shortLabel: "Reinhard Ext." },
  { id: "mertens_fusion", label: "Mertens 直接露光融合", shortLabel: "Mertens 融合" },
]);

export const HDR_SAMPLES: readonly HdrSampleSpec[] = Object.freeze([
  {
    id: "arch_interior_3ev_pass",
    label: "建築内観 3枚 ±2EV (ACES)",
    summary: "窓外の青空と室内暗部を自然に収める静止画 3 枚構成",
    config: {
      sampleId: "arch_interior_3ev_pass",
      jobLabel: "建築内観_南窓_3EV",
      bracketCount: 3,
      evStep: 2.0,
      baseSensorStops: 12.0,
      toneMapMode: "aces_filmic",
      whitePointLinear: 6.0,
      contrastWeight: 1.0,
      saturationWeight: 1.0,
      wellExposedWeight: 1.0,
      localContrastStrength: 0.35,
      shadowLiftPct: 35,
      highlightRollOffPct: 75,
      sceneMotionLevelPct: 0,
      deghostStrengthPct: 50,
    },
  },
  {
    id: "sunset_landscape_5ev_pass",
    label: "風景逆光 5枚 ±1.5EV (Mertens)",
    summary: "夕陽の雲階調と手前の森林を 5 枚露光融合でなめらかに再現",
    config: {
      sampleId: "sunset_landscape_5ev_pass",
      jobLabel: "夕景逆光_山稜_5EV",
      bracketCount: 5,
      evStep: 1.5,
      baseSensorStops: 12.0,
      toneMapMode: "mertens_fusion",
      whitePointLinear: 8.0,
      contrastWeight: 1.0,
      saturationWeight: 1.0,
      wellExposedWeight: 1.2,
      localContrastStrength: 0.3,
      shadowLiftPct: 40,
      highlightRollOffPct: 60,
      sceneMotionLevelPct: 10,
      deghostStrengthPct: 70,
    },
  },
  {
    id: "night_city_reinhard_pass",
    label: "夜景都市 3枚 ±2EV (Reinhard)",
    summary: "街灯の白飛びを抑えつつ夜空の階調を残す拡張 Reinhard 設定",
    config: {
      sampleId: "night_city_reinhard_pass",
      jobLabel: "都市夜景_展望_3EV",
      bracketCount: 3,
      evStep: 2.0,
      baseSensorStops: 11.5,
      toneMapMode: "reinhard_extended",
      whitePointLinear: 5.5,
      contrastWeight: 0.9,
      saturationWeight: 1.1,
      wellExposedWeight: 1.0,
      localContrastStrength: 0.3,
      shadowLiftPct: 45,
      highlightRollOffPct: 65,
      sceneMotionLevelPct: 15,
      deghostStrengthPct: 75,
    },
  },
  {
    id: "moving_crowd_deghost_pass",
    label: "歩行者動体あり＋除去85%",
    summary: "5 枚ブラケットに強度の動体ゴースト除去を適用した安全構成",
    config: {
      sampleId: "moving_crowd_deghost_pass",
      jobLabel: "交差点_歩行者除去_85",
      bracketCount: 5,
      evStep: 1.5,
      baseSensorStops: 12.0,
      toneMapMode: "aces_filmic",
      whitePointLinear: 6.0,
      contrastWeight: 1.0,
      saturationWeight: 1.0,
      wellExposedWeight: 1.1,
      localContrastStrength: 0.35,
      shadowLiftPct: 35,
      highlightRollOffPct: 70,
      sceneMotionLevelPct: 55,
      deghostStrengthPct: 85,
    },
  },
  {
    id: "overcooked_halo_warn",
    label: "警告見本: 過剰強調＋大段差",
    summary: "局所コントラスト強め・2.8EV 段差欠落の警告検出テスト",
    config: {
      sampleId: "overcooked_halo_warn",
      jobLabel: "警告検証_過剰局所コントラスト",
      bracketCount: 3,
      evStep: 2.8,
      baseSensorStops: 10.5,
      toneMapMode: "aces_filmic",
      whitePointLinear: 6.0,
      contrastWeight: 1.4,
      saturationWeight: 1.2,
      wellExposedWeight: 0.8,
      localContrastStrength: 1.05,
      shadowLiftPct: 25,
      highlightRollOffPct: 25,
      sceneMotionLevelPct: 15,
      deghostStrengthPct: 20,
    },
  },
  {
    id: "severe_ghost_clip_fail",
    label: "不合格見本: 高動体・未除去破綻",
    summary: "高動体・除去 0%・過剰強調・白飛び破綻の不合格検出テスト",
    config: {
      sampleId: "severe_ghost_clip_fail",
      jobLabel: "不合格検証_二重像白飛び破綻",
      bracketCount: 5,
      evStep: 3.0,
      baseSensorStops: 9.0,
      toneMapMode: "reinhard_extended",
      whitePointLinear: 1.5,
      contrastWeight: 1.8,
      saturationWeight: 1.5,
      wellExposedWeight: 0.4,
      localContrastStrength: 1.45,
      shadowLiftPct: 0,
      highlightRollOffPct: 0,
      sceneMotionLevelPct: 85,
      deghostStrengthPct: 0,
    },
  },
]);

export function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return normalizeZero(Math.min(max, Math.max(min, n)));
}

export function roundTo(n: number, digits = 2): number {
  if (!Number.isFinite(n)) return 0;
  const p = 10 ** digits;
  return normalizeZero(Math.round(n * p) / p);
}

export function getHdrSampleSpec(id: HdrSampleId): HdrSampleSpec {
  return HDR_SAMPLES.find((s) => s.id === id) ?? HDR_SAMPLES[0];
}

export function cloneHdrConfig(cfg: HdrBracketMergeConfig): HdrBracketMergeConfig {
  return {
    sampleId: cfg.sampleId,
    jobLabel: cfg.jobLabel,
    bracketCount: cfg.bracketCount,
    evStep: normalizeZero(cfg.evStep),
    baseSensorStops: normalizeZero(cfg.baseSensorStops),
    toneMapMode: cfg.toneMapMode,
    whitePointLinear: normalizeZero(cfg.whitePointLinear),
    contrastWeight: normalizeZero(cfg.contrastWeight),
    saturationWeight: normalizeZero(cfg.saturationWeight),
    wellExposedWeight: normalizeZero(cfg.wellExposedWeight),
    localContrastStrength: normalizeZero(cfg.localContrastStrength),
    shadowLiftPct: normalizeZero(cfg.shadowLiftPct),
    highlightRollOffPct: normalizeZero(cfg.highlightRollOffPct),
    sceneMotionLevelPct: normalizeZero(cfg.sceneMotionLevelPct),
    deghostStrengthPct: normalizeZero(cfg.deghostStrengthPct),
  };
}

export function createDefaultHdrConfig(): HdrBracketMergeConfig {
  return cloneHdrConfig(HDR_SAMPLES[0].config);
}

export function areHdrConfigsEqual(a: HdrBracketMergeConfig, b: HdrBracketMergeConfig): boolean {
  return (
    a.sampleId === b.sampleId &&
    a.jobLabel === b.jobLabel &&
    a.bracketCount === b.bracketCount &&
    a.evStep === b.evStep &&
    a.baseSensorStops === b.baseSensorStops &&
    a.toneMapMode === b.toneMapMode &&
    a.whitePointLinear === b.whitePointLinear &&
    a.contrastWeight === b.contrastWeight &&
    a.saturationWeight === b.saturationWeight &&
    a.wellExposedWeight === b.wellExposedWeight &&
    a.localContrastStrength === b.localContrastStrength &&
    a.shadowLiftPct === b.shadowLiftPct &&
    a.highlightRollOffPct === b.highlightRollOffPct &&
    a.sceneMotionLevelPct === b.sceneMotionLevelPct &&
    a.deghostStrengthPct === b.deghostStrengthPct
  );
}

export function isValidHdrBracketCount(v: unknown): v is HdrBracketCount {
  return v === 3 || v === 5;
}

export function isValidHdrToneMapMode(v: unknown): v is HdrToneMapMode {
  return v === "aces_filmic" || v === "reinhard_extended" || v === "mertens_fusion";
}

export function isValidHdrSampleId(v: unknown): v is HdrSampleId {
  return HDR_SAMPLES.some((s) => s.id === v);
}

export function hasControlOrLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function validateHdrJobLabel(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "案件ラベルは文字列で指定してください。" };
  }
  if (hasControlOrLoneSurrogate(raw)) {
    return { ok: false, error: "案件ラベルに制御文字または孤立サロゲートは使用できません。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "案件ラベルを入力してください。" };
  }
  if (Array.from(trimmed).length > HDR_LABEL_MAX_CHARS) {
    return {
      ok: false,
      error: `案件ラベルは ${HDR_LABEL_MAX_CHARS} 文字以内で入力してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function computeBracketOffsets(bracketCount: HdrBracketCount, evStep: number): number[] {
  const step = normalizeZero(evStep);
  if (bracketCount === 5) {
    return [normalizeZero(-2 * step), normalizeZero(-step), 0, step, normalizeZero(2 * step)];
  }
  return [normalizeZero(-step), 0, step];
}

export function computeMergedDynamicRangeStops(
  baseSensorStops: number,
  bracketCount: HdrBracketCount,
  evStep: number,
): number {
  return normalizeZero(baseSensorStops + (bracketCount - 1) * evStep);
}

/**
 * ACES Filmic rational approximation (Narkowicz), strictly clamped to [0, 1].
 */
export function evaluateAcesFilmic(xLinear: number): number {
  const x = Math.max(0, xLinear);
  const num = x * (2.51 * x + 0.03);
  const den = x * (2.43 * x + 0.59) + 0.14;
  if (!Number.isFinite(den) || den <= 0) return 0;
  return clamp(num / den, 0, 1);
}

/**
 * Extended Reinhard operator with tunable white point L_white, clamped to [0, 1].
 */
export function evaluateReinhardExtended(xLinear: number, whitePointLinear: number): number {
  const x = Math.max(0, xLinear);
  const wp = Math.max(HDR_WHITE_POINT_MIN, whitePointLinear);
  const wpSq = wp * wp;
  const val = (x * (1 + x / wpSq)) / (1 + x);
  return clamp(val, 0, 1);
}

/**
 * Mertens Gaussian well-exposedness weight: exp(-(L - 0.5)^2 / (2 * 0.2^2)).
 */
export function computeMertensWellExposedWeight(luminance01: number): number {
  const l = clamp(luminance01, 0, 1);
  const d = l - 0.5;
  return Math.exp(-(d * d) / (2 * 0.2 * 0.2));
}

export function computeMertensWeight(
  luminance01: number,
  contrastWeight: number,
  saturationWeight: number,
  wellExposedWeight: number,
): number {
  const wSum = contrastWeight + saturationWeight + wellExposedWeight;
  if (!Number.isFinite(wSum) || wSum <= 0) {
    // Safe fallback when all 3 weights are 0: uniform finite weight (no 0/0 NaN)
    return 1;
  }
  const l = clamp(luminance01, 0, 1);
  const wC = Math.max(1e-4, clamp(4 * l * (1 - l), 0, 1));
  const wS = Math.max(1e-4, clamp(Math.sin(l * Math.PI) * 0.85 + 0.15, 0, 1));
  const wE = Math.max(1e-4, computeMertensWellExposedWeight(l));
  const raw = wC ** contrastWeight * wS ** saturationWeight * wE ** wellExposedWeight;
  return Number.isFinite(raw) && raw > 0 ? raw : 1e-4;
}

function evaluateMertensRawPoint(
  xLinear: number,
  evOffsets: readonly number[],
  contrastWeight: number,
  saturationWeight: number,
  wellExposedWeight: number,
): number {
  const x = Math.max(0, xLinear);
  let weightedSum = 0;
  let totalWeight = 0;
  for (const ev of evOffsets) {
    const exposed = x * 2 ** ev;
    const lum = exposed <= 0 ? 0 : exposed / (1 + exposed);
    const w = computeMertensWeight(lum, contrastWeight, saturationWeight, wellExposedWeight);
    weightedSum += w * lum;
    totalWeight += w;
  }
  if (totalWeight <= 0 || !Number.isFinite(weightedSum / totalWeight)) {
    return clamp(x / (1 + x), 0, 1);
  }
  return clamp(weightedSum / totalWeight, 0, 1);
}

/**
 * Applies monotonic shadow lift and highlight roll-off to a tone-mapped SDR value in [0, 1].
 * Derivatives are strictly positive on [0, 1] for all parameter values in [0, 100].
 */
function applyShadowAndHighlightShaping(
  yRaw: number,
  shadowLiftPct: number,
  highlightRollOffPct: number,
): number {
  const y0 = clamp(yRaw, 0, 1);
  const liftA = clamp(shadowLiftPct / 100, 0, 1) * 0.22;
  // f(y) = y + a * (1 - y) * exp(-3y), f'(0) = 1 - 4a >= 0.12 > 0
  const lifted = clamp(y0 + liftA * (1 - y0) * Math.exp(-3 * y0), 0, 1);
  const rollK = clamp(highlightRollOffPct / 100, 0, 1) * 0.28;
  // g(y) = y / (1 + k * y^2), g'(y) = (1 - k*y^2)/(1 + k*y^2)^2 > 0 on [0,1]
  return clamp(lifted / (1 + rollK * lifted * lifted), 0, 1);
}

export function evaluateHdrBracketMerge(cfg: HdrBracketMergeConfig): HdrEvaluation {
  const evOffsets = computeBracketOffsets(cfg.bracketCount, cfg.evStep);
  const evSpanStops = normalizeZero((cfg.bracketCount - 1) * cfg.evStep);
  const mergedDynamicRangeStops = computeMergedDynamicRangeStops(
    cfg.baseSensorStops,
    cfg.bracketCount,
    cfg.evStep,
  );
  const evSpanGaps = cfg.evStep > HDR_EV_GAP_THRESHOLD ? cfg.bracketCount - 1 : 0;

  // Build 65-point linear curve spanning 0..16 linear (including key anchors 0.05 and 12.0)
  const inputs: number[] = [];
  for (let i = 0; i <= 64; i += 1) {
    inputs.push((i / 64) * 16);
  }
  const curve: HdrCurveSample[] = [];
  let prevRaw = 0;
  for (const x of inputs) {
    let raw = 0;
    if (cfg.toneMapMode === "aces_filmic") {
      raw = evaluateAcesFilmic(x);
    } else if (cfg.toneMapMode === "reinhard_extended") {
      raw = evaluateReinhardExtended(x, cfg.whitePointLinear);
    } else {
      raw = evaluateMertensRawPoint(
        x,
        evOffsets,
        cfg.contrastWeight,
        cfg.saturationWeight,
        cfg.wellExposedWeight,
      );
    }
    // Enforce strict monotone non-decreasing envelope across input domain
    const monoRaw = Math.max(prevRaw, clamp(raw, 0, 1));
    prevRaw = monoRaw;
    const outputSdr = applyShadowAndHighlightShaping(
      monoRaw,
      cfg.shadowLiftPct,
      cfg.highlightRollOffPct,
    );
    curve.push({
      inputLinear: roundTo(x, 3),
      inputStops: roundTo(x <= 1e-4 ? -4 : Math.log2(x), 3),
      rawToneMap: roundTo(monoRaw, 4),
      outputSdr: roundTo(outputSdr, 4),
    });
  }

  // Per-bracket normalized Gaussian well-exposedness profile along linear 0..16
  const bracketProfiles: HdrBracketProfile[] = evOffsets.map((ev, index) => {
    const weights = inputs.map((x) => {
      const exposed = x * 2 ** ev;
      const lum = exposed <= 0 ? 0 : exposed / (1 + exposed);
      return roundTo(computeMertensWellExposedWeight(lum), 4);
    });
    const sign = ev > 0 ? `+${ev.toFixed(1)}` : ev.toFixed(1);
    return {
      index,
      evOffset: ev,
      label: `${sign} EV`,
      peakLinear: roundTo(2 ** -ev, 3),
      weights,
    };
  });

  // Evaluate reference dark & bright anchor outputs for shadow/highlight audit
  const evalAt = (x: number): number => {
    let raw = 0;
    if (cfg.toneMapMode === "aces_filmic") raw = evaluateAcesFilmic(x);
    else if (cfg.toneMapMode === "reinhard_extended")
      raw = evaluateReinhardExtended(x, cfg.whitePointLinear);
    else
      raw = evaluateMertensRawPoint(
        x,
        evOffsets,
        cfg.contrastWeight,
        cfg.saturationWeight,
        cfg.wellExposedWeight,
      );
    return applyShadowAndHighlightShaping(raw, cfg.shadowLiftPct, cfg.highlightRollOffPct);
  };
  const darkOutputAt005 = roundTo(evalAt(0.05), 4);
  const brightOutputAt12 = roundTo(evalAt(12.0), 4);

  // Motion deghosting: strictly 0 when sceneMotionLevelPct === 0,
  // normalized so worst-case (motion=100, 5 brackets, 3.0EV, deghost=0) stays <= 100%,
  // ensuring strictly decreasing residualGhostPct for ALL deghostStrengthPct in 0..100.
  const bracketFactor = cfg.bracketCount === 5 ? 1.12 : 1.0;
  const stepFactor = 1 + Math.max(0, cfg.evStep - 1.5) * 0.08;
  const maxRawFactor = 1.12 * (1 + (HDR_EV_STEP_MAX - 1.5) * 0.08);
  const normalizedMotionFactor = (bracketFactor * stepFactor) / maxRawFactor;
  const residualGhostPct =
    cfg.sceneMotionLevelPct <= 0
      ? 0
      : roundTo(
          clamp(
            cfg.sceneMotionLevelPct * (1 - cfg.deghostStrengthPct / 100) * normalizedMotionFactor,
            0,
            100,
          ),
          2,
        );

  // Halo risk: strictly non-decreasing (and increases sharply) with localContrastStrength.
  const gapBonus = evSpanGaps > 0 ? 4.5 * (cfg.evStep - HDR_EV_GAP_THRESHOLD) : 0;
  const contrastFactor =
    cfg.toneMapMode === "mertens_fusion" ? 1 + (cfg.contrastWeight - 1) * 0.12 : 1;
  const haloRiskPct = roundTo(
    clamp(
      (cfg.localContrastStrength * 26 + cfg.localContrastStrength * cfg.localContrastStrength * 7) *
        Math.max(0.85, contrastFactor) +
        gapBonus,
      0,
      100,
    ),
    2,
  );

  // Highlight clipping risk: decreases monotonically with highlightRollOffPct & merged DR.
  const wpClipPressure =
    cfg.toneMapMode === "reinhard_extended"
      ? Math.max(0, (4.0 - cfg.whitePointLinear) * 4.2)
      : cfg.toneMapMode === "aces_filmic"
        ? 1.5
        : 0.8;
  const highlightClipPct = roundTo(
    clamp(
      brightOutputAt12 * 14 +
        wpClipPressure -
        (cfg.highlightRollOffPct / 100) * 11 -
        Math.max(0, mergedDynamicRangeStops - 14) * 0.45,
      0,
      100,
    ),
    2,
  );

  // Shadow crush risk: decreases monotonically with shadowLiftPct & merged DR.
  const shadowCrushPct = roundTo(
    clamp(
      (1 - darkOutputAt005) * 12 -
        (cfg.shadowLiftPct / 100) * 8.5 -
        Math.max(0, mergedDynamicRangeStops - 13) * 0.45 +
        (cfg.localContrastStrength > 0.8 ? (cfg.localContrastStrength - 0.8) * 6 : 0),
      0,
      100,
    ),
    2,
  );

  const reasons: string[] = [];
  let status: HdrAuditStatus = "pass";

  if (residualGhostPct >= HDR_THRESHOLD_GHOST_FAIL) {
    status = "fail";
    reasons.push(
      `動体ゴースト残存率が危険水準（${residualGhostPct.toFixed(1)}% >= ${HDR_THRESHOLD_GHOST_FAIL}%）`,
    );
  }
  if (haloRiskPct >= HDR_THRESHOLD_HALO_FAIL) {
    status = "fail";
    reasons.push(
      `縁ハロ危険度が危険水準（${haloRiskPct.toFixed(1)}% >= ${HDR_THRESHOLD_HALO_FAIL}%）`,
    );
  }
  if (highlightClipPct >= HDR_THRESHOLD_CLIP_FAIL) {
    status = "fail";
    reasons.push(
      `ハイライト白飛び率が危険水準（${highlightClipPct.toFixed(1)}% >= ${HDR_THRESHOLD_CLIP_FAIL}%）`,
    );
  }
  if (shadowCrushPct >= HDR_THRESHOLD_CRUSH_FAIL) {
    status = "fail";
    reasons.push(
      `暗部潰れ率が危険水準（${shadowCrushPct.toFixed(1)}% >= ${HDR_THRESHOLD_CRUSH_FAIL}%）`,
    );
  }

  if (status !== "fail") {
    if (residualGhostPct >= HDR_THRESHOLD_GHOST_WARN) {
      status = "warn";
      reasons.push(
        `動体ゴースト残存に注意（${residualGhostPct.toFixed(1)}% >= ${HDR_THRESHOLD_GHOST_WARN}%）`,
      );
    }
    if (haloRiskPct >= HDR_THRESHOLD_HALO_WARN) {
      status = "warn";
      reasons.push(
        `局所コントラストによる縁ハロに注意（${haloRiskPct.toFixed(1)}% >= ${HDR_THRESHOLD_HALO_WARN}%）`,
      );
    }
    if (highlightClipPct >= HDR_THRESHOLD_CLIP_WARN) {
      status = "warn";
      reasons.push(
        `ハイライト白飛びに注意（${highlightClipPct.toFixed(1)}% >= ${HDR_THRESHOLD_CLIP_WARN}%）`,
      );
    }
    if (shadowCrushPct >= HDR_THRESHOLD_CRUSH_WARN) {
      status = "warn";
      reasons.push(
        `暗部潰れに注意（${shadowCrushPct.toFixed(1)}% >= ${HDR_THRESHOLD_CRUSH_WARN}%）`,
      );
    }
    if (evSpanGaps > 0) {
      status = "warn";
      reasons.push(
        `露出段差 ${cfg.evStep.toFixed(1)} EV は 2.5 EV を超えるため中間情報欠落の恐れがあります（${evSpanGaps} 区間）`,
      );
    }
  }

  if (reasons.length === 0) {
    reasons.push("すべての品質指標（ゴースト・ハロ・白飛び・暗部潰れ・段差被覆）が基準内です。");
  }

  return {
    evOffsets,
    evSpanStops,
    mergedDynamicRangeStops,
    evSpanGaps,
    curve,
    bracketProfiles,
    residualGhostPct,
    haloRiskPct,
    highlightClipPct,
    shadowCrushPct,
    darkOutputAt005,
    brightOutputAt12,
    status,
    reasons,
  };
}

// =============================================================================
// Strict UTF-8 Byte Measurement & Non-Recursive JSON Scanner
// =============================================================================

export function measureUtf8Bytes(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export interface JsonScanLimits {
  readonly maxUtf8Bytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly allowQuarantinedKey?: boolean;
}

export type StrictJsonParseResult =
  | {
      readonly ok: true;
      readonly value: unknown;
      readonly nodes: number;
      readonly utf8Bytes: number;
    }
  | { readonly ok: false; readonly error: string };

/**
 * Iterative (non-recursive) strict JSON scanner:
 * - UTF-8 byte budget enforced BEFORE stripping a single leading BOM
 * - Rejects BOM-only, double BOM, raw/escaped \uFEFF inside strings/keys
 * - Depth counted on container entry only (depth 16 w/ leaf accepted, 17 rejected, unclosed over-depth rejected immediately)
 * - Max nodes enforced (10,000 pack / 100,000 storage)
 * - Rejects object-key short escapes (\b/\f/\n/\r/\t) & value \b/\f (value \n/\r/\t allowed to decode)
 * - Rejects raw & \uXXXX C0/C1 controls (0x00..0x1F, 0x7F..0x9F), \uFEFF, lone surrogates
 * - Rejects duplicate decoded keys, polluted keys 6 (incl. \uXXXX), __quarantined (unless internal storage)
 * - Rejects non-finite numbers (1e309 / -1e309), trailing commas, trailing garbage
 */
export function scanAndParseStrictHdrJson(
  raw: string,
  limits: JsonScanLimits,
): StrictJsonParseResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSONデータは文字列である必要があります。" };
  }
  if (raw.length === 0) {
    return { ok: false, error: "JSONデータが空です。" };
  }
  const utf8Bytes = measureUtf8Bytes(raw);
  if (utf8Bytes > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSONサイズが上限（${limits.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }

  let scanSrc = raw;
  if (scanSrc.charCodeAt(0) === 0xfeff) {
    scanSrc = scanSrc.slice(1);
    if (scanSrc.length === 0) {
      return { ok: false, error: "JSONデータが空（BOMのみ）です。" };
    }
    if (scanSrc.charCodeAt(0) === 0xfeff) {
      return { ok: false, error: "二重BOMは許可されていません。" };
    }
  }

  const allowQuarantinedKey = limits.allowQuarantinedKey === true;
  let pos = 0;
  let nodes = 0;
  const len = scanSrc.length;

  function skipWs(): void {
    while (pos < len) {
      const ch = scanSrc.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) pos += 1;
      else break;
    }
  }

  function bumpNode(): string | null {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSONの要素数が上限（${limits.maxNodes.toLocaleString("en-US")}）を超えています。`;
    }
    return null;
  }

  function scanString(isKey: boolean): { ok: true; value: string } | { ok: false; error: string } {
    if (scanSrc.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符が不足しています。" };
    }
    pos += 1;
    const out: string[] = [];
    while (pos < len) {
      const ch = scanSrc.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        const decoded = out.join("");
        if (isKey) {
          if (isHdrPollutedKey(decoded)) {
            return { ok: false, error: `禁止されたキー「${decoded}」が含まれています。` };
          }
          if (!allowQuarantinedKey && decoded === QUARANTINED_KEY) {
            return { ok: false, error: `予約キー「${decoded}」は取り込めません。` };
          }
        }
        return { ok: true, value: decoded };
      }
      if (ch <= 0x1f || (ch >= 0x7f && ch <= 0x9f) || ch === 0xfeff) {
        return { ok: false, error: "文字列内に禁止された制御文字が含まれています。" };
      }
      if (ch >= 0xd800 && ch <= 0xdbff) {
        const next = pos + 1 < len ? scanSrc.charCodeAt(pos + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          out.push(scanSrc.slice(pos, pos + 2));
          pos += 2;
          continue;
        }
        return { ok: false, error: "文字列内に孤立サロゲートが含まれています。" };
      }
      if (ch >= 0xdc00 && ch <= 0xdfff) {
        return { ok: false, error: "文字列内に孤立サロゲートが含まれています。" };
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) {
          return { ok: false, error: "エスケープシーケンスが途中で終了しています。" };
        }
        const esc = scanSrc.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22:
            out.push('"');
            break;
          case 0x5c:
            out.push("\\");
            break;
          case 0x2f:
            out.push("/");
            break;
          case 0x62:
          case 0x66:
            return { ok: false, error: "制御文字短縮エスケープ（\\b/\\f）は禁止されています。" };
          case 0x6e:
          case 0x72:
          case 0x74:
            if (isKey) {
              return { ok: false, error: "オブジェクトキー内の短縮エスケープは禁止されています。" };
            }
            if (esc === 0x6e) out.push("\n");
            else if (esc === 0x72) out.push("\r");
            else out.push("\t");
            break;
          case 0x75: {
            if (pos + 4 > len) {
              return { ok: false, error: "\\u エスケープが4桁未満です。" };
            }
            const hex = scanSrc.slice(pos, pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              return { ok: false, error: "\\u エスケープに不正な16進文字があります。" };
            }
            const code = Number.parseInt(hex, 16);
            pos += 4;
            if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
              return { ok: false, error: "文字列内に禁止された制御文字が含まれています。" };
            }
            if (code >= 0xd800 && code <= 0xdbff) {
              if (
                pos + 6 <= len &&
                scanSrc.charCodeAt(pos) === 0x5c &&
                scanSrc.charCodeAt(pos + 1) === 0x75
              ) {
                const hex2 = scanSrc.slice(pos + 2, pos + 6);
                if (/^[0-9a-fA-F]{4}$/.test(hex2)) {
                  const low = Number.parseInt(hex2, 16);
                  if (low >= 0xdc00 && low <= 0xdfff) {
                    out.push(String.fromCharCode(code, low));
                    pos += 6;
                    break;
                  }
                }
              }
              return { ok: false, error: "\\u エスケープの孤立サロゲートは許可されていません。" };
            }
            if (code >= 0xdc00 && code <= 0xdfff) {
              return { ok: false, error: "\\u エスケープの孤立サロゲートは許可されていません。" };
            }
            out.push(String.fromCharCode(code));
            break;
          }
          default:
            return { ok: false, error: "不正なエスケープ文字が含まれています。" };
        }
      } else {
        out.push(scanSrc[pos]);
        pos += 1;
      }
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  }

  function scanNumber(): { ok: true; value: number } | { ok: false; error: string } {
    const start = pos;
    if (scanSrc.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) return { ok: false, error: "数値が途中で終了しています。" };
    if (scanSrc.charCodeAt(pos) === 0x30) {
      pos += 1;
    } else if (scanSrc.charCodeAt(pos) >= 0x31 && scanSrc.charCodeAt(pos) <= 0x39) {
      while (pos < len && scanSrc.charCodeAt(pos) >= 0x30 && scanSrc.charCodeAt(pos) <= 0x39)
        pos += 1;
    } else {
      return { ok: false, error: "数値の書式が不正です。" };
    }
    if (pos < len && scanSrc.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || scanSrc.charCodeAt(pos) < 0x30 || scanSrc.charCodeAt(pos) > 0x39) {
        return { ok: false, error: "小数部の数字が不足しています。" };
      }
      while (pos < len && scanSrc.charCodeAt(pos) >= 0x30 && scanSrc.charCodeAt(pos) <= 0x39)
        pos += 1;
    }
    if (pos < len && (scanSrc.charCodeAt(pos) === 0x65 || scanSrc.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (scanSrc.charCodeAt(pos) === 0x2b || scanSrc.charCodeAt(pos) === 0x2d))
        pos += 1;
      if (pos >= len || scanSrc.charCodeAt(pos) < 0x30 || scanSrc.charCodeAt(pos) > 0x39) {
        return { ok: false, error: "指数部の数字が不足しています。" };
      }
      while (pos < len && scanSrc.charCodeAt(pos) >= 0x30 && scanSrc.charCodeAt(pos) <= 0x39)
        pos += 1;
    }
    const token = scanSrc.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: "非有限の数値は許可されていません。" };
    }
    return { ok: true, value: normalizeZero(num) };
  }

  type Frame =
    | {
        kind: "object";
        obj: Record<string, unknown>;
        seenKeys: Set<string>;
        pendingKey: string | null;
        expectValue: boolean;
        expectCommaOrEnd: boolean;
        first: boolean;
      }
    | {
        kind: "array";
        arr: unknown[];
        expectCommaOrEnd: boolean;
        first: boolean;
      };

  const stack: Frame[] = [];
  let rootValue: unknown;
  let hasRoot = false;

  function attachValue(val: unknown): void {
    if (stack.length === 0) {
      rootValue = val;
      hasRoot = true;
      return;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      if (top.pendingKey !== null) {
        top.obj[top.pendingKey] = val;
        top.pendingKey = null;
      }
      top.expectValue = false;
      top.expectCommaOrEnd = true;
    } else {
      top.arr.push(val);
      top.expectCommaOrEnd = true;
    }
  }

  function parseSingleValue(): { ok: true } | { ok: false; error: string } {
    skipWs();
    if (pos >= len) return { ok: false, error: "JSON値が途中で終了しています。" };
    const ch = scanSrc.charCodeAt(pos);

    if (ch === 0x7b) {
      if (stack.length + 1 > limits.maxDepth) {
        return { ok: false, error: `JSONのネスト深さが上限（${limits.maxDepth}）を超えています。` };
      }
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        seenKeys: new Set(),
        pendingKey: null,
        expectValue: false,
        expectCommaOrEnd: false,
        first: true,
      });
      return { ok: true };
    }

    if (ch === 0x5b) {
      if (stack.length + 1 > limits.maxDepth) {
        return { ok: false, error: `JSONのネスト深さが上限（${limits.maxDepth}）を超えています。` };
      }
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 1;
      stack.push({
        kind: "array",
        arr: [],
        expectCommaOrEnd: false,
        first: true,
      });
      return { ok: true };
    }

    if (ch === 0x22) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      const strRes = scanString(false);
      if (!strRes.ok) return strRes;
      attachValue(strRes.value);
      return { ok: true };
    }

    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      const numRes = scanNumber();
      if (!numRes.ok) return numRes;
      attachValue(numRes.value);
      return { ok: true };
    }

    if (scanSrc.startsWith("true", pos)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 4;
      attachValue(true);
      return { ok: true };
    }
    if (scanSrc.startsWith("false", pos)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 5;
      attachValue(false);
      return { ok: true };
    }
    if (scanSrc.startsWith("null", pos)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 4;
      attachValue(null);
      return { ok: true };
    }
    return { ok: false, error: "不正なJSONトークンが含まれています。" };
  }

  const firstRes = parseSingleValue();
  if (!firstRes.ok) return firstRes;

  while (stack.length > 0) {
    const top = stack[stack.length - 1];
    skipWs();
    if (pos >= len) {
      return {
        ok: false,
        error:
          top.kind === "object"
            ? "オブジェクトが閉じられていません。"
            : "配列が閉じられていません。",
      };
    }

    if (top.kind === "object") {
      if (top.expectCommaOrEnd) {
        const sep = scanSrc.charCodeAt(pos);
        if (sep === 0x7d) {
          pos += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        if (sep !== 0x2c) {
          return { ok: false, error: "オブジェクト区切りのカンマが不正です。" };
        }
        pos += 1;
        skipWs();
        if (pos < len && scanSrc.charCodeAt(pos) === 0x7d) {
          return { ok: false, error: "末尾カンマは許可されていません。" };
        }
        top.expectCommaOrEnd = false;
        top.first = false;
      }

      if (!top.expectValue) {
        if (top.first && scanSrc.charCodeAt(pos) === 0x7d) {
          pos += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        const keyRes = scanString(true);
        if (!keyRes.ok) return keyRes;
        if (top.seenKeys.has(keyRes.value)) {
          return { ok: false, error: `重複キー「${keyRes.value}」が検出されました。` };
        }
        top.seenKeys.add(keyRes.value);
        skipWs();
        if (pos >= len || scanSrc.charCodeAt(pos) !== 0x3a) {
          return { ok: false, error: "オブジェクトキー後のコロンが不足しています。" };
        }
        pos += 1;
        top.pendingKey = keyRes.value;
        top.expectValue = true;
        top.first = false;
      }

      const vRes = parseSingleValue();
      if (!vRes.ok) return vRes;
    } else {
      if (top.expectCommaOrEnd) {
        const sep = scanSrc.charCodeAt(pos);
        if (sep === 0x5d) {
          pos += 1;
          stack.pop();
          attachValue(top.arr);
          continue;
        }
        if (sep !== 0x2c) {
          return { ok: false, error: "配列区切りのカンマが不正です。" };
        }
        pos += 1;
        skipWs();
        if (pos < len && scanSrc.charCodeAt(pos) === 0x5d) {
          return { ok: false, error: "末尾カンマは許可されていません。" };
        }
        top.expectCommaOrEnd = false;
        top.first = false;
      }

      if (top.first && scanSrc.charCodeAt(pos) === 0x5d) {
        pos += 1;
        stack.pop();
        attachValue(top.arr);
        continue;
      }
      top.first = false;
      const vRes = parseSingleValue();
      if (!vRes.ok) return vRes;
    }
  }

  if (!hasRoot) {
    return { ok: false, error: "JSON値が空です。" };
  }
  skipWs();
  if (pos !== len) {
    return { ok: false, error: "JSONの末尾に余分な文字が含まれています。" };
  }
  return { ok: true, value: rootValue, nodes, utf8Bytes };
}

// =============================================================================
// Strict Config & Pack Validation
// =============================================================================

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const ALLOWED_CONFIG_KEYS = new Set([
  "sampleId",
  "jobLabel",
  "bracketCount",
  "evStep",
  "baseSensorStops",
  "toneMapMode",
  "whitePointLinear",
  "contrastWeight",
  "saturationWeight",
  "wellExposedWeight",
  "localContrastStrength",
  "shadowLiftPct",
  "highlightRollOffPct",
  "sceneMotionLevelPct",
  "deghostStrengthPct",
]);

const ALLOWED_PACK_KEYS = new Set(["format", "schemaVersion", "scopeLabel", "config"]);

function assertFiniteInRange(
  raw: unknown,
  min: number,
  max: number,
  label: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${label}は有限な数値である必要があります。` };
  }
  if (raw < min || raw > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(raw) };
}

export function validateHdrConfigStrict(
  raw: unknown,
):
  | { readonly ok: true; readonly config: HdrBracketMergeConfig }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "設定オブジェクトが不正です。" };
  }
  const keys = Object.keys(raw);
  for (const k of keys) {
    if (!ALLOWED_CONFIG_KEYS.has(k)) {
      return { ok: false, error: `未知の設定項目「${k}」が含まれています。` };
    }
  }
  for (const required of ALLOWED_CONFIG_KEYS) {
    if (!Object.hasOwn(raw, required)) {
      return { ok: false, error: `必須の設定項目「${required}」が不足しています。` };
    }
  }
  if (!isValidHdrSampleId(raw.sampleId)) {
    return { ok: false, error: "見本IDが不正です。" };
  }
  const labelRes = validateHdrJobLabel(raw.jobLabel);
  if (!labelRes.ok) return labelRes;
  if (!isValidHdrBracketCount(raw.bracketCount)) {
    return { ok: false, error: "ブラケット枚数は 3 または 5 を指定してください。" };
  }
  if (!isValidHdrToneMapMode(raw.toneMapMode)) {
    return { ok: false, error: "トーン圧縮方式が不正です。" };
  }

  const evStep = assertFiniteInRange(raw.evStep, HDR_EV_STEP_MIN, HDR_EV_STEP_MAX, "露出段差 (EV)");
  if (!evStep.ok) return evStep;
  const baseSensorStops = assertFiniteInRange(
    raw.baseSensorStops,
    HDR_SENSOR_STOPS_MIN,
    HDR_SENSOR_STOPS_MAX,
    "基準センサーラチチュード",
  );
  if (!baseSensorStops.ok) return baseSensorStops;
  const whitePointLinear = assertFiniteInRange(
    raw.whitePointLinear,
    HDR_WHITE_POINT_MIN,
    HDR_WHITE_POINT_MAX,
    "ホワイトポイント",
  );
  if (!whitePointLinear.ok) return whitePointLinear;
  const contrastWeight = assertFiniteInRange(
    raw.contrastWeight,
    HDR_WEIGHT_MIN,
    HDR_WEIGHT_MAX,
    "コントラスト重み",
  );
  if (!contrastWeight.ok) return contrastWeight;
  const saturationWeight = assertFiniteInRange(
    raw.saturationWeight,
    HDR_WEIGHT_MIN,
    HDR_WEIGHT_MAX,
    "彩度重み",
  );
  if (!saturationWeight.ok) return saturationWeight;
  const wellExposedWeight = assertFiniteInRange(
    raw.wellExposedWeight,
    HDR_WEIGHT_MIN,
    HDR_WEIGHT_MAX,
    "適正露光重み",
  );
  if (!wellExposedWeight.ok) return wellExposedWeight;
  const localContrastStrength = assertFiniteInRange(
    raw.localContrastStrength,
    HDR_LOCAL_CONTRAST_MIN,
    HDR_LOCAL_CONTRAST_MAX,
    "局所コントラスト",
  );
  if (!localContrastStrength.ok) return localContrastStrength;
  const shadowLiftPct = assertFiniteInRange(
    raw.shadowLiftPct,
    HDR_PCT_MIN,
    HDR_PCT_MAX,
    "シャドウ持ち上げ",
  );
  if (!shadowLiftPct.ok) return shadowLiftPct;
  const highlightRollOffPct = assertFiniteInRange(
    raw.highlightRollOffPct,
    HDR_PCT_MIN,
    HDR_PCT_MAX,
    "ハイライトロールオフ",
  );
  if (!highlightRollOffPct.ok) return highlightRollOffPct;
  const sceneMotionLevelPct = assertFiniteInRange(
    raw.sceneMotionLevelPct,
    HDR_PCT_MIN,
    HDR_PCT_MAX,
    "被写体動き量",
  );
  if (!sceneMotionLevelPct.ok) return sceneMotionLevelPct;
  const deghostStrengthPct = assertFiniteInRange(
    raw.deghostStrengthPct,
    HDR_PCT_MIN,
    HDR_PCT_MAX,
    "動体ゴースト除去強度",
  );
  if (!deghostStrengthPct.ok) return deghostStrengthPct;

  return {
    ok: true,
    config: {
      sampleId: raw.sampleId,
      jobLabel: labelRes.value,
      bracketCount: raw.bracketCount,
      evStep: evStep.value,
      baseSensorStops: baseSensorStops.value,
      toneMapMode: raw.toneMapMode,
      whitePointLinear: whitePointLinear.value,
      contrastWeight: contrastWeight.value,
      saturationWeight: saturationWeight.value,
      wellExposedWeight: wellExposedWeight.value,
      localContrastStrength: localContrastStrength.value,
      shadowLiftPct: shadowLiftPct.value,
      highlightRollOffPct: highlightRollOffPct.value,
      sceneMotionLevelPct: sceneMotionLevelPct.value,
      deghostStrengthPct: deghostStrengthPct.value,
    },
  };
}

export function importHdrPackJson(
  raw: string,
):
  | { readonly ok: true; readonly config: HdrBracketMergeConfig; readonly scopeLabel: string }
  | { readonly ok: false; readonly error: string } {
  const parsed = scanAndParseStrictHdrJson(raw, {
    maxUtf8Bytes: HDR_SINGLE_MAX_UTF8_BYTES,
    maxNodes: HDR_SINGLE_MAX_NODES,
    maxDepth: HDR_MAX_DEPTH,
    allowQuarantinedKey: false,
  });
  if (!parsed.ok) return parsed;
  if (!isPlainRecord(parsed.value)) {
    return { ok: false, error: "HDR合成パックのルートはオブジェクトである必要があります。" };
  }
  const root = parsed.value;
  for (const k of Object.keys(root)) {
    if (!ALLOWED_PACK_KEYS.has(k)) {
      return { ok: false, error: `未知のパック項目「${k}」が含まれています。` };
    }
  }
  if (
    !Object.hasOwn(root, "format") ||
    root.format !== HDR_MERGE_FORMAT ||
    !Object.hasOwn(root, "schemaVersion") ||
    root.schemaVersion !== HDR_MERGE_SCHEMA_VERSION ||
    !Object.hasOwn(root, "config")
  ) {
    return { ok: false, error: "HDR合成パックの形式またはスキーマバージョンが一致しません。" };
  }
  if (Object.hasOwn(root, "scopeLabel") && typeof root.scopeLabel !== "string") {
    return { ok: false, error: "scopeLabel は文字列である必要があります。" };
  }
  const cfgRes = validateHdrConfigStrict(root.config);
  if (!cfgRes.ok) return cfgRes;
  const scopeLabel = typeof root.scopeLabel === "string" ? stripHdrLocalPaths(root.scopeLabel) : "";
  return { ok: true, config: cfgRes.config, scopeLabel };
}

// =============================================================================
// Hardened 4-Format Exporters (JSON / CSV / Markdown / SVG)
// =============================================================================

const LOCAL_PATH_SINGLE_PASS_RE =
  /(https?:\/\/[^\s"'<>|)\]]+)|file:\/\/[^\s"'<>]*|\/(?:Users|home)\/[^\s"'<>|)\]]+|[A-Za-z]:[\\/][^\s"'<>|)\]]*/gi;

const PURE_NEGATIVE_NUMBER_RE = /^-(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function stripHdrLocalPaths(input: string): string {
  return input.replace(LOCAL_PATH_SINGLE_PASS_RE, (_match, httpUrl?: string) => {
    if (httpUrl) return httpUrl;
    return "[パス非表示]";
  });
}

function isCsvInvisibleSkipCode(code: number): boolean {
  // NEVER skip formula-triggering \t (0x09), \r (0x0d), or \n (0x0a)
  if (code === 0x09 || code === 0x0d || code === 0x0a) return false;
  return (
    code <= 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x3000 ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2060 && code <= 0x2069) ||
    code === 0xfeff
  );
}

function stripLeadingCsvInvisibles(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (isCsvInvisibleSkipCode(code)) idx += 1;
    else break;
  }
  return text.slice(idx);
}

export function escapeHdrCsvCell(raw: string | number): string {
  const strRaw =
    typeof raw === "number" ? (Number.isFinite(raw) ? String(normalizeZero(raw)) : "") : raw;
  // Strip local paths FIRST, then inspect formula prefix
  const cleaned = stripHdrLocalPaths(strRaw.replaceAll("\uFEFF", ""));
  let safe = cleaned;
  const isPureNegative = safe.length > 0 && safe[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(safe);
  if (!isPureNegative && safe.length > 0) {
    const afterInv = stripLeadingCsvInvisibles(safe);
    const trigger = afterInv[0] ?? "";
    const first = safe[0] ?? "";
    if (
      trigger === "=" ||
      trigger === "+" ||
      trigger === "-" ||
      trigger === "@" ||
      trigger === "\t" ||
      trigger === "\r" ||
      trigger === "\n" ||
      first === "=" ||
      first === "+" ||
      first === "-" ||
      first === "@" ||
      first === "\t" ||
      first === "\r" ||
      first === "\n"
    ) {
      safe = `'${safe}`;
    }
  }
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

function isMdInvisibleCode(code: number): boolean {
  return (
    code <= 0x0020 ||
    (code >= 0x007f && code <= 0x00a0) ||
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2069) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function stripMdInvisiblesAndLoneSurrogates(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (isMdInvisibleCode(code)) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input.slice(i, i + 2);
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += input[i];
  }
  return out;
}

const MD_ENTITY_RE = /&(amp|tab|newline|nbsp|colon);|&#x([0-9a-f]+);?|&#([0-9]+);?/gi;
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file):/i;
const MD_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  colon: ":",
});

function checkMdSchemeIterative(input: string): boolean {
  let current = input;
  let converged = false;
  for (let pass = 0; pass < 8; pass += 1) {
    const decoded = current.replace(
      MD_ENTITY_RE,
      (full, named?: string, hexStr?: string, decStr?: string) => {
        if (named) return MD_NAMED_ENTITIES[named.toLowerCase()] ?? "";
        if (hexStr) {
          const code = Number.parseInt(hexStr, 16);
          if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
          if (code >= 0xd800 && code <= 0xdfff) return "";
          return String.fromCodePoint(code);
        }
        if (decStr) {
          const code = Number.parseInt(decStr, 10);
          if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
          if (code >= 0xd800 && code <= 0xdfff) return "";
          return String.fromCodePoint(code);
        }
        return full;
      },
    );
    const stripped = stripMdInvisiblesAndLoneSurrogates(decoded);
    if (DANGEROUS_SCHEME_RE.test(stripped)) return false;
    if (stripped === current) {
      converged = true;
      break;
    }
    current = stripped;
  }
  return converged;
}

export function stripInvalidXmlControls(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xfeff ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += raw.slice(i, i + 2);
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += raw[i];
  }
  return out;
}

export function escapeHdrMarkdownText(raw: string): string {
  // 1) Strip local paths FIRST
  const pathClean = stripHdrLocalPaths(raw.replaceAll("\uFEFF", ""));
  // 2) Iterative entity decode + invisible removal (max 8 passes, fail-closed)
  if (!checkMdSchemeIterative(pathClean)) {
    return "[危険スキーム遮断]";
  }
  // 3) Neutralize code fences & line breaks
  const flat = stripInvalidXmlControls(pathClean)
    .replace(/`{3,}/g, "'''")
    .replace(/~{3,}/g, "'''")
    .replace(/[\r\n\t]+/g, " ");
  // 4) Single-pass escape preserving internal markers
  const escaped = flat.replace(
    /(\[パス非表示\]|\[危険スキーム遮断\])|([\\|<>[\]()`*_])/g,
    (_m, marker?: string, ch?: string) => (marker ? marker : `\\${ch ?? ""}`),
  );
  // 5) Final fail-closed re-check
  if (!checkMdSchemeIterative(escaped)) {
    return "[危険スキーム遮断]";
  }
  return escaped;
}

function formatMetricOrDash(value: number, suffix = "", digits = 1): string {
  if (!Number.isFinite(value)) return "—";
  return `${normalizeZero(value).toFixed(digits)}${suffix}`;
}

const SVG_FORBIDDEN_TOKEN_RE =
  /var\s*\(|url\s*\(|<\s*\/?\s*(?:script|clippath|foreignobject|iframe|object|embed|image|feimage)\b|\bon[a-z]+\s*=|\b(?:src|href|xlink:href|style)\s*=|(?:data|javascript|vbscript)\s*:/gi;

export function sanitizeHdrSvgLabel(raw: string): string {
  const pathClean = stripInvalidXmlControls(stripHdrLocalPaths(raw));
  const neutralized = pathClean.replace(SVG_FORBIDDEN_TOKEN_RE, "[除去]");
  return neutralized
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function toneModeLabel(mode: HdrToneMapMode): string {
  return HDR_TONE_MAP_OPTIONS.find((o) => o.id === mode)?.label ?? mode;
}

export function hdrStatusLabel(status: HdrAuditStatus): string {
  if (status === "pass") return "合格";
  if (status === "warn") return "警告";
  return "不合格";
}

function statusHex(status: HdrAuditStatus): string {
  if (status === "pass") return "#3FB97A";
  if (status === "warn") return "#D9A441";
  return "#E05A5A";
}

export function exportHdrMergeJson(cfg: HdrBracketMergeConfig, scopeLabel: string): string {
  return JSON.stringify(
    {
      format: HDR_MERGE_FORMAT,
      schemaVersion: HDR_MERGE_SCHEMA_VERSION,
      scopeLabel: stripHdrLocalPaths(stripInvalidXmlControls(scopeLabel)),
      config: cloneHdrConfig(cfg),
    },
    null,
    2,
  );
}

export function exportHdrMergeCsv(cfg: HdrBracketMergeConfig, scopeLabel: string): string {
  const ev = evaluateHdrBracketMerge(cfg);
  const header = [
    "scope",
    "job_label",
    "bracket_count",
    "ev_step",
    "ev_offset",
    "base_sensor_stops",
    "merged_dr_stops",
    "tone_map_mode",
    "white_point_linear",
    "contrast_weight",
    "saturation_weight",
    "well_exposed_weight",
    "local_contrast",
    "shadow_lift_pct",
    "highlight_rolloff_pct",
    "scene_motion_pct",
    "deghost_strength_pct",
    "residual_ghost_pct",
    "halo_risk_pct",
    "highlight_clip_pct",
    "shadow_crush_pct",
    "ev_span_gaps",
    "status",
  ].join(",");

  const rows = ev.evOffsets.map((offset) =>
    [
      escapeHdrCsvCell(scopeLabel),
      escapeHdrCsvCell(cfg.jobLabel),
      escapeHdrCsvCell(cfg.bracketCount),
      escapeHdrCsvCell(cfg.evStep),
      escapeHdrCsvCell(offset),
      escapeHdrCsvCell(cfg.baseSensorStops),
      escapeHdrCsvCell(ev.mergedDynamicRangeStops),
      escapeHdrCsvCell(cfg.toneMapMode),
      escapeHdrCsvCell(cfg.whitePointLinear),
      escapeHdrCsvCell(cfg.contrastWeight),
      escapeHdrCsvCell(cfg.saturationWeight),
      escapeHdrCsvCell(cfg.wellExposedWeight),
      escapeHdrCsvCell(cfg.localContrastStrength),
      escapeHdrCsvCell(cfg.shadowLiftPct),
      escapeHdrCsvCell(cfg.highlightRollOffPct),
      escapeHdrCsvCell(cfg.sceneMotionLevelPct),
      escapeHdrCsvCell(cfg.deghostStrengthPct),
      escapeHdrCsvCell(ev.residualGhostPct),
      escapeHdrCsvCell(ev.haloRiskPct),
      escapeHdrCsvCell(ev.highlightClipPct),
      escapeHdrCsvCell(ev.shadowCrushPct),
      escapeHdrCsvCell(ev.evSpanGaps),
      escapeHdrCsvCell(hdrStatusLabel(ev.status)),
    ].join(","),
  );

  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function exportHdrMergeMarkdown(cfg: HdrBracketMergeConfig, scopeLabel: string): string {
  const ev = evaluateHdrBracketMerge(cfg);
  const evListText = ev.evOffsets
    .map((o) => (o > 0 ? `+${o.toFixed(1)} EV` : `${o.toFixed(1)} EV`))
    .join(" / ");
  const lines = [
    `# HDR ブラケット合成・トーン圧縮仕様書 (${escapeHdrMarkdownText(scopeLabel)})`,
    "",
    `- 案件ラベル: ${escapeHdrMarkdownText(cfg.jobLabel)}`,
    `- 合成合否判定: ${escapeHdrMarkdownText(hdrStatusLabel(ev.status))}`,
    `- ブラケット構成: ${formatMetricOrDash(cfg.bracketCount, " 枚", 0)}（段差 ${formatMetricOrDash(cfg.evStep, " EV", 1)} / ${escapeHdrMarkdownText(evListText)}）`,
    `- 基準センサーラチチュード: ${formatMetricOrDash(cfg.baseSensorStops, " 段", 1)}`,
    `- 総合成ダイナミックレンジ: ${formatMetricOrDash(ev.mergedDynamicRangeStops, " 段", 1)}（段差欠落区間: ${formatMetricOrDash(ev.evSpanGaps, " 区間", 0)}）`,
    `- トーン圧縮方式: ${escapeHdrMarkdownText(toneModeLabel(cfg.toneMapMode))}`,
    `- ホワイトポイント (Reinhard): ${formatMetricOrDash(cfg.whitePointLinear, "", 2)}`,
    `- Mertens 融合重み: コントラスト ${formatMetricOrDash(cfg.contrastWeight, "", 2)} / 彩度 ${formatMetricOrDash(cfg.saturationWeight, "", 2)} / 適正露光 ${formatMetricOrDash(cfg.wellExposedWeight, "", 2)}`,
    `- 局所コントラスト: ${formatMetricOrDash(cfg.localContrastStrength, "", 2)} / シャドウ持ち上げ: ${formatMetricOrDash(cfg.shadowLiftPct, "%", 0)} / ハイライトロールオフ: ${formatMetricOrDash(cfg.highlightRollOffPct, "%", 0)}`,
    `- 被写体動き量: ${formatMetricOrDash(cfg.sceneMotionLevelPct, "%", 0)} / 動体ゴースト除去: ${formatMetricOrDash(cfg.deghostStrengthPct, "%", 0)}`,
    "",
    "| 監査項目 | 実測値 | 警告閾値 | 不合格閾値 |",
    "| --- | ---: | ---: | ---: |",
    `| 動体ゴースト残存率 | ${formatMetricOrDash(ev.residualGhostPct, "%", 2)} | ${HDR_THRESHOLD_GHOST_WARN}% | ${HDR_THRESHOLD_GHOST_FAIL}% |`,
    `| 縁ハロ危険度 | ${formatMetricOrDash(ev.haloRiskPct, "%", 2)} | ${HDR_THRESHOLD_HALO_WARN}% | ${HDR_THRESHOLD_HALO_FAIL}% |`,
    `| ハイライト白飛び率 | ${formatMetricOrDash(ev.highlightClipPct, "%", 2)} | ${HDR_THRESHOLD_CLIP_WARN}% | ${HDR_THRESHOLD_CLIP_FAIL}% |`,
    `| 暗部潰れ率 | ${formatMetricOrDash(ev.shadowCrushPct, "%", 2)} | ${HDR_THRESHOLD_CRUSH_WARN}% | ${HDR_THRESHOLD_CRUSH_FAIL}% |`,
    "",
    "## 判定理由",
    ...ev.reasons.map((r) => `- ${escapeHdrMarkdownText(r)}`),
  ];
  return lines.join("\n");
}

const BRACKET_PALETTE_HEX = ["#60A5FA", "#38BDF8", "#3FB97A", "#F59E0B", "#F97316"] as const;

export function buildToneCurvePathData(
  ev: HdrEvaluation,
  plotX: number,
  plotY: number,
  plotW: number,
  plotH: number,
): string {
  if (ev.curve.length === 0) return "";
  return ev.curve
    .map((pt, idx) => {
      const px = plotX + (pt.inputLinear / 16) * plotW;
      const py = plotY + plotH - clamp(pt.outputSdr, 0, 1) * plotH;
      return `${idx === 0 ? "M" : "L"}${px.toFixed(1)} ${py.toFixed(1)}`;
    })
    .join(" ");
}

export function buildBracketWeightPathData(
  profile: HdrBracketProfile,
  plotX: number,
  plotY: number,
  plotW: number,
  plotH: number,
): string {
  const n = profile.weights.length;
  if (n === 0) return "";
  return profile.weights
    .map((w, idx) => {
      const px = plotX + (idx / Math.max(1, n - 1)) * plotW;
      const py = plotY + plotH - clamp(w, 0, 1) * (plotH * 0.72);
      return `${idx === 0 ? "M" : "L"}${px.toFixed(1)} ${py.toFixed(1)}`;
    })
    .join(" ");
}

export function exportHdrMergeSvg(cfg: HdrBracketMergeConfig, scopeLabel: string): string {
  const ev = evaluateHdrBracketMerge(cfg);
  const w = 360;
  const h = 340;
  const plotX = 34;
  const plotY = 34;
  const plotW = w - 50;
  const plotH = 128;
  const curveD = buildToneCurvePathData(ev, plotX, plotY, plotW, plotH);
  const badgeHex = statusHex(ev.status);

  const bracketPaths = ev.bracketProfiles.map((bp, i) => {
    const color = BRACKET_PALETTE_HEX[i % BRACKET_PALETTE_HEX.length];
    const d = buildBracketWeightPathData(bp, plotX, plotY, plotW, plotH);
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.2" stroke-opacity="0.7" />`;
  });

  const barTop = 204;
  const barW = w - 130;
  const metrics = [
    {
      label: "ゴースト残存",
      value: ev.residualGhostPct,
      warn: HDR_THRESHOLD_GHOST_WARN,
      fail: HDR_THRESHOLD_GHOST_FAIL,
    },
    {
      label: "縁ハロ危険",
      value: ev.haloRiskPct,
      warn: HDR_THRESHOLD_HALO_WARN,
      fail: HDR_THRESHOLD_HALO_FAIL,
    },
    {
      label: "ハイライト白飛び",
      value: ev.highlightClipPct,
      warn: HDR_THRESHOLD_CLIP_WARN,
      fail: HDR_THRESHOLD_CLIP_FAIL,
    },
    {
      label: "暗部潰れ",
      value: ev.shadowCrushPct,
      warn: HDR_THRESHOLD_CRUSH_WARN,
      fail: HDR_THRESHOLD_CRUSH_FAIL,
    },
  ];

  const barNodes = metrics.map((m, i) => {
    const y = barTop + i * 26;
    const fillHex = m.value >= m.fail ? "#E05A5A" : m.value >= m.warn ? "#D9A441" : "#3FB97A";
    const fillW = Math.max(0, Math.min(barW, (m.value / 100) * barW));
    const warnX = 94 + (m.warn / 100) * barW;
    const failX = 94 + (m.fail / 100) * barW;
    return [
      `<text x="14" y="${y + 11}" font-family="sans-serif" font-size="10" fill="#CBD5E1">${sanitizeHdrSvgLabel(m.label)}</text>`,
      `<rect x="94" y="${y + 2}" width="${barW}" height="10" rx="2" fill="#25282E" stroke="#343841" stroke-width="0.7" />`,
      `<rect x="94" y="${y + 2}" width="${fillW.toFixed(1)}" height="10" rx="2" fill="${fillHex}" />`,
      `<line x1="${warnX.toFixed(1)}" y1="${y}" x2="${warnX.toFixed(1)}" y2="${y + 14}" stroke="#D9A441" stroke-width="0.9" stroke-dasharray="2 1" />`,
      `<line x1="${failX.toFixed(1)}" y1="${y}" x2="${failX.toFixed(1)}" y2="${y + 14}" stroke="#E05A5A" stroke-width="0.9" stroke-dasharray="2 1" />`,
      `<text x="${w - 14}" y="${y + 11}" text-anchor="end" font-family="monospace" font-size="10" fill="#E6E8EC">${m.value.toFixed(1)}%</text>`,
    ].join("");
  });

  const parts = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<title>${sanitizeHdrSvgLabel(`HDRブラケット合成仕様図 ${scopeLabel} ${cfg.jobLabel}`)}</title>`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="#141518" />`,
    `<text x="14" y="20" font-family="sans-serif" font-size="11" font-weight="600" fill="#E6E8EC">${sanitizeHdrSvgLabel(`${cfg.jobLabel} (${cfg.bracketCount}枚 ±${cfg.evStep.toFixed(1)}EV)`)}</text>`,
    `<text x="${w - 14}" y="20" text-anchor="end" font-family="sans-serif" font-size="10" font-weight="600" fill="${badgeHex}">${sanitizeHdrSvgLabel(`${hdrStatusLabel(ev.status)} / ${ev.mergedDynamicRangeStops.toFixed(1)}段`)}</text>`,
    `<rect x="${plotX}" y="${plotY}" width="${plotW}" height="${plotH}" fill="#1E2024" stroke="#343841" stroke-width="1" />`,
    ...bracketPaths,
    `<path d="${curveD}" fill="none" stroke="#4B8DF8" stroke-width="2.2" />`,
    `<text x="${plotX}" y="${plotY + plotH + 14}" font-family="monospace" font-size="10" fill="#939AA9">0</text>`,
    `<text x="${plotX + plotW / 2}" y="${plotY + plotH + 14}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#B0B6C2">${sanitizeHdrSvgLabel(`${toneModeLabel(cfg.toneMapMode)} / 入力 0..16 Linear`)}</text>`,
    `<text x="${plotX + plotW}" y="${plotY + plotH + 14}" text-anchor="end" font-family="monospace" font-size="10" fill="#939AA9">16</text>`,
    `<text x="14" y="192" font-family="sans-serif" font-size="10" font-weight="600" fill="#B0B6C2">${sanitizeHdrSvgLabel(`品質監査 (EV被覆 ${ev.evSpanStops.toFixed(1)} EV / 欠落 ${ev.evSpanGaps} 区間)`)}</text>`,
    ...barNodes,
    `<text x="${w / 2}" y="${h - 10}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#939AA9">${sanitizeHdrSvgLabel(`スコープ: ${scopeLabel}`)}</text>`,
    `</svg>`,
  ];
  return parts.join("\n");
}
