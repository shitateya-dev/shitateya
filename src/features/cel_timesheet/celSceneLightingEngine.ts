/**
 * Pure Color Science & Cel Scene Lighting Engine (Issue #1365).
 *
 * Deterministic physical color-space pipeline (sRGB <-> Linear RGB <-> CIELAB D65 / OkLCH):
 * - 6 required character base color parts (`skin`, `hair`, `sclera`, `iris`, `outfit_main`, `outfit_accent`)
 * - 4-tone output per part: Lit Base / Shadow 1 / Shadow 2 / Rim Highlight
 * - Skin-tone hue preservation (monotonic under non-neutral lighting)
 * - CIELAB separation & crush/blowout audit (`pass` | `warn` | `fail`)
 * - 2 real-time SVG builders (4-tone matrix & CIELAB L* / hue vector plot)
 * - 4 sanitized exports (JSON pack / CSV / Markdown / SVG)
 * - Strict non-recursive raw JSON scanner (pre-parse UTF-8 1 MiB, BOM, depth 16, 10k nodes,
 *   short-escape/control/surrogate/duplicate-key/pollution-key/number/schema validation)
 */

export const CEL_LIGHTING_FORMAT = "shitateya.cel-scene-lighting-pack";
export const CEL_LIGHTING_SCHEMA_VERSION = 1;
export const CEL_LIGHTING_SINGLE_MAX_BYTES = 1_048_576; // 1 MiB
export const CEL_LIGHTING_STORAGE_MAX_BYTES = 4_194_304; // 4 MiB
export const CEL_LIGHTING_MAX_JSON_DEPTH = 16;
export const CEL_LIGHTING_MAX_JSON_NODES = 10_000;
export const CEL_LIGHTING_STORAGE_MAX_NODES = 100_000;
export const CSV_UTF8_BOM = "\uFEFF";

export const CEL_LIGHTING_PART_IDS = [
  "skin",
  "hair",
  "sclera",
  "iris",
  "outfit_main",
  "outfit_accent",
] as const;

export type CelLightingPartId = (typeof CEL_LIGHTING_PART_IDS)[number];

export type CelLightingPresetId =
  | "daylight_normal"
  | "golden_sunset"
  | "midnight_moonlight"
  | "fluorescent_classroom"
  | "neon_cyber_night"
  | "crushed_shadow_stress";

export type AuditStatus = "pass" | "warn" | "fail";

export interface CelLightingPartSpec {
  readonly id: CelLightingPartId;
  readonly label: string;
  readonly skinProtect: boolean;
  readonly defaultHex: string;
}

export const CEL_LIGHTING_PART_SPECS: readonly CelLightingPartSpec[] = [
  { id: "skin", label: "肌", skinProtect: true, defaultHex: "#F4C9AA" },
  { id: "hair", label: "髪", skinProtect: false, defaultHex: "#3B5B8C" },
  { id: "sclera", label: "白目", skinProtect: false, defaultHex: "#F2F4F8" },
  { id: "iris", label: "瞳", skinProtect: false, defaultHex: "#3C6EA8" },
  { id: "outfit_main", label: "衣装主色", skinProtect: false, defaultHex: "#2F6E6A" },
  { id: "outfit_accent", label: "衣装差し色", skinProtect: false, defaultHex: "#D15B62" },
];

export type CelLightingBaseColors = Readonly<Record<CelLightingPartId, string>>;

export interface CelLightingSettings {
  readonly ambientKelvin: number; // 1800..12000
  readonly ambientTint: number; // -100..100 (green..magenta)
  readonly ambientMixPct: number; // 0..100
  readonly exposureEv: number; // -3.0..2.0
  readonly skinPreservePct: number; // 0..100
  readonly shadow1DepthPct: number; // 5..65
  readonly shadow2ExtraPct: number; // 5..45
  readonly shadowHueShiftDeg: number; // -60..60
  readonly rimHighlightPct: number; // 0..100
  readonly rimKelvin: number; // 2000..12000
}

export interface CelLightingConfig {
  readonly presetId: CelLightingPresetId | "custom";
  readonly settings: CelLightingSettings;
  readonly baseColors: CelLightingBaseColors;
}

export interface LabColor {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

export interface OklchColor {
  readonly l: number;
  readonly c: number;
  readonly h: number; // 0..360
}

export interface ToneSample {
  readonly hex: string;
  readonly lab: LabColor;
  readonly oklch: OklchColor;
}

export interface CelLightingPartResult {
  readonly id: CelLightingPartId;
  readonly label: string;
  readonly skinProtect: boolean;
  readonly base: ToneSample;
  readonly litBase: ToneSample;
  readonly shadow1: ToneSample;
  readonly shadow2: ToneSample;
  readonly rimHighlight: ToneSample;
  /** Signed ΔL*1 = L*(litBase) - L*(shadow1) */
  readonly shadow1DeltaL: number;
  /** ΔE*76 between litBase and shadow1 */
  readonly shadow1DeltaE76: number;
  /** Signed ΔL*2 = L*(shadow1) - L*(shadow2) */
  readonly shadow2DeltaL: number;
  /** ΔE*76 between base and litBase */
  readonly deltaEFromBase: number;
  /** Shortest OkLCH hue drift (deg, 0..180) between base and litBase */
  readonly hueDriftDeg: number;
}

export interface CelLightingAuditIssue {
  readonly code: "shadow1_delta_l" | "eye_contrast" | "dark_crush" | "shadow_blowout";
  readonly severity: "warn" | "fail";
  readonly message: string;
}

export interface CelLightingAudit {
  readonly status: AuditStatus;
  readonly minShadow1DeltaL: number;
  readonly eyeContrastDeltaL: number;
  readonly darkCrushCount: number;
  readonly shadowBlowoutCount: number;
  readonly skinHueDriftDeg: number;
  readonly issues: readonly CelLightingAuditIssue[];
}

export interface CelLightingModelResult {
  readonly config: CelLightingConfig;
  readonly parts: readonly CelLightingPartResult[];
  readonly audit: CelLightingAudit;
}

export interface CelLightingPreset {
  readonly id: CelLightingPresetId;
  readonly label: string;
  readonly description: string;
  readonly settings: CelLightingSettings;
}

export const CEL_LIGHTING_LIMITS = {
  ambientKelvin: { min: 1800, max: 12000 },
  ambientTint: { min: -100, max: 100 },
  ambientMixPct: { min: 0, max: 100 },
  exposureEv: { min: -3.0, max: 2.0 },
  skinPreservePct: { min: 0, max: 100 },
  shadow1DepthPct: { min: 5, max: 65 },
  shadow2ExtraPct: { min: 5, max: 45 },
  shadowHueShiftDeg: { min: -60, max: 60 },
  rimHighlightPct: { min: 0, max: 100 },
  rimKelvin: { min: 2000, max: 12000 },
} as const;

export const AUDIT_THRESHOLDS = {
  shadow1DeltaLFail: 6.0,
  shadow1DeltaLWarn: 10.0,
  eyeContrastFail: 12.0,
  eyeContrastWarn: 22.0,
  darkCrushL: 4.0,
  shadowBlowoutL: 98.0,
} as const;

export const CEL_LIGHTING_PRESETS: readonly CelLightingPreset[] = [
  {
    id: "daylight_normal",
    label: "昼間基準",
    description: "標準昼光・明暗バランス基準（合格見本）",
    settings: {
      ambientKelvin: 6500,
      ambientTint: 0,
      ambientMixPct: 12,
      exposureEv: 0,
      skinPreservePct: 60,
      shadow1DepthPct: 26,
      shadow2ExtraPct: 20,
      shadowHueShiftDeg: -14,
      rimHighlightPct: 36,
      rimKelvin: 6800,
    },
  },
  {
    id: "golden_sunset",
    label: "夕焼け逆光",
    description: "暖色キー光＋紫系クール影（合格見本）",
    settings: {
      ambientKelvin: 3100,
      ambientTint: 46,
      ambientMixPct: 68,
      exposureEv: -0.05,
      skinPreservePct: 65,
      shadow1DepthPct: 30,
      shadow2ExtraPct: 22,
      shadowHueShiftDeg: -32,
      rimHighlightPct: 62,
      rimKelvin: 2600,
    },
  },
  {
    id: "midnight_moonlight",
    label: "深夜月光",
    description: "寒色青環境光＋肌色保護優先（合格見本）",
    settings: {
      ambientKelvin: 9800,
      ambientTint: -10,
      ambientMixPct: 64,
      exposureEv: -0.35,
      skinPreservePct: 75,
      shadow1DepthPct: 28,
      shadow2ExtraPct: 20,
      shadowHueShiftDeg: -22,
      rimHighlightPct: 52,
      rimKelvin: 9000,
    },
  },
  {
    id: "fluorescent_classroom",
    label: "教室蛍光灯",
    description: "わずかに緑寄りの室内照明（合格見本）",
    settings: {
      ambientKelvin: 5200,
      ambientTint: -24,
      ambientMixPct: 40,
      exposureEv: 0.05,
      skinPreservePct: 70,
      shadow1DepthPct: 24,
      shadow2ExtraPct: 18,
      shadowHueShiftDeg: -12,
      rimHighlightPct: 28,
      rimKelvin: 5800,
    },
  },
  {
    id: "neon_cyber_night",
    label: "ネオン街強対比",
    description: "マゼンタ影＋シアンリム（影明度差警告見本）",
    settings: {
      ambientKelvin: 8200,
      ambientTint: 62,
      ambientMixPct: 72,
      exposureEv: -0.45,
      skinPreservePct: 45,
      shadow1DepthPct: 15,
      shadow2ExtraPct: 24,
      shadowHueShiftDeg: -48,
      rimHighlightPct: 78,
      rimKelvin: 11200,
    },
  },
  {
    id: "crushed_shadow_stress",
    label: "暗部潰れ検証",
    description: "極端低露出・影分離不足（不合格検証見本）",
    settings: {
      ambientKelvin: 4200,
      ambientTint: 12,
      ambientMixPct: 92,
      exposureEv: -2.7,
      skinPreservePct: 10,
      shadow1DepthPct: 5,
      shadow2ExtraPct: 5,
      shadowHueShiftDeg: -6,
      rimHighlightPct: 8,
      rimKelvin: 5000,
    },
  },
];

export const POLLUTED_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const STRICT_NUMBER_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

export function isPollutedKey(key: string): boolean {
  return POLLUTED_KEYS.has(key);
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function createDefaultBaseColors(): CelLightingBaseColors {
  return {
    skin: "#F4C9AA",
    hair: "#3B5B8C",
    sclera: "#F2F4F8",
    iris: "#3C6EA8",
    outfit_main: "#2F6E6A",
    outfit_accent: "#D15B62",
  };
}

export function getPresetById(id: CelLightingPresetId): CelLightingPreset {
  return CEL_LIGHTING_PRESETS.find((p) => p.id === id) ?? CEL_LIGHTING_PRESETS[0];
}

export function createDefaultLightingConfig(): CelLightingConfig {
  return {
    presetId: "daylight_normal",
    settings: { ...CEL_LIGHTING_PRESETS[0].settings },
    baseColors: createDefaultBaseColors(),
  };
}

export function cloneLightingConfig(config: CelLightingConfig): CelLightingConfig {
  return {
    presetId: config.presetId,
    settings: { ...config.settings },
    baseColors: {
      skin: config.baseColors.skin,
      hair: config.baseColors.hair,
      sclera: config.baseColors.sclera,
      iris: config.baseColors.iris,
      outfit_main: config.baseColors.outfit_main,
      outfit_accent: config.baseColors.outfit_accent,
    },
  };
}

export function areLightingConfigsEqual(a: CelLightingConfig, b: CelLightingConfig): boolean {
  if (a.presetId !== b.presetId) return false;
  const sa = a.settings;
  const sb = b.settings;
  if (
    sa.ambientKelvin !== sb.ambientKelvin ||
    sa.ambientTint !== sb.ambientTint ||
    sa.ambientMixPct !== sb.ambientMixPct ||
    sa.exposureEv !== sb.exposureEv ||
    sa.skinPreservePct !== sb.skinPreservePct ||
    sa.shadow1DepthPct !== sb.shadow1DepthPct ||
    sa.shadow2ExtraPct !== sb.shadow2ExtraPct ||
    sa.shadowHueShiftDeg !== sb.shadowHueShiftDeg ||
    sa.rimHighlightPct !== sb.rimHighlightPct ||
    sa.rimKelvin !== sb.rimKelvin
  ) {
    return false;
  }
  for (const id of CEL_LIGHTING_PART_IDS) {
    if (a.baseColors[id].toUpperCase() !== b.baseColors[id].toUpperCase()) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Physical Color Space Conversions (sRGB <-> Linear RGB <-> CIELAB D65 / OkLCH)
// ---------------------------------------------------------------------------

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

function normalizeHex(hex: string): string {
  return hex.trim().toUpperCase();
}

export function isValidHexColor(hex: unknown): hex is string {
  return typeof hex === "string" && HEX_RE.test(hex);
}

export function hexToRgb01(hex: string): readonly [number, number, number] {
  const norm = normalizeHex(hex);
  const r = Number.parseInt(norm.slice(1, 3), 16) / 255;
  const g = Number.parseInt(norm.slice(3, 5), 16) / 255;
  const b = Number.parseInt(norm.slice(5, 7), 16) / 255;
  return [r, g, b];
}

export function rgb01ToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.min(255, Math.max(0, Math.round(clamp01(v) * 255)))
      .toString(16)
      .toUpperCase()
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

export function srgbToLinear(c: number): number {
  const v = clamp01(c);
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgb(c: number): number {
  const v = clamp01(c);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
}

function linearRgbToLuminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function linearRgbToLab(r: number, g: number, b: number): LabColor {
  // Linear sRGB -> XYZ (D65)
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b;

  const xn = 0.95047;
  const yn = 1.0;
  const zn = 1.08883;
  const delta = 6 / 29;
  const delta3 = delta ** 3;
  const f = (t: number) => (t > delta3 ? Math.cbrt(t) : t / (3 * delta * delta) + 4 / 29);

  const fx = f(x / xn);
  const fy = f(y / yn);
  const fz = f(z / zn);

  return {
    l: Math.max(0, Math.min(100, 116 * fy - 16)),
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

export function hexToLab(hex: string): LabColor {
  const [r, g, b] = hexToRgb01(hex);
  return linearRgbToLab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
}

export function computeDeltaE76(a: LabColor, b: LabColor): number {
  const dl = a.l - b.l;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dl * dl + da * da + db * db);
}

export function linearRgbToOklch(r: number, g: number, b: number): OklchColor {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, s));

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const okB = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.sqrt(a * a + okB * okB);
  let H = (Math.atan2(okB, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { l: Math.max(0, Math.min(1, L)), c: C, h: C < 1e-6 ? 0 : H };
}

export function oklchToLinearRgb(ok: OklchColor): readonly [number, number, number] {
  const rad = (ok.h * Math.PI) / 180;
  const a = ok.c * Math.cos(rad);
  const b = ok.c * Math.sin(rad);

  const l_ = ok.l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = ok.l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = ok.l - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bl = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [clamp01(r), clamp01(g), clamp01(bl)];
}

export function oklchToLinearRgbGamutSafe(ok: OklchColor): readonly [number, number, number] {
  let c = Math.max(0, ok.c);
  const rad = (ok.h * Math.PI) / 180;
  const toRaw = (chroma: number): readonly [number, number, number] => {
    const a = chroma * Math.cos(rad);
    const b = chroma * Math.sin(rad);
    const l_ = ok.l + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = ok.l - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = ok.l - 0.0894841775 * a - 1.291485548 * b;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
  };
  const inGamut = (rgb: readonly [number, number, number]) =>
    rgb[0] >= 0 && rgb[0] <= 1 && rgb[1] >= 0 && rgb[1] <= 1 && rgb[2] >= 0 && rgb[2] <= 1;

  const first = toRaw(c);
  if (inGamut(first)) return first;
  let lo = 0;
  let hi = c;
  let best: readonly [number, number, number] = [
    clamp01(first[0]),
    clamp01(first[1]),
    clamp01(first[2]),
  ];
  for (let i = 0; i < 16; i += 1) {
    const mid = (lo + hi) * 0.5;
    const rgb = toRaw(mid);
    if (inGamut(rgb)) {
      best = rgb;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  c = lo;
  return c === 0 ? [clamp01(first[0]), clamp01(first[1]), clamp01(first[2])] : best;
}

export function shortestSignedHueDeltaDeg(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

export function shortestHueDiffDeg(a: number, b: number): number {
  return Math.abs(shortestSignedHueDeltaDeg(a, b));
}

function wrapHue360(h: number): number {
  const m = h % 360;
  return m < 0 ? m + 360 : m;
}

function sampleFromHex(hex: string): ToneSample {
  const norm = normalizeHex(hex);
  const [sr, sg, sb] = hexToRgb01(norm);
  const lr = srgbToLinear(sr);
  const lg = srgbToLinear(sg);
  const lb = srgbToLinear(sb);
  return {
    hex: norm,
    lab: linearRgbToLab(lr, lg, lb),
    oklch: linearRgbToOklch(lr, lg, lb),
  };
}

function sampleFromLinearRgb(lr: number, lg: number, lb: number): ToneSample {
  const hex = rgb01ToHex(linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb));
  return sampleFromHex(hex);
}

/**
 * Converts Kelvin color temperature (1800..12000K) to normalized linear RGB multipliers.
 * Normalized relative to D65 (6500K) so 6500K yields [1, 1, 1].
 */
function rawKelvinToSrgb01(kelvin: number): readonly [number, number, number] {
  const temp = Math.max(1000, Math.min(40000, kelvin)) / 100;
  let r: number;
  let g: number;
  let b: number;
  if (temp <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    b = temp <= 19 ? 0 : 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * (temp - 60) ** -0.1332047592;
    g = 288.1221695283 * (temp - 60) ** -0.0755148492;
    b = 255;
  }
  return [
    Math.max(0.01, Math.min(1, r / 255)),
    Math.max(0.01, Math.min(1, g / 255)),
    Math.max(0.01, Math.min(1, b / 255)),
  ];
}

const D65_RAW = rawKelvinToSrgb01(6500);
const D65_LIN: readonly [number, number, number] = [
  srgbToLinear(D65_RAW[0]),
  srgbToLinear(D65_RAW[1]),
  srgbToLinear(D65_RAW[2]),
];

export function kelvinToNormalizedLinearRgb(kelvin: number): readonly [number, number, number] {
  const sr = rawKelvinToSrgb01(kelvin);
  const r = srgbToLinear(sr[0]) / D65_LIN[0];
  const g = srgbToLinear(sr[1]) / D65_LIN[1];
  const b = srgbToLinear(sr[2]) / D65_LIN[2];
  const lum = Math.max(0.001, linearRgbToLuminance(r, g, b));
  return [r / lum, g / lum, b / lum];
}

function tintToLinearMultipliers(tint: number): readonly [number, number, number] {
  const t = Math.max(-100, Math.min(100, tint)) / 100;
  // +tint => magenta (boost R/B, attenuate G); -tint => green (boost G, attenuate R/B)
  const r = Math.max(0.35, 1 + 0.28 * t);
  const g = Math.max(0.35, 1 - 0.34 * t);
  const b = Math.max(0.35, 1 + 0.22 * t);
  const lum = Math.max(0.001, linearRgbToLuminance(r, g, b));
  return [r / lum, g / lum, b / lum];
}

function shiftToneLightness(
  source: ToneSample,
  targetDropLabL: number,
  hueShiftDeg: number,
  chromaScale: number,
): ToneSample {
  // Adjust in OkLCH then binary-search OkLCH lightness so CIELAB L* lands cleanly below source
  const targetL = Math.max(0, Math.min(100, source.lab.l - targetDropLabL));
  const nextHue = wrapHue360(source.oklch.h + hueShiftDeg);
  const nextChroma = Math.min(0.34, Math.max(0, source.oklch.c * chromaScale));

  let lo = 0;
  let hi = Math.max(0, Math.min(1, source.oklch.l));
  let bestRgb = oklchToLinearRgbGamutSafe({ l: lo, c: nextChroma, h: nextHue });
  let bestLab = linearRgbToLab(bestRgb[0], bestRgb[1], bestRgb[2]);
  for (let i = 0; i < 18; i += 1) {
    const mid = (lo + hi) * 0.5;
    const rgb = oklchToLinearRgbGamutSafe({ l: mid, c: nextChroma, h: nextHue });
    const lab = linearRgbToLab(rgb[0], rgb[1], rgb[2]);
    if (lab.l > targetL) {
      hi = mid;
    } else {
      lo = mid;
      bestRgb = rgb;
      bestLab = lab;
    }
  }
  const candidate = sampleFromLinearRgb(bestRgb[0], bestRgb[1], bestRgb[2]);
  if (candidate.lab.l > source.lab.l && bestLab.l <= source.lab.l) {
    return {
      hex: candidate.hex,
      lab: bestLab,
      oklch: candidate.oklch,
    };
  }
  return candidate;
}

function buildRimHighlight(
  litBase: ToneSample,
  rimHighlightPct: number,
  rimKelvin: number,
): ToneSample {
  if (rimHighlightPct <= 0) {
    return litBase;
  }
  const [sr, sg, sb] = hexToRgb01(litBase.hex);
  const lr = srgbToLinear(sr);
  const lg = srgbToLinear(sg);
  const lb = srgbToLinear(sb);
  const rimMul = kelvinToNormalizedLinearRgb(rimKelvin);
  const strength = Math.max(0, Math.min(100, rimHighlightPct)) / 100;
  const maxRim = Math.max(rimMul[0], rimMul[1], rimMul[2], 0.001);
  const rimTintR = rimMul[0] / maxRim;
  const rimTintG = rimMul[1] / maxRim;
  const rimTintB = rimMul[2] / maxRim;

  // Lift toward lit rim color so L*(highlight) >= L*(litBase) deterministically
  const lift = 0.06 + 0.58 * strength;
  let rr = lr + (Math.max(lr, rimTintR) - lr) * lift;
  let rg = lg + (Math.max(lg, rimTintG) - lg) * lift;
  let rb = lb + (Math.max(lb, rimTintB) - lb) * lift;
  const boost = 1 + 0.35 * strength;
  rr = clamp01(rr * boost);
  rg = clamp01(rg * boost);
  rb = clamp01(rb * boost);
  const out = sampleFromLinearRgb(rr, rg, rb);
  if (out.lab.l < litBase.lab.l) {
    return litBase;
  }
  return out;
}

export function computeCelSceneLighting(config: CelLightingConfig): CelLightingModelResult {
  const { settings, baseColors } = config;
  const isIdentity = settings.ambientMixPct === 0 && settings.exposureEv === 0;
  const kMul = kelvinToNormalizedLinearRgb(settings.ambientKelvin);
  const tMul = tintToLinearMultipliers(settings.ambientTint);
  const rawAmbR = kMul[0] * tMul[0];
  const rawAmbG = kMul[1] * tMul[1];
  const rawAmbB = kMul[2] * tMul[2];
  const ambLum = Math.max(0.001, linearRgbToLuminance(rawAmbR, rawAmbG, rawAmbB));
  const ambR = rawAmbR / ambLum;
  const ambG = rawAmbG / ambLum;
  const ambB = rawAmbB / ambLum;
  const mix = settings.ambientMixPct / 100;
  const evGain = 2 ** settings.exposureEv;
  const skinPreserve = settings.skinPreservePct / 100;

  const parts: CelLightingPartResult[] = CEL_LIGHTING_PART_SPECS.map((spec) => {
    const base = sampleFromHex(baseColors[spec.id]);
    let litBase: ToneSample;

    if (isIdentity) {
      litBase = base;
    } else {
      const [bsr, bsg, bsb] = hexToRgb01(base.hex);
      const blr = srgbToLinear(bsr);
      const blg = srgbToLinear(bsg);
      const blb = srgbToLinear(bsb);
      const lr = clamp01(blr * (1 - mix + mix * ambR) * evGain);
      const lg = clamp01(blg * (1 - mix + mix * ambG) * evGain);
      const lb = clamp01(blb * (1 - mix + mix * ambB) * evGain);

      if (spec.skinProtect && skinPreserve > 0) {
        const rawOk = linearRgbToOklch(lr, lg, lb);
        const hueDelta = shortestSignedHueDeltaDeg(rawOk.h, base.oklch.h);
        const preservedHue = wrapHue360(rawOk.h + hueDelta * skinPreserve);
        // Slightly temper extreme chroma swings while preserving scene lightness
        const preservedChroma = rawOk.c + (base.oklch.c - rawOk.c) * (0.45 * skinPreserve);
        const safeRgb = oklchToLinearRgbGamutSafe({
          l: rawOk.l,
          c: Math.max(0, preservedChroma),
          h: preservedHue,
        });
        litBase = sampleFromLinearRgb(safeRgb[0], safeRgb[1], safeRgb[2]);
      } else {
        litBase = sampleFromLinearRgb(lr, lg, lb);
      }
    }

    // Shadow 1 & Shadow 2 with skin-aware hue damping
    const effectiveHueShift = spec.skinProtect
      ? settings.shadowHueShiftDeg * (1 - 0.55 * skinPreserve)
      : settings.shadowHueShiftDeg;
    const sh1Drop = (settings.shadow1DepthPct / 100) * 62;
    const sh2Drop = (settings.shadow2ExtraPct / 100) * 44;

    const rawShadow1 = shiftToneLightness(litBase, sh1Drop, effectiveHueShift, 1.08);
    // Above +1.0 EV, HDR overexposure carries into Shadow 1 and can blow out highlights (> 98 L*)
    const shadow1 =
      settings.exposureEv > 1.0
        ? (() => {
            const [sr1, sg1, sb1] = hexToRgb01(rawShadow1.hex);
            const overGain = 2 ** (settings.exposureEv - 1.0);
            return sampleFromLinearRgb(
              srgbToLinear(sr1) * overGain,
              srgbToLinear(sg1) * overGain,
              srgbToLinear(sb1) * overGain,
            );
          })()
        : rawShadow1;
    const shadow2 = shiftToneLightness(shadow1, sh2Drop, effectiveHueShift * 0.65, 1.05);
    const rimHighlight = buildRimHighlight(litBase, settings.rimHighlightPct, settings.rimKelvin);

    const shadow1DeltaL = litBase.lab.l - shadow1.lab.l;
    const shadow1DeltaE76 = computeDeltaE76(litBase.lab, shadow1.lab);
    const shadow2DeltaL = shadow1.lab.l - shadow2.lab.l;
    const deltaEFromBase = isIdentity ? 0 : computeDeltaE76(base.lab, litBase.lab);
    const hueDriftDeg = isIdentity ? 0 : shortestHueDiffDeg(base.oklch.h, litBase.oklch.h);

    return {
      id: spec.id,
      label: spec.label,
      skinProtect: spec.skinProtect,
      base,
      litBase,
      shadow1,
      shadow2,
      rimHighlight,
      shadow1DeltaL,
      shadow1DeltaE76,
      shadow2DeltaL,
      deltaEFromBase,
      hueDriftDeg,
    };
  });

  // Audit evaluation
  let minShadow1DeltaL = Number.POSITIVE_INFINITY;
  let darkCrushCount = 0;
  let shadowBlowoutCount = 0;
  let skinHueDriftDeg = 0;
  for (const part of parts) {
    if (part.shadow1DeltaL < minShadow1DeltaL) minShadow1DeltaL = part.shadow1DeltaL;
    if (part.litBase.lab.l < AUDIT_THRESHOLDS.darkCrushL) darkCrushCount += 1;
    if (part.shadow1.lab.l > AUDIT_THRESHOLDS.shadowBlowoutL) shadowBlowoutCount += 1;
    if (part.id === "skin") skinHueDriftDeg = part.hueDriftDeg;
  }
  const sclera = parts.find((p) => p.id === "sclera");
  const iris = parts.find((p) => p.id === "iris");
  const eyeContrastDeltaL =
    sclera && iris ? Math.abs(sclera.litBase.lab.l - iris.litBase.lab.l) : 0;

  const issues: CelLightingAuditIssue[] = [];
  if (minShadow1DeltaL < AUDIT_THRESHOLDS.shadow1DeltaLFail) {
    issues.push({
      code: "shadow1_delta_l",
      severity: "fail",
      message: `本色と1号影の最小明度差 ΔL*=${minShadow1DeltaL.toFixed(1)} が基準 ${AUDIT_THRESHOLDS.shadow1DeltaLFail.toFixed(1)} 未満です。`,
    });
  } else if (minShadow1DeltaL < AUDIT_THRESHOLDS.shadow1DeltaLWarn) {
    issues.push({
      code: "shadow1_delta_l",
      severity: "warn",
      message: `本色と1号影の最小明度差 ΔL*=${minShadow1DeltaL.toFixed(1)} が注意域（${AUDIT_THRESHOLDS.shadow1DeltaLFail.toFixed(1)}〜${AUDIT_THRESHOLDS.shadow1DeltaLWarn.toFixed(1)}）です。`,
    });
  }

  if (eyeContrastDeltaL < AUDIT_THRESHOLDS.eyeContrastFail) {
    issues.push({
      code: "eye_contrast",
      severity: "fail",
      message: `白目と瞳の明度差 ΔL*=${eyeContrastDeltaL.toFixed(1)} が基準 ${AUDIT_THRESHOLDS.eyeContrastFail.toFixed(1)} 未満です。`,
    });
  } else if (eyeContrastDeltaL < AUDIT_THRESHOLDS.eyeContrastWarn) {
    issues.push({
      code: "eye_contrast",
      severity: "warn",
      message: `白目と瞳の明度差 ΔL*=${eyeContrastDeltaL.toFixed(1)} が注意域（${AUDIT_THRESHOLDS.eyeContrastFail.toFixed(1)}〜${AUDIT_THRESHOLDS.eyeContrastWarn.toFixed(1)}）です。`,
    });
  }

  if (darkCrushCount > 0) {
    issues.push({
      code: "dark_crush",
      severity: "fail",
      message: `変換後本色に暗部潰れ（L* < ${AUDIT_THRESHOLDS.darkCrushL.toFixed(1)}）が ${darkCrushCount} パーツあります。`,
    });
  }

  if (shadowBlowoutCount > 0) {
    issues.push({
      code: "shadow_blowout",
      severity: "fail",
      message: `1号影に白飛び（L* > ${AUDIT_THRESHOLDS.shadowBlowoutL.toFixed(1)}）が ${shadowBlowoutCount} パーツあります。`,
    });
  }

  const hasFail = issues.some((i) => i.severity === "fail");
  const hasWarn = issues.some((i) => i.severity === "warn");
  const status: AuditStatus = hasFail ? "fail" : hasWarn ? "warn" : "pass";

  return {
    config: cloneLightingConfig(config),
    parts,
    audit: {
      status,
      minShadow1DeltaL: Number.isFinite(minShadow1DeltaL) ? minShadow1DeltaL : 0,
      eyeContrastDeltaL,
      darkCrushCount,
      shadowBlowoutCount,
      skinHueDriftDeg,
      issues,
    },
  };
}

// ---------------------------------------------------------------------------
// Config Validation
// ---------------------------------------------------------------------------

function checkRange(
  raw: unknown,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${label}は有限な数値で指定してください。` };
  }
  if (raw < min || raw > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: raw };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const PRESET_ID_SET = new Set<string>(["custom", ...CEL_LIGHTING_PRESETS.map((p) => p.id)]);

const ALLOWED_CONFIG_KEYS = new Set(["presetId", "settings", "baseColors"]);
const ALLOWED_SETTINGS_KEYS = new Set(Object.keys(CEL_LIGHTING_LIMITS));
const ALLOWED_PART_KEYS = new Set<string>(CEL_LIGHTING_PART_IDS);

export function validateLightingConfigStrict(
  raw: unknown,
): { ok: true; config: CelLightingConfig } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "設定データがオブジェクト形式ではありません。" };
  }
  for (const k of Object.keys(raw)) {
    if (isPollutedKey(k) || !ALLOWED_CONFIG_KEYS.has(k)) {
      return { ok: false, error: `設定に未知または禁止キー「${k}」が含まれています。` };
    }
  }
  if (
    !Object.hasOwn(raw, "presetId") ||
    typeof raw.presetId !== "string" ||
    !PRESET_ID_SET.has(raw.presetId)
  ) {
    return { ok: false, error: "演出見本 ID が不正です。" };
  }
  if (!Object.hasOwn(raw, "settings") || !isRecord(raw.settings)) {
    return { ok: false, error: "環境光設定（settings）が欠落または不正です。" };
  }
  for (const k of Object.keys(raw.settings)) {
    if (isPollutedKey(k) || !ALLOWED_SETTINGS_KEYS.has(k)) {
      return { ok: false, error: `環境光設定に未知または禁止キー「${k}」が含まれています。` };
    }
  }
  const s = raw.settings;
  const ambientKelvin = checkRange(
    s.ambientKelvin,
    CEL_LIGHTING_LIMITS.ambientKelvin.min,
    CEL_LIGHTING_LIMITS.ambientKelvin.max,
    "色温度",
  );
  if (!ambientKelvin.ok) return ambientKelvin;
  const ambientTint = checkRange(
    s.ambientTint,
    CEL_LIGHTING_LIMITS.ambientTint.min,
    CEL_LIGHTING_LIMITS.ambientTint.max,
    "グリーン・マゼンタ偏り",
  );
  if (!ambientTint.ok) return ambientTint;
  const ambientMixPct = checkRange(
    s.ambientMixPct,
    CEL_LIGHTING_LIMITS.ambientMixPct.min,
    CEL_LIGHTING_LIMITS.ambientMixPct.max,
    "環境光強度",
  );
  if (!ambientMixPct.ok) return ambientMixPct;
  const exposureEv = checkRange(
    s.exposureEv,
    CEL_LIGHTING_LIMITS.exposureEv.min,
    CEL_LIGHTING_LIMITS.exposureEv.max,
    "全体露出シフト",
  );
  if (!exposureEv.ok) return exposureEv;
  const skinPreservePct = checkRange(
    s.skinPreservePct,
    CEL_LIGHTING_LIMITS.skinPreservePct.min,
    CEL_LIGHTING_LIMITS.skinPreservePct.max,
    "肌色保護率",
  );
  if (!skinPreservePct.ok) return skinPreservePct;
  const shadow1DepthPct = checkRange(
    s.shadow1DepthPct,
    CEL_LIGHTING_LIMITS.shadow1DepthPct.min,
    CEL_LIGHTING_LIMITS.shadow1DepthPct.max,
    "1号影暗化量",
  );
  if (!shadow1DepthPct.ok) return shadow1DepthPct;
  const shadow2ExtraPct = checkRange(
    s.shadow2ExtraPct,
    CEL_LIGHTING_LIMITS.shadow2ExtraPct.min,
    CEL_LIGHTING_LIMITS.shadow2ExtraPct.max,
    "2号影追加暗化量",
  );
  if (!shadow2ExtraPct.ok) return shadow2ExtraPct;
  const shadowHueShiftDeg = checkRange(
    s.shadowHueShiftDeg,
    CEL_LIGHTING_LIMITS.shadowHueShiftDeg.min,
    CEL_LIGHTING_LIMITS.shadowHueShiftDeg.max,
    "影色相シフト",
  );
  if (!shadowHueShiftDeg.ok) return shadowHueShiftDeg;
  const rimHighlightPct = checkRange(
    s.rimHighlightPct,
    CEL_LIGHTING_LIMITS.rimHighlightPct.min,
    CEL_LIGHTING_LIMITS.rimHighlightPct.max,
    "リムハイライト強度",
  );
  if (!rimHighlightPct.ok) return rimHighlightPct;
  const rimKelvin = checkRange(
    s.rimKelvin,
    CEL_LIGHTING_LIMITS.rimKelvin.min,
    CEL_LIGHTING_LIMITS.rimKelvin.max,
    "リム光色温度",
  );
  if (!rimKelvin.ok) return rimKelvin;

  if (!Object.hasOwn(raw, "baseColors") || !isRecord(raw.baseColors)) {
    return { ok: false, error: "基本色（baseColors）が欠落または不正です。" };
  }
  const bcKeys = Object.keys(raw.baseColors);
  if (bcKeys.length !== CEL_LIGHTING_PART_IDS.length) {
    return { ok: false, error: "基本色は 6 パーツすべて必須です。" };
  }
  for (const k of bcKeys) {
    if (isPollutedKey(k) || !ALLOWED_PART_KEYS.has(k)) {
      return { ok: false, error: `基本色に未知または禁止キー「${k}」が含まれています。` };
    }
  }
  const outColors = Object.create(null) as Record<CelLightingPartId, string>;
  for (const id of CEL_LIGHTING_PART_IDS) {
    if (!Object.hasOwn(raw.baseColors, id)) {
      return { ok: false, error: `必須パーツ「${id}」の基本色が欠落しています。` };
    }
    const hex = raw.baseColors[id];
    if (!isValidHexColor(hex)) {
      return { ok: false, error: `パーツ「${id}」の色は #RRGGBB 形式で指定してください。` };
    }
    outColors[id] = normalizeHex(hex);
  }

  return {
    ok: true,
    config: {
      presetId: raw.presetId as CelLightingPresetId | "custom",
      settings: {
        ambientKelvin: ambientKelvin.value,
        ambientTint: ambientTint.value,
        ambientMixPct: ambientMixPct.value,
        exposureEv: exposureEv.value,
        skinPreservePct: skinPreservePct.value,
        shadow1DepthPct: shadow1DepthPct.value,
        shadow2ExtraPct: shadow2ExtraPct.value,
        shadowHueShiftDeg: shadowHueShiftDeg.value,
        rimHighlightPct: rimHighlightPct.value,
        rimKelvin: rimKelvin.value,
      },
      baseColors: {
        skin: outColors.skin,
        hair: outColors.hair,
        sclera: outColors.sclera,
        iris: outColors.iris,
        outfit_main: outColors.outfit_main,
        outfit_accent: outColors.outfit_accent,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Strict Non-Recursive Raw JSON Scanner (pre-parse)
// ---------------------------------------------------------------------------

export interface StrictJsonScanLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly rejectQuarantinedKey: boolean;
}

export const PACK_SCAN_LIMITS: StrictJsonScanLimits = {
  maxBytes: CEL_LIGHTING_SINGLE_MAX_BYTES,
  maxDepth: CEL_LIGHTING_MAX_JSON_DEPTH,
  maxNodes: CEL_LIGHTING_MAX_JSON_NODES,
  rejectQuarantinedKey: true,
};

export const STORAGE_SCAN_LIMITS: StrictJsonScanLimits = {
  maxBytes: CEL_LIGHTING_STORAGE_MAX_BYTES,
  maxDepth: CEL_LIGHTING_MAX_JSON_DEPTH,
  maxNodes: CEL_LIGHTING_STORAGE_MAX_NODES,
  rejectQuarantinedKey: false,
};

type ParseResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const SHORT_KEY_ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t"]);

export function scanAndParseStrictJson(
  rawInput: string,
  limits: StrictJsonScanLimits = PACK_SCAN_LIMITS,
): ParseResult<unknown> {
  if (typeof rawInput !== "string" || rawInput.length === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  // 1. Check UTF-8 byte length BEFORE stripping BOM
  if (utf8ByteLength(rawInput) > limits.maxBytes) {
    return {
      ok: false,
      error: `データが上限（${limits.maxBytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  // 2. Strip ONLY a single leading BOM; reject BOM-only, double BOM, or internal BOM
  let src = rawInput;
  if (src.charCodeAt(0) === 0xfeff) {
    src = src.slice(1);
    if (src.length === 0) {
      return { ok: false, error: "BOM のみのデータは取り込めません。" };
    }
    if (src.charCodeAt(0) === 0xfeff) {
      return { ok: false, error: "二重 BOM は許可されていません。" };
    }
  }
  if (src.includes("\uFEFF")) {
    return { ok: false, error: "データ内部に BOM 文字は使用できません。" };
  }

  let pos = 0;
  let nodes = 0;
  const len = src.length;

  const isWs = (ch: number) => ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d;
  const skipWs = () => {
    while (pos < len && isWs(src.charCodeAt(pos))) pos += 1;
  };

  const countNode = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `データの項目数が上限（${limits.maxNodes}）を超えています。`;
    }
    return null;
  };

  const parseHex4 = (start: number): number => {
    if (start + 4 > len) return -1;
    let val = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = src.charCodeAt(start + i);
      let digit = -1;
      if (c >= 0x30 && c <= 0x39) digit = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) digit = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) digit = c - 0x61 + 10;
      else return -1;
      val = (val << 4) | digit;
    }
    return val;
  };

  const parseString = (isKey: boolean): ParseResult<string> => {
    if (src.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符が不正です。" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const code = src.charCodeAt(pos);
      if (code === 0x22) {
        pos += 1;
        return { ok: true, value: out };
      }
      if (code < 0x20 || code === 0x7f) {
        return { ok: false, error: "文字列に制御文字が含まれています。" };
      }
      if (code === 0x5c) {
        pos += 1;
        if (pos >= len) return { ok: false, error: "エスケープシーケンスが未閉鎖です。" };
        const esc = src[pos];
        if (esc === "u") {
          const u1 = parseHex4(pos + 1);
          if (u1 < 0) return { ok: false, error: "不正な \\uXXXX エスケープです。" };
          pos += 5;
          if (u1 < 0x20 || u1 === 0x7f || u1 === 0xfeff) {
            return {
              ok: false,
              error: "制御文字または内部 BOM の \\uXXXX エスケープは許可されていません。",
            };
          }
          if (u1 >= 0xd800 && u1 <= 0xdbff) {
            if (pos + 6 > len || src[pos] !== "\\" || src[pos + 1] !== "u") {
              return { ok: false, error: "孤立サロゲートは許可されていません。" };
            }
            const u2 = parseHex4(pos + 2);
            if (u2 < 0xdc00 || u2 > 0xdfff) {
              return { ok: false, error: "不正なサロゲートペアです。" };
            }
            pos += 6;
            out += String.fromCharCode(u1, u2);
          } else if (u1 >= 0xdc00 && u1 <= 0xdfff) {
            return { ok: false, error: "孤立下位サロゲートは許可されていません。" };
          } else {
            out += String.fromCharCode(u1);
          }
          continue;
        }
        if (isKey && SHORT_KEY_ESCAPES.has(esc)) {
          return { ok: false, error: "オブジェクトキーに短縮エスケープは使用できません。" };
        }
        if (esc === "b" || esc === "f") {
          return { ok: false, error: "値に \\b / \\f エスケープは許可されていません。" };
        }
        if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "/") out += "/";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else return { ok: false, error: `未知のエスケープ \\${esc} です。` };
        pos += 1;
        continue;
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        if (pos + 1 >= len) return { ok: false, error: "孤立サロゲートは許可されていません。" };
        const next = src.charCodeAt(pos + 1);
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "逆順または孤立サロゲートは許可されていません。" };
        }
        out += src.slice(pos, pos + 2);
        pos += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "孤立下位サロゲートは許可されていません。" };
      }
      out += src[pos];
      pos += 1;
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): ParseResult<number> => {
    const start = pos;
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (
        (ch >= 0x30 && ch <= 0x39) ||
        ch === 0x2d ||
        ch === 0x2b ||
        ch === 0x2e ||
        ch === 0x65 ||
        ch === 0x45
      ) {
        pos += 1;
      } else {
        break;
      }
    }
    const token = src.slice(start, pos);
    if (!STRICT_NUMBER_RE.test(token)) {
      return { ok: false, error: `不正な数値表記「${token.slice(0, 24)}」です。` };
    }
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `非有限数値「${token.slice(0, 24)}」は許可されていません。` };
    }
    return { ok: true, value: num };
  };

  type Frame =
    | {
        kind: "object";
        target: Record<string, unknown>;
        seenKeys: Set<string>;
        expect: "key_or_end" | "key" | "colon" | "value" | "comma_or_end";
        currentKey: string;
      }
    | {
        kind: "array";
        target: unknown[];
        expect: "value_or_end" | "value" | "comma_or_end";
      };

  const stack: Frame[] = [];
  let rootAssigned = false;
  let rootValue: unknown;

  const assignValue = (val: unknown): string | null => {
    if (stack.length === 0) {
      if (rootAssigned) return "末尾に余分なデータがあります。";
      rootValue = val;
      rootAssigned = true;
      return null;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      if (top.expect !== "value") return "オブジェクトの構文が不正です。";
      top.target[top.currentKey] = val;
      top.currentKey = "";
      top.expect = "comma_or_end";
      return null;
    }
    if (top.expect !== "value" && top.expect !== "value_or_end") {
      return "配列の構文が不正です。";
    }
    top.target.push(val);
    top.expect = "comma_or_end";
    return null;
  };

  while (true) {
    skipWs();
    if (stack.length === 0) {
      if (rootAssigned) {
        if (pos !== len) return { ok: false, error: "JSON の末尾に余分な文字があります。" };
        return { ok: true, value: rootValue };
      }
    } else {
      const top = stack[stack.length - 1];
      if (pos >= len) return { ok: false, error: "JSON が途中で終了しています。" };
      const ch = src[pos];
      if (top.kind === "object") {
        if (top.expect === "key_or_end") {
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
            const err = assignValue(finished.target);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch !== '"')
            return { ok: false, error: "オブジェクトのキーは文字列である必要があります。" };
          const keyRes = parseString(true);
          if (!keyRes.ok) return keyRes;
          if (isPollutedKey(keyRes.value)) {
            return { ok: false, error: `禁止キー「${keyRes.value}」が含まれています。` };
          }
          if (limits.rejectQuarantinedKey && keyRes.value === "__quarantined") {
            return { ok: false, error: "予約キー「__quarantined」は取り込めません。" };
          }
          if (top.seenKeys.has(keyRes.value)) {
            return { ok: false, error: `重複キー「${keyRes.value}」が検出されました。` };
          }
          top.seenKeys.add(keyRes.value);
          top.currentKey = keyRes.value;
          top.expect = "colon";
          continue;
        }
        if (top.expect === "key") {
          if (ch !== '"') return { ok: false, error: "カンマ後にキーがありません。" };
          const keyRes = parseString(true);
          if (!keyRes.ok) return keyRes;
          if (isPollutedKey(keyRes.value)) {
            return { ok: false, error: `禁止キー「${keyRes.value}」が含まれています。` };
          }
          if (limits.rejectQuarantinedKey && keyRes.value === "__quarantined") {
            return { ok: false, error: "予約キー「__quarantined」は取り込めません。" };
          }
          if (top.seenKeys.has(keyRes.value)) {
            return { ok: false, error: `重複キー「${keyRes.value}」が検出されました。` };
          }
          top.seenKeys.add(keyRes.value);
          top.currentKey = keyRes.value;
          top.expect = "colon";
          continue;
        }
        if (top.expect === "colon") {
          if (ch !== ":") return { ok: false, error: "キーの後にコロンがありません。" };
          pos += 1;
          top.expect = "value";
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === ",") {
            pos += 1;
            top.expect = "key";
            continue;
          }
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
            const err = assignValue(finished.target);
            if (err) return { ok: false, error: err };
            continue;
          }
          return { ok: false, error: "オブジェクト内の区切り文字が不正です。" };
        }
      } else {
        if (top.expect === "value_or_end" && ch === "]") {
          pos += 1;
          const finished = stack.pop();
          if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
          const err = assignValue(finished.target);
          if (err) return { ok: false, error: err };
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === ",") {
            pos += 1;
            top.expect = "value";
            continue;
          }
          if (ch === "]") {
            pos += 1;
            const finished = stack.pop();
            if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
            const err = assignValue(finished.target);
            if (err) return { ok: false, error: err };
            continue;
          }
          return { ok: false, error: "配列内の区切り文字が不正です。" };
        }
      }
    }

    if (pos >= len) return { ok: false, error: "JSON 値が欠落しています。" };
    const ch = src[pos];
    if (ch === "{" || ch === "[") {
      // Depth check: root container is depth 1; maxDepth=16 allows 16 nested containers with primitive leaves
      if (stack.length >= limits.maxDepth) {
        return { ok: false, error: `入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      const nodeErr = countNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      pos += 1;
      if (ch === "{") {
        stack.push({
          kind: "object",
          target: Object.create(null) as Record<string, unknown>,
          seenKeys: new Set<string>(),
          expect: "key_or_end",
          currentKey: "",
        });
      } else {
        stack.push({ kind: "array", target: [], expect: "value_or_end" });
      }
      continue;
    }

    const nodeErr = countNode();
    if (nodeErr) return { ok: false, error: nodeErr };

    if (ch === '"') {
      const sRes = parseString(false);
      if (!sRes.ok) return sRes;
      const err = assignValue(sRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "t" && src.startsWith("true", pos)) {
      pos += 4;
      const err = assignValue(true);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "f" && src.startsWith("false", pos)) {
      pos += 5;
      const err = assignValue(false);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "n" && src.startsWith("null", pos)) {
      pos += 4;
      const err = assignValue(null);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const nRes = parseNumber();
      if (!nRes.ok) return nRes;
      const err = assignValue(nRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    return { ok: false, error: `不正な JSON トークン「${src.slice(pos, pos + 12)}」です。` };
  }
}

// ---------------------------------------------------------------------------
// Sanitization Helpers (Path strip / CSV / Markdown / XML-SVG)
// ---------------------------------------------------------------------------

// Single-pass local path removal preserving https?://, v1.0, 1/2, #RRGGBB
const LOCAL_PATH_SINGLE_PASS_RE =
  /file:\/\/[^\s"'<>]*|\\\\[^\s"'<>\\]+\\[^\s"'<>]+|[A-Za-z]:\\(?:[^\s"'<>\\]+\\)*[^\s"'<>\\]*|(?<![A-Za-z0-9:/_.])(?:\/(?:Users|home|tmp|var|etc|opt|private)\/[^\s"'<>]*)/gi;

export function stripLocalPathsSinglePass(text: string): string {
  return text.replace(LOCAL_PATH_SINGLE_PASS_RE, "[PATH]");
}

export function escapeQuarantinedToken(text: string): string {
  return text.replace(/__quarantined/g, "\\__quarantined");
}

function stripInvisibleKeepTabsAndNewlines(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    // Keep \t (0x09), \n (0x0A), \r (0x0D) so CSV formula check never skips them
    if (c === 0x09 || c === 0x0a || c === 0x0d) {
      out += text[i];
      continue;
    }
    if (
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x200b ||
      c === 0x200c ||
      c === 0x200d ||
      c === 0xfeff
    ) {
      continue;
    }
    out += text[i];
  }
  return out;
}

const PURE_NEGATIVE_NUM_RE = /^-\d+(?:\.\d+)?$/;

export function sanitizeCsvCell(raw: string): string {
  // Order: local path strip FIRST -> formula neutralization
  const stripped = escapeQuarantinedToken(stripLocalPathsSinglePass(raw));
  const check = stripInvisibleKeepTabsAndNewlines(stripped);
  let trimmedLead = 0;
  while (
    trimmedLead < check.length &&
    (check[trimmedLead] === " " || check[trimmedLead] === "\u00a0")
  ) {
    trimmedLead += 1;
  }
  const leadSlice = check.slice(trimmedLead);
  const first = leadSlice[0];
  let safe = check;
  if (first !== undefined) {
    const isFormulaLead =
      first === "=" ||
      first === "+" ||
      first === "@" ||
      first === "\t" ||
      first === "\r" ||
      first === "\n" ||
      (first === "-" && !PURE_NEGATIVE_NUM_RE.test(leadSlice.trim()));
    if (isFormulaLead) {
      safe = `'${check}`;
    }
  }
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
};

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);?/g, (match, body: string) => {
    if (body[0] === "#") {
      const isHex = body[1] === "x" || body[1] === "X";
      const num = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(num) || num < 0 || num > 0x10ffff) return "";
      // Strip C0/C1 control refs and lone surrogates
      if (num < 0x20 || (num >= 0x7f && num <= 0x9f) || (num >= 0xd800 && num <= 0xdfff)) {
        return "";
      }
      return String.fromCodePoint(num);
    }
    const lower = body.toLowerCase();
    if (Object.hasOwn(HTML_NAMED_ENTITIES, lower)) {
      const mapped = HTML_NAMED_ENTITIES[lower];
      if (mapped === "\t" || mapped === "\n") return "";
      return mapped;
    }
    return match;
  });
}

function stripAllInvisibleAndControl(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x200b ||
      c === 0x200c ||
      c === 0x200d ||
      c === 0x2060 ||
      c === 0xfeff
    ) {
      continue;
    }
    out += input[i];
  }
  return out;
}

export function sanitizeMarkdownText(raw: string): string {
  // 1. Strip local paths FIRST, normalize literal CR/LF to spaces for table safety
  let cur = escapeQuarantinedToken(stripLocalPathsSinglePass(raw)).replace(/[\r\n]+/g, " ");
  // 2. Alternate HTML entity decode + invisible removal up to 8 iterations; fail-closed if unstable
  let converged = false;
  for (let i = 0; i < 8; i += 1) {
    const next = stripAllInvisibleAndControl(decodeHtmlEntitiesOnce(cur));
    if (next === cur) {
      converged = true;
      break;
    }
    cur = next;
  }
  if (!converged) {
    return "[BLOCKED]";
  }
  // 3. Neutralize dangerous schemes after decoding
  cur = cur.replace(/(javascript|vbscript|data)\s*:/gi, "$1\\:");
  // 4. Escape HTML angle brackets, Markdown table pipes, and line breaks
  return cur
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ");
}

export function formatMarkdownNum(value: number, digits = 1): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function stripXmlInvalidControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (c === 0x09 || c === 0x0a || c === 0x0d || (c >= 0x20 && c !== 0x7f)) {
      out += input[i];
    }
  }
  return out;
}

export function escapeXml(raw: string): string {
  const cleaned = stripXmlInvalidControlChars(
    escapeQuarantinedToken(stripLocalPathsSinglePass(raw)),
  );
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function safeHex(hex: string, fallback = "#000000"): string {
  return isValidHexColor(hex) ? normalizeHex(hex) : fallback;
}

// ---------------------------------------------------------------------------
// 4 Export Formats & JSON Pack Import
// ---------------------------------------------------------------------------

export function exportLightingJson(result: CelLightingModelResult): string {
  const payload = {
    format: CEL_LIGHTING_FORMAT,
    version: CEL_LIGHTING_SCHEMA_VERSION,
    presetId: result.config.presetId,
    settings: { ...result.config.settings },
    baseColors: { ...result.config.baseColors },
    parts: result.parts.map((p) => ({
      id: p.id,
      label: escapeQuarantinedToken(stripLocalPathsSinglePass(p.label)),
      skinProtect: p.skinProtect,
      baseHex: p.base.hex,
      litBaseHex: p.litBase.hex,
      shadow1Hex: p.shadow1.hex,
      shadow2Hex: p.shadow2.hex,
      rimHighlightHex: p.rimHighlight.hex,
      shadow1DeltaL: Number(p.shadow1DeltaL.toFixed(2)),
      shadow1DeltaE76: Number(p.shadow1DeltaE76.toFixed(2)),
      shadow2DeltaL: Number(p.shadow2DeltaL.toFixed(2)),
      deltaEFromBase: Number(p.deltaEFromBase.toFixed(2)),
      hueDriftDeg: Number(p.hueDriftDeg.toFixed(2)),
    })),
    audit: {
      status: result.audit.status,
      minShadow1DeltaL: Number(result.audit.minShadow1DeltaL.toFixed(2)),
      eyeContrastDeltaL: Number(result.audit.eyeContrastDeltaL.toFixed(2)),
      darkCrushCount: result.audit.darkCrushCount,
      shadowBlowoutCount: result.audit.shadowBlowoutCount,
      skinHueDriftDeg: Number(result.audit.skinHueDriftDeg.toFixed(2)),
    },
  };
  return JSON.stringify(payload, null, 2);
}

export function importLightingPackJson(
  rawText: string,
): { ok: true; config: CelLightingConfig } | { ok: false; error: string } {
  const scan = scanAndParseStrictJson(rawText, PACK_SCAN_LIMITS);
  if (!scan.ok) return scan;
  const root = scan.value;
  if (!isRecord(root)) {
    return { ok: false, error: "パックのルートがオブジェクトではありません。" };
  }
  const allowedTop = new Set([
    "format",
    "version",
    "presetId",
    "settings",
    "baseColors",
    "parts",
    "audit",
  ]);
  for (const k of Object.keys(root)) {
    if (!allowedTop.has(k)) {
      return { ok: false, error: `未知のトップレベルキー「${k}」が含まれています。` };
    }
  }
  if (root.format !== CEL_LIGHTING_FORMAT) {
    return { ok: false, error: "カラーモデルパックの形式識別子が一致しません。" };
  }
  if (root.version !== CEL_LIGHTING_SCHEMA_VERSION) {
    return { ok: false, error: "対応していないパックバージョンです。" };
  }
  const cfgRes = validateLightingConfigStrict({
    presetId: root.presetId,
    settings: root.settings,
    baseColors: root.baseColors,
  });
  if (!cfgRes.ok) return cfgRes;
  if (Object.hasOwn(root, "parts")) {
    if (!Array.isArray(root.parts) || root.parts.length !== CEL_LIGHTING_PART_IDS.length) {
      return { ok: false, error: "parts 配列は 6 パーツちょうどである必要があります。" };
    }
    const seen = new Set<string>();
    for (const item of root.parts) {
      if (!isRecord(item) || typeof item.id !== "string" || !ALLOWED_PART_KEYS.has(item.id)) {
        return { ok: false, error: "parts 配列に不正なパーツ ID が含まれています。" };
      }
      if (seen.has(item.id)) {
        return { ok: false, error: `parts 配列に重複パーツ「${item.id}」があります。` };
      }
      seen.add(item.id);
    }
    if (!seen.has("skin")) {
      return { ok: false, error: "必須パーツ「skin」が欠落しています。" };
    }
  }
  if (Object.hasOwn(root, "audit")) {
    if (!isRecord(root.audit)) {
      return { ok: false, error: "audit フィールドはオブジェクト形式である必要があります。" };
    }
    const allowedAudit = new Set([
      "status",
      "minShadow1DeltaL",
      "eyeContrastDeltaL",
      "darkCrushCount",
      "shadowBlowoutCount",
      "skinHueDriftDeg",
    ]);
    for (const k of Object.keys(root.audit)) {
      if (!allowedAudit.has(k)) {
        return { ok: false, error: `audit に未知のキー「${k}」が含まれています。` };
      }
    }
    if (
      Object.hasOwn(root.audit, "status") &&
      root.audit.status !== "pass" &&
      root.audit.status !== "warn" &&
      root.audit.status !== "fail"
    ) {
      return { ok: false, error: "audit.status の値が不正です。" };
    }
    for (const nk of [
      "minShadow1DeltaL",
      "eyeContrastDeltaL",
      "darkCrushCount",
      "shadowBlowoutCount",
      "skinHueDriftDeg",
    ]) {
      if (
        Object.hasOwn(root.audit, nk) &&
        (typeof root.audit[nk] !== "number" || !Number.isFinite(root.audit[nk]))
      ) {
        return { ok: false, error: `audit.${nk} は有限な数値である必要があります。` };
      }
    }
  }
  return cfgRes;
}

export function exportLightingCsv(result: CelLightingModelResult): string {
  const header = [
    "パーツID",
    "パーツ名",
    "肌色保護",
    "基本色HEX",
    "変換後本色HEX",
    "1号影HEX",
    "2号影HEX",
    "リムハイライトHEX",
    "本色L*",
    "ΔL*1",
    "ΔE*76",
    "ΔL*2",
    "色相ずれdeg",
  ].map(sanitizeCsvCell);
  const rows = [header.join(",")];
  for (const p of result.parts) {
    rows.push(
      [
        sanitizeCsvCell(p.id),
        sanitizeCsvCell(p.label),
        sanitizeCsvCell(p.skinProtect ? "対象" : "非対象"),
        sanitizeCsvCell(p.base.hex),
        sanitizeCsvCell(p.litBase.hex),
        sanitizeCsvCell(p.shadow1.hex),
        sanitizeCsvCell(p.shadow2.hex),
        sanitizeCsvCell(p.rimHighlight.hex),
        sanitizeCsvCell(Number.isFinite(p.litBase.lab.l) ? p.litBase.lab.l.toFixed(1) : ""),
        sanitizeCsvCell(Number.isFinite(p.shadow1DeltaL) ? p.shadow1DeltaL.toFixed(1) : ""),
        sanitizeCsvCell(Number.isFinite(p.shadow1DeltaE76) ? p.shadow1DeltaE76.toFixed(1) : ""),
        sanitizeCsvCell(Number.isFinite(p.shadow2DeltaL) ? p.shadow2DeltaL.toFixed(1) : ""),
        sanitizeCsvCell(Number.isFinite(p.hueDriftDeg) ? p.hueDriftDeg.toFixed(1) : ""),
      ].join(","),
    );
  }
  return `${CSV_UTF8_BOM}${rows.join("\n")}\n`;
}

export function exportLightingMarkdown(result: CelLightingModelResult): string {
  const s = result.config.settings;
  const a = result.audit;
  const lines = [
    "# 環境光カラーモデル 色指定仕様書",
    "",
    `- 判定: **${sanitizeMarkdownText(a.status.toUpperCase())}**`,
    `- 演出見本: ${sanitizeMarkdownText(result.config.presetId)}`,
    `- 環境光: ${formatMarkdownNum(s.ambientKelvin, 0)}K / 偏り ${formatMarkdownNum(s.ambientTint, 0)} / 強度 ${formatMarkdownNum(s.ambientMixPct, 0)}% / 露出 ${formatMarkdownNum(s.exposureEv, 2)} EV`,
    `- 肌色保護率: ${formatMarkdownNum(s.skinPreservePct, 0)}% / 肌色相ずれ: ${formatMarkdownNum(a.skinHueDriftDeg, 1)}°`,
    `- 影設定: 1号影 ${formatMarkdownNum(s.shadow1DepthPct, 0)}% / 2号影 +${formatMarkdownNum(s.shadow2ExtraPct, 0)}% / 色相シフト ${formatMarkdownNum(s.shadowHueShiftDeg, 0)}°`,
    `- リム光: 強度 ${formatMarkdownNum(s.rimHighlightPct, 0)}% / ${formatMarkdownNum(s.rimKelvin, 0)}K`,
    `- 最小 ΔL*1: ${formatMarkdownNum(a.minShadow1DeltaL, 1)} / 白目-瞳 ΔL*: ${formatMarkdownNum(a.eyeContrastDeltaL, 1)}`,
    "",
    "| パーツ | 基本色 | 変換後本色 | 1号影 | 2号影 | リム | ΔL*1 | ΔE*76 | ΔL*2 | 色相ずれ |",
    "| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |",
  ];
  for (const p of result.parts) {
    lines.push(
      `| ${sanitizeMarkdownText(p.label)} | ${sanitizeMarkdownText(p.base.hex)} | ${sanitizeMarkdownText(p.litBase.hex)} | ${sanitizeMarkdownText(p.shadow1.hex)} | ${sanitizeMarkdownText(p.shadow2.hex)} | ${sanitizeMarkdownText(p.rimHighlight.hex)} | ${formatMarkdownNum(p.shadow1DeltaL, 1)} | ${formatMarkdownNum(p.shadow1DeltaE76, 1)} | ${formatMarkdownNum(p.shadow2DeltaL, 1)} | ${formatMarkdownNum(p.hueDriftDeg, 1)}° |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Pure standalone SVG export with all resolved #RRGGBB colors (zero var()/url()/<clipPath>/<script>/style=).
 */
export function exportLightingSvg(result: CelLightingModelResult): string {
  const width = 760;
  const height = 340;
  const statusColor =
    result.audit.status === "pass"
      ? "#3FB97A"
      : result.audit.status === "warn"
        ? "#D9A441"
        : "#E05A5A";
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#1E2024"/>`,
    `<text x="20" y="28" fill="#E6E8EC" font-size="14" font-weight="600">${escapeXml(`環境光カラーモデル対比表 (${result.config.presetId})`)}</text>`,
    `<rect x="640" y="12" width="100" height="22" rx="3" fill="${statusColor}"/>`,
    `<text x="690" y="27" text-anchor="middle" fill="#111318" font-size="11" font-weight="700">${escapeXml(result.audit.status.toUpperCase())}</text>`,
  ];
  const cols = [
    { x: 118, label: "基本色" },
    { x: 214, label: "変換後本色" },
    { x: 310, label: "1号影" },
    { x: 406, label: "2号影" },
    { x: 502, label: "リム" },
  ];
  for (const col of cols) {
    parts.push(
      `<text x="${col.x + 42}" y="54" text-anchor="middle" fill="#B0B6C2" font-size="11">${escapeXml(col.label)}</text>`,
    );
  }
  parts.push(
    `<text x="605" y="54" text-anchor="start" fill="#B0B6C2" font-size="11">${escapeXml("ΔL*1 / ΔL*2")}</text>`,
  );

  result.parts.forEach((p, idx) => {
    const y = 66 + idx * 42;
    parts.push(
      `<text x="20" y="${y + 22}" fill="#E6E8EC" font-size="12" font-weight="600">${escapeXml(p.label)}</text>`,
    );
    const swatches = [p.base.hex, p.litBase.hex, p.shadow1.hex, p.shadow2.hex, p.rimHighlight.hex];
    swatches.forEach((hex, cIdx) => {
      const x = cols[cIdx].x;
      const fill = safeHex(hex);
      const lab = hexToLab(fill);
      const ink = lab.l >= 55 ? "#111318" : "#F3F5F8";
      parts.push(
        `<rect x="${x}" y="${y}" width="84" height="32" rx="3" fill="${fill}" stroke="#343841" stroke-width="1"/>`,
        `<text x="${x + 42}" y="${y + 20}" text-anchor="middle" fill="${ink}" font-size="10" font-weight="600">${escapeXml(fill)}</text>`,
      );
    });
    parts.push(
      `<text x="605" y="${y + 21}" fill="#E6E8EC" font-size="11">${escapeXml(`${p.shadow1DeltaL.toFixed(1)} / ${p.shadow2DeltaL.toFixed(1)}`)}</text>`,
    );
  });

  parts.push(
    `<text x="20" y="328" fill="#B0B6C2" font-size="10">${escapeXml(`最小ΔL*1: ${result.audit.minShadow1DeltaL.toFixed(1)}  /  白目-瞳ΔL*: ${result.audit.eyeContrastDeltaL.toFixed(1)}  /  肌色相ずれ: ${result.audit.skinHueDriftDeg.toFixed(1)}°`)}</text>`,
    `</svg>`,
  );
  return parts.join("\n");
}
