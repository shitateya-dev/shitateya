/**
 * Pure physical film optical & gate-weave verification engine (Issue #1377).
 *
 * Local frontend optical simulation (no video decoding, GPU shaders, or external services).
 * Includes:
 * - 4 film gauges (`super8`, `film_16mm`, `cinema_35mm`, `imax_65mm`)
 * - Red backscatter halation (strict monotonic coverage & energy vs threshold)
 * - Anamorphic horizontal streak flare (3 tones, energy & clip risk)
 * - Luminance-band silver halide grain curve G(L) (21 samples, 0..100%)
 * - Gate weave safe overscan scale & crop loss calculation
 * - Deterministic pass/warn/fail quality & safety audit
 * - 6 curated pro presets (4 pass, 1 warn, 1 fail)
 * - Strict non-recursive JSON scanner (1 MiB UTF-8 before BOM check, depth 16, 10k nodes)
 * - 4 sanitized exports: JSON / CSV / Markdown / SVG
 */

export type FilmGaugeId = "super8" | "film_16mm" | "cinema_35mm" | "imax_65mm";
export type FlareToneId = "cobalt_blue" | "warm_amber" | "neutral_white";
export type AuditStatus = "pass" | "warn" | "fail";
export type FilmHalationPresetId =
  | "kodak_35mm_balanced"
  | "anamorphic_scifi_flare"
  | "vintage_16mm_doc"
  | "imax_clean_halation"
  | "heavy_super8_warn"
  | "extreme_burn_fail";

export interface FilmHalationWeaveConfig {
  readonly label: string;
  readonly presetId: FilmHalationPresetId | null;
  readonly filmGauge: FilmGaugeId;
  readonly halationThreshold: number;
  readonly halationRadiusPx: number;
  readonly halationStrength: number;
  readonly halationWarmth: number;
  readonly anamorphicFlareStrength: number;
  readonly anamorphicStreakSpanPct: number;
  readonly flareTone: FlareToneId;
  readonly grainAmount: number;
  readonly grainShadowWeight: number;
  readonly grainMidtoneWeight: number;
  readonly grainHighlightWeight: number;
  readonly weaveAmpXPx: number;
  readonly weaveAmpYPx: number;
  readonly weaveRotDeg: number;
  readonly frameWidthPx: number;
  readonly frameHeightPx: number;
}

export interface FilmGaugeSpec {
  readonly id: FilmGaugeId;
  readonly label: string;
  readonly shortLabel: string;
  readonly grainScale: number;
  readonly description: string;
}

export interface FilmHalationPreset {
  readonly id: FilmHalationPresetId;
  readonly label: string;
  readonly expectedStatus: AuditStatus;
  readonly description: string;
  readonly config: FilmHalationWeaveConfig;
}

export interface GrainCurveSample {
  readonly luminance: number;
  readonly grainDensity: number;
  readonly halationContribution: number;
}

export interface AuditIssue {
  readonly severity: "fail" | "warn";
  readonly code: string;
  readonly message: string;
}

export interface FilmHalationWeaveEvaluation {
  readonly status: AuditStatus;
  readonly issues: readonly AuditIssue[];
  readonly warnings: readonly string[];
  readonly halationCoveragePct: number;
  readonly halationRedEnergy: number;
  readonly halationRgb: { readonly r: number; readonly g: number; readonly b: number };
  readonly flareEnergy: number;
  readonly flareReachPx: number;
  readonly flareClipRiskPct: number;
  readonly flareHex: string;
  readonly grainSamples: readonly GrainCurveSample[];
  readonly grainMeanDensity: number;
  readonly grainPeakDensity: number;
  readonly highlightRetentionPct: number;
  readonly weaveScaleX: number;
  readonly weaveScaleY: number;
  readonly requiredOverscanScale: number;
  readonly cropLossPct: number;
}

export const FILM_HALATION_SIMULATION_NOTICE =
  "本機能は画面内のローカル物理フィルム光学シミュレーションです（実映像レンダリング・外部通信非接続）";

export const FILM_HALATION_PACK_FORMAT = "shitateya.filmHalationWeavePack";
export const FILM_HALATION_PACK_VERSION = 1;

export const FILM_MAX_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const FILM_MAX_PACK_NODES = 10_000;
export const FILM_MAX_PACK_DEPTH = 16;

export const FILM_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const FILM_MAX_STORAGE_NODES = 100_000;
export const FILM_MAX_STORAGE_DEPTH = 16;

export const FILM_DEFAULT_FRAME_WIDTH = 1920;
export const FILM_DEFAULT_FRAME_HEIGHT = 1080;

export const FILM_LIMITS = {
  halationThreshold: { min: 0.2, max: 0.98 },
  halationRadiusPx: { min: 0, max: 40 },
  halationStrength: { min: 0, max: 1.5 },
  halationWarmth: { min: 0, max: 1 },
  anamorphicFlareStrength: { min: 0, max: 1.5 },
  anamorphicStreakSpanPct: { min: 5, max: 100 },
  grainAmount: { min: 0, max: 1 },
  grainShadowWeight: { min: 0, max: 1.5 },
  grainMidtoneWeight: { min: 0, max: 1.5 },
  grainHighlightWeight: { min: 0, max: 1.5 },
  weaveAmpXPx: { min: 0, max: 24 },
  weaveAmpYPx: { min: 0, max: 24 },
  weaveRotDeg: { min: 0, max: 2 },
  frameWidthPx: { min: 320, max: 8192 },
  frameHeightPx: { min: 180, max: 8192 },
} as const;

export const FILM_AUDIT_THRESHOLDS = {
  halationCoverageWarnPct: 30,
  halationCoverageFailPct: 55,
  overscanWarnScale: 1.04,
  overscanFailScale: 1.08,
  flareClipWarnPct: 35,
  flareClipFailPct: 70,
  grainPeakWarn: 0.95,
  grainPeakFail: 1.8,
} as const;

export const SCENE_LUMA_SAMPLES: readonly number[] = [
  0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9,
  0.95, 1.0,
];

export const FILM_GAUGE_SPECS: Readonly<Record<FilmGaugeId, FilmGaugeSpec>> = {
  super8: {
    id: "super8",
    label: "Super8 (8mm)",
    shortLabel: "8mm",
    grainScale: 2.2,
    description: "粗い銀塩粒子と強いゲートウィーブが特徴のレトロ規格",
  },
  film_16mm: {
    id: "film_16mm",
    label: "16mm",
    shortLabel: "16mm",
    grainScale: 1.5,
    description: "ドキュメンタリー向けの有機的な中粗粒状と軽微な揺れ",
  },
  cinema_35mm: {
    id: "cinema_35mm",
    label: "35mm シネマ",
    shortLabel: "35mm",
    grainScale: 1.0,
    description: "劇場映画標準のバランスと自然な赤色ハレーション",
  },
  imax_65mm: {
    id: "imax_65mm",
    label: "IMAX 65mm",
    shortLabel: "65mm",
    grainScale: 0.55,
    description: "超高解像・超微細粒状で広いラティチュードを保持",
  },
};

export const FILM_GAUGE_IDS: readonly FilmGaugeId[] = [
  "super8",
  "film_16mm",
  "cinema_35mm",
  "imax_65mm",
];

export const FLARE_TONE_OPTIONS: ReadonlyArray<{
  readonly id: FlareToneId;
  readonly label: string;
  readonly hex: string;
}> = [
  { id: "cobalt_blue", label: "コバルトブルー", hex: "#4b8df8" },
  { id: "warm_amber", label: "ウォームアンバー", hex: "#ebb65a" },
  { id: "neutral_white", label: "ニュートラル白", hex: "#e6e8ec" },
];

export const FLARE_TONE_LABELS: Readonly<Record<FlareToneId, string>> = {
  cobalt_blue: "コバルトブルー",
  warm_amber: "ウォームアンバー",
  neutral_white: "ニュートラル白",
};

const FLARE_TONE_HEX: Readonly<Record<FlareToneId, string>> = {
  cobalt_blue: "#4b8df8",
  warm_amber: "#ebb65a",
  neutral_white: "#e6e8ec",
};

const VALID_GAUGE_SET = new Set<string>(FILM_GAUGE_IDS);
const VALID_FLARE_TONE_SET = new Set<string>(["cobalt_blue", "warm_amber", "neutral_white"]);
const VALID_PRESET_ID_SET = new Set<string>([
  "kodak_35mm_balanced",
  "anamorphic_scifi_flare",
  "vintage_16mm_doc",
  "imax_clean_halation",
  "heavy_super8_warn",
  "extreme_burn_fail",
]);

const POLLUTED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);
const QUARANTINE_MARKER_KEY = "__quarantined";
const KEY_FORBIDDEN_SHORT_ESCAPE = new Set(["b", "f", "n", "r", "t"]);
const VALUE_FORBIDDEN_SHORT_ESCAPE = new Set(["b", "f"]);
const ALLOWED_PACK_KEYS = new Set(["format", "version", "simulationNotice", "scopeKey", "config"]);
const ALLOWED_CONFIG_KEYS = new Set([
  "label",
  "presetId",
  "filmGauge",
  "halationThreshold",
  "halationRadiusPx",
  "halationStrength",
  "halationWarmth",
  "anamorphicFlareStrength",
  "anamorphicStreakSpanPct",
  "flareTone",
  "grainAmount",
  "grainShadowWeight",
  "grainMidtoneWeight",
  "grainHighlightWeight",
  "weaveAmpXPx",
  "weaveAmpYPx",
  "weaveRotDeg",
  "frameWidthPx",
  "frameHeightPx",
]);

function normalizeZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

function roundTo(v: number, digits: number): number {
  if (!Number.isFinite(v)) return Number.NaN;
  const f = 10 ** digits;
  return normalizeZero(Math.round(v * f) / f);
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function stripUnsafeChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) continue;
    out += text[i];
  }
  return out;
}

export function cloneFilmHalationConfig(cfg: FilmHalationWeaveConfig): FilmHalationWeaveConfig {
  return {
    label: cfg.label,
    presetId: cfg.presetId,
    filmGauge: cfg.filmGauge,
    halationThreshold: normalizeZero(cfg.halationThreshold),
    halationRadiusPx: normalizeZero(cfg.halationRadiusPx),
    halationStrength: normalizeZero(cfg.halationStrength),
    halationWarmth: normalizeZero(cfg.halationWarmth),
    anamorphicFlareStrength: normalizeZero(cfg.anamorphicFlareStrength),
    anamorphicStreakSpanPct: normalizeZero(cfg.anamorphicStreakSpanPct),
    flareTone: cfg.flareTone,
    grainAmount: normalizeZero(cfg.grainAmount),
    grainShadowWeight: normalizeZero(cfg.grainShadowWeight),
    grainMidtoneWeight: normalizeZero(cfg.grainMidtoneWeight),
    grainHighlightWeight: normalizeZero(cfg.grainHighlightWeight),
    weaveAmpXPx: normalizeZero(cfg.weaveAmpXPx),
    weaveAmpYPx: normalizeZero(cfg.weaveAmpYPx),
    weaveRotDeg: normalizeZero(cfg.weaveRotDeg),
    frameWidthPx: normalizeZero(cfg.frameWidthPx),
    frameHeightPx: normalizeZero(cfg.frameHeightPx),
  };
}

export const FILM_HALATION_PRESETS: readonly FilmHalationPreset[] = [
  {
    id: "kodak_35mm_balanced",
    label: "35mm 標準映画",
    expectedStatus: "pass",
    description: "劇場用 35mm の自然な赤色ハレーションと控えめな粒状バランス",
    config: {
      label: "35mm 標準映画バランス",
      presetId: "kodak_35mm_balanced",
      filmGauge: "cinema_35mm",
      halationThreshold: 0.8,
      halationRadiusPx: 14,
      halationStrength: 0.45,
      halationWarmth: 0.35,
      anamorphicFlareStrength: 0.15,
      anamorphicStreakSpanPct: 35,
      flareTone: "warm_amber",
      grainAmount: 0.35,
      grainShadowWeight: 0.85,
      grainMidtoneWeight: 1.05,
      grainHighlightWeight: 0.45,
      weaveAmpXPx: 2,
      weaveAmpYPx: 1.5,
      weaveRotDeg: 0.1,
      frameWidthPx: FILM_DEFAULT_FRAME_WIDTH,
      frameHeightPx: FILM_DEFAULT_FRAME_HEIGHT,
    },
  },
  {
    id: "anamorphic_scifi_flare",
    label: "アナモルフィック青",
    expectedStatus: "pass",
    description: "コバルトブルー水平ストリークフレアを活かしたシネマ SF 表現",
    config: {
      label: "35mm コバルトブルー水平フレア",
      presetId: "anamorphic_scifi_flare",
      filmGauge: "cinema_35mm",
      halationThreshold: 0.82,
      halationRadiusPx: 16,
      halationStrength: 0.5,
      halationWarmth: 0.18,
      anamorphicFlareStrength: 0.62,
      anamorphicStreakSpanPct: 72,
      flareTone: "cobalt_blue",
      grainAmount: 0.28,
      grainShadowWeight: 0.75,
      grainMidtoneWeight: 0.95,
      grainHighlightWeight: 0.35,
      weaveAmpXPx: 1.5,
      weaveAmpYPx: 1,
      weaveRotDeg: 0.05,
      frameWidthPx: FILM_DEFAULT_FRAME_WIDTH,
      frameHeightPx: FILM_DEFAULT_FRAME_HEIGHT,
    },
  },
  {
    id: "vintage_16mm_doc",
    label: "16mm 記録映画",
    expectedStatus: "pass",
    description: "有機的な 16mm 粒状感と軽微なフィルム走行揺れ",
    config: {
      label: "16mm 質感＆軽微ウィーブ",
      presetId: "vintage_16mm_doc",
      filmGauge: "film_16mm",
      halationThreshold: 0.78,
      halationRadiusPx: 18,
      halationStrength: 0.52,
      halationWarmth: 0.55,
      anamorphicFlareStrength: 0.2,
      anamorphicStreakSpanPct: 40,
      flareTone: "warm_amber",
      grainAmount: 0.42,
      grainShadowWeight: 0.9,
      grainMidtoneWeight: 1.1,
      grainHighlightWeight: 0.5,
      weaveAmpXPx: 8,
      weaveAmpYPx: 6,
      weaveRotDeg: 0.25,
      frameWidthPx: FILM_DEFAULT_FRAME_WIDTH,
      frameHeightPx: FILM_DEFAULT_FRAME_HEIGHT,
    },
  },
  {
    id: "imax_clean_halation",
    label: "IMAX 65mm 極細",
    expectedStatus: "pass",
    description: "超高解像 65mm の極細粒子と控えめなハイライトハロ",
    config: {
      label: "IMAX 65mm 極細粒状＆控えめハロ",
      presetId: "imax_clean_halation",
      filmGauge: "imax_65mm",
      halationThreshold: 0.88,
      halationRadiusPx: 10,
      halationStrength: 0.28,
      halationWarmth: 0.25,
      anamorphicFlareStrength: 0.12,
      anamorphicStreakSpanPct: 28,
      flareTone: "neutral_white",
      grainAmount: 0.18,
      grainShadowWeight: 0.6,
      grainMidtoneWeight: 0.9,
      grainHighlightWeight: 0.3,
      weaveAmpXPx: 0.5,
      weaveAmpYPx: 0.5,
      weaveRotDeg: 0.02,
      frameWidthPx: FILM_DEFAULT_FRAME_WIDTH,
      frameHeightPx: FILM_DEFAULT_FRAME_HEIGHT,
    },
  },
  {
    id: "heavy_super8_warn",
    label: "Super8 強質感(警告)",
    expectedStatus: "warn",
    description: "強粒状と強ウィーブで安全余白・粒状警告を確認するテスト見本",
    config: {
      label: "Super8 強粒状＆強ウィーブ警告テスト",
      presetId: "heavy_super8_warn",
      filmGauge: "super8",
      halationThreshold: 0.6,
      halationRadiusPx: 24,
      halationStrength: 0.85,
      halationWarmth: 0.72,
      anamorphicFlareStrength: 0.78,
      anamorphicStreakSpanPct: 65,
      flareTone: "warm_amber",
      grainAmount: 0.72,
      grainShadowWeight: 1.1,
      grainMidtoneWeight: 1.25,
      grainHighlightWeight: 0.7,
      weaveAmpXPx: 16,
      weaveAmpYPx: 16,
      weaveRotDeg: 0.9,
      frameWidthPx: FILM_DEFAULT_FRAME_WIDTH,
      frameHeightPx: FILM_DEFAULT_FRAME_HEIGHT,
    },
  },
  {
    id: "extreme_burn_fail",
    label: "極端赤潰れ(不合格)",
    expectedStatus: "fail",
    description: "低閾値ハロ赤被りと過剰ウィーブ端切れを検知する不合格見本",
    config: {
      label: "極端低閾値ハロ赤潰れ＆過剰ウィーブ端切れテスト",
      presetId: "extreme_burn_fail",
      filmGauge: "super8",
      halationThreshold: 0.25,
      halationRadiusPx: 38,
      halationStrength: 1.45,
      halationWarmth: 0.2,
      anamorphicFlareStrength: 1.45,
      anamorphicStreakSpanPct: 95,
      flareTone: "neutral_white",
      grainAmount: 0.98,
      grainShadowWeight: 1.4,
      grainMidtoneWeight: 1.5,
      grainHighlightWeight: 1.3,
      weaveAmpXPx: 24,
      weaveAmpYPx: 24,
      weaveRotDeg: 1.8,
      frameWidthPx: FILM_DEFAULT_FRAME_WIDTH,
      frameHeightPx: FILM_DEFAULT_FRAME_HEIGHT,
    },
  },
];

export function createDefaultFilmHalationConfig(): FilmHalationWeaveConfig {
  return cloneFilmHalationConfig(FILM_HALATION_PRESETS[0].config);
}

export function areFilmHalationConfigsEqual(
  a: FilmHalationWeaveConfig,
  b: FilmHalationWeaveConfig,
): boolean {
  return (
    a.label === b.label &&
    a.presetId === b.presetId &&
    a.filmGauge === b.filmGauge &&
    a.halationThreshold === b.halationThreshold &&
    a.halationRadiusPx === b.halationRadiusPx &&
    a.halationStrength === b.halationStrength &&
    a.halationWarmth === b.halationWarmth &&
    a.anamorphicFlareStrength === b.anamorphicFlareStrength &&
    a.anamorphicStreakSpanPct === b.anamorphicStreakSpanPct &&
    a.flareTone === b.flareTone &&
    a.grainAmount === b.grainAmount &&
    a.grainShadowWeight === b.grainShadowWeight &&
    a.grainMidtoneWeight === b.grainMidtoneWeight &&
    a.grainHighlightWeight === b.grainHighlightWeight &&
    a.weaveAmpXPx === b.weaveAmpXPx &&
    a.weaveAmpYPx === b.weaveAmpYPx &&
    a.weaveRotDeg === b.weaveRotDeg &&
    a.frameWidthPx === b.frameWidthPx &&
    a.frameHeightPx === b.frameHeightPx
  );
}

export function validateFilmHalationConfig(
  raw: unknown,
): { ok: true; value: FilmHalationWeaveConfig } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "フィルム設定はオブジェクト形式である必要があります。" };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `未知の設定キーが含まれています: ${key}` };
    }
  }
  for (const required of ALLOWED_CONFIG_KEYS) {
    if (!Object.hasOwn(raw, required)) {
      return { ok: false, error: `必須の設定キーが欠落しています: ${required}` };
    }
  }

  const label = raw.label;
  if (typeof label !== "string" || label.trim().length === 0 || label.length > 120) {
    return { ok: false, error: "設定ラベルは 1〜120 文字の文字列である必要があります。" };
  }
  const presetId = raw.presetId;
  if (presetId !== null && (typeof presetId !== "string" || !VALID_PRESET_ID_SET.has(presetId))) {
    return { ok: false, error: "不明な見本識別子です。" };
  }
  const filmGauge = raw.filmGauge;
  if (typeof filmGauge !== "string" || !VALID_GAUGE_SET.has(filmGauge)) {
    return { ok: false, error: "不明なフィルム規格です。" };
  }
  const flareTone = raw.flareTone;
  if (typeof flareTone !== "string" || !VALID_FLARE_TONE_SET.has(flareTone)) {
    return { ok: false, error: "不明なフレア色調です。" };
  }

  const checkNum = (
    key: keyof typeof FILM_LIMITS,
    requireInteger = false,
  ): { ok: true; v: number } | { ok: false; error: string } => {
    const val = raw[key];
    const lim = FILM_LIMITS[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      return { ok: false, error: `${key} は有限の数値である必要があります。` };
    }
    if (requireInteger && !Number.isInteger(val)) {
      return { ok: false, error: `${key} は整数である必要があります。` };
    }
    if (val < lim.min || val > lim.max) {
      return {
        ok: false,
        error: `${key} が許容範囲（${lim.min}..${lim.max}）を外れています。`,
      };
    }
    return { ok: true, v: normalizeZero(val) };
  };

  const halationThreshold = checkNum("halationThreshold");
  if (!halationThreshold.ok) return halationThreshold;
  const halationRadiusPx = checkNum("halationRadiusPx");
  if (!halationRadiusPx.ok) return halationRadiusPx;
  const halationStrength = checkNum("halationStrength");
  if (!halationStrength.ok) return halationStrength;
  const halationWarmth = checkNum("halationWarmth");
  if (!halationWarmth.ok) return halationWarmth;
  const anamorphicFlareStrength = checkNum("anamorphicFlareStrength");
  if (!anamorphicFlareStrength.ok) return anamorphicFlareStrength;
  const anamorphicStreakSpanPct = checkNum("anamorphicStreakSpanPct");
  if (!anamorphicStreakSpanPct.ok) return anamorphicStreakSpanPct;
  const grainAmount = checkNum("grainAmount");
  if (!grainAmount.ok) return grainAmount;
  const grainShadowWeight = checkNum("grainShadowWeight");
  if (!grainShadowWeight.ok) return grainShadowWeight;
  const grainMidtoneWeight = checkNum("grainMidtoneWeight");
  if (!grainMidtoneWeight.ok) return grainMidtoneWeight;
  const grainHighlightWeight = checkNum("grainHighlightWeight");
  if (!grainHighlightWeight.ok) return grainHighlightWeight;
  const weaveAmpXPx = checkNum("weaveAmpXPx");
  if (!weaveAmpXPx.ok) return weaveAmpXPx;
  const weaveAmpYPx = checkNum("weaveAmpYPx");
  if (!weaveAmpYPx.ok) return weaveAmpYPx;
  const weaveRotDeg = checkNum("weaveRotDeg");
  if (!weaveRotDeg.ok) return weaveRotDeg;
  const frameWidthPx = checkNum("frameWidthPx", true);
  if (!frameWidthPx.ok) return frameWidthPx;
  const frameHeightPx = checkNum("frameHeightPx", true);
  if (!frameHeightPx.ok) return frameHeightPx;

  return {
    ok: true,
    value: {
      label: stripUnsafeChars(label).trim(),
      presetId: presetId as FilmHalationPresetId | null,
      filmGauge: filmGauge as FilmGaugeId,
      halationThreshold: halationThreshold.v,
      halationRadiusPx: halationRadiusPx.v,
      halationStrength: halationStrength.v,
      halationWarmth: halationWarmth.v,
      anamorphicFlareStrength: anamorphicFlareStrength.v,
      anamorphicStreakSpanPct: anamorphicStreakSpanPct.v,
      flareTone: flareTone as FlareToneId,
      grainAmount: grainAmount.v,
      grainShadowWeight: grainShadowWeight.v,
      grainMidtoneWeight: grainMidtoneWeight.v,
      grainHighlightWeight: grainHighlightWeight.v,
      weaveAmpXPx: weaveAmpXPx.v,
      weaveAmpYPx: weaveAmpYPx.v,
      weaveRotDeg: weaveRotDeg.v,
      frameWidthPx: frameWidthPx.v,
      frameHeightPx: frameHeightPx.v,
    },
  };
}

// ============================================================================
// Pure Optical Physics Evaluation
// ============================================================================

function gaussian(x: number, mu: number, sigma: number): number {
  const z = (x - mu) / sigma;
  return Math.exp(-z * z);
}

function buildFailClosedEvaluation(reason: string): FilmHalationWeaveEvaluation {
  return {
    status: "fail",
    issues: [{ severity: "fail", code: "non_finite_input", message: reason }],
    warnings: [reason],
    halationCoveragePct: 0,
    halationRedEnergy: 0,
    halationRgb: { r: 0, g: 0, b: 0 },
    flareEnergy: 0,
    flareReachPx: 0,
    flareClipRiskPct: 0,
    flareHex: FLARE_TONE_HEX.neutral_white,
    grainSamples: [],
    grainMeanDensity: 0,
    grainPeakDensity: 0,
    highlightRetentionPct: 0,
    weaveScaleX: Number.NaN,
    weaveScaleY: Number.NaN,
    requiredOverscanScale: Number.NaN,
    cropLossPct: Number.NaN,
  };
}

export function evaluateFilmHalationWeave(
  config: FilmHalationWeaveConfig,
): FilmHalationWeaveEvaluation {
  const numericFields = [
    config.halationThreshold,
    config.halationRadiusPx,
    config.halationStrength,
    config.halationWarmth,
    config.anamorphicFlareStrength,
    config.anamorphicStreakSpanPct,
    config.grainAmount,
    config.grainShadowWeight,
    config.grainMidtoneWeight,
    config.grainHighlightWeight,
    config.weaveAmpXPx,
    config.weaveAmpYPx,
    config.weaveRotDeg,
    config.frameWidthPx,
    config.frameHeightPx,
  ];
  if (
    numericFields.some((n) => !Number.isFinite(n)) ||
    config.frameWidthPx <= 0 ||
    config.frameHeightPx <= 0
  ) {
    return buildFailClosedEvaluation(
      "非有限値または不正な解像度が入力されたため不合格としました。",
    );
  }

  const gauge = FILM_GAUGE_SPECS[config.filmGauge];
  if (!gauge) {
    return buildFailClosedEvaluation("不明なフィルム規格が指定されたため不合格としました。");
  }

  const threshold = clamp(
    config.halationThreshold,
    FILM_LIMITS.halationThreshold.min,
    FILM_LIMITS.halationThreshold.max,
  );
  const radiusPx = clamp(
    config.halationRadiusPx,
    FILM_LIMITS.halationRadiusPx.min,
    FILM_LIMITS.halationRadiusPx.max,
  );
  const halStrength = clamp(
    config.halationStrength,
    FILM_LIMITS.halationStrength.min,
    FILM_LIMITS.halationStrength.max,
  );
  const warmth = clamp(
    config.halationWarmth,
    FILM_LIMITS.halationWarmth.min,
    FILM_LIMITS.halationWarmth.max,
  );
  const flareStrength = clamp(
    config.anamorphicFlareStrength,
    FILM_LIMITS.anamorphicFlareStrength.min,
    FILM_LIMITS.anamorphicFlareStrength.max,
  );
  const flareSpanPct = clamp(
    config.anamorphicStreakSpanPct,
    FILM_LIMITS.anamorphicStreakSpanPct.min,
    FILM_LIMITS.anamorphicStreakSpanPct.max,
  );
  const grainAmount = clamp(
    config.grainAmount,
    FILM_LIMITS.grainAmount.min,
    FILM_LIMITS.grainAmount.max,
  );
  const wShadow = clamp(
    config.grainShadowWeight,
    FILM_LIMITS.grainShadowWeight.min,
    FILM_LIMITS.grainShadowWeight.max,
  );
  const wMid = clamp(
    config.grainMidtoneWeight,
    FILM_LIMITS.grainMidtoneWeight.min,
    FILM_LIMITS.grainMidtoneWeight.max,
  );
  const wHigh = clamp(
    config.grainHighlightWeight,
    FILM_LIMITS.grainHighlightWeight.min,
    FILM_LIMITS.grainHighlightWeight.max,
  );
  const ax = clamp(config.weaveAmpXPx, FILM_LIMITS.weaveAmpXPx.min, FILM_LIMITS.weaveAmpXPx.max);
  const ay = clamp(config.weaveAmpYPx, FILM_LIMITS.weaveAmpYPx.min, FILM_LIMITS.weaveAmpYPx.max);
  const rotDeg = clamp(
    config.weaveRotDeg,
    FILM_LIMITS.weaveRotDeg.min,
    FILM_LIMITS.weaveRotDeg.max,
  );
  const W = config.frameWidthPx;
  const H = config.frameHeightPx;

  // 1. Red backscatter halation (strict monotonic non-decreasing as threshold decreases)
  let halationCoveragePct = 0;
  let halationRedEnergy = 0;
  let halationRgb = { r: 0, g: 0, b: 0 };
  if (halStrength > 0 && radiusPx > 0) {
    let activeCount = 0;
    let energySum = 0;
    const radiusWeight = 0.35 + 0.65 * (radiusPx / 40);
    const denom = Math.max(0.02, 1 - threshold);
    for (const luma of SCENE_LUMA_SAMPLES) {
      if (luma >= threshold) {
        activeCount += 1;
        const excess = (luma - threshold) / denom;
        energySum += excess * radiusWeight * halStrength;
      }
    }
    halationCoveragePct = normalizeZero((activeCount / SCENE_LUMA_SAMPLES.length) * 100);
    halationRedEnergy = normalizeZero(energySum / SCENE_LUMA_SAMPLES.length);
    halationRgb = {
      r: 255,
      g: Math.round(28 + warmth * 124),
      b: Math.round(10 + warmth * 12),
    };
  }

  // 2. Anamorphic horizontal streak flare
  let flareEnergy = 0;
  let flareReachPx = 0;
  let flareClipRiskPct = 0;
  if (flareStrength > 0) {
    flareReachPx = normalizeZero((W * flareSpanPct) / 100);
    flareEnergy = normalizeZero(flareStrength * (0.35 + 0.65 * (flareSpanPct / 100)));
    flareClipRiskPct = normalizeZero(clamp(flareEnergy * 55, 0, 100));
  }
  const flareHex = FLARE_TONE_HEX[config.flareTone] ?? FLARE_TONE_HEX.neutral_white;

  // 3. Luminance-band silver halide grain curve G(L) (21 points: 0..100% step 5%)
  const grainSamples: GrainCurveSample[] = [];
  let grainSum = 0;
  let grainPeakDensity = 0;
  let highSum = 0;
  let highCount = 0;
  const halDenom = Math.max(0.02, 1 - threshold);
  const halRadiusNorm = radiusPx / 40;

  for (let idx = 0; idx <= 20; idx += 1) {
    const luma = normalizeZero(idx * 0.05);
    const bandResponse =
      0.32 * wShadow * gaussian(luma, 0.14, 0.2) +
      0.46 * wMid * gaussian(luma, 0.48, 0.26) +
      0.22 * wHigh * gaussian(luma, 0.86, 0.2);
    const grainDensity = normalizeZero(grainAmount * gauge.grainScale * bandResponse);
    const halationContribution =
      halStrength > 0 && radiusPx > 0 && luma >= threshold
        ? normalizeZero(
            ((luma - threshold) / halDenom) * (0.35 + 0.65 * halRadiusNorm) * halStrength,
          )
        : 0;
    grainSamples.push({ luminance: luma, grainDensity, halationContribution });
    grainSum += grainDensity;
    if (grainDensity > grainPeakDensity) grainPeakDensity = grainDensity;
    if (luma >= 0.75) {
      highSum += grainDensity;
      highCount += 1;
    }
  }
  const grainMeanDensity = normalizeZero(grainSum / grainSamples.length);
  const highAvg = highCount > 0 ? highSum / highCount : 0;
  const highlightRetentionPct = normalizeZero(clamp(100 - highAvg * 42, 0, 100));

  // 4. Gate weave safe overscan scale & crop loss
  const sinTheta = Math.sin(Math.abs(rotDeg) * (Math.PI / 180));
  const weaveScaleX = (W + 2 * ax + H * sinTheta) / W;
  const weaveScaleY = (H + 2 * ay + W * sinTheta) / H;
  const requiredOverscanScale = Math.max(weaveScaleX, weaveScaleY);
  const cropLossPct = normalizeZero(
    (1 - 1 / (requiredOverscanScale * requiredOverscanScale)) * 100,
  );

  // 5. Audit pass / warn / fail (fail issues sorted first)
  const failIssues: AuditIssue[] = [];
  const warnIssues: AuditIssue[] = [];

  if (halationCoveragePct > FILM_AUDIT_THRESHOLDS.halationCoverageFailPct) {
    failIssues.push({
      severity: "fail",
      code: "halation_over_fail",
      message: `ハレーション赤被り過多（${roundTo(halationCoveragePct, 1)}% > ${FILM_AUDIT_THRESHOLDS.halationCoverageFailPct}%）`,
    });
  } else if (halationCoveragePct > FILM_AUDIT_THRESHOLDS.halationCoverageWarnPct) {
    warnIssues.push({
      severity: "warn",
      code: "halation_over_warn",
      message: `ハレーション広域注意（${roundTo(halationCoveragePct, 1)}% > ${FILM_AUDIT_THRESHOLDS.halationCoverageWarnPct}%）`,
    });
  }

  if (requiredOverscanScale > FILM_AUDIT_THRESHOLDS.overscanFailScale) {
    failIssues.push({
      severity: "fail",
      code: "weave_overscan_fail",
      message: `ゲートウィーブ必要拡大率超過（${requiredOverscanScale.toFixed(4)}x > ${FILM_AUDIT_THRESHOLDS.overscanFailScale.toFixed(2)}x）`,
    });
  } else if (requiredOverscanScale > FILM_AUDIT_THRESHOLDS.overscanWarnScale) {
    warnIssues.push({
      severity: "warn",
      code: "weave_overscan_warn",
      message: `ゲートウィーブ安全余白注意（${requiredOverscanScale.toFixed(4)}x > ${FILM_AUDIT_THRESHOLDS.overscanWarnScale.toFixed(2)}x）`,
    });
  }

  if (flareClipRiskPct > FILM_AUDIT_THRESHOLDS.flareClipFailPct) {
    failIssues.push({
      severity: "fail",
      code: "flare_clip_fail",
      message: `アナモルフィックフレア白飛び危険（${roundTo(flareClipRiskPct, 1)}% > ${FILM_AUDIT_THRESHOLDS.flareClipFailPct}%）`,
    });
  } else if (flareClipRiskPct > FILM_AUDIT_THRESHOLDS.flareClipWarnPct) {
    warnIssues.push({
      severity: "warn",
      code: "flare_clip_warn",
      message: `アナモルフィックフレア白飛び注意（${roundTo(flareClipRiskPct, 1)}% > ${FILM_AUDIT_THRESHOLDS.flareClipWarnPct}%）`,
    });
  }

  if (grainPeakDensity > FILM_AUDIT_THRESHOLDS.grainPeakFail) {
    failIssues.push({
      severity: "fail",
      code: "grain_density_fail",
      message: `銀塩粒状感過密破綻（ピーク ${roundTo(grainPeakDensity, 2)} > ${FILM_AUDIT_THRESHOLDS.grainPeakFail}）`,
    });
  } else if (grainPeakDensity > FILM_AUDIT_THRESHOLDS.grainPeakWarn) {
    warnIssues.push({
      severity: "warn",
      code: "grain_density_warn",
      message: `銀塩粒状感高め（ピーク ${roundTo(grainPeakDensity, 2)} > ${FILM_AUDIT_THRESHOLDS.grainPeakWarn}）`,
    });
  }

  const issues = [...failIssues, ...warnIssues];
  const status: AuditStatus =
    failIssues.length > 0 ? "fail" : warnIssues.length > 0 ? "warn" : "pass";

  return {
    status,
    issues,
    warnings: issues.map((item) => item.message),
    halationCoveragePct,
    halationRedEnergy,
    halationRgb,
    flareEnergy,
    flareReachPx,
    flareClipRiskPct,
    flareHex,
    grainSamples,
    grainMeanDensity,
    grainPeakDensity,
    highlightRetentionPct,
    weaveScaleX,
    weaveScaleY,
    requiredOverscanScale,
    cropLossPct,
  };
}

// ============================================================================
// Strict Non-Recursive JSON Scanner
// ============================================================================

export interface StrictJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export type StrictJsonResult =
  { ok: true; value: unknown; nodeCount: number; maxDepth: number } | { ok: false; error: string };

type StackFrame =
  | {
      kind: "object";
      obj: Record<string, unknown>;
      keys: Set<string>;
      state: "keyOrEnd" | "colon" | "value" | "commaOrEnd";
      pendingKey: string;
    }
  | {
      kind: "array";
      arr: unknown[];
      state: "valueOrEnd" | "commaOrEnd";
    };

export function scanStrictJson(raw: unknown, limits: StrictJsonLimits): StrictJsonResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON 入力が文字列ではありません。" };
  }
  if (raw.length === 0) {
    return { ok: false, error: "JSON 入力が空です。" };
  }
  // Check UTF-8 byte length BEFORE stripping single leading BOM
  if (utf8ByteLength(raw) > limits.maxBytes) {
    return { ok: false, error: `JSON サイズが上限（${limits.maxBytes} B）を超えています。` };
  }

  let src = raw;
  if (src.charCodeAt(0) === 0xfeff) {
    src = src.slice(1);
    if (src.length === 0) {
      return { ok: false, error: "BOM のみの入力は許可されていません。" };
    }
    if (src.charCodeAt(0) === 0xfeff) {
      return { ok: false, error: "二重 BOM は許可されていません。" };
    }
  }

  const len = src.length;
  let i = 0;
  let nodeCount = 0;
  let maxDepthSeen = 0;
  let hasRoot = false;
  let rootValue: unknown;
  const stack: StackFrame[] = [];

  const countNode = (): string | null => {
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      return `JSON ノード数が上限（${limits.maxNodes}）を超えています。`;
    }
    return null;
  };

  const skipWs = (): void => {
    while (i < len) {
      const ch = src.charCodeAt(i);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) i += 1;
      else break;
    }
  };

  const readHex4 = (): number | null => {
    if (i + 4 > len) return null;
    let val = 0;
    for (let k = 0; k < 4; k += 1) {
      const code = src.charCodeAt(i + k);
      let digit = -1;
      if (code >= 0x30 && code <= 0x39) digit = code - 0x30;
      else if (code >= 0x41 && code <= 0x46) digit = code - 0x37;
      else if (code >= 0x61 && code <= 0x66) digit = code - 0x57;
      else return null;
      val = (val << 4) | digit;
    }
    i += 4;
    return val;
  };

  const parseString = (
    isKey: boolean,
  ): { ok: true; value: string } | { ok: false; error: string } => {
    if (i >= len || src.charCodeAt(i) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符がありません。" };
    }
    i += 1;
    let out = "";
    while (i < len) {
      const code = src.charCodeAt(i);
      if (code === 0x22) {
        i += 1;
        return { ok: true, value: out };
      }
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
        return { ok: false, error: "文字列内に許可されない制御文字または内部 BOM があります。" };
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < len ? src.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "文字列内に孤立サロゲートがあります。" };
        }
        out += src[i] + src[i + 1];
        i += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "文字列内に孤立サロゲートがあります。" };
      }
      if (code === 0x5c) {
        i += 1;
        if (i >= len) return { ok: false, error: "不完全なエスケープシーケンスです。" };
        const esc = src[i];
        i += 1;
        if (isKey && KEY_FORBIDDEN_SHORT_ESCAPE.has(esc)) {
          return { ok: false, error: `キー内の短縮エスケープ \\${esc} は禁止されています。` };
        }
        if (!isKey && VALUE_FORBIDDEN_SHORT_ESCAPE.has(esc)) {
          return { ok: false, error: `値内の短縮エスケープ \\${esc} は禁止されています。` };
        }
        switch (esc) {
          case '"':
            out += '"';
            break;
          case "\\":
            out += "\\";
            break;
          case "/":
            out += "/";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u": {
            const cu = readHex4();
            if (cu === null) return { ok: false, error: "不正な \\uXXXX エスケープです。" };
            if (cu <= 0x1f || (cu >= 0x7f && cu <= 0x9f) || cu === 0xfeff) {
              return {
                ok: false,
                error: "エスケープされた制御文字または内部 BOM は禁止されています。",
              };
            }
            if (cu >= 0xd800 && cu <= 0xdbff) {
              if (i + 2 > len || src[i] !== "\\" || src[i + 1] !== "u") {
                return { ok: false, error: "孤立上位サロゲートエスケープは禁止されています。" };
              }
              i += 2;
              const low = readHex4();
              if (low === null || low < 0xdc00 || low > 0xdfff) {
                return { ok: false, error: "不正なサロゲートペアエスケープです。" };
              }
              out += String.fromCharCode(cu, low);
            } else if (cu >= 0xdc00 && cu <= 0xdfff) {
              return { ok: false, error: "孤立下位サロゲートエスケープは禁止されています。" };
            } else {
              out += String.fromCharCode(cu);
            }
            break;
          }
          default:
            return { ok: false, error: `未知のエスケープシーケンス \\${esc} です。` };
        }
        continue;
      }
      out += src[i];
      i += 1;
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): { ok: true; value: number } | { ok: false; error: string } => {
    const start = i;
    if (src[i] === "-") i += 1;
    if (i >= len) return { ok: false, error: "数値が途中で終了しています。" };
    if (src[i] === "0") {
      i += 1;
      if (i < len && src[i] >= "0" && src[i] <= "9") {
        return { ok: false, error: "先頭ゼロ数値は許可されていません。" };
      }
    } else if (src[i] >= "1" && src[i] <= "9") {
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    } else {
      return { ok: false, error: "数値形式が不正です。" };
    }
    if (i < len && src[i] === ".") {
      i += 1;
      if (i >= len || src[i] < "0" || src[i] > "9") {
        return { ok: false, error: "小数部がありません。" };
      }
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    }
    if (i < len && (src[i] === "e" || src[i] === "E")) {
      i += 1;
      if (i < len && (src[i] === "+" || src[i] === "-")) i += 1;
      if (i >= len || src[i] < "0" || src[i] > "9") {
        return { ok: false, error: "指数部がありません。" };
      }
      while (i < len && src[i] >= "0" && src[i] <= "9") i += 1;
    }
    const token = src.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `有限でない数値は許可されていません: ${token}` };
    }
    return { ok: true, value: normalizeZero(num) };
  };

  const attachValue = (val: unknown): void => {
    if (stack.length === 0) {
      rootValue = val;
      hasRoot = true;
      return;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      top.obj[top.pendingKey] = val;
      top.state = "commaOrEnd";
    } else {
      top.arr.push(val);
      top.state = "commaOrEnd";
    }
  };

  const startValue = (): { ok: true } | { ok: false; error: string } => {
    skipWs();
    if (i >= len) return { ok: false, error: "値が期待される位置で入力が終了しています。" };
    const ch = src[i];
    if (ch === "{") {
      const nextDepth = stack.length + 1;
      if (nextDepth > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 1;
      stack.push({
        kind: "object",
        obj: Object.create(null) as Record<string, unknown>,
        keys: new Set(),
        state: "keyOrEnd",
        pendingKey: "",
      });
      return { ok: true };
    }
    if (ch === "[") {
      const nextDepth = stack.length + 1;
      if (nextDepth > limits.maxDepth) {
        return { ok: false, error: `JSON 入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 1;
      stack.push({ kind: "array", arr: [], state: "valueOrEnd" });
      return { ok: true };
    }
    if (ch === '"') {
      const s = parseString(false);
      if (!s.ok) return s;
      const err = countNode();
      if (err) return { ok: false, error: err };
      attachValue(s.value);
      return { ok: true };
    }
    if (ch === "t" && src.startsWith("true", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 4;
      attachValue(true);
      return { ok: true };
    }
    if (ch === "f" && src.startsWith("false", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 5;
      attachValue(false);
      return { ok: true };
    }
    if (ch === "n" && src.startsWith("null", i)) {
      const err = countNode();
      if (err) return { ok: false, error: err };
      i += 4;
      attachValue(null);
      return { ok: true };
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const n = parseNumber();
      if (!n.ok) return n;
      const err = countNode();
      if (err) return { ok: false, error: err };
      attachValue(n.value);
      return { ok: true };
    }
    return { ok: false, error: `予期しないトークン '${ch}' が検出されました。` };
  };

  const first = startValue();
  if (!first.ok) return first;

  while (stack.length > 0) {
    skipWs();
    if (i >= len) return { ok: false, error: "JSON が閉じられる前に入力が終了しました。" };
    const top = stack[stack.length - 1];
    const ch = src[i];

    if (top.kind === "object") {
      if (top.state === "keyOrEnd") {
        if (ch === "}") {
          i += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        if (ch !== '"') return { ok: false, error: "オブジェクトキーが文字列ではありません。" };
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes;
        const decodedKey = keyRes.value;
        if (POLLUTED_KEYS.has(decodedKey) || decodedKey === QUARANTINE_MARKER_KEY) {
          return { ok: false, error: `禁止キーが含まれています: ${decodedKey}` };
        }
        if (top.keys.has(decodedKey)) {
          return { ok: false, error: `重複キーが検出されました: ${decodedKey}` };
        }
        top.keys.add(decodedKey);
        top.pendingKey = decodedKey;
        top.state = "colon";
        continue;
      }
      if (top.state === "colon") {
        if (ch !== ":") return { ok: false, error: "キーの後に ':' がありません。" };
        i += 1;
        top.state = "value";
        const valRes = startValue();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.state === "commaOrEnd") {
        if (ch === "}") {
          i += 1;
          stack.pop();
          attachValue(top.obj);
          continue;
        }
        if (ch === ",") {
          i += 1;
          skipWs();
          if (i >= len || src[i] === "}") {
            return { ok: false, error: "末尾カンマは許可されていません。" };
          }
          top.state = "keyOrEnd";
          continue;
        }
        return { ok: false, error: "オブジェクト内に ',' または '}' が必要です。" };
      }
    } else {
      if (top.state === "valueOrEnd") {
        if (ch === "]") {
          i += 1;
          stack.pop();
          attachValue(top.arr);
          continue;
        }
        const valRes = startValue();
        if (!valRes.ok) return valRes;
        continue;
      }
      if (top.state === "commaOrEnd") {
        if (ch === "]") {
          i += 1;
          stack.pop();
          attachValue(top.arr);
          continue;
        }
        if (ch === ",") {
          i += 1;
          skipWs();
          if (i >= len || src[i] === "]") {
            return { ok: false, error: "末尾カンマは許可されていません。" };
          }
          top.state = "valueOrEnd";
          continue;
        }
        return { ok: false, error: "配列内に ',' または ']' が必要です。" };
      }
    }
  }

  skipWs();
  if (i !== len || !hasRoot) {
    return { ok: false, error: "JSON 末尾に不要な文字が存在します。" };
  }

  return { ok: true, value: rootValue, nodeCount, maxDepth: maxDepthSeen };
}

// ============================================================================
// Import / Export (JSON, CSV, Markdown, SVG)
// ============================================================================

export function exportFilmHalationPackJson(
  config: FilmHalationWeaveConfig,
  scopeKey: string,
): string {
  const safeScope = stripUnsafeChars(scopeKey).slice(0, 256) || "__default__";
  const payload = {
    format: FILM_HALATION_PACK_FORMAT,
    version: FILM_HALATION_PACK_VERSION,
    simulationNotice: FILM_HALATION_SIMULATION_NOTICE,
    scopeKey: safeScope,
    config: cloneFilmHalationConfig(config),
  };
  return JSON.stringify(payload, null, 2);
}

export function importFilmHalationPackJson(
  rawJson: unknown,
): { ok: true; value: FilmHalationWeaveConfig } | { ok: false; error: string } {
  const scan = scanStrictJson(rawJson, {
    maxBytes: FILM_MAX_PACK_BYTES,
    maxNodes: FILM_MAX_PACK_NODES,
    maxDepth: FILM_MAX_PACK_DEPTH,
  });
  if (!scan.ok) return scan;
  if (!isPlainObject(scan.value)) {
    return { ok: false, error: "フィルム演出パックはオブジェクト形式である必要があります。" };
  }
  const obj = scan.value;
  for (const k of Object.keys(obj)) {
    if (!ALLOWED_PACK_KEYS.has(k)) {
      return { ok: false, error: `未知のパックキーがあります: ${k}` };
    }
  }
  if (obj.format !== FILM_HALATION_PACK_FORMAT) {
    return { ok: false, error: "フィルム演出パックの形式識別子が一致しません。" };
  }
  if (obj.version !== FILM_HALATION_PACK_VERSION) {
    return { ok: false, error: "フィルム演出パックのバージョンが一致しません。" };
  }
  if (typeof obj.simulationNotice !== "string" || obj.simulationNotice.length === 0) {
    return { ok: false, error: "シミュレーション注記が欠落しています。" };
  }
  if (Object.hasOwn(obj, "scopeKey") && typeof obj.scopeKey !== "string") {
    return { ok: false, error: "scopeKey が文字列ではありません。" };
  }
  return validateFilmHalationConfig(obj.config);
}

// Single-pass `/gi` regex protecting leading https?://... while scrubbing local paths
const SINGLE_PASS_PATH_SCRUB_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/[^\s"'<>]*|\/Users\/[^\s"'<>]*|\/home\/[^\s"'<>]*|[A-Za-z]:[\\/][^\s"'<>]*)/gi;

export function scrubLocalPaths(text: string): string {
  return text.replace(SINGLE_PASS_PATH_SCRUB_RE, (_full, urlGroup: string | undefined) =>
    urlGroup ? urlGroup : "[path]",
  );
}

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

function isInvisibleOrCtrlCode(code: number, includeExtendedMd: boolean): boolean {
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  if (
    code === 0x00a0 ||
    (code >= 0x200b && code <= 0x200d) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    code === 0x2060 ||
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
      (code >= 0x2060 && code <= 0x2069))
  ) {
    return true;
  }
  return false;
}

function stripLeadingInvisibleForCsv(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // NEVER skip TAB (0x09), LF (0x0a), or CR (0x0d)
    if (code === 0x09 || code === 0x0a || code === 0x0d) break;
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
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (!isInvisibleOrCtrlCode(code, true)) {
      out += text[i];
    }
  }
  return out;
}

function formatMetric(val: number, digits = 2): string {
  return Number.isFinite(val) ? String(roundTo(val, digits)) : "—";
}

export function escapeFilmCsvCell(raw: string): string {
  const withoutBom = raw.replace(/\uFEFF/g, "");
  const scrubbed = scrubLocalPaths(withoutBom);
  const needsFormulaGuard = (() => {
    if (scrubbed.length === 0) return false;
    if (scrubbed[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(scrubbed)) return false;
    const lead = scrubbed[0];
    if (lead === "\t" || lead === "\r" || lead === "\n") return true;
    const stripped = stripLeadingInvisibleForCsv(scrubbed);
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

export function exportFilmHalationCsv(
  config: FilmHalationWeaveConfig,
  evaluation: FilmHalationWeaveEvaluation,
  scopeKey: string,
): string {
  const gauge = FILM_GAUGE_SPECS[config.filmGauge];
  const rows: string[][] = [
    ["項目", "値", "単位 / 注記"],
    ["注記", FILM_HALATION_SIMULATION_NOTICE, ""],
    ["スコープ", scopeKey, ""],
    ["演出ラベル", config.label, ""],
    ["フィルム規格", gauge.label, config.filmGauge],
    ["ハレーション閾値", formatMetric(config.halationThreshold, 3), "0.20..0.98"],
    ["ハレーション拡散半径", formatMetric(config.halationRadiusPx, 1), "px"],
    ["ハレーション強度", formatMetric(config.halationStrength, 2), "0..1.5"],
    ["ハレーション色相シフト", formatMetric(config.halationWarmth, 2), "0(深紅)..1(橙)"],
    ["ハレーション発生面積率", formatMetric(evaluation.halationCoveragePct, 1), "%"],
    ["ハレーション赤色滲みエネルギー", formatMetric(evaluation.halationRedEnergy, 4), ""],
    ["アナモルフィック強度", formatMetric(config.anamorphicFlareStrength, 2), "0..1.5"],
    ["アナモルフィック伸長率", formatMetric(config.anamorphicStreakSpanPct, 1), "%"],
    ["フレア色調", FLARE_TONE_LABELS[config.flareTone], config.flareTone],
    ["フレア白飛びリスク", formatMetric(evaluation.flareClipRiskPct, 1), "%"],
    ["銀塩粒状量", formatMetric(config.grainAmount, 2), "0..1"],
    ["平均粒状密度", formatMetric(evaluation.grainMeanDensity, 4), ""],
    ["ピーク粒状密度", formatMetric(evaluation.grainPeakDensity, 4), ""],
    ["ハイライト保護度", formatMetric(evaluation.highlightRetentionPct, 1), "%"],
    ["ウィーブ振幅 X", formatMetric(config.weaveAmpXPx, 1), "px"],
    ["ウィーブ振幅 Y", formatMetric(config.weaveAmpYPx, 1), "px"],
    ["ウィーブ回転揺れ", formatMetric(config.weaveRotDeg, 2), "deg"],
    ["必要最小オーバースキャン拡大率", formatMetric(evaluation.requiredOverscanScale, 4), "倍"],
    ["切り落とし率", formatMetric(evaluation.cropLossPct, 2), "%"],
    ["総合判定", evaluation.status, evaluation.warnings.join(" / ") || "正常"],
    [],
    ["輝度(%)", "銀塩粒状密度G(L)", "ハレーション寄与"],
  ];
  for (const s of evaluation.grainSamples) {
    rows.push([
      formatMetric(s.luminance * 100, 0),
      formatMetric(s.grainDensity, 4),
      formatMetric(s.halationContribution, 4),
    ]);
  }
  return `\uFEFF${rows.map((r) => r.map(escapeFilmCsvCell).join(",")).join("\n")}`;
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

const MD_DANGEROUS_SCHEME_RE = /(?:javascript|data|vbscript|file):/i;

function decodeEntitiesOnce(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code >= 0xd800 && code <= 0xdfff) return "";
        return String.fromCodePoint(code);
      }
      return full;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        if (code >= 0xd800 && code <= 0xdfff) return "";
        return String.fromCodePoint(code);
      }
      return full;
    }
    const lower = body.toLowerCase();
    return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower] : full;
  });
}

export function sanitizeFilmMarkdownText(
  raw: string,
): { ok: true; text: string } | { ok: false; error: string } {
  // 1. Scrub local paths FIRST (shares https?:// protection helper with CSV)
  let cur = scrubLocalPaths(raw);
  // 2. Iteratively decode HTML entities + strip invisible/C0/C1/surrogates (max 8 iterations)
  let converged = false;
  for (let i = 0; i < 8; i += 1) {
    const decoded = decodeEntitiesOnce(cur);
    const cleaned = stripMarkdownInvisibleChars(decoded);
    const collapsed = cleaned.replace(/[\t\r\n\s]+/g, "");
    if (MD_DANGEROUS_SCHEME_RE.test(collapsed)) {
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
  // 3. Neutralize code fences, newlines, HTML brackets, and markdown syntax chars
  const flat = cur.replace(/[\r\n]+/g, " ").replace(/`{3,}|~{3,}/g, (m) => m.replace(/./g, "\\$&"));
  const escaped = flat.replace(/[\\`*_{}[\]()#+\-.!|<>~]/g, (ch) => `\\${ch}`);
  return { ok: true, text: escaped };
}

export function exportFilmHalationMarkdown(
  config: FilmHalationWeaveConfig,
  evaluation: FilmHalationWeaveEvaluation,
  scopeKey: string,
): { ok: true; markdown: string } | { ok: false; error: string } {
  const safeLabel = sanitizeFilmMarkdownText(config.label);
  if (!safeLabel.ok) return safeLabel;
  const safeScope = sanitizeFilmMarkdownText(scopeKey);
  if (!safeScope.ok) return safeScope;
  const warnSummary =
    evaluation.warnings.length > 0 ? evaluation.warnings.join(" / ") : "警告なし（正常）";
  const safeWarn = sanitizeFilmMarkdownText(warnSummary);
  if (!safeWarn.ok) return safeWarn;

  const gauge = FILM_GAUGE_SPECS[config.filmGauge];
  const lines: string[] = [
    "# 物理フィルム撮影処理仕様書",
    "",
    `- 注記: ${FILM_HALATION_SIMULATION_NOTICE}`,
    `- スコープ: ${safeScope.text}`,
    `- 演出ラベル: ${safeLabel.text}`,
    `- フィルム規格: ${gauge.label}（粒子倍率 ${formatMetric(gauge.grainScale, 2)}x）`,
    `- 赤色ハレーション: 閾値 ${formatMetric(config.halationThreshold, 2)} / 半径 ${formatMetric(config.halationRadiusPx, 1)} px / 強度 ${formatMetric(config.halationStrength, 2)} / 発生面積 ${formatMetric(evaluation.halationCoveragePct, 1)}%`,
    `- アナモルフィック水平フレア: 強度 ${formatMetric(config.anamorphicFlareStrength, 2)} / 伸長 ${formatMetric(config.anamorphicStreakSpanPct, 1)}% / 色調 ${FLARE_TONE_LABELS[config.flareTone]} / 白飛びリスク ${formatMetric(evaluation.flareClipRiskPct, 1)}%`,
    `- 銀塩粒状感: 粒状量 ${formatMetric(config.grainAmount, 2)} / 平均密度 ${formatMetric(evaluation.grainMeanDensity, 4)} / ピーク ${formatMetric(evaluation.grainPeakDensity, 4)} / ハイライト保護度 ${formatMetric(evaluation.highlightRetentionPct, 1)}%`,
    `- ゲートウィーブ安全拡大率: 振幅 X=${formatMetric(config.weaveAmpXPx, 1)}px・Y=${formatMetric(config.weaveAmpYPx, 1)}px・回転=${formatMetric(config.weaveRotDeg, 2)}° / 必要最小拡大率 ${formatMetric(evaluation.requiredOverscanScale, 4)}x / 切り落とし率 ${formatMetric(evaluation.cropLossPct, 2)}%`,
    `- 合否判定: ${evaluation.status}（${safeWarn.text}）`,
    "",
    "| 輝度(%) | 銀塩粒状密度 G(L) | ハレーション寄与 |",
    "| ---: | ---: | ---: |",
  ];
  for (const s of evaluation.grainSamples) {
    lines.push(
      `| ${formatMetric(s.luminance * 100, 0)} | ${formatMetric(s.grainDensity, 4)} | ${formatMetric(s.halationContribution, 4)} |`,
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

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export const FILM_SVG_WIDTH = 640;
export const FILM_SVG_HEIGHT = 280;

/**
 * Exports a self-contained SVG with resolved HEX colors ONLY.
 * Zero `var(`, zero `url(`, zero `<clipPath`, zero `<script`, zero `on*=`.
 */
export function exportFilmHalationSvg(
  config: FilmHalationWeaveConfig,
  evaluation: FilmHalationWeaveEvaluation,
  theme: "dark" | "light" = "dark",
): string {
  const palette =
    theme === "light"
      ? {
          bg: "#f6f8fb",
          card: "#ffffff",
          border: "#cbd5e1",
          grid: "#e2e8f0",
          text: "#0f172a",
          muted: "#475569",
          ok: "#065f46",
          warn: "#92400e",
          fail: "#991b1b",
          grain: "#1d4ed8",
          hal: "#dc2626",
          safe: "#059669",
        }
      : {
          bg: "#101216",
          card: "#1e2024",
          border: "#343841",
          grid: "#2b2f37",
          text: "#e6e8ec",
          muted: "#939aa9",
          ok: "#3fb97a",
          warn: "#d9a441",
          fail: "#e05a5a",
          grain: "#4b8df8",
          hal: "#f07171",
          safe: "#3fb97a",
        };

  const statusColor =
    evaluation.status === "fail"
      ? palette.fail
      : evaluation.status === "warn"
        ? palette.warn
        : palette.ok;
  const halHex =
    evaluation.halationRedEnergy > 0
      ? rgbToHex(evaluation.halationRgb.r, evaluation.halationRgb.g, evaluation.halationRgb.b)
      : palette.hal;

  // Left card: Highlight Spatial Response & Gate Weave Overscan Frame
  const spX = 20;
  const spY = 50;
  const spW = 286;
  const spH = 196;
  const cx = spX + spW / 2;
  const cy = spY + spH / 2;
  const baseFrameW = 228;
  const baseFrameH = 128;
  const overscan = Number.isFinite(evaluation.requiredOverscanScale)
    ? evaluation.requiredOverscanScale
    : 1;
  const innerW = baseFrameW / Math.max(1, overscan);
  const innerH = baseFrameH / Math.max(1, overscan);
  const haloR = roundTo(Math.min(72, 10 + config.halationRadiusPx * 1.45), 1);
  const haloOp = roundTo(clamp(config.halationStrength * 0.34, 0, 0.72), 2);
  const streakHalfW = roundTo((baseFrameW * 0.48 * config.anamorphicStreakSpanPct) / 100, 1);
  const streakH = roundTo(clamp(2 + config.anamorphicFlareStrength * 7, 2, 14), 1);
  const streakOp = roundTo(clamp(config.anamorphicFlareStrength * 0.55, 0, 0.85), 2);

  // Right card: Luminance Grain & Halation Curve
  const grX = 334;
  const grY = 50;
  const grW = 286;
  const grH = 196;
  const plotX = grX + 30;
  const plotY = grY + 24;
  const plotW = grW - 44;
  const plotH = grH - 52;
  const maxGrainY = Math.max(1.2, evaluation.grainPeakDensity * 1.15);
  const maxHalY = Math.max(0.8, evaluation.halationRedEnergy * 2.2);

  const grainPath = evaluation.grainSamples
    .map((s, idx) => {
      const px = roundTo(plotX + s.luminance * plotW, 1);
      const py = roundTo(plotY + plotH - clamp(s.grainDensity / maxGrainY, 0, 1) * plotH, 1);
      return `${idx === 0 ? "M" : "L"}${px},${py}`;
    })
    .join(" ");

  const halPath = evaluation.grainSamples
    .map((s, idx) => {
      const px = roundTo(plotX + s.luminance * plotW, 1);
      const py = roundTo(plotY + plotH - clamp(s.halationContribution / maxHalY, 0, 1) * plotH, 1);
      return `${idx === 0 ? "M" : "L"}${px},${py}`;
    })
    .join(" ");

  const titleText = escapeXml(
    `${config.label} (${FILM_GAUGE_SPECS[config.filmGauge].label}) / ${evaluation.status.toUpperCase()}`,
  );
  const noticeText = escapeXml(FILM_HALATION_SIMULATION_NOTICE);
  const ariaText = escapeXml(`${config.label} - ${FILM_HALATION_SIMULATION_NOTICE}`);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${FILM_SVG_WIDTH} ${FILM_SVG_HEIGHT}" width="${FILM_SVG_WIDTH}" height="${FILM_SVG_HEIGHT}" role="img" aria-label="${ariaText}">`,
    `<title>${titleText}</title>`,
    `<rect x="0" y="0" width="${FILM_SVG_WIDTH}" height="${FILM_SVG_HEIGHT}" fill="${palette.bg}" />`,
    `<text x="20" y="22" fill="${palette.text}" font-size="12" font-family="sans-serif" font-weight="600">${titleText}</text>`,
    `<text x="20" y="38" fill="${palette.muted}" font-size="10" font-family="sans-serif">${noticeText}</text>`,
    `<circle cx="608" cy="20" r="6" fill="${statusColor}" />`,
    `<rect x="${spX}" y="${spY}" width="${spW}" height="${spH}" rx="4" fill="${palette.card}" stroke="${palette.border}" />`,
    `<text x="${spX + 10}" y="${spY + 16}" fill="${palette.muted}" font-size="10" font-family="sans-serif">ハイライト空間応答 / ウィーブ安全枠</text>`,
    `<rect x="${roundTo(cx - baseFrameW / 2, 1)}" y="${roundTo(cy - baseFrameH / 2 + 8, 1)}" width="${baseFrameW}" height="${baseFrameH}" fill="${palette.bg}" stroke="${palette.border}" />`,
    config.halationStrength > 0 && config.halationRadiusPx > 0
      ? `<circle cx="${cx}" cy="${cy + 8}" r="${haloR}" fill="${halHex}" opacity="${roundTo(haloOp * 0.45, 2)}" /><circle cx="${cx}" cy="${cy + 8}" r="${roundTo(haloR * 0.58, 1)}" fill="${halHex}" opacity="${haloOp}" />`
      : "",
    config.anamorphicFlareStrength > 0
      ? `<rect x="${roundTo(cx - streakHalfW, 1)}" y="${roundTo(cy + 8 - streakH / 2, 1)}" width="${roundTo(streakHalfW * 2, 1)}" height="${streakH}" rx="${roundTo(streakH / 2, 1)}" fill="${evaluation.flareHex}" opacity="${streakOp}" />`
      : "",
    `<circle cx="${cx}" cy="${cy + 8}" r="7" fill="#ffffff" />`,
    `<rect x="${roundTo(cx - innerW / 2, 1)}" y="${roundTo(cy + 8 - innerH / 2, 1)}" width="${roundTo(innerW, 1)}" height="${roundTo(innerH, 1)}" fill="none" stroke="${palette.safe}" stroke-width="1.3" stroke-dasharray="4 3" />`,
    `<text x="${spX + 10}" y="${spY + spH - 8}" fill="${palette.muted}" font-size="10" font-family="sans-serif">必要拡大率 ${formatMetric(evaluation.requiredOverscanScale, 4)}x / 切落 ${formatMetric(evaluation.cropLossPct, 2)}%</text>`,
    `<rect x="${grX}" y="${grY}" width="${grW}" height="${grH}" rx="4" fill="${palette.card}" stroke="${palette.border}" />`,
    `<text x="${grX + 10}" y="${grY + 16}" fill="${palette.muted}" font-size="10" font-family="sans-serif">明暗別 銀塩粒状感 G(L) ＆ ハレーション寄与</text>`,
    `<line x1="${plotX}" y1="${plotY + plotH}" x2="${plotX + plotW}" y2="${plotY + plotH}" stroke="${palette.border}" />`,
    `<line x1="${plotX}" y1="${plotY}" x2="${plotX}" y2="${plotY + plotH}" stroke="${palette.border}" />`,
    `<line x1="${plotX}" y1="${roundTo(plotY + plotH / 2, 1)}" x2="${plotX + plotW}" y2="${roundTo(plotY + plotH / 2, 1)}" stroke="${palette.grid}" stroke-dasharray="3 3" />`,
    halPath ? `<path d="${halPath}" fill="none" stroke="${halHex}" stroke-width="1.8" />` : "",
    grainPath
      ? `<path d="${grainPath}" fill="none" stroke="${palette.grain}" stroke-width="2" />`
      : "",
    `<text x="${plotX}" y="${plotY + plotH + 16}" fill="${palette.muted}" font-size="10" font-family="sans-serif">0% 暗部</text>`,
    `<text x="${plotX + plotW - 44}" y="${plotY + plotH + 16}" fill="${palette.muted}" font-size="10" font-family="sans-serif">100% 明部</text>`,
    `<text x="20" y="268" fill="${palette.muted}" font-size="10" font-family="sans-serif">ハロ面積 ${formatMetric(evaluation.halationCoveragePct, 1)}% / フレア白飛び ${formatMetric(evaluation.flareClipRiskPct, 1)}% / 粒状ピーク ${formatMetric(evaluation.grainPeakDensity, 2)} / 明部保護 ${formatMetric(evaluation.highlightRetentionPct, 1)}%</text>`,
    `</svg>`,
  ].join("");
}
