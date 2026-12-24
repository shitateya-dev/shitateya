/**
 * 知覚均等 OKLab / OkLCH 配色ハーモニー自動生成、Viénot LMS 色覚多様性シミュレーション、
 * WCAG 2.1 ペア間コントラスト適合マトリクス、厳格 JSON スキャナ、および
 * 4 形式（JSON / CSV / Markdown / SVG）エクスポートを担う純粋計算エンジン。
 *
 * UI / DOM / I/O / Rust に一切依存しない決定論的モジュール。
 */

export const CHC_STORAGE_SCHEMA = "shitateya.colorHarmonyCud.v1" as const;
export const CHC_MAX_IMPORT_BYTES = 1_048_576; // 1 MiB
export const CHC_MAX_SINGLE_NODES = 10_000;
export const CHC_MAX_SINGLE_DEPTH = 16;
export const CHC_MAX_STORAGE_BYTES = 4 * 1_048_576; // 4 MiB
export const CHC_MAX_STORAGE_NODES = 100_000;
export const CHC_MAX_STORAGE_DEPTH = 16;
export const CHC_UNDO_LIMIT = 50;
export const CHC_CONFUSION_DELTA_E_THRESHOLD = 0.08;
export const CHC_MAX_LABEL_LENGTH = 80;

export type HarmonyRule =
  "complementary" | "analogous" | "triadic" | "split_complementary" | "tetradic" | "monochromatic";

export type VisionMode = "normal" | "protanopia" | "deuteranopia" | "tritanopia" | "achromatopsia";

export type ColorHarmonyPresetId =
  | "cinema_teal_orange"
  | "anime_vivid_triad"
  | "wa_modern_analogous"
  | "sns_high_contrast"
  | "cud_universal_alert"
  | "monochrome_depth";

export interface ColorHarmonyConfig {
  readonly label: string;
  readonly presetId: ColorHarmonyPresetId;
  readonly harmonyRule: HarmonyRule;
  readonly baseLightness: number; // 0.15 .. 0.92
  readonly baseChroma: number; // 0.0 .. 0.32
  readonly baseHueDeg: number; // 0 .. 360
  readonly spreadDeg: number; // 10 .. 60
  readonly toneContrastPct: number; // 0 .. 100
  readonly visionMode: VisionMode;
}

export interface ValidationOk<T> {
  readonly ok: true;
  readonly value: T;
}

export interface ValidationErr {
  readonly ok: false;
  readonly error: string;
}

export type ValidationResult<T> = ValidationOk<T> | ValidationErr;

export interface Rgb255 {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface OkLabColor {
  readonly L: number;
  readonly a: number;
  readonly b: number;
}

export interface OkLchColor {
  readonly L: number;
  readonly C: number;
  readonly h: number; // 0 .. 360
}

export interface PaletteSwatch {
  readonly index: number;
  readonly role: string;
  readonly targetLch: OkLchColor;
  readonly clampedLch: OkLchColor;
  readonly hex: string;
  readonly rgb: Rgb255;
  readonly okLab: OkLabColor;
  readonly luminance: number;
  readonly simulatedHex: string;
  readonly simulatedRgb: Rgb255;
  readonly simulatedOkLab: OkLabColor;
  readonly simulatedLuminance: number;
  readonly wasGamutClamped: boolean;
}

export interface ToneRampStep {
  readonly step: 100 | 300 | 500 | 700 | 900;
  readonly lch: OkLchColor;
  readonly hex: string;
  readonly simulatedHex: string;
  readonly luminance: number;
}

export interface ContrastPairResult {
  readonly indexA: number;
  readonly indexB: number;
  readonly roleA: string;
  readonly roleB: string;
  readonly hexA: string;
  readonly hexB: string;
  readonly simHexA: string;
  readonly simHexB: string;
  readonly ratio: number;
  readonly normalRatio: number;
  readonly passesAaNormal: boolean;
  readonly passesAaLarge: boolean;
  readonly passesAaa: boolean;
  readonly deltaE: number;
  readonly normalDeltaE: number;
  readonly isConfusionRisk: boolean;
}

export interface VisionRiskSummary {
  readonly mode: VisionMode;
  readonly label: string;
  readonly minPairDeltaE: number;
  readonly confusionRiskCount: number;
  readonly aaNormalPassCount: number;
  readonly aaLargePassCount: number;
  readonly aaaPassCount: number;
}

export interface ColorHarmonyEvaluation {
  readonly config: ColorHarmonyConfig;
  readonly baseHex: string;
  readonly palette: readonly PaletteSwatch[];
  readonly toneRamp: readonly ToneRampStep[];
  readonly pairs: readonly ContrastPairResult[];
  readonly activeSummary: VisionRiskSummary;
  readonly worstDeficiencyMode: "protanopia" | "deuteranopia" | "tritanopia";
  readonly worstDeficiencyMinDeltaE: number;
  readonly worstDeficiencyRiskCount: number;
  readonly deficiencySummaries: readonly VisionRiskSummary[];
  readonly totalPairs: number;
}

export interface ColorHarmonyPreset {
  readonly id: ColorHarmonyPresetId;
  readonly label: string;
  readonly description: string;
  readonly config: ColorHarmonyConfig;
}

export const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

export const HARMONY_RULE_OPTIONS: readonly {
  readonly id: HarmonyRule;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: "complementary", label: "補色（対比強調）", shortLabel: "補色" },
  { id: "analogous", label: "類似色（調和連帯）", shortLabel: "類似色" },
  { id: "triadic", label: "トライアド（3点均衡）", shortLabel: "3点" },
  { id: "split_complementary", label: "分裂補色（柔らか対比）", shortLabel: "分裂補色" },
  { id: "tetradic", label: "テトラード（4点多色）", shortLabel: "4点" },
  { id: "monochromatic", label: "単色濃淡（同相階調）", shortLabel: "単色" },
];

export const VISION_MODE_OPTIONS: readonly {
  readonly id: VisionMode;
  readonly label: string;
  readonly shortLabel: string;
}[] = [
  { id: "normal", label: "標準色覚（C型）", shortLabel: "標準" },
  { id: "protanopia", label: "1型色覚（P型・赤弱）", shortLabel: "1型P" },
  { id: "deuteranopia", label: "2型色覚（D型・緑弱）", shortLabel: "2型D" },
  { id: "tritanopia", label: "3型色覚（T型・青黄）", shortLabel: "3型T" },
  { id: "achromatopsia", label: "グレースケール（明度）", shortLabel: "灰階" },
];

export const COLOR_HARMONY_PRESETS: readonly ColorHarmonyPreset[] = [
  {
    id: "cinema_teal_orange",
    label: "シネマ補色ポスター",
    description: "ティール＆オレンジの映画的対比と暗部締まりの定番設計",
    config: {
      label: "シネマ補色ポスター",
      presetId: "cinema_teal_orange",
      harmonyRule: "complementary",
      baseLightness: 0.68,
      baseChroma: 0.16,
      baseHueDeg: 52,
      spreadDeg: 24,
      toneContrastPct: 72,
      visionMode: "normal",
    },
  },
  {
    id: "anime_vivid_triad",
    label: "アニメ鮮やかトライアド",
    description: "主役・背景・差し色が埋もれない高彩度 3 点バランス",
    config: {
      label: "アニメ鮮やかトライアド",
      presetId: "anime_vivid_triad",
      harmonyRule: "triadic",
      baseLightness: 0.64,
      baseChroma: 0.21,
      baseHueDeg: 28,
      spreadDeg: 32,
      toneContrastPct: 68,
      visionMode: "normal",
    },
  },
  {
    id: "wa_modern_analogous",
    label: "和モダン類似色",
    description: "落ち着いた彩度と穏やかな色相差で上品にまとめる配色",
    config: {
      label: "和モダン類似色",
      presetId: "wa_modern_analogous",
      harmonyRule: "analogous",
      baseLightness: 0.56,
      baseChroma: 0.11,
      baseHueDeg: 145,
      spreadDeg: 28,
      toneContrastPct: 62,
      visionMode: "normal",
    },
  },
  {
    id: "sns_high_contrast",
    label: "SNS高視認サムネイル",
    description: "小画面でも見出しが瞬時に読める強明度差・分裂補色",
    config: {
      label: "SNS高視認サムネイル",
      presetId: "sns_high_contrast",
      harmonyRule: "split_complementary",
      baseLightness: 0.84,
      baseChroma: 0.17,
      baseHueDeg: 95,
      spreadDeg: 30,
      toneContrastPct: 86,
      visionMode: "normal",
    },
  },
  {
    id: "cud_universal_alert",
    label: "ユニバーサル防災案内",
    description: "1型・2型・3型すべてで識別性を維持する高明度差 CUD 設計",
    config: {
      label: "ユニバーサル防災案内",
      presetId: "cud_universal_alert",
      harmonyRule: "complementary",
      baseLightness: 0.78,
      baseChroma: 0.16,
      baseHueDeg: 68,
      spreadDeg: 22,
      toneContrastPct: 92,
      visionMode: "normal",
    },
  },
  {
    id: "monochrome_depth",
    label: "モノトーン深み設計",
    description: "同相・低彩度の明度差だけで奥行きと品格を描く階調設計",
    config: {
      label: "モノトーン深み設計",
      presetId: "monochrome_depth",
      harmonyRule: "monochromatic",
      baseLightness: 0.58,
      baseChroma: 0.03,
      baseHueDeg: 255,
      spreadDeg: 18,
      toneContrastPct: 82,
      visionMode: "normal",
    },
  },
];

const PRESET_ID_SET = new Set<string>(COLOR_HARMONY_PRESETS.map((p) => p.id));
const HARMONY_RULE_SET = new Set<string>(HARMONY_RULE_OPTIONS.map((o) => o.id));
const VISION_MODE_SET = new Set<string>(VISION_MODE_OPTIONS.map((o) => o.id));

const ALLOWED_CONFIG_KEYS = new Set([
  "label",
  "presetId",
  "harmonyRule",
  "baseLightness",
  "baseChroma",
  "baseHueDeg",
  "spreadDeg",
  "toneContrastPct",
  "visionMode",
]);

const ALLOWED_PACK_KEYS = new Set(["schema", "version", "exportedAt", "config"]);

function normalizeZero(v: number): number {
  return Object.is(v, -0) || v === 0 ? 0 : v;
}

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  const clamped = Math.min(max, Math.max(min, v));
  return normalizeZero(clamped);
}

function wrapHue(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const w = ((deg % 360) + 360) % 360;
  return normalizeZero(w >= 360 ? 0 : w);
}

export function isForbiddenChcKey(key: string): boolean {
  return FORBIDDEN_PROTO_KEYS.has(key);
}

export function createDefaultChcConfig(): ColorHarmonyConfig {
  return { ...COLOR_HARMONY_PRESETS[0].config };
}

export function cloneChcConfig(c: ColorHarmonyConfig): ColorHarmonyConfig {
  return { ...c };
}

export function areChcConfigsEqual(a: ColorHarmonyConfig, b: ColorHarmonyConfig): boolean {
  return (
    a.label === b.label &&
    a.presetId === b.presetId &&
    a.harmonyRule === b.harmonyRule &&
    normalizeZero(a.baseLightness) === normalizeZero(b.baseLightness) &&
    normalizeZero(a.baseChroma) === normalizeZero(b.baseChroma) &&
    normalizeZero(a.baseHueDeg) === normalizeZero(b.baseHueDeg) &&
    normalizeZero(a.spreadDeg) === normalizeZero(b.spreadDeg) &&
    normalizeZero(a.toneContrastPct) === normalizeZero(b.toneContrastPct) &&
    a.visionMode === b.visionMode
  );
}

export function normalizeChcScopeParts(
  projectId: string | null | undefined,
  layerName: string | null | undefined,
): { readonly projectId: string; readonly layerName: string; readonly scopeKey: string } {
  const p = typeof projectId === "string" && projectId.length > 0 ? projectId : "default";
  const l = typeof layerName === "string" && layerName.length > 0 ? layerName : "canvas";
  // Reversible length-prefixed encoding prevents collisions across delimiters and proto keys
  const scopeKey = `p${p.length}:${p}|l${l.length}:${l}`;
  return { projectId: p, layerName: l, scopeKey };
}

/** Reject control chars and lone surrogates BEFORE trimming. */
export function hasControlOrLoneSurrogate(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function validateChcLabel(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください。" };
  }
  if (hasControlOrLoneSurrogate(raw)) {
    return { ok: false, error: "ラベルに制御文字または不正な文字コードは使用できません。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "ラベルを入力してください。" };
  }
  if (trimmed.length > CHC_MAX_LABEL_LENGTH) {
    return {
      ok: false,
      error: `ラベルは ${CHC_MAX_LABEL_LENGTH} 文字以内で入力してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateChcConfig(raw: unknown): ValidationResult<ColorHarmonyConfig> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "配色設定はオブジェクト形式である必要があります。" };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (isForbiddenChcKey(key) || key === "__quarantined") {
      return { ok: false, error: `使用できないキー（${key}）が含まれています。` };
    }
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `未知の設定キー（${key}）が含まれています。` };
    }
  }
  for (const reqKey of ALLOWED_CONFIG_KEYS) {
    if (!Object.hasOwn(obj, reqKey)) {
      return { ok: false, error: `必須の設定キー（${reqKey}）が不足しています。` };
    }
  }

  const labelRes = validateChcLabel(obj.label);
  if (!labelRes.ok) return labelRes;

  if (typeof obj.presetId !== "string" || !PRESET_ID_SET.has(obj.presetId)) {
    return { ok: false, error: "配色見本 ID が不正です。" };
  }
  if (typeof obj.harmonyRule !== "string" || !HARMONY_RULE_SET.has(obj.harmonyRule)) {
    return { ok: false, error: "配色ルールが不正です。" };
  }
  if (typeof obj.visionMode !== "string" || !VISION_MODE_SET.has(obj.visionMode)) {
    return { ok: false, error: "色覚シミュレーションモードが不正です。" };
  }

  const checkRange = (
    name: string,
    val: unknown,
    min: number,
    max: number,
  ): ValidationResult<number> => {
    if (typeof val !== "number" || !Number.isFinite(val)) {
      return { ok: false, error: `${name} は有限な数値で指定してください。` };
    }
    if (val < min || val > max) {
      return { ok: false, error: `${name} は ${min} 〜 ${max} の範囲で指定してください。` };
    }
    return { ok: true, value: normalizeZero(val) };
  };

  const lRes = checkRange("基準明度 (L)", obj.baseLightness, 0.15, 0.92);
  if (!lRes.ok) return lRes;
  const cRes = checkRange("基準彩度 (C)", obj.baseChroma, 0.0, 0.32);
  if (!cRes.ok) return cRes;
  const hRes = checkRange("基準色相 (H)", obj.baseHueDeg, 0, 360);
  if (!hRes.ok) return hRes;
  const sRes = checkRange("広がり角", obj.spreadDeg, 10, 60);
  if (!sRes.ok) return sRes;
  const tRes = checkRange("明度コントラスト幅", obj.toneContrastPct, 0, 100);
  if (!tRes.ok) return tRes;

  return {
    ok: true,
    value: {
      label: labelRes.value,
      presetId: obj.presetId as ColorHarmonyPresetId,
      harmonyRule: obj.harmonyRule as HarmonyRule,
      baseLightness: lRes.value,
      baseChroma: cRes.value,
      baseHueDeg: hRes.value,
      spreadDeg: sRes.value,
      toneContrastPct: tRes.value,
      visionMode: obj.visionMode as VisionMode,
    },
  };
}

export function applyChcPreset(
  presetId: ColorHarmonyPresetId,
  keepVisionMode?: VisionMode,
): ColorHarmonyConfig {
  const found = COLOR_HARMONY_PRESETS.find((p) => p.id === presetId) ?? COLOR_HARMONY_PRESETS[0];
  return {
    ...found.config,
    visionMode: keepVisionMode ?? found.config.visionMode,
  };
}

/* ============================================================================
 * IEC 61966-2-1 sRGB ↔ Linear RGB ↔ Björn Ottosson OKLab ↔ OkLCH
 * ========================================================================== */

export function srgbToLinear(c: number): number {
  const v = clampNum(c, 0, 1);
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(c: number): number {
  const v = clampNum(c, 0, 1);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
}

export function linearRgbToOklab(r: number, g: number, b: number): OkLabColor {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: normalizeZero(0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_),
    a: normalizeZero(1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_),
    b: normalizeZero(0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_),
  };
}

export function oklabToLinearRgb(
  L: number,
  a: number,
  b: number,
): readonly [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function srgb255ToOklab(rgb: Rgb255): OkLabColor {
  return linearRgbToOklab(
    srgbToLinear(rgb.r / 255),
    srgbToLinear(rgb.g / 255),
    srgbToLinear(rgb.b / 255),
  );
}

export function oklabToOklch(lab: OkLabColor): OkLchColor {
  const C = Math.sqrt(lab.a * lab.a + lab.b * lab.b);
  const h = C < 1e-7 ? 0 : wrapHue((Math.atan2(lab.b, lab.a) * 180) / Math.PI);
  return { L: normalizeZero(lab.L), C: normalizeZero(C), h };
}

export function oklchToOklab(lch: OkLchColor): OkLabColor {
  const rad = (wrapHue(lch.h) * Math.PI) / 180;
  return {
    L: normalizeZero(lch.L),
    a: normalizeZero(lch.C * Math.cos(rad)),
    b: normalizeZero(lch.C * Math.sin(rad)),
  };
}

function isInLinearSrgbGamut(rgb: readonly [number, number, number]): boolean {
  const eps = 1e-7;
  return (
    rgb[0] >= -eps &&
    rgb[0] <= 1 + eps &&
    rgb[1] >= -eps &&
    rgb[1] <= 1 + eps &&
    rgb[2] >= -eps &&
    rgb[2] <= 1 + eps
  );
}

/**
 * Clamp out-of-gamut OkLCH color into sRGB by binary-searching chroma while keeping L and hue fixed.
 */
export function clampOklchToSrgb(target: OkLchColor): {
  readonly lch: OkLchColor;
  readonly rgb: Rgb255;
  readonly hex: string;
  readonly wasClamped: boolean;
} {
  const L = clampNum(target.L, 0, 1);
  const C = clampNum(target.C, 0, 0.45);
  const h = wrapHue(target.h);

  const labTarget = oklchToOklab({ L, C, h });
  const linTarget = oklabToLinearRgb(labTarget.L, labTarget.a, labTarget.b);

  if (isInLinearSrgbGamut(linTarget)) {
    const rgb = linearTupleToRgb255(linTarget);
    return { lch: { L, C, h }, rgb, hex: rgb255ToHex(rgb), wasClamped: false };
  }

  let lo = 0;
  let hi = C;
  let bestRgb: readonly [number, number, number] = oklabToLinearRgb(L, 0, 0);
  for (let i = 0; i < 28; i += 1) {
    const mid = (lo + hi) * 0.5;
    const labMid = oklchToOklab({ L, C: mid, h });
    const linMid = oklabToLinearRgb(labMid.L, labMid.a, labMid.b);
    if (isInLinearSrgbGamut(linMid)) {
      lo = mid;
      bestRgb = linMid;
    } else {
      hi = mid;
    }
  }
  const rgb = linearTupleToRgb255(bestRgb);
  return {
    lch: { L, C: normalizeZero(lo), h },
    rgb,
    hex: rgb255ToHex(rgb),
    wasClamped: true,
  };
}

function linearTupleToRgb255(lin: readonly [number, number, number]): Rgb255 {
  return {
    r: clampNum(Math.round(linearToSrgb(lin[0]) * 255), 0, 255),
    g: clampNum(Math.round(linearToSrgb(lin[1]) * 255), 0, 255),
    b: clampNum(Math.round(linearToSrgb(lin[2]) * 255), 0, 255),
  };
}

export function rgb255ToHex(rgb: Rgb255): string {
  const toHex = (n: number) => clampNum(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`.toUpperCase();
}

export function hexToRgb255(hex: string): Rgb255 {
  const cleaned = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return { r: 0, g: 0, b: 0 };
  }
  return {
    r: Number.parseInt(cleaned.slice(0, 2), 16),
    g: Number.parseInt(cleaned.slice(2, 4), 16),
    b: Number.parseInt(cleaned.slice(4, 6), 16),
  };
}

export function oklabDeltaE(a: OkLabColor, b: OkLabColor): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return normalizeZero(Math.sqrt(dL * dL + da * da + db * db));
}

export function relativeLuminanceFromLinear(r: number, g: number, b: number): number {
  return normalizeZero(
    clampNum(
      0.2126 * clampNum(r, 0, 1) + 0.7152 * clampNum(g, 0, 1) + 0.0722 * clampNum(b, 0, 1),
      0,
      1,
    ),
  );
}

export function relativeLuminanceFromRgb255(rgb: Rgb255): number {
  return relativeLuminanceFromLinear(
    srgbToLinear(rgb.r / 255),
    srgbToLinear(rgb.g / 255),
    srgbToLinear(rgb.b / 255),
  );
}

export function wcagContrastRatio(lumA: number, lumB: number): number {
  const a = clampNum(lumA, 0, 1);
  const b = clampNum(lumB, 0, 1);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return normalizeZero(clampNum((lighter + 0.05) / (darker + 0.05), 1, 21));
}

/* ============================================================================
 * Viénot / Brettel 1999 LMS Color Vision Deficiency Simulation
 * (Smith-Pokorny linear sRGB <-> LMS projection matrices)
 * ========================================================================== */

function mul3x3(
  m: readonly [number, number, number, number, number, number, number, number, number],
  v: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

// Viénot 1999 linear sRGB -> LMS (Smith-Pokorny fundamentals)
const RGB_TO_LMS: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
] = [17.8824, 43.5161, 4.11935, 3.45565, 27.1554, 3.86714, 0.0299566, 0.184309, 1.46709];

const LMS_TO_RGB: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
] = [
  0.0809444479, -0.130504409, 0.116721066, -0.0102485335, 0.0540193266, -0.113614708,
  -0.000365296938, -0.00412161469, 0.693511405,
];

const SIM_PROTAN_LMS: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
] = [0, 2.02344, -2.52581, 0, 1, 0, 0, 0, 1];

const SIM_DEUTAN_LMS: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
] = [1, 0, 0, 0.494207, 0, 1.24827, 0, 0, 1];

// Standard Brettel/Viénot plane projection for tritanopia (missing S cones)
const SIM_TRITAN_LMS: readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
] = [1, 0, 0, 0, 1, 0, -0.395913, 0.801109, 0];

export function simulateVisionRgb255(rgb: Rgb255, mode: VisionMode): Rgb255 {
  const lin: readonly [number, number, number] = [
    srgbToLinear(rgb.r / 255),
    srgbToLinear(rgb.g / 255),
    srgbToLinear(rgb.b / 255),
  ];
  if (mode === "normal") {
    return {
      r: clampNum(Math.round(rgb.r), 0, 255),
      g: clampNum(Math.round(rgb.g), 0, 255),
      b: clampNum(Math.round(rgb.b), 0, 255),
    };
  }
  if (mode === "achromatopsia") {
    const lum = relativeLuminanceFromLinear(lin[0], lin[1], lin[2]);
    const g8 = clampNum(Math.round(linearToSrgb(lum) * 255), 0, 255);
    return { r: g8, g: g8, b: g8 };
  }
  const lms = mul3x3(RGB_TO_LMS, lin);
  const projected =
    mode === "protanopia"
      ? mul3x3(SIM_PROTAN_LMS, lms)
      : mode === "deuteranopia"
        ? mul3x3(SIM_DEUTAN_LMS, lms)
        : mul3x3(SIM_TRITAN_LMS, lms);
  const back = mul3x3(LMS_TO_RGB, projected);
  return linearTupleToRgb255(back);
}

export function simulateVisionHex(hex: string, mode: VisionMode): string {
  return rgb255ToHex(simulateVisionRgb255(hexToRgb255(hex), mode));
}

/* ============================================================================
 * 5-Color Harmony Palette + 5-Step Tone Ramp + WCAG Contrast Matrix
 * ========================================================================== */

function buildHarmonyTargets(config: ColorHarmonyConfig): readonly {
  readonly role: string;
  readonly lch: OkLchColor;
}[] {
  const L = clampNum(config.baseLightness, 0.15, 0.92);
  const C = clampNum(config.baseChroma, 0, 0.32);
  const H = wrapHue(config.baseHueDeg);
  const spread = clampNum(config.spreadDeg, 10, 60);
  const t = clampNum(config.toneContrastPct, 0, 100) / 100;

  // Deterministic lightness offsets driven by toneContrastPct so 5 swatches maintain legible separation
  const darkL = clampNum(0.18 + (1 - t) * 0.24, 0.12, 0.55);
  const lightL = clampNum(0.76 + t * 0.19, 0.7, 0.96);
  const midLowL = clampNum(L - (0.1 + t * 0.14), 0.18, 0.78);
  const midHighL = clampNum(L + (0.04 + t * 0.12), 0.34, 0.92);

  switch (config.harmonyRule) {
    case "complementary":
      return [
        { role: "主役", lch: { L, C, h: H } },
        { role: "補色", lch: { L: midLowL, C: clampNum(C * 0.95, 0, 0.32), h: wrapHue(H + 180) } },
        {
          role: "隣接",
          lch: { L: midHighL, C: clampNum(C * 0.78, 0, 0.32), h: wrapHue(H + spread) },
        },
        {
          role: "暗地",
          lch: { L: darkL, C: clampNum(C * 0.45, 0, 0.32), h: wrapHue(H + 180 - spread * 0.5) },
        },
        {
          role: "明文字",
          lch: { L: lightL, C: clampNum(C * 0.16, 0, 0.32), h: wrapHue(H - spread * 0.3) },
        },
      ];
    case "analogous":
      return [
        { role: "主役", lch: { L, C, h: H } },
        {
          role: "近暖",
          lch: { L: midHighL, C: clampNum(C * 0.9, 0, 0.32), h: wrapHue(H - spread) },
        },
        {
          role: "近寒",
          lch: { L: midLowL, C: clampNum(C * 0.92, 0, 0.32), h: wrapHue(H + spread) },
        },
        {
          role: "深影",
          lch: { L: darkL, C: clampNum(C * 0.52, 0, 0.32), h: wrapHue(H + spread * 1.5) },
        },
        {
          role: "淡光",
          lch: { L: lightL, C: clampNum(C * 0.2, 0, 0.32), h: wrapHue(H - spread * 0.8) },
        },
      ];
    case "triadic":
      return [
        { role: "主役", lch: { L, C, h: H } },
        { role: "第2極", lch: { L: midLowL, C: clampNum(C * 0.92, 0, 0.32), h: wrapHue(H + 120) } },
        {
          role: "第3極",
          lch: { L: midHighL, C: clampNum(C * 0.85, 0, 0.32), h: wrapHue(H + 240) },
        },
        { role: "暗地", lch: { L: darkL, C: clampNum(C * 0.4, 0, 0.32), h: wrapHue(H + 240) } },
        { role: "明文字", lch: { L: lightL, C: clampNum(C * 0.14, 0, 0.32), h: wrapHue(H + 120) } },
      ];
    case "split_complementary":
      return [
        { role: "主役", lch: { L, C, h: H } },
        {
          role: "分裂A",
          lch: { L: midLowL, C: clampNum(C * 0.95, 0, 0.32), h: wrapHue(H + 180 - spread) },
        },
        {
          role: "分裂B",
          lch: { L: midHighL, C: clampNum(C * 0.88, 0, 0.32), h: wrapHue(H + 180 + spread) },
        },
        {
          role: "暗地",
          lch: { L: darkL, C: clampNum(C * 0.42, 0, 0.32), h: wrapHue(H + 180 + spread * 0.5) },
        },
        { role: "明文字", lch: { L: lightL, C: clampNum(C * 0.15, 0, 0.32), h: wrapHue(H) } },
      ];
    case "tetradic":
      return [
        { role: "主役", lch: { L, C, h: H } },
        {
          role: "副極",
          lch: {
            L: midHighL,
            C: clampNum(C * 0.86, 0, 0.32),
            h: wrapHue(H + Math.min(90, spread + 40)),
          },
        },
        { role: "対角", lch: { L: midLowL, C: clampNum(C * 0.9, 0, 0.32), h: wrapHue(H + 180) } },
        {
          role: "対副",
          lch: {
            L: darkL,
            C: clampNum(C * 0.55, 0, 0.32),
            h: wrapHue(H + 180 + Math.min(90, spread + 40)),
          },
        },
        { role: "明文字", lch: { L: lightL, C: clampNum(C * 0.12, 0, 0.32), h: wrapHue(H) } },
      ];
    case "monochromatic":
      return [
        { role: "基準", lch: { L, C, h: H } },
        {
          role: "明調",
          lch: {
            L: clampNum(L + (0.08 + t * 0.12), 0.25, 0.9),
            C: clampNum(C * 0.72, 0, 0.32),
            h: H,
          },
        },
        {
          role: "暗調",
          lch: {
            L: clampNum(L - (0.08 + t * 0.14), 0.2, 0.8),
            C: clampNum(C * 0.9, 0, 0.32),
            h: H,
          },
        },
        { role: "深影", lch: { L: darkL, C: clampNum(C * 0.55, 0, 0.32), h: H } },
        { role: "淡光", lch: { L: lightL, C: clampNum(C * 0.22, 0, 0.32), h: H } },
      ];
  }
}

function summarizeMode(mode: VisionMode, palette: readonly PaletteSwatch[]): VisionRiskSummary {
  const modeMeta = VISION_MODE_OPTIONS.find((m) => m.id === mode) ?? VISION_MODE_OPTIONS[0];
  let minPairDeltaE = Number.POSITIVE_INFINITY;
  let confusionRiskCount = 0;
  let aaNormalPassCount = 0;
  let aaLargePassCount = 0;
  let aaaPassCount = 0;

  const sims = palette.map((sw) => {
    const rgb = simulateVisionRgb255(sw.rgb, mode);
    return {
      rgb,
      lab: srgb255ToOklab(rgb),
      lum: relativeLuminanceFromRgb255(rgb),
    };
  });

  for (let i = 0; i < sims.length; i += 1) {
    for (let j = i + 1; j < sims.length; j += 1) {
      const dE = oklabDeltaE(sims[i].lab, sims[j].lab);
      if (dE < minPairDeltaE) minPairDeltaE = dE;
      if (dE < CHC_CONFUSION_DELTA_E_THRESHOLD) confusionRiskCount += 1;
      const ratio = wcagContrastRatio(sims[i].lum, sims[j].lum);
      if (ratio >= 3.0) aaLargePassCount += 1;
      if (ratio >= 4.5) aaNormalPassCount += 1;
      if (ratio >= 7.0) aaaPassCount += 1;
    }
  }

  return {
    mode,
    label: modeMeta.shortLabel,
    minPairDeltaE: Number.isFinite(minPairDeltaE) ? normalizeZero(minPairDeltaE) : 0,
    confusionRiskCount,
    aaNormalPassCount,
    aaLargePassCount,
    aaaPassCount,
  };
}

export function evaluateColorHarmony(rawConfig: ColorHarmonyConfig): ColorHarmonyEvaluation {
  const config: ColorHarmonyConfig = {
    label: rawConfig.label,
    presetId: rawConfig.presetId,
    harmonyRule: rawConfig.harmonyRule,
    baseLightness: clampNum(rawConfig.baseLightness, 0.15, 0.92),
    baseChroma: clampNum(rawConfig.baseChroma, 0.0, 0.32),
    baseHueDeg: wrapHue(rawConfig.baseHueDeg),
    spreadDeg: clampNum(rawConfig.spreadDeg, 10, 60),
    toneContrastPct: clampNum(rawConfig.toneContrastPct, 0, 100),
    visionMode: rawConfig.visionMode,
  };

  const targets = buildHarmonyTargets(config);
  const palette: PaletteSwatch[] = targets.map((t, index) => {
    const clamped = clampOklchToSrgb(t.lch);
    const okLab = srgb255ToOklab(clamped.rgb);
    const lum = relativeLuminanceFromRgb255(clamped.rgb);
    const simRgb = simulateVisionRgb255(clamped.rgb, config.visionMode);
    const simLab = srgb255ToOklab(simRgb);
    const simLum = relativeLuminanceFromRgb255(simRgb);
    return {
      index,
      role: t.role,
      targetLch: t.lch,
      clampedLch: clamped.lch,
      hex: clamped.hex,
      rgb: clamped.rgb,
      okLab,
      luminance: lum,
      simulatedHex: rgb255ToHex(simRgb),
      simulatedRgb: simRgb,
      simulatedOkLab: simLab,
      simulatedLuminance: simLum,
      wasGamutClamped: clamped.wasClamped,
    };
  });

  // 5-step tone ramp (100 / 300 / 500 / 700 / 900) driven by baseHueDeg & toneContrastPct
  const contrastFactor = clampNum(config.toneContrastPct, 0, 100) / 100;
  const maxSpan = 0.1 + contrastFactor * 0.32;
  const stepSpecs: readonly {
    readonly step: 100 | 300 | 500 | 700 | 900;
    readonly offset: number;
    readonly cScale: number;
  }[] = [
    { step: 100, offset: maxSpan, cScale: 0.25 },
    { step: 300, offset: maxSpan * 0.5, cScale: 0.65 },
    { step: 500, offset: 0, cScale: 1.0 },
    { step: 700, offset: -maxSpan * 0.5, cScale: 0.85 },
    { step: 900, offset: -maxSpan, cScale: 0.55 },
  ];
  const toneRamp: ToneRampStep[] = stepSpecs.map((spec) => {
    const clamped = clampOklchToSrgb({
      L: clampNum(config.baseLightness + spec.offset, 0.12, 0.96),
      C: clampNum(config.baseChroma * spec.cScale, 0, 0.32),
      h: config.baseHueDeg,
    });
    const simRgb = simulateVisionRgb255(clamped.rgb, config.visionMode);
    return {
      step: spec.step,
      lch: clamped.lch,
      hex: clamped.hex,
      simulatedHex: rgb255ToHex(simRgb),
      luminance: relativeLuminanceFromRgb255(clamped.rgb),
    };
  });

  // C(5,2) = 10 pairs evaluated using simulated luminance for the active vision mode
  const pairs: ContrastPairResult[] = [];
  for (let i = 0; i < palette.length; i += 1) {
    for (let j = i + 1; j < palette.length; j += 1) {
      const a = palette[i];
      const b = palette[j];
      const ratio = wcagContrastRatio(a.simulatedLuminance, b.simulatedLuminance);
      const normalRatio = wcagContrastRatio(a.luminance, b.luminance);
      const deltaE = oklabDeltaE(a.simulatedOkLab, b.simulatedOkLab);
      const normalDeltaE = oklabDeltaE(a.okLab, b.okLab);
      pairs.push({
        indexA: i,
        indexB: j,
        roleA: a.role,
        roleB: b.role,
        hexA: a.hex,
        hexB: b.hex,
        simHexA: a.simulatedHex,
        simHexB: b.simulatedHex,
        ratio,
        normalRatio,
        passesAaNormal: ratio >= 4.5,
        passesAaLarge: ratio >= 3.0,
        passesAaa: ratio >= 7.0,
        deltaE,
        normalDeltaE,
        isConfusionRisk: deltaE < CHC_CONFUSION_DELTA_E_THRESHOLD,
      });
    }
  }

  const activeSummary = summarizeMode(config.visionMode, palette);
  const deficiencyModes: readonly ("protanopia" | "deuteranopia" | "tritanopia")[] = [
    "protanopia",
    "deuteranopia",
    "tritanopia",
  ];
  const deficiencySummaries = deficiencyModes.map((m) => summarizeMode(m, palette));
  let worst = deficiencySummaries[0];
  for (const s of deficiencySummaries) {
    if (
      s.confusionRiskCount > worst.confusionRiskCount ||
      (s.confusionRiskCount === worst.confusionRiskCount && s.minPairDeltaE < worst.minPairDeltaE)
    ) {
      worst = s;
    }
  }

  return {
    config,
    baseHex: palette[0].hex,
    palette,
    toneRamp,
    pairs,
    activeSummary,
    worstDeficiencyMode: worst.mode as "protanopia" | "deuteranopia" | "tritanopia",
    worstDeficiencyMinDeltaE: worst.minPairDeltaE,
    worstDeficiencyRiskCount: worst.confusionRiskCount,
    deficiencySummaries,
    totalPairs: pairs.length,
  };
}

/* ============================================================================
 * Strict JSON Scanner (bytes / nodes / depth / duplicate decoded keys /
 * control & short-escape keys / lone surrogates / proto & quarantine keys /
 * numeric overflow like 1e309)
 * ========================================================================== */

const utf8Encoder = new TextEncoder();

export interface StrictJsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly allowQuarantinedKey?: boolean;
}

export function scanStrictChcJson(
  rawText: string,
  limits: StrictJsonScanLimits,
): ValidationResult<unknown> {
  if (typeof rawText !== "string") {
    return { ok: false, error: "JSON データは文字列である必要があります。" };
  }
  // Check raw UTF-8 byte length BEFORE stripping BOM
  const byteLen = utf8Encoder.encode(rawText).byteLength;
  if (byteLen === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  if (byteLen > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString("ja-JP")} B）を超えています。`,
    };
  }
  const source = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  if (source.trim().length === 0) {
    return { ok: false, error: "JSON データが空または BOM のみです。" };
  }

  let idx = 0;
  let nodes = 0;
  const len = source.length;

  const isWs = (ch: string) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
  const skipWs = () => {
    while (idx < len && isWs(source[idx])) idx += 1;
  };
  const bumpNode = (): boolean => {
    nodes += 1;
    return nodes <= limits.maxNodes;
  };

  const parseString = (isObjectKey: boolean): ValidationResult<string> => {
    if (source[idx] !== '"') return { ok: false, error: "文字列の開始引用符がありません。" };
    idx += 1;
    let out = "";
    while (idx < len) {
      const ch = source[idx];
      const code = source.charCodeAt(idx);
      if (ch === '"') {
        idx += 1;
        if (isObjectKey) {
          if (isForbiddenChcKey(out)) {
            return { ok: false, error: `禁止されたオブジェクトキー（${out}）が含まれています。` };
          }
          if (!limits.allowQuarantinedKey && out === "__quarantined") {
            return { ok: false, error: "隔離用予約キー（__quarantined）は読み込めません。" };
          }
        }
        return { ok: true, value: out };
      }
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
        return { ok: false, error: "文字列内に生の制御文字または不可視 BOM が含まれています。" };
      }
      if (ch === "\\") {
        idx += 1;
        if (idx >= len) return { ok: false, error: "不正なエスケープシーケンスです。" };
        const esc = source[idx];
        idx += 1;
        let decoded = "";
        if (esc === '"') decoded = '"';
        else if (esc === "\\") decoded = "\\";
        else if (esc === "/") decoded = "/";
        else if (esc === "b") decoded = "\b";
        else if (esc === "f") decoded = "\f";
        else if (esc === "n") decoded = "\n";
        else if (esc === "r") decoded = "\r";
        else if (esc === "t") decoded = "\t";
        else if (esc === "u") {
          const hex = source.slice(idx, idx + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return { ok: false, error: "不正な Unicode エスケープです。" };
          }
          idx += 4;
          const unit = Number.parseInt(hex, 16);
          if (
            isObjectKey &&
            ((unit >= 0x00 && unit <= 0x1f) || (unit >= 0x7f && unit <= 0x9f) || unit === 0xfeff)
          ) {
            return { ok: false, error: "キー内に制御文字または BOM エスケープは使用できません。" };
          }
          if (unit >= 0xd800 && unit <= 0xdbff) {
            // Require valid low surrogate immediately following
            if (source[idx] !== "\\" || source[idx + 1] !== "u") {
              return { ok: false, error: "孤立した上位サロゲートが含まれています。" };
            }
            const lowHex = source.slice(idx + 2, idx + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(lowHex)) {
              return { ok: false, error: "孤立した上位サロゲートが含まれています。" };
            }
            const lowUnit = Number.parseInt(lowHex, 16);
            if (lowUnit < 0xdc00 || lowUnit > 0xdfff) {
              return { ok: false, error: "孤立した上位サロゲートが含まれています。" };
            }
            idx += 6;
            decoded = String.fromCharCode(unit, lowUnit);
          } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            return { ok: false, error: "孤立した下位サロゲートが含まれています。" };
          } else {
            decoded = String.fromCharCode(unit);
          }
        } else {
          return { ok: false, error: `未知のエスケープ文字（\\${esc}）です。` };
        }
        if (isObjectKey) {
          const dCode = decoded.charCodeAt(0);
          if (
            decoded.length === 1 &&
            ((dCode >= 0x00 && dCode <= 0x1f) ||
              (dCode >= 0x7f && dCode <= 0x9f) ||
              dCode === 0xfeff)
          ) {
            return { ok: false, error: "キー内に制御文字エスケープは使用できません。" };
          }
        }
        out += decoded;
      } else {
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = idx + 1 < len ? source.charCodeAt(idx + 1) : 0;
          if (next < 0xdc00 || next > 0xdfff) {
            return { ok: false, error: "孤立した上位サロゲートが含まれています。" };
          }
          out += ch + source[idx + 1];
          idx += 2;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          return { ok: false, error: "孤立した下位サロゲートが含まれています。" };
        } else {
          out += ch;
          idx += 1;
        }
      }
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): ValidationResult<number> => {
    const start = idx;
    if (source[idx] === "-") idx += 1;
    if (source[idx] === "0") {
      idx += 1;
    } else if (source[idx] >= "1" && source[idx] <= "9") {
      while (idx < len && source[idx] >= "0" && source[idx] <= "9") idx += 1;
    } else {
      return { ok: false, error: "数値形式が不正です。" };
    }
    if (source[idx] === ".") {
      idx += 1;
      if (!(idx < len && source[idx] >= "0" && source[idx] <= "9")) {
        return { ok: false, error: "小数部がありません。" };
      }
      while (idx < len && source[idx] >= "0" && source[idx] <= "9") idx += 1;
    }
    if (source[idx] === "e" || source[idx] === "E") {
      idx += 1;
      if (source[idx] === "+" || source[idx] === "-") idx += 1;
      if (!(idx < len && source[idx] >= "0" && source[idx] <= "9")) {
        return { ok: false, error: "指数部がありません。" };
      }
      while (idx < len && source[idx] >= "0" && source[idx] <= "9") idx += 1;
    }
    const token = source.slice(start, idx);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `有限でない数値（${token}）は使用できません。` };
    }
    return { ok: true, value: normalizeZero(num) };
  };

  // Container depth increments ONLY on '{' or '[' so depth 16 with scalar leaves passes and depth 17 fails
  const parseValue = (containerDepth: number): ValidationResult<unknown> => {
    skipWs();
    if (idx >= len) return { ok: false, error: "予期しない JSON 終端です。" };
    const ch = source[idx];

    if (ch === "{") {
      const nextDepth = containerDepth + 1;
      if (nextDepth > limits.maxDepth) {
        return {
          ok: false,
          error: `JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`,
        };
      }
      if (!bumpNode()) {
        return { ok: false, error: `JSON のノード数が上限（${limits.maxNodes}）を超えています。` };
      }
      idx += 1;
      const obj: Record<string, unknown> = Object.create(null);
      const seenKeys = new Set<string>();
      skipWs();
      if (source[idx] === "}") {
        idx += 1;
        return { ok: true, value: obj };
      }
      while (true) {
        skipWs();
        const keyRes = parseString(true);
        if (!keyRes.ok) return keyRes;
        if (seenKeys.has(keyRes.value)) {
          return {
            ok: false,
            error: `重複したオブジェクトキー（${keyRes.value}）が含まれています。`,
          };
        }
        seenKeys.add(keyRes.value);
        skipWs();
        if (source[idx] !== ":")
          return { ok: false, error: "オブジェクトキー後にコロンがありません。" };
        idx += 1;
        const valRes = parseValue(nextDepth);
        if (!valRes.ok) return valRes;
        obj[keyRes.value] = valRes.value;
        skipWs();
        if (source[idx] === "}") {
          idx += 1;
          return { ok: true, value: obj };
        }
        if (source[idx] !== ",")
          return { ok: false, error: "オブジェクトの区切りカンマがありません。" };
        idx += 1;
      }
    }

    if (ch === "[") {
      const nextDepth = containerDepth + 1;
      if (nextDepth > limits.maxDepth) {
        return {
          ok: false,
          error: `JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`,
        };
      }
      if (!bumpNode()) {
        return { ok: false, error: `JSON のノード数が上限（${limits.maxNodes}）を超えています。` };
      }
      idx += 1;
      const arr: unknown[] = [];
      skipWs();
      if (source[idx] === "]") {
        idx += 1;
        return { ok: true, value: arr };
      }
      while (true) {
        const valRes = parseValue(nextDepth);
        if (!valRes.ok) return valRes;
        arr.push(valRes.value);
        skipWs();
        if (source[idx] === "]") {
          idx += 1;
          return { ok: true, value: arr };
        }
        if (source[idx] !== ",") return { ok: false, error: "配列の区切りカンマがありません。" };
        idx += 1;
      }
    }

    if (!bumpNode()) {
      return { ok: false, error: `JSON のノード数が上限（${limits.maxNodes}）を超えています。` };
    }
    if (ch === '"') return parseString(false);
    if (ch === "t" && source.startsWith("true", idx)) {
      idx += 4;
      return { ok: true, value: true };
    }
    if (ch === "f" && source.startsWith("false", idx)) {
      idx += 5;
      return { ok: true, value: false };
    }
    if (ch === "n" && source.startsWith("null", idx)) {
      idx += 4;
      return { ok: true, value: null };
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    return { ok: false, error: `不正な JSON トークン（${ch}）です。` };
  };

  const result = parseValue(0);
  if (!result.ok) return result;
  skipWs();
  if (idx !== len) {
    return { ok: false, error: "JSON の末尾に余分なデータがあります。" };
  }
  return result;
}

export function importChcPackJson(rawText: string): ValidationResult<ColorHarmonyConfig> {
  const scanRes = scanStrictChcJson(rawText, {
    maxBytes: CHC_MAX_IMPORT_BYTES,
    maxNodes: CHC_MAX_SINGLE_NODES,
    maxDepth: CHC_MAX_SINGLE_DEPTH,
    allowQuarantinedKey: false,
  });
  if (!scanRes.ok) return scanRes;

  const root = scanRes.value;
  if (root === null || typeof root !== "object" || Array.isArray(root)) {
    return { ok: false, error: "配色パックのトップレベルはオブジェクトである必要があります。" };
  }
  const obj = root as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `配色パックに未知のキー（${key}）が含まれています。` };
    }
  }
  if (obj.schema !== CHC_STORAGE_SCHEMA || obj.version !== 1) {
    return { ok: false, error: "配色パックのスキーマまたはバージョンが一致しません。" };
  }
  if (
    obj.exportedAt !== undefined &&
    (typeof obj.exportedAt !== "string" || hasControlOrLoneSurrogate(obj.exportedAt))
  ) {
    return { ok: false, error: "exportedAt フィールドが不正です。" };
  }
  return validateChcConfig(obj.config);
}

/* ============================================================================
 * Sanitization & 4-Format Exports (JSON / CSV / Markdown / SVG)
 * ========================================================================== */

// Single-pass local path stripper preserving leading https?://... and trailing version/ratio tokens like v1.0 / 1/2
const PATH_STRIP_SINGLE_PASS_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/(?:localhost)?\/[^\s"'<>]+|\/(?:Users|home)\/[^\s"'<>]+|[A-Za-z]:[\\/][^\s"'<>]+)/g;

export function stripLocalPaths(text: string): string {
  return text.replace(PATH_STRIP_SINGLE_PASS_RE, (full, httpUrl?: string) => {
    if (httpUrl) return full;
    return "[path]";
  });
}

function stripControlAndLoneSurrogates(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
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

// Excludes 0x09 (\t), 0x0a (\n), 0x0d (\r) so leading tab/CR/LF formula prefixes are NEVER swallowed
function isCsvLeadingInvisibleCode(code: number): boolean {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  return (
    code <= 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x2000 && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

export function sanitizeCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  let text = String(raw ?? "");
  text = text.replace(/\uFEFF/g, "");
  text = stripLocalPaths(text);

  const isPureNegative = PURE_NEGATIVE_NUMBER_RE.test(text);
  let i = 0;
  while (i < text.length && isCsvLeadingInvisibleCode(text.charCodeAt(i))) {
    i += 1;
  }
  const firstVisible = text.slice(i);
  const needsFormulaGuard =
    !isPureNegative &&
    firstVisible.length > 0 &&
    (firstVisible.startsWith("=") ||
      firstVisible.startsWith("+") ||
      firstVisible.startsWith("-") ||
      firstVisible.startsWith("@") ||
      firstVisible.startsWith("\t") ||
      firstVisible.startsWith("\r") ||
      firstVisible.startsWith("\n"));

  const guarded = needsFormulaGuard ? `'${text}` : text;
  if (/[",\r\n\t]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

const NAMED_HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ["tab", "\t"],
  ["newline", "\n"],
  ["nbsp", "\u00a0"],
  ["colon", ":"],
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

const HTML_ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);?/g;

function decodeHtmlEntityPass(input: string): string {
  return input.replace(HTML_ENTITY_RE, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const cp = Number.parseInt(body.slice(2), 16);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return ""; // Never materialize lone surrogate
      return String.fromCodePoint(cp);
    }
    if (body.startsWith("#")) {
      const cp = Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return ""; // Never materialize lone surrogate
      return String.fromCodePoint(cp);
    }
    const mapped = NAMED_HTML_ENTITIES.get(body.toLowerCase());
    return mapped !== undefined ? mapped : full;
  });
}

function isMdInvisibleCode(code: number): boolean {
  return (
    (code >= 0x00 && code <= 0x1f) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x2000 && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function stripMdInvisibleAndSurrogates(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (isMdInvisibleCode(code)) continue;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += input[i];
  }
  return out;
}

// Non-global regex to prevent stateful lastIndex bugs
const MD_DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file)\s*:/i;
const MD_ESCAPE_SINGLE_PASS_RE = /[\\`*_{}[\]()#+\-.!|<>]/g;

export function sanitizeMarkdownText(raw: unknown): ValidationResult<string> {
  if (typeof raw === "number") {
    return { ok: true, value: Number.isFinite(raw) ? String(normalizeZero(raw)) : "—" };
  }
  let cur = stripLocalPaths(String(raw ?? "").replace(/[\r\n]+/g, " "));
  let converged = false;
  for (let pass = 0; pass < 8; pass += 1) {
    const strippedBefore = stripMdInvisibleAndSurrogates(cur);
    if (MD_DANGEROUS_SCHEME_RE.test(strippedBefore)) {
      return { ok: false, error: "危険なスキームを含む文字列は Markdown 書き出しできません。" };
    }
    const decoded = decodeHtmlEntityPass(strippedBefore);
    const cleaned = stripMdInvisibleAndSurrogates(decoded);
    if (MD_DANGEROUS_SCHEME_RE.test(cleaned)) {
      return { ok: false, error: "危険なスキームを含む文字列は Markdown 書き出しできません。" };
    }
    if (cleaned === cur) {
      converged = true;
      break;
    }
    cur = cleaned;
  }
  if (!converged) {
    return { ok: false, error: "文字列のサニタイズが収束しなかったため書き出しを中断しました。" };
  }
  const finalSafe = stripControlAndLoneSurrogates(cur);
  if (MD_DANGEROUS_SCHEME_RE.test(finalSafe)) {
    return { ok: false, error: "危険なスキームを含む文字列は Markdown 書き出しできません。" };
  }
  const escaped = finalSafe.replace(MD_ESCAPE_SINGLE_PASS_RE, (ch) => `\\${ch}`);
  return { ok: true, value: escaped };
}

export function escapeXmlText(raw: string): string {
  return stripControlAndLoneSurrogates(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtNum(v: number, digits = 2): string {
  return Number.isFinite(v) ? normalizeZero(v).toFixed(digits) : "—";
}

export function exportChcJson(
  config: ColorHarmonyConfig,
  exportedAt = "2026-12-24T00:00:00.000Z",
): ValidationResult<string> {
  const valid = validateChcConfig(config);
  if (!valid.ok) return valid;
  const payload = {
    schema: CHC_STORAGE_SCHEMA,
    version: 1,
    exportedAt: stripControlAndLoneSurrogates(exportedAt),
    config: valid.value,
  };
  return { ok: true, value: JSON.stringify(payload, null, 2) };
}

export function exportChcCsv(evaluation: ColorHarmonyEvaluation): ValidationResult<string> {
  const rows: string[] = [];
  rows.push(
    [
      "区分",
      "名称/ペア",
      "元HEX",
      "色覚HEX",
      "OKLCH_L",
      "OKLCH_C",
      "OKLCH_H",
      "コントラスト比",
      "AA通常",
      "AA大文字",
      "AAA",
      "ΔE_OK",
      "誤認リスク",
    ]
      .map(sanitizeCsvCell)
      .join(","),
  );
  for (const sw of evaluation.palette) {
    rows.push(
      [
        "パレット",
        `${evaluation.config.label} / ${sw.role}`,
        sw.hex,
        sw.simulatedHex,
        fmtNum(sw.clampedLch.L, 3),
        fmtNum(sw.clampedLch.C, 3),
        fmtNum(sw.clampedLch.h, 1),
        "",
        "",
        "",
        "",
        "",
        sw.wasGamutClamped ? "色域調整" : "—",
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }
  for (const step of evaluation.toneRamp) {
    rows.push(
      [
        "濃淡",
        String(step.step),
        step.hex,
        step.simulatedHex,
        fmtNum(step.lch.L, 3),
        fmtNum(step.lch.C, 3),
        fmtNum(step.lch.h, 1),
        "",
        "",
        "",
        "",
        "",
        "—",
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }
  for (const p of evaluation.pairs) {
    rows.push(
      [
        "ペア検証",
        `${p.roleA}×${p.roleB}`,
        `${p.hexA}/${p.hexB}`,
        `${p.simHexA}/${p.simHexB}`,
        "",
        "",
        "",
        fmtNum(p.ratio, 2),
        p.passesAaNormal ? "合格" : "不足",
        p.passesAaLarge ? "合格" : "不足",
        p.passesAaa ? "合格" : "不足",
        fmtNum(p.deltaE, 3),
        p.isConfusionRisk ? "注意" : "OK",
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }
  // Single UTF-8 BOM prefix
  return { ok: true, value: `\uFEFF${rows.join("\r\n")}` };
}

export function exportChcMarkdown(evaluation: ColorHarmonyEvaluation): ValidationResult<string> {
  const labelRes = sanitizeMarkdownText(evaluation.config.label);
  if (!labelRes.ok) return labelRes;
  const modeMeta =
    VISION_MODE_OPTIONS.find((m) => m.id === evaluation.config.visionMode) ??
    VISION_MODE_OPTIONS[0];
  const ruleMeta =
    HARMONY_RULE_OPTIONS.find((r) => r.id === evaluation.config.harmonyRule) ??
    HARMONY_RULE_OPTIONS[0];

  const lines: string[] = [
    `# 配色ハーモニー＆色覚多様性検証レポート: ${labelRes.value}`,
    "",
    `- 配色ルール: ${ruleMeta.label}`,
    `- 表示色覚モード: ${modeMeta.label}`,
    `- 基準 OkLCH: L=${fmtNum(evaluation.config.baseLightness, 2)} / C=${fmtNum(evaluation.config.baseChroma, 2)} / H=${fmtNum(evaluation.config.baseHueDeg, 0)}° / 広がり=${fmtNum(evaluation.config.spreadDeg, 0)}° / 濃淡幅=${fmtNum(evaluation.config.toneContrastPct, 0)}%`,
    `- 選択色覚サマリー: AA通常 ${evaluation.activeSummary.aaNormalPassCount}/${evaluation.totalPairs} · AA大文字 ${evaluation.activeSummary.aaLargePassCount}/${evaluation.totalPairs} · AAA ${evaluation.activeSummary.aaaPassCount}/${evaluation.totalPairs} · 最小 ΔE_OK=${fmtNum(evaluation.activeSummary.minPairDeltaE, 3)} · 誤認リスク=${evaluation.activeSummary.confusionRiskCount}`,
    `- 全3色覚型最悪値 (${evaluation.worstDeficiencyMode}): 最小 ΔE_OK=${fmtNum(evaluation.worstDeficiencyMinDeltaE, 3)} · 誤認リスク=${evaluation.worstDeficiencyRiskCount}`,
    "",
    "## 調和パレット（5色）",
    "",
    "| 役割 | 標準 HEX | 色覚 HEX | L | C | H° |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const sw of evaluation.palette) {
    const roleRes = sanitizeMarkdownText(sw.role);
    if (!roleRes.ok) return roleRes;
    lines.push(
      `| ${roleRes.value} | ${sw.hex} | ${sw.simulatedHex} | ${fmtNum(sw.clampedLch.L, 3)} | ${fmtNum(sw.clampedLch.C, 3)} | ${fmtNum(sw.clampedLch.h, 1)} |`,
    );
  }
  lines.push(
    "",
    "## ペア間 WCAG 2.1 コントラスト適合表（10組）",
    "",
    "| ペア | コントラスト比 | AA通常 | AA大文字 | AAA | ΔE_OK | 判定 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const p of evaluation.pairs) {
    const pairLabel = sanitizeMarkdownText(`${p.roleA} × ${p.roleB}`);
    if (!pairLabel.ok) return pairLabel;
    lines.push(
      `| ${pairLabel.value} | ${fmtNum(p.ratio, 2)}:1 | ${p.passesAaNormal ? "合格" : "不足"} | ${p.passesAaLarge ? "合格" : "不足"} | ${p.passesAaa ? "合格" : "不足"} | ${fmtNum(p.deltaE, 3)} | ${p.isConfusionRisk ? "注意" : "OK"} |`,
    );
  }
  return { ok: true, value: lines.join("\n") };
}

/** Standalone SVG swatch sheet using ONLY resolved literal HEX colors (zero var(--), zero url(, zero clipPath). */
export function exportChcSvgSwatchSheet(
  evaluation: ColorHarmonyEvaluation,
): ValidationResult<string> {
  const safeTitle = escapeXmlText(stripLocalPaths(evaluation.config.label));
  const width = 640;
  const height = 280;
  const colW = 112;
  const startX = 24;
  const gap = 8;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<title>${safeTitle}</title>`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#141518" rx="8"/>`,
    `<text x="24" y="30" fill="#E6E8EC" font-family="sans-serif" font-size="16" font-weight="bold">${safeTitle}</text>`,
    `<text x="24" y="50" fill="#B0B6C2" font-family="sans-serif" font-size="11">${escapeXmlText(`Standard vs ${evaluation.config.visionMode} | min dE=${fmtNum(evaluation.activeSummary.minPairDeltaE, 3)} | risk=${evaluation.activeSummary.confusionRiskCount}`)}</text>`,
  ];

  evaluation.palette.forEach((sw, i) => {
    const x = startX + i * (colW + gap);
    parts.push(
      `<rect x="${x}" y="68" width="${colW}" height="52" fill="${sw.hex}" rx="4" stroke="#343841"/>`,
    );
    parts.push(
      `<rect x="${x}" y="126" width="${colW}" height="42" fill="${sw.simulatedHex}" rx="4" stroke="#343841"/>`,
    );
    parts.push(
      `<text x="${x + 6}" y="185" fill="#E6E8EC" font-family="sans-serif" font-size="11">${escapeXmlText(sw.role)} ${sw.hex}</text>`,
    );
    parts.push(
      `<text x="${x + 6}" y="200" fill="#939AA9" font-family="monospace" font-size="10">SIM ${sw.simulatedHex}</text>`,
    );
  });

  parts.push(
    `<text x="24" y="222" fill="#B0B6C2" font-family="sans-serif" font-size="10">5-Step Tone Ramp (100 - 900)</text>`,
  );
  evaluation.toneRamp.forEach((step, i) => {
    const x = startX + i * (colW + gap);
    parts.push(
      `<rect x="${x}" y="228" width="${colW}" height="28" fill="${step.hex}" rx="3" stroke="#343841"/>`,
    );
    parts.push(
      `<text x="${x + 6}" y="268" fill="#B0B6C2" font-family="monospace" font-size="10">${step.step} ${step.hex}</text>`,
    );
  });

  parts.push("</svg>");
  return { ok: true, value: parts.join("\n") };
}
