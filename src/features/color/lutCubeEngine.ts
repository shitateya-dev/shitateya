/**
 * Adobe / Iridas `.cube` 3D & 1D LUT Color Grading Engine.
 *
 * Pure TypeScript module providing:
 * - Strict `.cube` parser with clear Japanese diagnostics (never throws)
 * - Trilinear 3D LUT & linear 1D LUT interpolation + RGBA buffer application
 * - Built-in studio 17x17x17 3D LUT pack (procedurally generated & cached)
 * - Standard `.cube` serializer for lossless round-trip export
 */

export type LutKind = "3d" | "1d";

export type LutCategory = "film" | "cinema" | "monochrome" | "portrait" | "commercial" | "custom";

export type RgbTuple = readonly [number, number, number];

export interface ParsedLut {
  readonly id: string;
  readonly title: string;
  readonly kind: LutKind;
  readonly size: number;
  readonly domainMin: RgbTuple;
  readonly domainMax: RgbTuple;
  /**
   * Flattened RGB float triples in standard Adobe `.cube` order:
   * - 3D LUT: `size * size * size * 3`, R changes fastest, then G, then B:
   *   `offset = ((bIndex * size + gIndex) * size + rIndex) * 3`
   * - 1D LUT: `size * 3`, `offset = index * 3`
   */
  readonly data: Float32Array;
  readonly source: "builtin" | "custom";
  readonly category: LutCategory;
  readonly description?: string;
  readonly fileName?: string;
}

export type LutParseErrorCode =
  | "empty_input"
  | "missing_size"
  | "conflicting_size"
  | "invalid_size"
  | "invalid_domain"
  | "invalid_entry"
  | "entry_count_mismatch";

export type LutParseResult =
  | { readonly ok: true; readonly lut: ParsedLut }
  | {
      readonly ok: false;
      readonly code: LutParseErrorCode;
      readonly message: string;
      readonly line?: number;
    };

export interface ParseCubeLutOptions {
  readonly id?: string;
  readonly fallbackTitle?: string;
  readonly fileName?: string;
  readonly source?: "builtin" | "custom";
  readonly category?: LutCategory;
  readonly description?: string;
}

export interface LutPreviewSwatch {
  readonly label: string;
  readonly inputHex: string;
  readonly outputHex: string;
  readonly inputRgb: RgbTuple;
  readonly outputRgb: RgbTuple;
}

export interface StudioLutMetadata {
  readonly id: StudioLutId;
  readonly title: string;
  readonly label: string;
  readonly category: Exclude<LutCategory, "custom">;
  readonly description: string;
}

export type StudioLutId =
  | "kodak-2383"
  | "teal-orange"
  | "fuji-eterna"
  | "monochrome-noir"
  | "warm-golden"
  | "clean-commercial";

const MIN_LUT_3D_SIZE = 2;
const MAX_LUT_3D_SIZE = 129;
const MIN_LUT_1D_SIZE = 2;
const MAX_LUT_1D_SIZE = 65536;
const STUDIO_LUT_DIMENSION = 17;

/** Reference studio ColorChecker chips used for LUT thumbnail swatches. */
export const LUT_SWATCH_REFERENCE_CHIPS: readonly {
  readonly label: string;
  readonly rgb: RgbTuple;
}[] = [
  { label: "暗部", rgb: [0.14, 0.17, 0.23] },
  { label: "空・青", rgb: [0.24, 0.48, 0.72] },
  { label: "自然・緑", rgb: [0.32, 0.56, 0.36] },
  { label: "肌色", rgb: [0.79, 0.59, 0.48] },
  { label: "夕陽・黄", rgb: [0.89, 0.72, 0.36] },
  { label: "赤・差し色", rgb: [0.78, 0.24, 0.24] },
];

export const STUDIO_LUT_CATALOG: readonly StudioLutMetadata[] = [
  {
    id: "kodak-2383",
    title: "Kodak 2383 Film Print",
    label: "Kodak 2383 フィルム",
    category: "film",
    description: "暖かみのあるハイライトと深いシアン系シャドウ、滑らかなフィルム S カーブ",
  },
  {
    id: "teal-orange",
    title: "Cinematic Teal & Orange",
    label: "ティール＆オレンジ",
    category: "cinema",
    description: "暗部をティール、肌色と明部をオレンジへ振り分ける映画補色グレーディング",
  },
  {
    id: "fuji-eterna",
    title: "Fuji Eterna Soft",
    label: "Fuji Eterna ソフト",
    category: "film",
    description: "コントラストと彩度を穏やかに抑えた柔らかいシネマフィルム調",
  },
  {
    id: "monochrome-noir",
    title: "Monochrome Noir",
    label: "モノクローム ノワール",
    category: "monochrome",
    description: "銀塩プリントの引き締まった黒と鋭いハイライトを再現する硬調白黒",
  },
  {
    id: "warm-golden",
    title: "Golden Hour Warm",
    label: "ゴールデンアワー",
    category: "portrait",
    description: "夕陽の黄金色と柔らかな肌ツヤを加えるポートレート・旅映像向けルック",
  },
  {
    id: "clean-commercial",
    title: "Clean Commercial",
    label: "クリーン コマーシャル",
    category: "commercial",
    description: "ニュートラルな白を保ちながら発色と抜け感を高める商品・広告向けルック",
  },
];

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function rec709Luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function applyFilmicSCurve(value: number, strength: number): number {
  const x = clamp01(value);
  const sCurve = x * x * (3 - 2 * x);
  return clamp01(lerp(x, sCurve, strength));
}

function parseStrictFiniteFloat(token: string): number | null {
  if (!token) return null;
  const parsed = Number(token);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseStrictInteger(token: string): number | null {
  if (!/^[+-]?\d+$/.test(token)) return null;
  const parsed = Number.parseInt(token, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function slugifyTitle(title: string): string {
  const normalized = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized.length > 0 ? normalized : "custom-lut";
}

function rgbFloatToHex(rgb: RgbTuple): string {
  const toByteHex = (channel: number) =>
    Math.round(clamp01(channel) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toByteHex(rgb[0])}${toByteHex(rgb[1])}${toByteHex(rgb[2])}`;
}

/**
 * Removes a `.cube` `#` comment outside single/double quotes while preserving `#`
 * inside quoted strings (e.g. `TITLE "Show #01 - Warm" # tail comment`).
 */
export function stripCubeLineComment(rawLine: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < rawLine.length; i += 1) {
    const ch = rawLine[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      return rawLine.slice(0, i);
    }
  }
  return rawLine;
}

function unescapeQuotedTitle(inner: string, quoteChar: '"' | "'"): string {
  let out = "";
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "\\" && i + 1 < inner.length) {
      const next = inner[i + 1];
      if (next === quoteChar || next === "\\") {
        out += next;
        i += 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function stripTitleQuotes(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    if ((first === '"' || first === "'") && trimmed.endsWith(first)) {
      return unescapeQuotedTitle(trimmed.slice(1, -1), first).trim();
    }
  }
  return trimmed;
}

/**
 * Parses an Adobe/Iridas `.cube` 3D or 1D LUT text into a validated `ParsedLut`.
 * Never throws uncaught exceptions; returns structured Japanese diagnostics on error.
 */
export function parseCubeLut(text: string, options: ParseCubeLutOptions = {}): LutParseResult {
  if (typeof text !== "string") {
    return {
      ok: false,
      code: "empty_input",
      message: "LUT データが空、またはテキスト形式ではありません。",
    };
  }

  const normalizedText = text.replace(/^\uFEFF/, "");
  if (normalizedText.trim().length === 0) {
    return {
      ok: false,
      code: "empty_input",
      message: "LUT ファイルが空です。有効な .cube ファイルを指定してください。",
    };
  }

  const lines = normalizedText.split(/\r\n|\n|\r/);
  let title = "";
  let kind: LutKind | null = null;
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const rawValues: number[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const lineNo = index + 1;
    const rawLine = lines[index];
    const uncommented = stripCubeLineComment(rawLine).trim();
    if (uncommented.length === 0) {
      continue;
    }

    const firstSpace = uncommented.search(/\s/);
    const keyword = (
      firstSpace >= 0 ? uncommented.slice(0, firstSpace) : uncommented
    ).toUpperCase();
    const rest = firstSpace >= 0 ? uncommented.slice(firstSpace).trim() : "";

    if (keyword === "TITLE") {
      title = stripTitleQuotes(rest);
      continue;
    }

    if (keyword === "LUT_3D_SIZE" || keyword === "LUT_1D_SIZE") {
      const parsedKind: LutKind = keyword === "LUT_3D_SIZE" ? "3d" : "1d";
      if (kind !== null && kind !== parsedKind) {
        return {
          ok: false,
          code: "conflicting_size",
          line: lineNo,
          message: `${lineNo}行目: LUT_3D_SIZE と LUT_1D_SIZE が同じファイル内で重複指定されています。`,
        };
      }
      if (kind !== null) {
        return {
          ok: false,
          code: "conflicting_size",
          line: lineNo,
          message: `${lineNo}行目: ${keyword} が重複指定されています。`,
        };
      }

      const tokens = rest.split(/\s+/).filter(Boolean);
      if (tokens.length !== 1) {
        return {
          ok: false,
          code: "invalid_size",
          line: lineNo,
          message: `${lineNo}行目: ${keyword} の次元指定が不正です（1 つの整数が必要です）。`,
        };
      }
      const parsedSize = parseStrictInteger(tokens[0]);
      const minSize = parsedKind === "3d" ? MIN_LUT_3D_SIZE : MIN_LUT_1D_SIZE;
      const maxSize = parsedKind === "3d" ? MAX_LUT_3D_SIZE : MAX_LUT_1D_SIZE;
      if (parsedSize === null || parsedSize < minSize || parsedSize > maxSize) {
        return {
          ok: false,
          code: "invalid_size",
          line: lineNo,
          message: `${lineNo}行目: ${keyword} の値「${tokens[0]}」は範囲外です（${minSize}〜${maxSize} の整数を指定してください）。`,
        };
      }

      kind = parsedKind;
      size = parsedSize;
      continue;
    }

    if (keyword === "DOMAIN_MIN" || keyword === "DOMAIN_MAX") {
      const tokens = rest.split(/\s+/).filter(Boolean);
      if (tokens.length !== 3) {
        return {
          ok: false,
          code: "invalid_domain",
          line: lineNo,
          message: `${lineNo}行目: ${keyword} には R G B の 3 つの数値が必要です。`,
        };
      }
      const r = parseStrictFiniteFloat(tokens[0]);
      const g = parseStrictFiniteFloat(tokens[1]);
      const b = parseStrictFiniteFloat(tokens[2]);
      if (r === null || g === null || b === null) {
        return {
          ok: false,
          code: "invalid_domain",
          line: lineNo,
          message: `${lineNo}行目: ${keyword} に数値として解釈できない値が含まれています。`,
        };
      }
      if (keyword === "DOMAIN_MIN") {
        domainMin = [r, g, b];
      } else {
        domainMax = [r, g, b];
      }
      continue;
    }

    if (keyword === "LUT_3D_INPUT_RANGE" || keyword === "LUT_1D_INPUT_RANGE") {
      const tokens = rest.split(/\s+/).filter(Boolean);
      if (tokens.length !== 2) {
        return {
          ok: false,
          code: "invalid_domain",
          line: lineNo,
          message: `${lineNo}行目: ${keyword} には最小値・最大値の 2 つの数値が必要です。`,
        };
      }
      const minVal = parseStrictFiniteFloat(tokens[0]);
      const maxVal = parseStrictFiniteFloat(tokens[1]);
      if (minVal === null || maxVal === null) {
        return {
          ok: false,
          code: "invalid_domain",
          line: lineNo,
          message: `${lineNo}行目: ${keyword} に数値以外の値が含まれています。`,
        };
      }
      domainMin = [minVal, minVal, minVal];
      domainMax = [maxVal, maxVal, maxVal];
      continue;
    }

    // Data line: must contain exactly 3 finite RGB floats
    const tokens = uncommented.split(/\s+/);
    if (tokens.length !== 3) {
      return {
        ok: false,
        code: "invalid_entry",
        line: lineNo,
        message: `${lineNo}行目: RGB エントリは 3 つの数値で構成する必要があります（検出: ${tokens.length} 項目）。`,
      };
    }

    const r = parseStrictFiniteFloat(tokens[0]);
    const g = parseStrictFiniteFloat(tokens[1]);
    const b = parseStrictFiniteFloat(tokens[2]);
    if (r === null || g === null || b === null) {
      return {
        ok: false,
        code: "invalid_entry",
        line: lineNo,
        message: `${lineNo}行目: 数値以外の値「${uncommented}」が含まれているため読み込めません。`,
      };
    }

    rawValues.push(r, g, b);
  }

  if (kind === null || size === 0) {
    return {
      ok: false,
      code: "missing_size",
      message: ".cube ヘッダーに LUT_3D_SIZE または LUT_1D_SIZE が見つかりません。",
    };
  }

  for (let channel = 0; channel < 3; channel += 1) {
    if (domainMin[channel] >= domainMax[channel]) {
      return {
        ok: false,
        code: "invalid_domain",
        message:
          "DOMAIN_MIN は DOMAIN_MAX より小さい値である必要があります。ヘッダーの定義域を確認してください。",
      };
    }
  }

  const expectedEntryCount = kind === "3d" ? size * size * size : size;
  const actualEntryCount = rawValues.length / 3;
  if (actualEntryCount !== expectedEntryCount) {
    return {
      ok: false,
      code: "entry_count_mismatch",
      message: `色テーブルの行数が一致しません（期待: ${expectedEntryCount} 行、実際: ${actualEntryCount} 行）。ファイルが途中で欠損していないか確認してください。`,
    };
  }

  const resolvedTitle =
    title ||
    options.fallbackTitle?.trim() ||
    (options.fileName ? options.fileName.replace(/\.cube$/i, "") : "Custom LUT");
  const resolvedId = options.id ?? `custom-${slugifyTitle(resolvedTitle)}`;

  return {
    ok: true,
    lut: {
      id: resolvedId,
      title: resolvedTitle,
      kind,
      size,
      domainMin: [domainMin[0], domainMin[1], domainMin[2]],
      domainMax: [domainMax[0], domainMax[1], domainMax[2]],
      data: new Float32Array(rawValues),
      source: options.source ?? "custom",
      category: options.category ?? "custom",
      description: options.description,
      fileName: options.fileName,
    },
  };
}

/**
 * Samples a 1D LUT using per-channel linear interpolation.
 */
export function sampleLut1d(
  lut: ParsedLut,
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const { size, domainMin, domainMax, data } = lut;
  const maxIdx = size - 1;

  const sampleChannel = (value: number, ch: 0 | 1 | 2): number => {
    const span = domainMax[ch] - domainMin[ch];
    const u = span > 0 ? clamp01((value - domainMin[ch]) / span) : 0;
    const scaled = u * maxIdx;
    const i0 = Math.floor(scaled);
    const i1 = Math.min(maxIdx, i0 + 1);
    const frac = scaled - i0;
    return clamp01(lerp(data[i0 * 3 + ch], data[i1 * 3 + ch], frac));
  };

  return [sampleChannel(r, 0), sampleChannel(g, 1), sampleChannel(b, 2)];
}

/**
 * Samples a 3D LUT using exact trilinear interpolation across the 8 lattice corners.
 * Falls back cleanly to linear 1D sampling if given a 1D LUT.
 */
export function sampleLut3d(
  lut: ParsedLut,
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  if (lut.kind === "1d") {
    return sampleLut1d(lut, r, g, b);
  }

  const { size, domainMin, domainMax, data } = lut;
  const maxIdx = size - 1;
  const spanR = domainMax[0] - domainMin[0];
  const spanG = domainMax[1] - domainMin[1];
  const spanB = domainMax[2] - domainMin[2];

  const ur = spanR > 0 ? clamp01((r - domainMin[0]) / spanR) : 0;
  const ug = spanG > 0 ? clamp01((g - domainMin[1]) / spanG) : 0;
  const ub = spanB > 0 ? clamp01((b - domainMin[2]) / spanB) : 0;

  const frScaled = ur * maxIdx;
  const fgScaled = ug * maxIdx;
  const fbScaled = ub * maxIdx;

  const r0 = Math.floor(frScaled);
  const g0 = Math.floor(fgScaled);
  const b0 = Math.floor(fbScaled);
  const r1 = Math.min(maxIdx, r0 + 1);
  const g1 = Math.min(maxIdx, g0 + 1);
  const b1 = Math.min(maxIdx, b0 + 1);

  const dr = frScaled - r0;
  const dg = fgScaled - g0;
  const db = fbScaled - b0;

  const strideG = size;
  const strideB = size * size;

  const o000 = (b0 * strideB + g0 * strideG + r0) * 3;
  const o100 = (b0 * strideB + g0 * strideG + r1) * 3;
  const o010 = (b0 * strideB + g1 * strideG + r0) * 3;
  const o110 = (b0 * strideB + g1 * strideG + r1) * 3;
  const o001 = (b1 * strideB + g0 * strideG + r0) * 3;
  const o101 = (b1 * strideB + g0 * strideG + r1) * 3;
  const o011 = (b1 * strideB + g1 * strideG + r0) * 3;
  const o111 = (b1 * strideB + g1 * strideG + r1) * 3;

  const interpChannel = (ch: 0 | 1 | 2): number => {
    const c00 = data[o000 + ch] + (data[o100 + ch] - data[o000 + ch]) * dr;
    const c10 = data[o010 + ch] + (data[o110 + ch] - data[o010 + ch]) * dr;
    const c01 = data[o001 + ch] + (data[o101 + ch] - data[o001 + ch]) * dr;
    const c11 = data[o011 + ch] + (data[o111 + ch] - data[o011 + ch]) * dr;
    const c0 = c00 + (c10 - c00) * dg;
    const c1 = c01 + (c11 - c01) * dg;
    return clamp01(c0 + (c1 - c0) * db);
  };

  return [interpChannel(0), interpChannel(1), interpChannel(2)];
}

/**
 * Applies a 3D or 1D LUT to an RGBA pixel buffer, returning a new `Uint8ClampedArray`.
 * Smoothly blends original and LUT-transformed RGB using `intensity` clamped to `[0, 1]`.
 * Alpha bytes are preserved verbatim and the source buffer is never mutated.
 */
export function applyLutToRgbaBuffer(
  rgba: Uint8ClampedArray,
  lut: ParsedLut,
  intensity: number,
): Uint8ClampedArray {
  const mix = clamp01(intensity);
  const out = new Uint8ClampedArray(rgba.length);

  if (mix === 0) {
    out.set(rgba);
    return out;
  }

  const inv255 = 1 / 255;

  if (lut.kind === "1d") {
    for (let i = 0; i < rgba.length; i += 4) {
      const sr = rgba[i] * inv255;
      const sg = rgba[i + 1] * inv255;
      const sb = rgba[i + 2] * inv255;
      const [tr, tg, tb] = sampleLut1d(lut, sr, sg, sb);
      out[i] = Math.round((sr + (tr - sr) * mix) * 255);
      out[i + 1] = Math.round((sg + (tg - sg) * mix) * 255);
      out[i + 2] = Math.round((sb + (tb - sb) * mix) * 255);
      out[i + 3] = rgba[i + 3];
    }
    return out;
  }

  // Hot-loop trilinear interpolation for real-time 3D LUT preview rendering
  const { size, domainMin, domainMax, data } = lut;
  const maxIdx = size - 1;
  const minR = domainMin[0];
  const minG = domainMin[1];
  const minB = domainMin[2];
  const invSpanR = domainMax[0] > minR ? maxIdx / (domainMax[0] - minR) : 0;
  const invSpanG = domainMax[1] > minG ? maxIdx / (domainMax[1] - minG) : 0;
  const invSpanB = domainMax[2] > minB ? maxIdx / (domainMax[2] - minB) : 0;
  const strideG = size;
  const strideB = size * size;

  for (let i = 0; i < rgba.length; i += 4) {
    const sr = rgba[i] * inv255;
    const sg = rgba[i + 1] * inv255;
    const sb = rgba[i + 2] * inv255;

    const frScaled = clampRange((sr - minR) * invSpanR, 0, maxIdx);
    const fgScaled = clampRange((sg - minG) * invSpanG, 0, maxIdx);
    const fbScaled = clampRange((sb - minB) * invSpanB, 0, maxIdx);

    const r0 = Math.floor(frScaled);
    const g0 = Math.floor(fgScaled);
    const b0 = Math.floor(fbScaled);
    const r1 = r0 < maxIdx ? r0 + 1 : maxIdx;
    const g1 = g0 < maxIdx ? g0 + 1 : maxIdx;
    const b1 = b0 < maxIdx ? b0 + 1 : maxIdx;

    const dr = frScaled - r0;
    const dg = fgScaled - g0;
    const db = fbScaled - b0;

    const o000 = (b0 * strideB + g0 * strideG + r0) * 3;
    const o100 = (b0 * strideB + g0 * strideG + r1) * 3;
    const o010 = (b0 * strideB + g1 * strideG + r0) * 3;
    const o110 = (b0 * strideB + g1 * strideG + r1) * 3;
    const o001 = (b1 * strideB + g0 * strideG + r0) * 3;
    const o101 = (b1 * strideB + g0 * strideG + r1) * 3;
    const o011 = (b1 * strideB + g1 * strideG + r0) * 3;
    const o111 = (b1 * strideB + g1 * strideG + r1) * 3;

    // Red
    const r00 = data[o000] + (data[o100] - data[o000]) * dr;
    const r10 = data[o010] + (data[o110] - data[o010]) * dr;
    const r01 = data[o001] + (data[o101] - data[o001]) * dr;
    const r11 = data[o011] + (data[o111] - data[o011]) * dr;
    const tr = clamp01(
      r00 + (r10 - r00) * dg + (r01 + (r11 - r01) * dg - (r00 + (r10 - r00) * dg)) * db,
    );

    // Green
    const g00 = data[o000 + 1] + (data[o100 + 1] - data[o000 + 1]) * dr;
    const g10 = data[o010 + 1] + (data[o110 + 1] - data[o010 + 1]) * dr;
    const g01 = data[o001 + 1] + (data[o101 + 1] - data[o001 + 1]) * dr;
    const g11 = data[o011 + 1] + (data[o111 + 1] - data[o011 + 1]) * dr;
    const tg = clamp01(
      g00 + (g10 - g00) * dg + (g01 + (g11 - g01) * dg - (g00 + (g10 - g00) * dg)) * db,
    );

    // Blue
    const b00 = data[o000 + 2] + (data[o100 + 2] - data[o000 + 2]) * dr;
    const b10 = data[o010 + 2] + (data[o110 + 2] - data[o010 + 2]) * dr;
    const b01 = data[o001 + 2] + (data[o101 + 2] - data[o001 + 2]) * dr;
    const b11 = data[o011 + 2] + (data[o111 + 2] - data[o011 + 2]) * dr;
    const tb = clamp01(
      b00 + (b10 - b00) * dg + (b01 + (b11 - b01) * dg - (b00 + (b10 - b00) * dg)) * db,
    );

    out[i] = Math.round((sr + (tr - sr) * mix) * 255);
    out[i + 1] = Math.round((sg + (tg - sg) * mix) * 255);
    out[i + 2] = Math.round((sb + (tb - sb) * mix) * 255);
    out[i + 3] = rgba[i + 3];
  }

  return out;
}

/**
 * Serializes any `ParsedLut` back into standard Adobe/Iridas `.cube` text.
 */
export function serializeCubeLut(lut: ParsedLut): string {
  const safeTitle = lut.title.replace(/[\r\n"]+/g, " ").trim() || "Shitateya LUT";
  const headerLines = [
    "# Created by Shitateya Studio Color Grading Engine",
    `TITLE "${safeTitle}"`,
    lut.kind === "3d" ? `LUT_3D_SIZE ${lut.size}` : `LUT_1D_SIZE ${lut.size}`,
    `DOMAIN_MIN ${lut.domainMin[0].toFixed(6)} ${lut.domainMin[1].toFixed(6)} ${lut.domainMin[2].toFixed(6)}`,
    `DOMAIN_MAX ${lut.domainMax[0].toFixed(6)} ${lut.domainMax[1].toFixed(6)} ${lut.domainMax[2].toFixed(6)}`,
    "",
  ];

  const entryCount = lut.data.length / 3;
  const rows = new Array<string>(entryCount);
  for (let i = 0; i < entryCount; i += 1) {
    const o = i * 3;
    rows[i] =
      `${lut.data[o].toFixed(6)} ${lut.data[o + 1].toFixed(6)} ${lut.data[o + 2].toFixed(6)}`;
  }

  return `${headerLines.join("\n")}\n${rows.join("\n")}\n`;
}

/**
 * Evaluates a LUT against studio reference color chips for live browser thumbnails.
 */
export function computeLutPreviewSwatches(
  lut: ParsedLut,
  intensity = 1,
): readonly LutPreviewSwatch[] {
  const mix = clamp01(intensity);
  return LUT_SWATCH_REFERENCE_CHIPS.map((chip) => {
    const [sr, sg, sb] = chip.rgb;
    const [tr, tg, tb] = sampleLut3d(lut, sr, sg, sb);
    const outRgb: RgbTuple = [
      clamp01(lerp(sr, tr, mix)),
      clamp01(lerp(sg, tg, mix)),
      clamp01(lerp(sb, tb, mix)),
    ];
    return {
      label: chip.label,
      inputHex: rgbFloatToHex(chip.rgb),
      outputHex: rgbFloatToHex(outRgb),
      inputRgb: chip.rgb,
      outputRgb: outRgb,
    };
  });
}

/**
 * Builds a synthetic studio test plate (color gradients + skin/sky/foliage patches)
 * so the LUT Browser can render a live Before/After canvas even without an active photo.
 */
export function buildStudioLutTestPlate(
  width: number,
  height: number,
): { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray } {
  const safeW = Math.max(8, Math.floor(width));
  const safeH = Math.max(8, Math.floor(height));
  const data = new Uint8ClampedArray(safeW * safeH * 4);

  for (let y = 0; y < safeH; y += 1) {
    const v = y / Math.max(1, safeH - 1);
    for (let x = 0; x < safeW; x += 1) {
      const u = x / Math.max(1, safeW - 1);
      let r: number;
      let g: number;
      let b: number;

      if (v < 0.62) {
        // Atmospheric dusk-to-sky studio scene gradient with warm sun rim
        const skyT = v / 0.62;
        const sunGlow = Math.exp(-((u - 0.72) ** 2 * 9 + (skyT - 0.55) ** 2 * 10));
        r = clamp01(lerp(0.14, 0.76, skyT) * (0.65 + 0.35 * u) + sunGlow * 0.42);
        g = clamp01(lerp(0.24, 0.56, skyT) * (0.75 + 0.25 * u) + sunGlow * 0.24);
        b = clamp01(lerp(0.46, 0.42, skyT) * (1.05 - 0.3 * u) - sunGlow * 0.12);
      } else if (v < 0.82) {
        // 6 calibrated ColorChecker reference tiles
        const chipIndex = Math.min(
          LUT_SWATCH_REFERENCE_CHIPS.length - 1,
          Math.floor(u * LUT_SWATCH_REFERENCE_CHIPS.length),
        );
        const chip = LUT_SWATCH_REFERENCE_CHIPS[chipIndex].rgb;
        r = chip[0];
        g = chip[1];
        b = chip[2];
      } else {
        // Smooth neutral grayscale ramp from black to white
        r = u;
        g = u;
        b = u;
      }

      const idx = (y * safeW + x) * 4;
      data[idx] = Math.round(r * 255);
      data[idx + 1] = Math.round(g * 255);
      data[idx + 2] = Math.round(b * 255);
      data[idx + 3] = 255;
    }
  }

  return { width: safeW, height: safeH, data };
}

type RgbTransformFn = (r: number, g: number, b: number) => [number, number, number];

function buildProcedural3dLut(meta: StudioLutMetadata, transform: RgbTransformFn): ParsedLut {
  const size = STUDIO_LUT_DIMENSION;
  const data = new Float32Array(size * size * size * 3);
  const denom = size - 1;
  let offset = 0;

  // Standard Adobe `.cube` lattice order: B outer, G middle, R inner (fastest)
  for (let bIdx = 0; bIdx < size; bIdx += 1) {
    const b = bIdx / denom;
    for (let gIdx = 0; gIdx < size; gIdx += 1) {
      const g = gIdx / denom;
      for (let rIdx = 0; rIdx < size; rIdx += 1) {
        const r = rIdx / denom;
        const [outR, outG, outB] = transform(r, g, b);
        data[offset] = clamp01(outR);
        data[offset + 1] = clamp01(outG);
        data[offset + 2] = clamp01(outB);
        offset += 3;
      }
    }
  }

  return {
    id: meta.id,
    title: meta.title,
    kind: "3d",
    size,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data,
    source: "builtin",
    category: meta.category,
    description: meta.description,
  };
}

function gradeKodak2383(r: number, g: number, b: number): [number, number, number] {
  // Subtle filmic S-curve with gentle black toe & creamy highlight shoulder
  let cr = applyFilmicSCurve(r, 0.34);
  let cg = applyFilmicSCurve(g, 0.34);
  let cb = applyFilmicSCurve(b, 0.34);

  const luma = rec709Luma(cr, cg, cb);
  const shadowWeight = 1 - smoothstep(0.05, 0.52, luma);
  const highlightWeight = smoothstep(0.45, 0.96, luma);

  // Classic 2383 cyan-teal shadows + warm golden-cream highlights
  cr = cr - shadowWeight * 0.055 + highlightWeight * 0.068;
  cg = cg + shadowWeight * 0.018 + highlightWeight * 0.026;
  cb = cb + shadowWeight * 0.062 - highlightWeight * 0.074;

  // Gentle print-stock saturation density (richer midtones, slightly controlled extremes)
  const postLuma = rec709Luma(cr, cg, cb);
  const satGain = 1.07 - 0.12 * highlightWeight;
  cr = postLuma + (cr - postLuma) * satGain;
  cg = postLuma + (cg - postLuma) * satGain;
  cb = postLuma + (cb - postLuma) * satGain;

  return [clamp01(cr), clamp01(cg), clamp01(cb)];
}

function gradeTealOrange(r: number, g: number, b: number): [number, number, number] {
  let cr = applyFilmicSCurve(r, 0.28);
  let cg = applyFilmicSCurve(g, 0.28);
  let cb = applyFilmicSCurve(b, 0.28);

  const luma = rec709Luma(cr, cg, cb);
  const shadowWeight = 1 - smoothstep(0.08, 0.56, luma);
  const warmWeight = smoothstep(0.32, 0.92, luma);

  // Complementary split: strong teal shadow anchor, cinematic amber/orange skin & highlights
  cr = cr - shadowWeight * 0.11 + warmWeight * 0.115;
  cg = cg + shadowWeight * 0.045 + warmWeight * 0.032;
  cb = cb + shadowWeight * 0.115 - warmWeight * 0.125;

  // Boost chromatic separation moderately
  const postLuma = rec709Luma(cr, cg, cb);
  const satGain = 1.12;
  cr = postLuma + (cr - postLuma) * satGain;
  cg = postLuma + (cg - postLuma) * satGain;
  cb = postLuma + (cb - postLuma) * satGain;

  return [clamp01(cr), clamp01(cg), clamp01(cb)];
}

function gradeFujiEterna(r: number, g: number, b: number): [number, number, number] {
  // Low-contrast soft film curve: lifted black floor, rolled-off peak whites
  const compress = (v: number) => 0.042 + clamp01(v) * 0.895;
  let cr = compress(r);
  let cg = compress(g);
  let cb = compress(b);

  const luma = rec709Luma(cr, cg, cb);
  // Muted cinematic saturation (0.76)
  cr = lerp(luma, cr, 0.76);
  cg = lerp(luma, cg, 0.76);
  cb = lerp(luma, cb, 0.76);

  // Signature Fuji subtle cool-emerald shadow & soft neutral-warm highlight roll-off
  const shadowWeight = 1 - smoothstep(0.1, 0.55, luma);
  const highWeight = smoothstep(0.55, 0.95, luma);
  cr = cr - shadowWeight * 0.018 + highWeight * 0.015;
  cg = cg + shadowWeight * 0.022 + highWeight * 0.01;
  cb = cb + shadowWeight * 0.016 - highWeight * 0.018;

  return [clamp01(cr), clamp01(cg), clamp01(cb)];
}

function gradeMonochromeNoir(r: number, g: number, b: number): [number, number, number] {
  // Panchromatic red-weighted monochrome luminance (flattering skin, deep dramatic skies)
  const mono = clamp01(0.32 * r + 0.56 * g + 0.12 * b);
  // Strong silver-halide noir S-curve with deep blacks and crisp specular whites
  const curved = applyFilmicSCurve(mono, 0.68);
  const noir = clamp01((curved - 0.5) * 1.14 + 0.5);
  return [noir, noir, noir];
}

function gradeWarmGolden(r: number, g: number, b: number): [number, number, number] {
  const luma = rec709Luma(r, g, b);
  const midHighWeight = smoothstep(0.18, 0.88, luma);
  const shadowLift = (1 - smoothstep(0.0, 0.4, luma)) * 0.028;

  // Golden-hour sunlight glow across midtones and highlights
  let cr = clamp01(r + shadowLift + 0.032 + midHighWeight * 0.092);
  let cg = clamp01(g + shadowLift * 0.85 + 0.012 + midHighWeight * 0.044);
  let cb = clamp01(b + shadowLift * 0.4 - 0.024 - midHighWeight * 0.088);

  const postLuma = rec709Luma(cr, cg, cb);
  const satGain = 1.09;
  cr = postLuma + (cr - postLuma) * satGain;
  cg = postLuma + (cg - postLuma) * satGain;
  cb = postLuma + (cb - postLuma) * satGain;

  return [clamp01(cr), clamp01(cg), clamp01(cb)];
}

function gradeCleanCommercial(r: number, g: number, b: number): [number, number, number] {
  // Crisp neutral micro-contrast S-curve preserving exact neutral gray/white axis
  let cr = applyFilmicSCurve(r, 0.22);
  let cg = applyFilmicSCurve(g, 0.22);
  let cb = applyFilmicSCurve(b, 0.22);

  // Slight midtone clarity lift (keeps 0 -> 0 and 1 -> 1 clean)
  const midBell = 4 * rec709Luma(cr, cg, cb) * (1 - rec709Luma(cr, cg, cb));
  const lift = midBell * 0.024;
  cr = clamp01(cr + lift);
  cg = clamp01(cg + lift);
  cb = clamp01(cb + lift);

  // Targeted vibrance boost: boosts muted product colors without clipping saturated tones
  const maxC = Math.max(cr, cg, cb);
  const minC = Math.min(cr, cg, cb);
  const currentSat = maxC > 0 ? (maxC - minC) / maxC : 0;
  const vibranceBoost = 1 + 0.24 * (1 - currentSat * 0.65);
  const postLuma = rec709Luma(cr, cg, cb);

  cr = postLuma + (cr - postLuma) * vibranceBoost;
  cg = postLuma + (cg - postLuma) * vibranceBoost;
  cb = postLuma + (cb - postLuma) * vibranceBoost;

  return [clamp01(cr), clamp01(cg), clamp01(cb)];
}

const STUDIO_TRANSFORMS: Record<StudioLutId, RgbTransformFn> = {
  "kodak-2383": gradeKodak2383,
  "teal-orange": gradeTealOrange,
  "fuji-eterna": gradeFujiEterna,
  "monochrome-noir": gradeMonochromeNoir,
  "warm-golden": gradeWarmGolden,
  "clean-commercial": gradeCleanCommercial,
};

let cachedStudioLutPack: readonly ParsedLut[] | null = null;

/**
 * Returns the cached built-in studio pack of 6 mathematically distinct 17x17x17 3D LUTs.
 */
export function getStudioLutPack(): readonly ParsedLut[] {
  if (cachedStudioLutPack === null) {
    cachedStudioLutPack = STUDIO_LUT_CATALOG.map((meta) =>
      buildProcedural3dLut(meta, STUDIO_TRANSFORMS[meta.id]),
    );
  }
  return cachedStudioLutPack;
}

/**
 * Looks up a built-in studio LUT by its canonical ID.
 */
export function getStudioLutById(id: string | null | undefined): ParsedLut | null {
  if (!id) return null;
  return getStudioLutPack().find((lut) => lut.id === id) ?? null;
}

/**
 * Resolves an active LUT from built-in studio LUTs and user-imported custom `.cube` LUTs.
 */
export function resolveActiveLut(
  selectedLutId: string | null | undefined,
  customLuts: readonly ParsedLut[] = [],
): ParsedLut | null {
  if (!selectedLutId) return null;
  const custom = customLuts.find((lut) => lut.id === selectedLutId);
  if (custom) return custom;
  return getStudioLutById(selectedLutId);
}
