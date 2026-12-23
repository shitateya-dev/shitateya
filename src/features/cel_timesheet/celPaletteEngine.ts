export const CEL_PALETTE_PACK_SCHEMA = "shitateya.cel-palette-pack";
export const CEL_PALETTE_PACK_VERSION = 1;
export const CSV_UTF8_BOM = "\uFEFF";

export const MAX_PALETTE_VARIATIONS = 32;
export const MAX_PALETTE_SWATCHES = 256;
export const MAX_PALETTE_CHARACTERS = 64;
export const MAX_PALETTE_PAYLOAD_BYTES = 1_048_576;
export const MAX_PALETTE_JSON_DEPTH = 16;
export const MAX_PALETTE_JSON_NODES = 10_000;
export const MAX_PALETTE_NAME_LEN = 60;
export const MAX_SWATCH_NAME_LEN = 60;
export const MAX_CELL_TOKEN_LEN = 40;
export const MAX_CELL_LINKS_PER_SWATCH = 64;
export const MAX_VARIATION_NOTE_LEN = 200;

export const CONTRAST_WARN_MIN_RATIO = 1.35;
export const DELTA_E_WARN_MIN = 12.0;
export const DEFAULT_PAPER_MATTE_HEX = "#FFFFFF";

const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STRICT_HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export type VariationKind = "base" | "preset" | "custom";

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface HslColor {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

export interface LabColor {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

export interface ColorTransformParams {
  /** 色相シフト（-180〜+180 度） */
  readonly hueShiftDeg: number;
  /** 彩度係数（0.0〜2.5） */
  readonly saturationFactor: number;
  /** 輝度乗算係数（0.0〜2.0） */
  readonly luminanceFactor: number;
  /** 環境光ティント色（#RRGGBB） */
  readonly tintHex: string;
  /** 環境光合成強度（0.0〜1.0） */
  readonly tintStrength: number;
}

export interface CelPaletteSwatch {
  readonly swatchId: string;
  readonly name: string;
  readonly baseHex: string;
  /** 不透明度 0.0〜1.0 */
  readonly opacity: number;
  readonly locked: boolean;
  /** 紐づくセルキー一覧（trim 済み・重複除去済み・大小文字保持） */
  readonly linkedCells: readonly string[];
  /** ベース／影ペア判定に使う親スウォッチ ID（任意） */
  readonly shadowOfSwatchId: string | null;
}

export interface CelPaletteVariation {
  readonly variationId: string;
  readonly name: string;
  readonly kind: VariationKind;
  readonly builtIn: boolean;
  readonly note: string;
  readonly transform: ColorTransformParams;
  /** swatchId -> 上書き HEX 色（#RRGGBB） */
  readonly overrides: Readonly<Record<string, string>>;
}

export interface CelCharacterPalette {
  readonly paletteId: string;
  readonly characterName: string;
  readonly swatches: readonly CelPaletteSwatch[];
  readonly variations: readonly CelPaletteVariation[];
  readonly activeVariationId: string;
}

export interface ResolvedSwatchColor {
  readonly swatch: CelPaletteSwatch;
  /** セル塗りに使う解決色（#RRGGBB） */
  readonly hex: string;
  /** 白紙基準マット上へアルファ合成した実効色（#RRGGBB） */
  readonly effectiveHex: string;
  /** 基準（daylight）色の白紙合成後実効色 */
  readonly baseEffectiveHex: string;
  readonly isOverride: boolean;
  readonly lockedProtected: boolean;
  readonly changedFromBase: boolean;
  readonly deltaEFromBase: number;
}

export interface ResolvedPaletteResult {
  readonly variation: CelPaletteVariation;
  readonly swatches: readonly ResolvedSwatchColor[];
  readonly changedSwatchCount: number;
  readonly lockedProtectedCount: number;
  readonly overrideCount: number;
}

export interface PairContrastWarning {
  readonly swatchId: string;
  readonly swatchName: string;
  readonly baseSwatchId: string;
  readonly baseSwatchName: string;
  readonly wcagRatio: number;
  readonly deltaE: number;
  readonly isLockedPair: boolean;
  readonly reason: string;
}

export interface InterpolatedSwatchResult {
  readonly swatchId: string;
  readonly name: string;
  readonly hexA: string;
  readonly hexB: string;
  readonly hex: string;
  readonly lockedProtected: boolean;
  readonly deltaEFromA: number;
}

export interface InterpolationPreviewResult {
  readonly fromVariationId: string;
  readonly toVariationId: string;
  readonly ratio: number;
  readonly swatches: readonly InterpolatedSwatchResult[];
  readonly overrides: Readonly<Record<string, string>>;
  readonly lockedProtectedCount: number;
  readonly changedFromACount: number;
}

export interface CellColorBindingSummary {
  readonly cellColors: Readonly<Record<string, string>>;
  readonly matchedCellKeys: readonly string[];
  readonly unregisteredCellKeys: readonly string[];
  readonly linkedCellCount: number;
}

export type ValidationOk<T> = { readonly ok: true; readonly data: T };
export type ValidationErr = { readonly ok: false; readonly error: string };
export type ValidationResult<T> = ValidationOk<T> | ValidationErr;

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return unescape(encodeURIComponent(text)).length;
}

export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

export function isValidStableId(raw: unknown): raw is string {
  return typeof raw === "string" && STABLE_ID_RE.test(raw) && !POLLUTION_KEYS.has(raw);
}

export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (!STRICT_HEX_RE.test(raw)) return null;
  return raw.toUpperCase();
}

export function normalizeOpacity(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  if (raw < 0 || raw > 1) return null;
  return Math.round(raw * 1000) / 1000;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function clamp255(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function hexToRgb(hex: string): RgbColor {
  const norm = normalizeHexColor(hex) ?? "#000000";
  return {
    r: Number.parseInt(norm.slice(1, 3), 16),
    g: Number.parseInt(norm.slice(3, 5), 16),
    b: Number.parseInt(norm.slice(5, 7), 16),
  };
}

export function rgbToHex(rgb: RgbColor): string {
  const toHex = (n: number) => clamp255(n).toString(16).padStart(2, "0").toUpperCase();
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

export function srgbChannelToLinear(channel01: number): number {
  const c = clamp01(channel01);
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgbChannel(linear01: number): number {
  const c = clamp01(linear01);
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

function rgbToLinear(rgb: RgbColor): RgbColor {
  return {
    r: srgbChannelToLinear(rgb.r / 255),
    g: srgbChannelToLinear(rgb.g / 255),
    b: srgbChannelToLinear(rgb.b / 255),
  };
}

function linearToRgb(lin: RgbColor): RgbColor {
  return {
    r: clamp255(linearToSrgbChannel(lin.r) * 255),
    g: clamp255(linearToSrgbChannel(lin.g) * 255),
    b: clamp255(linearToSrgbChannel(lin.b) * 255),
  };
}

/** CSS/セルプレビューと同様の sRGB ストレートアルファ合成（背景マット色の上へ合成） */
export function compositeOverMatte(
  fgHex: string,
  opacity: number,
  matteHex: string = DEFAULT_PAPER_MATTE_HEX,
): string {
  const a = clamp01(opacity);
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(matteHex);
  return rgbToHex({
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  });
}

export function relativeLuminance(hex: string): number {
  const lin = rgbToLinear(hexToRgb(hex));
  return 0.2126 * lin.r + 0.7152 * lin.g + 0.0722 * lin.b;
}

export function isLightSurfaceHex(hex: string): boolean {
  return relativeLuminance(hex) > 0.34;
}

export function computeWcagContrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  const ratio = (lighter + 0.05) / (darker + 0.05);
  return Math.round(ratio * 100) / 100;
}

function labPivot(t: number): number {
  return t > 0.008856 ? t ** (1 / 3) : 7.787 * t + 16 / 116;
}

/** sRGB -> Linear -> XYZ(D65) -> CIELAB */
export function hexToLabD65(hex: string): LabColor {
  const lin = rgbToLinear(hexToRgb(hex));
  const x = (0.4124564 * lin.r + 0.3575761 * lin.g + 0.1804375 * lin.b) / 0.95047;
  const y = (0.2126729 * lin.r + 0.7151522 * lin.g + 0.072175 * lin.b) / 1.0;
  const z = (0.0193339 * lin.r + 0.119192 * lin.g + 0.9503041 * lin.b) / 1.08883;
  const fx = labPivot(x);
  const fy = labPivot(y);
  const fz = labPivot(z);
  return {
    l: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

export function computeDeltaE76(hexA: string, hexB: string): number {
  const a = hexToLabD65(hexA);
  const b = hexToLabD65(hexB);
  const d = Math.sqrt((a.l - b.l) ** 2 + (a.a - b.a) ** 2 + (a.b - b.b) ** 2);
  return Math.round(d * 100) / 100;
}

function rgb01ToHsl(r: number, g: number, b: number): HslColor {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h: h * 360, s, l };
}

function hueToChannel(p: number, q: number, tRaw: number): number {
  let t = tRaw;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb01(hsl: HslColor): RgbColor {
  const h = (((hsl.h % 360) + 360) % 360) / 360;
  const s = clamp01(hsl.s);
  const l = clamp01(hsl.l);
  if (s === 0) return { r: l, g: l, b: l };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: hueToChannel(p, q, h + 1 / 3),
    g: hueToChannel(p, q, h),
    b: hueToChannel(p, q, h - 1 / 3),
  };
}

/** 基準色から時間帯カラーを決定論的に生成する（sRGB → Linear → HSL/乗算 → ティント合成 → sRGB） */
export function transformSwatchHex(baseHex: string, params: ColorTransformParams): string {
  const normBase = normalizeHexColor(baseHex) ?? "#000000";
  const isIdentity =
    params.hueShiftDeg === 0 &&
    params.saturationFactor === 1 &&
    params.luminanceFactor === 1 &&
    params.tintStrength === 0;
  if (isIdentity) return normBase;

  const linBase = rgbToLinear(hexToRgb(normBase));
  const hsl = rgb01ToHsl(linBase.r, linBase.g, linBase.b);
  const shiftedHsl: HslColor = {
    h: hsl.h + (Number.isFinite(params.hueShiftDeg) ? params.hueShiftDeg : 0),
    s: clamp01(hsl.s * (Number.isFinite(params.saturationFactor) ? params.saturationFactor : 1)),
    l: hsl.l,
  };
  const shiftedLin = hslToRgb01(shiftedHsl);
  const lumMul = Math.max(
    0,
    Math.min(2, Number.isFinite(params.luminanceFactor) ? params.luminanceFactor : 1),
  );
  const litLin: RgbColor = {
    r: clamp01(shiftedLin.r * lumMul),
    g: clamp01(shiftedLin.g * lumMul),
    b: clamp01(shiftedLin.b * lumMul),
  };

  const strength = clamp01(params.tintStrength);
  const linTint = rgbToLinear(hexToRgb(params.tintHex));
  const mixedLin: RgbColor = {
    r: litLin.r * (1 - strength) + linTint.r * strength,
    g: litLin.g * (1 - strength) + linTint.g * strength,
    b: litLin.b * (1 - strength) + linTint.b * strength,
  };
  return rgbToHex(linearToRgb(mixedLin));
}

/** 2 色間を線形色空間で補間（0.0 で A 完全一致、1.0 で B 完全一致） */
export function interpolateHex(hexA: string, hexB: string, ratio01: number): string {
  const normA = normalizeHexColor(hexA) ?? "#000000";
  const normB = normalizeHexColor(hexB) ?? "#000000";
  const t = clamp01(ratio01);
  if (t <= 0) return normA;
  if (t >= 1) return normB;
  const linA = rgbToLinear(hexToRgb(normA));
  const linB = rgbToLinear(hexToRgb(normB));
  return rgbToHex(
    linearToRgb({
      r: linA.r * (1 - t) + linB.r * t,
      g: linA.g * (1 - t) + linB.g * t,
      b: linA.b * (1 - t) + linB.b * t,
    }),
  );
}

export function normalizeCellLinksInput(raw: string): ValidationResult<readonly string[]> {
  if (hasControlChars(raw)) {
    return { ok: false, error: "セル紐づけに制御文字は使用できません。" };
  }
  const tokens = raw
    .split(/[\s,、]+/)
    .map((tok) => tok.trim())
    .filter((tok) => tok.length > 0);
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (tok.length > MAX_CELL_TOKEN_LEN) {
      return {
        ok: false,
        error: `セル名は ${MAX_CELL_TOKEN_LEN} 文字以内で入力してください。`,
      };
    }
    if (!seen.has(tok)) {
      seen.add(tok);
      unique.push(tok);
    }
  }
  if (unique.length > MAX_CELL_LINKS_PER_SWATCH) {
    return {
      ok: false,
      error: `1部位のセル紐づけは最大 ${MAX_CELL_LINKS_PER_SWATCH} 件までです。`,
    };
  }
  return { ok: true, data: unique };
}

export function createBuiltInVariations(): CelPaletteVariation[] {
  return [
    {
      variationId: "daylight",
      name: "標準昼",
      kind: "base",
      builtIn: true,
      note: "基準となる標準光の色指定",
      transform: {
        hueShiftDeg: 0,
        saturationFactor: 1.0,
        luminanceFactor: 1.0,
        tintHex: "#FFFFFF",
        tintStrength: 0,
      },
      overrides: {},
    },
    {
      variationId: "sunset",
      name: "夕焼け",
      kind: "preset",
      builtIn: true,
      note: "暖色寄りの低い斜光（夕方カット向け）",
      transform: {
        hueShiftDeg: -16,
        saturationFactor: 1.12,
        luminanceFactor: 0.9,
        tintHex: "#F27A3A",
        tintStrength: 0.28,
      },
      overrides: {},
    },
    {
      variationId: "night",
      name: "夜・月光",
      kind: "preset",
      builtIn: true,
      note: "寒色・低輝度の夜間および月光演出",
      transform: {
        hueShiftDeg: 14,
        saturationFactor: 0.78,
        luminanceFactor: 0.52,
        tintHex: "#2A4E8A",
        tintStrength: 0.42,
      },
      overrides: {},
    },
    {
      variationId: "silhouette",
      name: "逆光シルエット",
      kind: "preset",
      builtIn: true,
      note: "強い逆光で階調を抑えたシルエット表現",
      transform: {
        hueShiftDeg: 0,
        saturationFactor: 0.28,
        luminanceFactor: 0.2,
        tintHex: "#1A2033",
        tintStrength: 0.62,
      },
      overrides: {},
    },
    {
      variationId: "monochrome",
      name: "回想モノクロ",
      kind: "preset",
      builtIn: true,
      note: "彩度を抜いたセピア寄り回想カット",
      transform: {
        hueShiftDeg: 0,
        saturationFactor: 0.0,
        luminanceFactor: 0.95,
        tintHex: "#D8CEB8",
        tintStrength: 0.16,
      },
      overrides: {},
    },
  ];
}

export function createDefaultCharacterPalettes(): CelCharacterPalette[] {
  return [
    {
      paletteId: "char_main",
      characterName: "主人公（ハル）",
      activeVariationId: "daylight",
      variations: createBuiltInVariations(),
      swatches: [
        {
          swatchId: "sw_hair_base",
          name: "髪ベース",
          baseHex: "#3A5A8C",
          opacity: 1,
          locked: false,
          linkedCells: ["E_open"],
          shadowOfSwatchId: null,
        },
        {
          swatchId: "sw_hair_shadow",
          name: "髪影1",
          baseHex: "#223659",
          opacity: 1,
          locked: false,
          linkedCells: ["E_blink"],
          shadowOfSwatchId: "sw_hair_base",
        },
        {
          swatchId: "sw_hair_hi",
          name: "髪ハイライト",
          baseHex: "#8EB4E8",
          opacity: 0.9,
          locked: false,
          linkedCells: ["E_open"],
          shadowOfSwatchId: "sw_hair_base",
        },
        {
          swatchId: "sw_skin_base",
          name: "肌ベース",
          baseHex: "#F2C9A8",
          opacity: 1,
          locked: false,
          linkedCells: ["B1", "M_a"],
          shadowOfSwatchId: null,
        },
        {
          swatchId: "sw_skin_shadow",
          name: "肌影",
          baseHex: "#C78B6B",
          opacity: 1,
          locked: false,
          linkedCells: ["M_b"],
          shadowOfSwatchId: "sw_skin_base",
        },
        {
          swatchId: "sw_cloth_main",
          name: "衣装メイン",
          baseHex: "#2E6F68",
          opacity: 1,
          locked: false,
          linkedCells: ["B1"],
          shadowOfSwatchId: null,
        },
        {
          swatchId: "sw_cloth_shadow",
          name: "衣装影",
          baseHex: "#193E3A",
          opacity: 1,
          locked: false,
          linkedCells: ["BG1"],
          shadowOfSwatchId: "sw_cloth_main",
        },
        {
          swatchId: "sw_line_art",
          name: "線画",
          baseHex: "#1C2026",
          opacity: 1,
          locked: true,
          linkedCells: ["BG1", "B1", "E_open", "E_blink", "M_a", "M_b"],
          shadowOfSwatchId: null,
        },
      ],
    },
  ];
}

export function findVariation(
  palette: CelCharacterPalette,
  variationId: string,
): CelPaletteVariation {
  return (
    palette.variations.find((v) => v.variationId === variationId) ??
    palette.variations.find((v) => v.variationId === "daylight") ??
    palette.variations[0]
  );
}

export function resolvePaletteVariation(
  palette: CelCharacterPalette,
  variationId: string = palette.activeVariationId,
  matteHex: string = DEFAULT_PAPER_MATTE_HEX,
): ResolvedPaletteResult {
  const variation = findVariation(palette, variationId);
  let changedSwatchCount = 0;
  let lockedProtectedCount = 0;
  let overrideCount = 0;

  const swatches: ResolvedSwatchColor[] = palette.swatches.map((swatch) => {
    const rawOverride = Object.hasOwn(variation.overrides, swatch.swatchId)
      ? normalizeHexColor(variation.overrides[swatch.swatchId])
      : null;
    const isOverride = rawOverride !== null;
    if (isOverride) overrideCount += 1;

    let hex: string;
    let lockedProtected = false;
    if (swatch.locked) {
      // ロック中は基準色または既に確定していた上書き色を維持し、自動変換で動かさない
      hex = rawOverride ?? swatch.baseHex;
      if (variation.kind !== "base") lockedProtected = true;
      lockedProtectedCount += 1;
    } else if (rawOverride !== null) {
      hex = rawOverride;
    } else if (variation.kind === "base") {
      hex = swatch.baseHex;
    } else {
      hex = transformSwatchHex(swatch.baseHex, variation.transform);
    }

    const effectiveHex = compositeOverMatte(hex, swatch.opacity, matteHex);
    const baseEffectiveHex = compositeOverMatte(swatch.baseHex, swatch.opacity, matteHex);
    const changedFromBase = hex !== swatch.baseHex;
    if (changedFromBase) changedSwatchCount += 1;
    const deltaEFromBase = changedFromBase ? computeDeltaE76(baseEffectiveHex, effectiveHex) : 0;

    return {
      swatch,
      hex,
      effectiveHex,
      baseEffectiveHex,
      isOverride,
      lockedProtected,
      changedFromBase,
      deltaEFromBase,
    };
  });

  return {
    variation,
    swatches,
    changedSwatchCount,
    lockedProtectedCount,
    overrideCount,
  };
}

export function evaluatePairContrastWarnings(
  resolved: ResolvedPaletteResult,
): readonly PairContrastWarning[] {
  const byId = new Map<string, ResolvedSwatchColor>();
  for (const item of resolved.swatches) {
    byId.set(item.swatch.swatchId, item);
  }
  const warnings: PairContrastWarning[] = [];
  for (const item of resolved.swatches) {
    const baseId = item.swatch.shadowOfSwatchId;
    if (!baseId) continue;
    const baseItem = byId.get(baseId);
    if (!baseItem) continue;
    const wcagRatio = computeWcagContrastRatio(item.effectiveHex, baseItem.effectiveHex);
    const deltaE = computeDeltaE76(item.effectiveHex, baseItem.effectiveHex);
    if (wcagRatio < CONTRAST_WARN_MIN_RATIO || deltaE < DELTA_E_WARN_MIN) {
      const parts: string[] = [];
      if (wcagRatio < CONTRAST_WARN_MIN_RATIO) {
        parts.push(`コントラスト比 ${wcagRatio.toFixed(2)} (< ${CONTRAST_WARN_MIN_RATIO})`);
      }
      if (deltaE < DELTA_E_WARN_MIN) {
        parts.push(`色差 ΔE ${deltaE.toFixed(1)} (< ${DELTA_E_WARN_MIN})`);
      }
      warnings.push({
        swatchId: item.swatch.swatchId,
        swatchName: item.swatch.name,
        baseSwatchId: baseItem.swatch.swatchId,
        baseSwatchName: baseItem.swatch.name,
        wcagRatio,
        deltaE,
        isLockedPair: item.swatch.locked || baseItem.swatch.locked,
        reason: parts.join(" / "),
      });
    }
  }
  return warnings;
}

export function interpolateVariationColors(
  palette: CelCharacterPalette,
  fromVariationId: string,
  toVariationId: string,
  ratio01: number,
  matteHex: string = DEFAULT_PAPER_MATTE_HEX,
): InterpolationPreviewResult {
  const t = clamp01(ratio01);
  const resA = resolvePaletteVariation(palette, fromVariationId, matteHex);
  const resB = resolvePaletteVariation(palette, toVariationId, matteHex);
  const mapB = new Map(resB.swatches.map((s) => [s.swatch.swatchId, s]));

  const overrides: Record<string, string> = {};
  let lockedProtectedCount = 0;
  let changedFromACount = 0;

  const swatches: InterpolatedSwatchResult[] = resA.swatches.map((itemA) => {
    const itemB = mapB.get(itemA.swatch.swatchId) ?? itemA;
    if (itemA.swatch.locked) {
      lockedProtectedCount += 1;
      // プレビューで示した解決色と保存スナップショットの色を完全一致させる
      if (itemA.hex !== itemA.swatch.baseHex) {
        overrides[itemA.swatch.swatchId] = itemA.hex;
      }
      return {
        swatchId: itemA.swatch.swatchId,
        name: itemA.swatch.name,
        hexA: itemA.hex,
        hexB: itemB.hex,
        hex: itemA.hex,
        lockedProtected: true,
        deltaEFromA: 0,
      };
    }
    const hex = interpolateHex(itemA.hex, itemB.hex, t);
    overrides[itemA.swatch.swatchId] = hex;
    if (hex !== itemA.hex) changedFromACount += 1;
    const effA = compositeOverMatte(itemA.hex, itemA.swatch.opacity, matteHex);
    const effOut = compositeOverMatte(hex, itemA.swatch.opacity, matteHex);
    return {
      swatchId: itemA.swatch.swatchId,
      name: itemA.swatch.name,
      hexA: itemA.hex,
      hexB: itemB.hex,
      hex,
      lockedProtected: false,
      deltaEFromA: hex === itemA.hex ? 0 : computeDeltaE76(effA, effOut),
    };
  });

  return {
    fromVariationId: resA.variation.variationId,
    toVariationId: resB.variation.variationId,
    ratio: t,
    swatches,
    overrides,
    lockedProtectedCount,
    changedFromACount,
  };
}

export function buildCellColorMap(
  resolved: ResolvedPaletteResult,
  existingTimesheetCellKeys: readonly string[],
): CellColorBindingSummary {
  const existingSet = new Set(existingTimesheetCellKeys);
  const cellColors: Record<string, string> = {};
  const matchedSet = new Set<string>();
  const unregisteredSet = new Set<string>();

  for (const item of resolved.swatches) {
    for (const cellKey of item.swatch.linkedCells) {
      if (existingSet.has(cellKey)) {
        matchedSet.add(cellKey);
        if (!Object.hasOwn(cellColors, cellKey)) {
          cellColors[cellKey] = item.hex;
        }
      } else {
        unregisteredSet.add(cellKey);
      }
    }
  }

  return {
    cellColors,
    matchedCellKeys: [...matchedSet],
    unregisteredCellKeys: [...unregisteredSet],
    linkedCellCount: matchedSet.size,
  };
}

/** 既存 JSON を JSON.parse 前に生テキスト走査し、\uXXXX 汚染キー・制御文字キー・重複キー・深さ・ノード上限を厳格検証 */
export function validateSafePaletteJsonRaw(rawText: string): ValidationResult<unknown> {
  if (!rawText?.trim()) {
    return { ok: false, error: "取り込む JSON データが空です。" };
  }
  const bytes = utf8ByteLength(rawText);
  if (bytes > MAX_PALETTE_PAYLOAD_BYTES) {
    return { ok: false, error: "JSON データが上限（UTF-8 1 MiB）を超えています。" };
  }

  const len = rawText.length;
  let pos = rawText.charCodeAt(0) === 0xfeff ? 1 : 0;
  let nodeCount = 0;

  const skipWs = () => {
    while (pos < len) {
      const c = rawText.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const readJsonString = (isKey: boolean): ValidationResult<string> => {
    if (rawText[pos] !== '"') {
      return { ok: false, error: "JSON の文字列構文が不正です。" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = rawText[pos];
      const code = rawText.charCodeAt(pos);
      if (code < 0x20) {
        return {
          ok: false,
          error: isKey
            ? "オブジェクトのキーに制御文字が含まれているため拒否しました。"
            : "文字列に生の制御文字が含まれているため拒否しました。",
        };
      }
      if (ch === '"') {
        pos += 1;
        return { ok: true, data: out };
      }
      if (ch === "\\") {
        pos += 1;
        if (pos >= len) return { ok: false, error: "JSON のエスケープが途中で終了しています。" };
        const esc = rawText[pos];
        pos += 1;
        if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "/") out += "/";
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "u") {
          const hex = rawText.slice(pos, pos + 4);
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
            return { ok: false, error: "JSON の Unicode エスケープが不正です。" };
          }
          const unit = Number.parseInt(hex, 16);
          pos += 4;
          out += String.fromCharCode(unit);
        } else {
          return { ok: false, error: "JSON の不正なエスケープ文字が含まれています。" };
        }
        continue;
      }
      out += ch;
      pos += 1;
    }
    return { ok: false, error: "JSON の文字列が閉じられていません。" };
  };

  type Frame =
    | { kind: "obj"; expect: "keyOrEnd" | "colon" | "val" | "commaOrEnd"; seen: Set<string> }
    | { kind: "arr"; expect: "valOrEnd" | "commaOrEnd" };

  const stack: Frame[] = [];
  let rootDone = false;

  const bumpNode = (): ValidationErr | null => {
    nodeCount += 1;
    if (nodeCount > MAX_PALETTE_JSON_NODES) {
      return {
        ok: false,
        error: `JSON の項目数が上限（${MAX_PALETTE_JSON_NODES}）を超えています。`,
      };
    }
    return null;
  };

  const readPrimitive = (): ValidationErr | null => {
    const ch = rawText[pos];
    if (ch === "t" && rawText.startsWith("true", pos)) {
      pos += 4;
      return bumpNode();
    }
    if (ch === "f" && rawText.startsWith("false", pos)) {
      pos += 5;
      return bumpNode();
    }
    if (ch === "n" && rawText.startsWith("null", pos)) {
      pos += 4;
      return bumpNode();
    }
    const start = pos;
    if (rawText[pos] === "-") pos += 1;
    if (pos >= len) return { ok: false, error: "JSON の値が不正です。" };
    if (rawText[pos] === "0") {
      pos += 1;
    } else if (rawText[pos] >= "1" && rawText[pos] <= "9") {
      pos += 1;
      while (pos < len && rawText[pos] >= "0" && rawText[pos] <= "9") pos += 1;
    } else {
      return { ok: false, error: "JSON の値が不正です。" };
    }
    if (pos < len && rawText[pos] === ".") {
      pos += 1;
      const fracStart = pos;
      while (pos < len && rawText[pos] >= "0" && rawText[pos] <= "9") pos += 1;
      if (pos === fracStart) return { ok: false, error: "JSON の数値構文が不正です。" };
    }
    if (pos < len && (rawText[pos] === "e" || rawText[pos] === "E")) {
      pos += 1;
      if (pos < len && (rawText[pos] === "+" || rawText[pos] === "-")) pos += 1;
      const expStart = pos;
      while (pos < len && rawText[pos] >= "0" && rawText[pos] <= "9") pos += 1;
      if (pos === expStart) return { ok: false, error: "JSON の指数表記が不正です。" };
    }
    const num = Number(rawText.slice(start, pos));
    if (!Number.isFinite(num)) {
      return { ok: false, error: "非有限数値が含まれているため拒否しました。" };
    }
    return bumpNode();
  };

  while (true) {
    skipWs();
    if (stack.length === 0) {
      if (rootDone) {
        if (pos !== len) return { ok: false, error: "JSON の末尾に余分な文字があります。" };
        break;
      }
      if (pos >= len) return { ok: false, error: "JSON データが空です。" };
      const ch = rawText[pos];
      if (ch === "{") {
        const err = bumpNode();
        if (err) return err;
        pos += 1;
        stack.push({ kind: "obj", expect: "keyOrEnd", seen: new Set() });
      } else if (ch === "[") {
        const err = bumpNode();
        if (err) return err;
        pos += 1;
        stack.push({ kind: "arr", expect: "valOrEnd" });
      } else if (ch === '"') {
        const s = readJsonString(false);
        if (!s.ok) return s;
        const err = bumpNode();
        if (err) return err;
        rootDone = true;
      } else {
        const err = readPrimitive();
        if (err) return err;
        rootDone = true;
      }
      continue;
    }

    const top = stack[stack.length - 1];
    if (pos >= len) return { ok: false, error: "JSON が途中で終了しています。" };
    const ch = rawText[pos];

    if (top.kind === "obj") {
      if (top.expect === "keyOrEnd") {
        if (ch === "}") {
          pos += 1;
          stack.pop();
          if (stack.length === 0) rootDone = true;
          else stack[stack.length - 1].expect = "commaOrEnd";
          continue;
        }
        if (ch !== '"') return { ok: false, error: "JSON オブジェクトのキーが不正です。" };
        const keyRes = readJsonString(true);
        if (!keyRes.ok) return keyRes;
        const key = keyRes.data;
        if (POLLUTION_KEYS.has(key)) {
          return { ok: false, error: `安全でないキー「${key}」が含まれているため拒否しました。` };
        }
        if (hasControlChars(key)) {
          return {
            ok: false,
            error: "オブジェクトのキーに制御文字が含まれているため拒否しました。",
          };
        }
        if (top.seen.has(key)) {
          return {
            ok: false,
            error: `オブジェクト内に重複キー「${key}」が含まれているため拒否しました。`,
          };
        }
        top.seen.add(key);
        top.expect = "colon";
        continue;
      }
      if (top.expect === "colon") {
        if (ch !== ":") return { ok: false, error: "JSON オブジェクトに ':' が必要です。" };
        pos += 1;
        top.expect = "val";
        continue;
      }
      if (top.expect === "commaOrEnd") {
        if (ch === "}") {
          pos += 1;
          stack.pop();
          if (stack.length === 0) rootDone = true;
          else stack[stack.length - 1].expect = "commaOrEnd";
          continue;
        }
        if (ch === ",") {
          pos += 1;
          skipWs();
          if (pos >= len || rawText[pos] !== '"') {
            return { ok: false, error: "JSON オブジェクトの末尾カンマまたは構文が不正です。" };
          }
          top.expect = "keyOrEnd";
          continue;
        }
        return { ok: false, error: "JSON オブジェクトの区切り文字が不正です。" };
      }
      // top.expect === "val"
      if (ch === "{" || ch === "[") {
        if (stack.length >= MAX_PALETTE_JSON_DEPTH) {
          return {
            ok: false,
            error: `JSON の入れ子深さが上限（${MAX_PALETTE_JSON_DEPTH}）を超えています。`,
          };
        }
        const err = bumpNode();
        if (err) return err;
        pos += 1;
        stack.push(
          ch === "{"
            ? { kind: "obj", expect: "keyOrEnd", seen: new Set() }
            : { kind: "arr", expect: "valOrEnd" },
        );
        continue;
      }
      if (ch === '"') {
        const s = readJsonString(false);
        if (!s.ok) return s;
        const err = bumpNode();
        if (err) return err;
        top.expect = "commaOrEnd";
        continue;
      }
      const err = readPrimitive();
      if (err) return err;
      top.expect = "commaOrEnd";
      continue;
    }

    // array
    if (top.expect === "commaOrEnd") {
      if (ch === "]") {
        pos += 1;
        stack.pop();
        if (stack.length === 0) rootDone = true;
        else stack[stack.length - 1].expect = "commaOrEnd";
        continue;
      }
      if (ch === ",") {
        pos += 1;
        skipWs();
        if (pos >= len || rawText[pos] === "]") {
          return { ok: false, error: "JSON 配列の末尾カンマまたは構文が不正です。" };
        }
        top.expect = "valOrEnd";
        continue;
      }
      return { ok: false, error: "JSON 配列の区切り文字が不正です。" };
    }
    if (ch === "]") {
      pos += 1;
      stack.pop();
      if (stack.length === 0) rootDone = true;
      else stack[stack.length - 1].expect = "commaOrEnd";
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (stack.length >= MAX_PALETTE_JSON_DEPTH) {
        return {
          ok: false,
          error: `JSON の入れ子深さが上限（${MAX_PALETTE_JSON_DEPTH}）を超えています。`,
        };
      }
      const err = bumpNode();
      if (err) return err;
      pos += 1;
      stack.push(
        ch === "{"
          ? { kind: "obj", expect: "keyOrEnd", seen: new Set() }
          : { kind: "arr", expect: "valOrEnd" },
      );
      continue;
    }
    if (ch === '"') {
      const s = readJsonString(false);
      if (!s.ok) return s;
      const err = bumpNode();
      if (err) return err;
      top.expect = "commaOrEnd";
      continue;
    }
    const err = readPrimitive();
    if (err) return err;
    top.expect = "commaOrEnd";
  }

  try {
    const parsed = JSON.parse(rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText);
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, error: "JSON の形式が壊れています。" };
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validateTransform(raw: unknown): ValidationResult<ColorTransformParams> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "色変換パラメータの形式が不正です。" };
  }
  const { hueShiftDeg, saturationFactor, luminanceFactor, tintHex, tintStrength } = raw;
  if (
    typeof hueShiftDeg !== "number" ||
    !Number.isFinite(hueShiftDeg) ||
    Math.abs(hueShiftDeg) > 180
  ) {
    return { ok: false, error: "色相シフトは -180〜180 の有限数値である必要があります。" };
  }
  if (
    typeof saturationFactor !== "number" ||
    !Number.isFinite(saturationFactor) ||
    saturationFactor < 0 ||
    saturationFactor > 2.5
  ) {
    return { ok: false, error: "彩度係数は 0〜2.5 の有限数値である必要があります。" };
  }
  if (
    typeof luminanceFactor !== "number" ||
    !Number.isFinite(luminanceFactor) ||
    luminanceFactor < 0 ||
    luminanceFactor > 2.0
  ) {
    return { ok: false, error: "輝度乗算は 0〜2.0 の有限数値である必要があります。" };
  }
  const normTint = normalizeHexColor(tintHex);
  if (!normTint) {
    return { ok: false, error: "環境光ティント色は #RRGGBB 形式である必要があります。" };
  }
  if (
    typeof tintStrength !== "number" ||
    !Number.isFinite(tintStrength) ||
    tintStrength < 0 ||
    tintStrength > 1
  ) {
    return { ok: false, error: "環境光強度は 0〜1 の有限数値である必要があります。" };
  }
  return {
    ok: true,
    data: {
      hueShiftDeg,
      saturationFactor,
      luminanceFactor,
      tintHex: normTint,
      tintStrength,
    },
  };
}

export function validateCharacterPalettes(raw: unknown): ValidationResult<CelCharacterPalette[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "キャラクターパレットは 1 件以上の配列である必要があります。" };
  }
  if (raw.length > MAX_PALETTE_CHARACTERS) {
    return {
      ok: false,
      error: `キャラクターパレット数が上限（${MAX_PALETTE_CHARACTERS} 件）を超えています。`,
    };
  }
  const seenPaletteIds = new Set<string>();
  const palettes: CelCharacterPalette[] = [];

  for (const rawPal of raw) {
    if (!isPlainObject(rawPal)) {
      return { ok: false, error: "パレット項目の形式が不正です。" };
    }
    if (!isValidStableId(rawPal.paletteId)) {
      return { ok: false, error: "パレット ID の形式が不正です。" };
    }
    if (seenPaletteIds.has(rawPal.paletteId)) {
      return { ok: false, error: `重複するパレット ID「${rawPal.paletteId}」があります。` };
    }
    seenPaletteIds.add(rawPal.paletteId);

    if (typeof rawPal.characterName !== "string") {
      return { ok: false, error: "キャラクター名が文字列ではありません。" };
    }
    if (hasControlChars(rawPal.characterName)) {
      return { ok: false, error: "キャラクター名に制御文字は使用できません。" };
    }
    const charName = rawPal.characterName.trim();
    if (!charName || charName.length > MAX_PALETTE_NAME_LEN) {
      return {
        ok: false,
        error: `キャラクター名は 1〜${MAX_PALETTE_NAME_LEN} 文字で指定してください。`,
      };
    }

    if (!Array.isArray(rawPal.swatches) || rawPal.swatches.length === 0) {
      return { ok: false, error: `「${charName}」の部位スウォッチが 1 件以上必要です。` };
    }
    if (rawPal.swatches.length > MAX_PALETTE_SWATCHES) {
      return {
        ok: false,
        error: `部位スウォッチ数が上限（${MAX_PALETTE_SWATCHES} 件）を超えています。`,
      };
    }

    const seenSwatchIds = new Set<string>();
    const swatches: CelPaletteSwatch[] = [];
    for (const rawSw of rawPal.swatches) {
      if (!isPlainObject(rawSw)) {
        return { ok: false, error: "スウォッチ項目の形式が不正です。" };
      }
      if (!isValidStableId(rawSw.swatchId)) {
        return { ok: false, error: "スウォッチ ID の形式が不正です。" };
      }
      if (seenSwatchIds.has(rawSw.swatchId)) {
        return { ok: false, error: `重複するスウォッチ ID「${rawSw.swatchId}」があります。` };
      }
      seenSwatchIds.add(rawSw.swatchId);

      if (typeof rawSw.name !== "string" || hasControlChars(rawSw.name)) {
        return { ok: false, error: "スウォッチ名が不正または制御文字を含みます。" };
      }
      const swName = rawSw.name.trim();
      if (!swName || swName.length > MAX_SWATCH_NAME_LEN) {
        return {
          ok: false,
          error: `スウォッチ名は 1〜${MAX_SWATCH_NAME_LEN} 文字で指定してください。`,
        };
      }
      const hex = normalizeHexColor(rawSw.baseHex);
      if (!hex) {
        return {
          ok: false,
          error: `「${swName}」の基準色（${String(rawSw.baseHex)}）は #RRGGBB 形式で指定してください。`,
        };
      }
      const opacity = normalizeOpacity(rawSw.opacity);
      if (opacity === null) {
        return { ok: false, error: `「${swName}」の不透明度は 0〜1 の有限数値が必要です。` };
      }
      if (typeof rawSw.locked !== "boolean") {
        return { ok: false, error: `「${swName}」のロック状態が真偽値ではありません。` };
      }
      if (
        !Array.isArray(rawSw.linkedCells) ||
        rawSw.linkedCells.length > MAX_CELL_LINKS_PER_SWATCH
      ) {
        return { ok: false, error: `「${swName}」のセル紐づけ配列が不正です。` };
      }
      const linkedCells: string[] = [];
      const seenCells = new Set<string>();
      for (const rawCell of rawSw.linkedCells) {
        if (typeof rawCell !== "string" || hasControlChars(rawCell)) {
          return { ok: false, error: `「${swName}」のセル紐づけに不正文字列が含まれます。` };
        }
        const tok = rawCell.trim();
        if (!tok || tok.length > MAX_CELL_TOKEN_LEN) {
          return { ok: false, error: `「${swName}」のセル紐づけ名が空または長すぎます。` };
        }
        if (!seenCells.has(tok)) {
          seenCells.add(tok);
          linkedCells.push(tok);
        }
      }
      let shadowOfSwatchId: string | null = null;
      if (rawSw.shadowOfSwatchId !== null && rawSw.shadowOfSwatchId !== undefined) {
        if (!isValidStableId(rawSw.shadowOfSwatchId)) {
          return { ok: false, error: `「${swName}」の親スウォッチ参照 ID が不正です。` };
        }
        shadowOfSwatchId = rawSw.shadowOfSwatchId;
      }

      swatches.push({
        swatchId: rawSw.swatchId,
        name: swName,
        baseHex: hex,
        opacity,
        locked: rawSw.locked,
        linkedCells,
        shadowOfSwatchId,
      });
    }

    // 自己参照・存在しない親参照を安全に整理
    const cleanedSwatches = swatches.map((sw) =>
      sw.shadowOfSwatchId &&
      sw.shadowOfSwatchId !== sw.swatchId &&
      seenSwatchIds.has(sw.shadowOfSwatchId)
        ? sw
        : { ...sw, shadowOfSwatchId: null },
    );

    if (!Array.isArray(rawPal.variations) || rawPal.variations.length === 0) {
      return { ok: false, error: `「${charName}」の時間帯バリエーションが 1 件以上必要です。` };
    }
    if (rawPal.variations.length > MAX_PALETTE_VARIATIONS) {
      return {
        ok: false,
        error: `バリエーション数が上限（合計最大 ${MAX_PALETTE_VARIATIONS} 件）を超えています。`,
      };
    }

    const seenVarIds = new Set<string>();
    const variations: CelPaletteVariation[] = [];
    for (const rawVar of rawPal.variations) {
      if (!isPlainObject(rawVar)) {
        return { ok: false, error: "バリエーション項目の形式が不正です。" };
      }
      if (!isValidStableId(rawVar.variationId)) {
        return { ok: false, error: "バリエーション ID の形式が不正です。" };
      }
      if (seenVarIds.has(rawVar.variationId)) {
        return {
          ok: false,
          error: `重複するバリエーション ID「${rawVar.variationId}」があります。`,
        };
      }
      seenVarIds.add(rawVar.variationId);

      if (typeof rawVar.name !== "string" || hasControlChars(rawVar.name)) {
        return { ok: false, error: "バリエーション名が不正または制御文字を含みます。" };
      }
      const varName = rawVar.name.trim();
      if (!varName || varName.length > MAX_PALETTE_NAME_LEN) {
        return {
          ok: false,
          error: `バリエーション名は 1〜${MAX_PALETTE_NAME_LEN} 文字で指定してください。`,
        };
      }
      const kind = rawVar.kind;
      if (kind !== "base" && kind !== "preset" && kind !== "custom") {
        return { ok: false, error: `バリエーション「${varName}」の種別が不正です。` };
      }
      if (typeof rawVar.builtIn !== "boolean") {
        return { ok: false, error: `バリエーション「${varName}」の既定フラグが不正です。` };
      }
      const note =
        typeof rawVar.note === "string" && !hasControlChars(rawVar.note)
          ? rawVar.note.trim().slice(0, MAX_VARIATION_NOTE_LEN)
          : "";
      const trRes = validateTransform(rawVar.transform);
      if (!trRes.ok) return trRes;

      if (!isPlainObject(rawVar.overrides)) {
        return { ok: false, error: `バリエーション「${varName}」の上書き設定が不正です。` };
      }
      const overrides: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawVar.overrides)) {
        if (!isValidStableId(k)) {
          return { ok: false, error: `上書きキー「${k}」の形式が不正です。` };
        }
        const ovHex = normalizeHexColor(v);
        if (!ovHex) {
          return {
            ok: false,
            error: `バリエーション「${varName}」の上書き色（${String(v)}）は #RRGGBB 形式で指定してください。`,
          };
        }
        if (seenSwatchIds.has(k)) {
          overrides[k] = ovHex;
        }
      }

      variations.push({
        variationId: rawVar.variationId,
        name: varName,
        kind,
        builtIn: rawVar.builtIn,
        note,
        transform: trRes.data,
        overrides,
      });
    }

    if (!variations.some((v) => v.kind === "base")) {
      return {
        ok: false,
        error: `「${charName}」には基準バリエーション（kind: "base"）が 1 件以上必要です。`,
      };
    }

    const activeVarId =
      typeof rawPal.activeVariationId === "string" && seenVarIds.has(rawPal.activeVariationId)
        ? rawPal.activeVariationId
        : (variations.find((v) => v.kind === "base")?.variationId ?? variations[0].variationId);

    palettes.push({
      paletteId: rawPal.paletteId,
      characterName: charName,
      swatches: cleanedSwatches,
      variations,
      activeVariationId: activeVarId,
    });
  }

  return { ok: true, data: palettes };
}

export function exportPalettePackJson(palettes: readonly CelCharacterPalette[]): string {
  return JSON.stringify(
    {
      schema: CEL_PALETTE_PACK_SCHEMA,
      version: CEL_PALETTE_PACK_VERSION,
      palettes,
    },
    null,
    2,
  );
}

export function importPalettePackJson(rawText: string): ValidationResult<CelCharacterPalette[]> {
  const safeRes = validateSafePaletteJsonRaw(rawText);
  if (!safeRes.ok) return safeRes;
  const root = safeRes.data;
  if (!isPlainObject(root)) {
    return { ok: false, error: "パレットパックのルートは JSON オブジェクトである必要があります。" };
  }
  if (root.schema !== CEL_PALETTE_PACK_SCHEMA) {
    return { ok: false, error: "スキーマ識別子が連動色パレット形式と一致しません。" };
  }
  if (root.version !== CEL_PALETTE_PACK_VERSION) {
    return { ok: false, error: "非対応のパレットパックバージョンです。" };
  }
  return validateCharacterPalettes(root.palettes);
}

export function exportPaletteToGpl(
  palette: CelCharacterPalette,
  variationId: string = palette.activeVariationId,
): string {
  const resolved = resolvePaletteVariation(palette, variationId);
  const safeName = stripControlChars(
    `${palette.characterName} - ${resolved.variation.name}`,
  ).trim();
  const lines: string[] = ["GIMP Palette", `Name: ${safeName}`, "Columns: 4", "#"];
  for (const item of resolved.swatches) {
    const rgb = hexToRgb(item.hex);
    const label = stripControlChars(item.swatch.name).trim() || "Swatch";
    lines.push(
      `${String(rgb.r).padStart(3, " ")} ${String(rgb.g).padStart(3, " ")} ${String(rgb.b).padStart(3, " ")}\t${label}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export interface GplImportEntry {
  readonly name: string;
  readonly hex: string;
}

export function parseGplPalette(rawText: string): ValidationResult<GplImportEntry[]> {
  if (!rawText?.trim()) {
    return { ok: false, error: "GIMP パレット（.gpl）データが空です。" };
  }
  if (utf8ByteLength(rawText) > MAX_PALETTE_PAYLOAD_BYTES) {
    return { ok: false, error: ".gpl データが上限（UTF-8 1 MiB）を超えています。" };
  }
  const normalized = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const lines = normalized.split(/\r?\n/);
  const firstNonEmpty = lines.find((l) => l.trim().length > 0)?.trim() ?? "";
  if (firstNonEmpty !== "GIMP Palette") {
    return { ok: false, error: ".gpl ヘッダー（GIMP Palette）が見つかりません。" };
  }

  const entries: GplImportEntry[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (hasControlChars(rawLine.replace(/\t/g, " "))) {
      return { ok: false, error: `${i + 1} 行目に制御文字が含まれているため拒否しました。` };
    }
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed === "GIMP Palette" || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("Name:") || trimmed.startsWith("Columns:")) continue;

    const match = trimmed.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s+(.+))?$/);
    if (!match) {
      return { ok: false, error: `${i + 1} 行目の RGB 形式が不正です。` };
    }
    const r = Number(match[1]);
    const g = Number(match[2]);
    const b = Number(match[3]);
    if (
      !Number.isInteger(r) ||
      !Number.isInteger(g) ||
      !Number.isInteger(b) ||
      r < 0 ||
      r > 255 ||
      g < 0 ||
      g > 255 ||
      b < 0 ||
      b > 255
    ) {
      return {
        ok: false,
        error: `${i + 1} 行目の RGB 値が 0〜255 の範囲外です。`,
      };
    }
    const name = (match[4] ?? `取込色${entries.length + 1}`).trim().slice(0, MAX_SWATCH_NAME_LEN);
    entries.push({
      name: name || `取込色${entries.length + 1}`,
      hex: rgbToHex({ r, g, b }),
    });
    if (entries.length > MAX_PALETTE_SWATCHES) {
      return {
        ok: false,
        error: `.gpl の色数が上限（${MAX_PALETTE_SWATCHES} 件）を超えています。`,
      };
    }
  }

  if (entries.length === 0) {
    return { ok: false, error: ".gpl 内に有効な色定義が見つかりません。" };
  }
  return { ok: true, data: entries };
}

export function stripLocalPaths(raw: string): string {
  return raw
    .replace(/file:\/\/[^\s,"'<>|]+/gi, "[PATH]")
    .replace(/file%3a%2f%2f[^\s,"'<>|]+/gi, "[PATH]")
    .replace(/(?:\/Users|\/home|\/Volumes)\/[^\s,"'<>|)]+/gi, "[PATH]")
    .replace(/[A-Za-z]:[\\/][^\s,"'<>|)]+/g, "[PATH]");
}

export function escapeCsvCellSafe(raw: string): string {
  const safe = stripLocalPaths(stripControlChars(raw));
  const neutralized = safe.length > 0 && "=+-@\t\r".includes(safe[0]) ? `'${safe}` : safe;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function exportPaletteCsv(
  palette: CelCharacterPalette,
  variationId: string,
  existingTimesheetCellKeys: readonly string[],
): string {
  const resolved = resolvePaletteVariation(palette, variationId);
  const warnings = evaluatePairContrastWarnings(resolved);
  const warnBySwatch = new Map(warnings.map((w) => [w.swatchId, w]));
  const existingSet = new Set(existingTimesheetCellKeys);

  const header = [
    "キャラクター",
    "バリエーション",
    "部位名",
    "基準色",
    "適用色",
    "不透明度(%)",
    "ロック",
    "上書き",
    "色差ΔE",
    "コントラスト警告",
    "連動セル(実在)",
    "未登録セル",
  ];
  const rows = resolved.swatches.map((item) => {
    const warn = warnBySwatch.get(item.swatch.swatchId);
    const matched = item.swatch.linkedCells.filter((k) => existingSet.has(k)).join(" ");
    const missing = item.swatch.linkedCells.filter((k) => !existingSet.has(k)).join(" ");
    return [
      palette.characterName,
      resolved.variation.name,
      item.swatch.name,
      item.swatch.baseHex,
      item.hex,
      String(Math.round(item.swatch.opacity * 100)),
      item.swatch.locked ? "保護" : "可",
      item.isOverride ? "手動" : "自動",
      item.deltaEFromBase.toFixed(1),
      warn ? `警告(${warn.reason})` : "OK",
      matched,
      missing,
    ]
      .map(escapeCsvCellSafe)
      .join(",");
  });
  return `${CSV_UTF8_BOM}${[header.map(escapeCsvCellSafe).join(","), ...rows].join("\n")}\n`;
}

function escapeMdCell(raw: string): string {
  return stripLocalPaths(stripControlChars(raw)).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function exportPaletteMarkdown(
  palette: CelCharacterPalette,
  variationId: string,
  existingTimesheetCellKeys: readonly string[],
): string {
  const resolved = resolvePaletteVariation(palette, variationId);
  const warnings = evaluatePairContrastWarnings(resolved);
  const warnBySwatch = new Map(warnings.map((w) => [w.swatchId, w]));
  const byId = new Map(resolved.swatches.map((s) => [s.swatch.swatchId, s]));
  const existingSet = new Set(existingTimesheetCellKeys);

  const lines: string[] = [
    `# 色指定表：${escapeMdCell(palette.characterName)}（${escapeMdCell(resolved.variation.name)}）`,
    "",
    `- 変更部位数: ${resolved.changedSwatchCount} / ${resolved.swatches.length}`,
    `- 保護（ロック）部位数: ${resolved.lockedProtectedCount}`,
    `- コントラスト警告件数: ${warnings.length}`,
    "",
    "| 部位 | 基準色 | 適用色 | 不透明度 | ロック | ΔE | 対比比 | 連動セル | 警告 |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :--- |",
  ];
  for (const item of resolved.swatches) {
    const warn = warnBySwatch.get(item.swatch.swatchId);
    const basePair = item.swatch.shadowOfSwatchId ? byId.get(item.swatch.shadowOfSwatchId) : null;
    const contrastCell = basePair
      ? `${computeWcagContrastRatio(item.effectiveHex, basePair.effectiveHex).toFixed(2)}:1`
      : "-";
    const cells = item.swatch.linkedCells
      .map((k) => (existingSet.has(k) ? k : `${k}(未登録)`))
      .join(", ");
    lines.push(
      `| ${escapeMdCell(item.swatch.name)} | ${item.swatch.baseHex} | ${item.hex} | ${Math.round(
        item.swatch.opacity * 100,
      )}% | ${item.swatch.locked ? "保護" : "可"} | ${item.deltaEFromBase.toFixed(1)} | ${contrastCell} | ${escapeMdCell(
        cells || "なし",
      )} | ${warn ? escapeMdCell(warn.reason) : "OK"} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}
