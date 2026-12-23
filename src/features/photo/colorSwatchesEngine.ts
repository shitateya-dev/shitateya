/**
 * Photoshop 級スウォッチ・配色パレット・代表色自動抽出・調和色生成・
 * WCAG 2.1 コントラスト比判定のための純粋ドメイン計算エンジン。
 *
 * 外部 UI / DOM / I/O に一切依存しない決定論的な計算のみを提供する。
 */

export type BuiltinColorPaletteId =
  "thumbnail_high_visibility" | "cinema_film" | "wa_modern" | "pastel_clean";

export interface BuiltinColorSwatch {
  readonly hex: string;
  readonly name: string;
}

export interface BuiltinColorPalette {
  readonly id: BuiltinColorPaletteId;
  readonly label: string;
  readonly description: string;
  readonly swatches: readonly BuiltinColorSwatch[];
}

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

export interface ExtractedColorSwatch {
  readonly hex: string;
  readonly ratio: number;
  readonly percent: number;
  readonly name: string;
}

export interface ColorHarmonySwatch {
  readonly hex: string;
  readonly label: string;
  readonly hueOffsetDeg: number;
}

export interface ColorHarmoniesResult {
  readonly baseHex: string;
  readonly complementary: readonly ColorHarmonySwatch[];
  readonly analogous: readonly ColorHarmonySwatch[];
  readonly triadic: readonly ColorHarmonySwatch[];
  readonly shadesTints: readonly ColorHarmonySwatch[];
}

export type ContrastReadabilityGrade = "AAA" | "AA" | "AA（大文字）" | "視認性注意";

export type ContrastReadabilityTone = "excellent" | "good" | "large" | "poor";

export interface ContrastReadabilityResult {
  readonly foregroundHex: string;
  readonly backgroundHex: string;
  readonly foregroundLuminance: number;
  readonly backgroundLuminance: number;
  readonly ratio: number;
  readonly ratioLabel: string;
  readonly grade: ContrastReadabilityGrade;
  readonly summaryLabel: string;
  readonly passesNormalText: boolean;
  readonly passesLargeText: boolean;
  readonly passesAaa: boolean;
  readonly tone: ContrastReadabilityTone;
}

export interface ReadableForegroundCandidate {
  readonly hex: string;
  readonly label: string;
  readonly ratio: number;
  readonly grade: ContrastReadabilityGrade;
}

export interface ReadableForegroundSuggestion {
  readonly backgroundHex: string;
  readonly bestHex: string;
  readonly bestRatio: number;
  readonly bestGrade: ContrastReadabilityGrade;
  readonly candidates: readonly ReadableForegroundCandidate[];
}

export const BUILTIN_COLOR_PALETTES: readonly BuiltinColorPalette[] = [
  {
    id: "thumbnail_high_visibility",
    label: "サムネイル高視認",
    description: "YouTube・ショート動画・バナーで文字が埋もれない高コントラスト配色",
    swatches: [
      { hex: "#FFD600", name: "衝撃黄" },
      { hex: "#FF2E2E", name: "強調レッド" },
      { hex: "#111318", name: "漆黒ベース" },
      { hex: "#FFFFFF", name: "純白" },
      { hex: "#00D4FF", name: "鮮烈シアン" },
      { hex: "#FF6B00", name: "注目橙" },
      { hex: "#1E293B", name: "濃紺サブ" },
      { hex: "#39FF14", name: "ネオン強調" },
    ],
  },
  {
    id: "cinema_film",
    label: "シネマ＆フィルム",
    description: "ティール＆オレンジ・暖色アンバー・暗室スレートによる映画調配色",
    swatches: [
      { hex: "#0D5C63", name: "ティール影" },
      { hex: "#E07A5F", name: "シネマ橙" },
      { hex: "#D99B26", name: "暖アンバー" },
      { hex: "#2B3446", name: "スレート藍" },
      { hex: "#F4EDE2", name: "フィルム白" },
      { hex: "#181A1F", name: "暗室黒" },
      { hex: "#3D7A80", name: "シアン中間" },
      { hex: "#A63A2B", name: "深紅強調" },
    ],
  },
  {
    id: "wa_modern",
    label: "和モダン配色",
    description: "藍・朱・抹茶・金・和紙生成りを基調とした落ち着いた日本調配色",
    swatches: [
      { hex: "#1E3A5F", name: "藍色" },
      { hex: "#C83E2B", name: "朱色" },
      { hex: "#5B7A4A", name: "抹茶色" },
      { hex: "#C9A23F", name: "金色" },
      { hex: "#F6F1E7", name: "和紙生成" },
      { hex: "#231F20", name: "墨色" },
      { hex: "#8E6B9E", name: "藤紫" },
      { hex: "#D8A48F", name: "桜鼠" },
    ],
  },
  {
    id: "pastel_clean",
    label: "パステル＆クリーン",
    description: "柔らかな空色・コーラル・ミントに引き締めチャコールを合わせた軽快配色",
    swatches: [
      { hex: "#8ECAE6", name: "空色" },
      { hex: "#FF9B85", name: "コーラル" },
      { hex: "#98E2C6", name: "ミント緑" },
      { hex: "#C7B8EA", name: "ラベンダー" },
      { hex: "#3A3D45", name: "チャコール" },
      { hex: "#FFFDF9", name: "純白調" },
      { hex: "#FFE599", name: "クリーム黄" },
      { hex: "#F4BBD3", name: "ブロッサム" },
    ],
  },
] as const;

const HEX_6_RE = /^#([0-9a-fA-F]{6})$/;
const HEX_3_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function wrapHue(hueDeg: number): number {
  if (!Number.isFinite(hueDeg)) return 0;
  const wrapped = hueDeg % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped;
}

export function normalizeSwatchHex(input: string | null | undefined, fallback = "#FFD600"): string {
  const safeFallback = HEX_6_RE.test(fallback.trim()) ? fallback.trim().toUpperCase() : "#FFD600";
  if (!input) return safeFallback;
  const trimmed = input.trim();
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (HEX_6_RE.test(withHash)) {
    return withHash.toUpperCase();
  }
  const shortMatch = HEX_3_RE.exec(withHash);
  if (shortMatch) {
    const [, r, g, b] = shortMatch;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return safeFallback;
}

export function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeSwatchHex(hex, "#000000");
  return {
    r: Number.parseInt(normalized.slice(1, 3), 16),
    g: Number.parseInt(normalized.slice(3, 5), 16),
    b: Number.parseInt(normalized.slice(5, 7), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

export function rgbToHsl(r: number, g: number, b: number): HslColor {
  const rn = clamp(r, 0, 255) / 255;
  const gn = clamp(g, 0, 255) / 255;
  const bn = clamp(b, 0, 255) / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta < 1e-6) {
    return { h: 0, s: 0, l: Math.round(l * 1000) / 10 };
  }

  const s = delta / (1 - Math.abs(2 * l - 1));
  let hPrime = 0;
  if (max === rn) {
    hPrime = ((gn - bn) / delta) % 6;
  } else if (max === gn) {
    hPrime = (bn - rn) / delta + 2;
  } else {
    hPrime = (rn - gn) / delta + 4;
  }

  return {
    h: Math.round(wrapHue(hPrime * 60) * 10) / 10,
    s: Math.round(clamp(s * 100, 0, 100) * 10) / 10,
    l: Math.round(clamp(l * 100, 0, 100) * 10) / 10,
  };
}

export function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hue = wrapHue(h);
  const sat = clamp(s, 0, 100) / 100;
  const light = clamp(l, 0, 100) / 100;

  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;

  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (hue < 60) {
    rp = c;
    gp = x;
  } else if (hue < 120) {
    rp = x;
    gp = c;
  } else if (hue < 180) {
    gp = c;
    bp = x;
  } else if (hue < 240) {
    gp = x;
    bp = c;
  } else if (hue < 300) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }

  return {
    r: Math.round(clamp((rp + m) * 255, 0, 255)),
    g: Math.round(clamp((gp + m) * 255, 0, 255)),
    b: Math.round(clamp((bp + m) * 255, 0, 255)),
  };
}

export function hslToHex(h: number, s: number, l: number): string {
  const rgb = hslToRgb(h, s, l);
  return rgbToHex(rgb.r, rgb.g, rgb.b);
}

export function findBuiltinPalette(id: BuiltinColorPaletteId): BuiltinColorPalette {
  return BUILTIN_COLOR_PALETTES.find((palette) => palette.id === id) ?? BUILTIN_COLOR_PALETTES[0];
}

export function describeColorInJapanese(hex: string): string {
  const rgb = hexToRgb(hex);
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);

  if (s < 12) {
    if (l >= 90) return "白系";
    if (l >= 68) return "ライトグレー";
    if (l >= 38) return "グレー";
    if (l >= 16) return "チャコール";
    return "黒系";
  }

  let hueLabel = "赤";
  if (h < 18 || h >= 342) hueLabel = "赤";
  else if (h < 42) hueLabel = "オレンジ";
  else if (h < 68) hueLabel = "黄";
  else if (h < 155) hueLabel = "緑";
  else if (h < 195) hueLabel = "シアン";
  else if (h < 252) hueLabel = "青";
  else if (h < 292) hueLabel = "紫";
  else hueLabel = "ピンク";

  if (l < 30) return `深い${hueLabel}`;
  if (l > 74) return `淡い${hueLabel}`;
  if (s > 68) return `鮮やかな${hueLabel}`;
  return `落ち着いた${hueLabel}`;
}

interface ColorBucket {
  sumR: number;
  sumG: number;
  sumB: number;
  count: number;
  r: number;
  g: number;
  b: number;
  saturation: number;
}

interface ClusterCenter {
  r: number;
  g: number;
  b: number;
  count: number;
}

function rgbDistSq(a: RgbColor, b: RgbColor): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  // 人間の視感度を近似した重み付き RGB 距離
  return 2 * dr * dr + 4 * dg * dg + 3 * db * db;
}

function rgbEuclideanDist(a: RgbColor, b: RgbColor): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * RGBA ピクセル配列から写真の代表カラーパレット（既定 5〜6 色）を決定論的に抽出する。
 *
 * - 完全透過・半透明（alpha < 128）ピクセルを除外する
 * - 16×16×16 の量子化ヒストグラムへ集約し、決定論的な重み付き k-means で代表色を算出する
 * - 近い色相・明度の重複クラスタを統合し、面積占有率と彩度のバランスで並べる
 */
export function extractDominantPaletteFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxColors = 6,
): ExtractedColorSwatch[] {
  const safeWidth = Math.floor(width);
  const safeHeight = Math.floor(height);
  if (safeWidth <= 0 || safeHeight <= 0) return [];
  const totalPixels = safeWidth * safeHeight;
  if (rgba.length < totalPixels * 4) return [];

  const targetMax = Math.round(clamp(maxColors, 1, 8));

  // 大きな画像でも数ミリ秒で完結するよう最大約 4096 点を等間隔サンプリング
  const stride = Math.max(1, Math.floor(Math.sqrt(totalPixels / 4096)));
  const bucketMap = new Map<number, ColorBucket>();
  let visibleCount = 0;

  for (let y = 0; y < safeHeight; y += stride) {
    const rowOffset = y * safeWidth;
    for (let x = 0; x < safeWidth; x += stride) {
      const idx = (rowOffset + x) * 4;
      const a = rgba[idx + 3] ?? 0;
      if (a < 128) continue;

      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      visibleCount += 1;

      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const existing = bucketMap.get(key);
      if (existing) {
        existing.sumR += r;
        existing.sumG += g;
        existing.sumB += b;
        existing.count += 1;
      } else {
        bucketMap.set(key, {
          sumR: r,
          sumG: g,
          sumB: b,
          count: 1,
          r,
          g,
          b,
          saturation: 0,
        });
      }
    }
  }

  if (visibleCount === 0 || bucketMap.size === 0) return [];

  const buckets: ColorBucket[] = [];
  for (const bucket of bucketMap.values()) {
    bucket.r = bucket.sumR / bucket.count;
    bucket.g = bucket.sumG / bucket.count;
    bucket.b = bucket.sumB / bucket.count;
    bucket.saturation = rgbToHsl(bucket.r, bucket.g, bucket.b).s / 100;
    buckets.push(bucket);
  }

  // 決定論的ソート（同スコア時のブレを完全に排除）
  buckets.sort((a, b) => {
    const diff = b.count - a.count;
    if (diff !== 0) return diff;
    return a.r * 65536 + a.g * 256 + a.b - (b.r * 65536 + b.g * 256 + b.b);
  });

  const k = Math.min(Math.max(targetMax + 2, targetMax), buckets.length);
  const centers: ClusterCenter[] = [];

  // 1 つ目は最大面積・視認性バランスから決定論的に選択
  let bestSeed = buckets[0];
  let bestSeedScore = -1;
  for (const bucket of buckets) {
    const score = bucket.count * (1 + bucket.saturation * 0.25);
    if (score > bestSeedScore) {
      bestSeedScore = score;
      bestSeed = bucket;
    }
  }
  centers.push({ r: bestSeed.r, g: bestSeed.g, b: bestSeed.b, count: 0 });

  // 2 つ目以降は既選中心からの距離 × 面積 × 彩度で farthest-point 決定論的シード
  while (centers.length < k) {
    let nextBucket: ColorBucket | null = null;
    let maxScore = -1;
    for (const bucket of buckets) {
      let minDist = Number.POSITIVE_INFINITY;
      for (const center of centers) {
        const d = rgbDistSq(bucket, center);
        if (d < minDist) minDist = d;
      }
      if (minDist < 1) continue;
      const weight = Math.log2(bucket.count + 1) * (1 + bucket.saturation * 0.45);
      const score = minDist * weight;
      if (score > maxScore) {
        maxScore = score;
        nextBucket = bucket;
      }
    }
    if (!nextBucket) break;
    centers.push({ r: nextBucket.r, g: nextBucket.g, b: nextBucket.b, count: 0 });
  }

  // 重み付き k-means（8 反復で安定収束）
  const assignments = new Int32Array(buckets.length);
  for (let iter = 0; iter < 8; iter += 1) {
    let changed = false;
    for (let bi = 0; bi < buckets.length; bi += 1) {
      const bucket = buckets[bi];
      let nearest = 0;
      let nearestDist = Number.POSITIVE_INFINITY;
      for (let ci = 0; ci < centers.length; ci += 1) {
        const dist = rgbDistSq(bucket, centers[ci]);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearest = ci;
        }
      }
      if (assignments[bi] !== nearest) {
        assignments[bi] = nearest;
        changed = true;
      }
    }

    const sumR = new Float64Array(centers.length);
    const sumG = new Float64Array(centers.length);
    const sumB = new Float64Array(centers.length);
    const sumW = new Float64Array(centers.length);

    for (let bi = 0; bi < buckets.length; bi += 1) {
      const ci = assignments[bi];
      const bucket = buckets[bi];
      sumR[ci] += bucket.sumR;
      sumG[ci] += bucket.sumG;
      sumB[ci] += bucket.sumB;
      sumW[ci] += bucket.count;
    }

    for (let ci = 0; ci < centers.length; ci += 1) {
      if (sumW[ci] > 0) {
        centers[ci] = {
          r: sumR[ci] / sumW[ci],
          g: sumG[ci] / sumW[ci],
          b: sumB[ci] / sumW[ci],
          count: sumW[ci],
        };
      } else {
        centers[ci] = { ...centers[ci], count: 0 };
      }
    }

    if (!changed && iter > 0) break;
  }

  // 空クラスタを除き、面積降順で近接色（RGB 距離 < 28）を統合
  const populated = centers.filter((c) => c.count > 0).sort((a, b) => b.count - a.count);
  const merged: ClusterCenter[] = [];
  for (const cluster of populated) {
    const close = merged.find((existing) => rgbEuclideanDist(existing, cluster) < 28);
    if (close) {
      const nextCount = close.count + cluster.count;
      close.r = (close.r * close.count + cluster.r * cluster.count) / nextCount;
      close.g = (close.g * close.count + cluster.g * cluster.count) / nextCount;
      close.b = (close.b * close.count + cluster.b * cluster.count) / nextCount;
      close.count = nextCount;
    } else {
      merged.push({ ...cluster });
    }
  }

  // 視認 prominence（占有面積 75% + 彩度ボーナス 25%）で上位 maxColors 色を選択
  const ranked = merged
    .map((cluster) => {
      const ratio = cluster.count / visibleCount;
      const sat = rgbToHsl(cluster.r, cluster.g, cluster.b).s / 100;
      const prominence = ratio * 0.78 + sat * 0.22 * Math.min(1, ratio * 6);
      return { cluster, ratio, prominence };
    })
    .sort((a, b) => {
      const diff = b.prominence - a.prominence;
      if (Math.abs(diff) > 1e-9) return diff;
      return b.cluster.count - a.cluster.count;
    })
    .slice(0, targetMax);

  // 最終表示は占有率降順に整えて直感的に読めるパレットにする
  ranked.sort((a, b) => b.ratio - a.ratio);

  const seenHex = new Set<string>();
  const results: ExtractedColorSwatch[] = [];
  for (const item of ranked) {
    const hex = rgbToHex(item.cluster.r, item.cluster.g, item.cluster.b);
    if (seenHex.has(hex)) continue;
    seenHex.add(hex);
    results.push({
      hex,
      ratio: Math.round(item.ratio * 1000) / 1000,
      percent: Math.max(1, Math.round(item.ratio * 100)),
      name: describeColorInJapanese(hex),
    });
  }

  return results;
}

/**
 * 基準色から補色 (+180°)、類似色 (-30°/+30°)、トライアド (+120°/+240°)、
 * および明暗バリエーションを HSL 空間で生成する。
 */
export function generateColorHarmonies(hex: string): ColorHarmoniesResult {
  const baseHex = normalizeSwatchHex(hex, "#FFD600");
  const rgb = hexToRgb(baseHex);
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);

  const isAchromatic = s < 5;
  const effectiveSat = isAchromatic ? 16 : s;
  const effectiveLight = clamp(l, 14, 86);

  const compHex = isAchromatic
    ? hslToHex(h, 0, l >= 50 ? 12 : 94)
    : hslToHex(wrapHue(h + 180), s, l);

  const complementary: ColorHarmonySwatch[] = [
    {
      hex: compHex,
      label: "補色",
      hueOffsetDeg: 180,
    },
  ];

  const analogous: ColorHarmonySwatch[] = [
    {
      hex: hslToHex(wrapHue(h - 30), effectiveSat, effectiveLight),
      label: "類似 -30°",
      hueOffsetDeg: -30,
    },
    {
      hex: hslToHex(wrapHue(h + 30), effectiveSat, effectiveLight),
      label: "類似 +30°",
      hueOffsetDeg: 30,
    },
  ];

  const triadic: ColorHarmonySwatch[] = [
    {
      hex: hslToHex(wrapHue(h + 120), effectiveSat, effectiveLight),
      label: "トライアド 1",
      hueOffsetDeg: 120,
    },
    {
      hex: hslToHex(wrapHue(h + 240), effectiveSat, effectiveLight),
      label: "トライアド 2",
      hueOffsetDeg: 240,
    },
  ];

  const shadesTints: ColorHarmonySwatch[] = [
    {
      hex: hslToHex(h, s, clamp(l + 28, 8, 96)),
      label: "明 ++",
      hueOffsetDeg: 0,
    },
    {
      hex: hslToHex(h, s, clamp(l + 14, 6, 92)),
      label: "明 +",
      hueOffsetDeg: 0,
    },
    {
      hex: hslToHex(h, s, clamp(l - 14, 6, 92)),
      label: "暗 -",
      hueOffsetDeg: 0,
    },
    {
      hex: hslToHex(h, s, clamp(l - 28, 4, 88)),
      label: "暗 --",
      hueOffsetDeg: 0,
    },
  ];

  return {
    baseHex,
    complementary,
    analogous,
    triadic,
    shadesTints,
  };
}

/**
 * WCAG 2.1 相対輝度（0.0〜1.0）を計算する。
 */
export function computeRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const linearize = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/**
 * WCAG 2.1 のコントラスト比（1.00〜21.00）と視認性合格判定を算出する。
 */
export function evaluateContrastReadability(
  fgHex: string,
  bgHex: string,
): ContrastReadabilityResult {
  const foregroundHex = normalizeSwatchHex(fgHex, "#FFFFFF");
  const backgroundHex = normalizeSwatchHex(bgHex, "#141518");
  const foregroundLuminance = computeRelativeLuminance(foregroundHex);
  const backgroundLuminance = computeRelativeLuminance(backgroundHex);

  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  const rawRatio = (lighter + 0.05) / (darker + 0.05);
  const ratio = Math.round(rawRatio * 100) / 100;

  let grade: ContrastReadabilityGrade;
  let summaryLabel: string;
  let tone: ContrastReadabilityTone;

  if (rawRatio >= 7.0) {
    grade = "AAA";
    summaryLabel = "AAA 合格";
    tone = "excellent";
  } else if (rawRatio >= 4.5) {
    grade = "AA";
    summaryLabel = "AA 合格";
    tone = "good";
  } else if (rawRatio >= 3.0) {
    grade = "AA（大文字）";
    summaryLabel = "AA（大文字）";
    tone = "large";
  } else {
    grade = "視認性注意";
    summaryLabel = "視認性注意";
    tone = "poor";
  }

  return {
    foregroundHex,
    backgroundHex,
    foregroundLuminance: Math.round(foregroundLuminance * 10000) / 10000,
    backgroundLuminance: Math.round(backgroundLuminance * 10000) / 10000,
    ratio,
    ratioLabel: `${ratio.toFixed(1)}:1`,
    grade,
    summaryLabel,
    passesNormalText: rawRatio >= 4.5,
    passesLargeText: rawRatio >= 3.0,
    passesAaa: rawRatio >= 7.0,
    tone,
  };
}

/**
 * 指定した背景色に対して読みやすい文字色（白・黒・高視認アクセント）を提案する。
 */
export function suggestReadableForeground(
  bgHex: string,
  accentSeedHex?: string,
): ReadableForegroundSuggestion {
  const backgroundHex = normalizeSwatchHex(bgHex, "#141518");
  const bgLum = computeRelativeLuminance(backgroundHex);

  const whiteEval = evaluateContrastReadability("#FFFFFF", backgroundHex);
  const darkEval = evaluateContrastReadability("#111318", backgroundHex);

  // 背景の明暗に応じて高視認なアクセント候補を自動生成
  let accentHex = bgLum < 0.35 ? "#FFD600" : "#1D4ED8";
  if (accentSeedHex) {
    const seedRgb = hexToRgb(accentSeedHex);
    const seedHsl = rgbToHsl(seedRgb.r, seedRgb.g, seedRgb.b);
    const sat = Math.max(72, seedHsl.s);
    const targetLight = bgLum < 0.35 ? 74 : 26;
    const candidateHex = hslToHex(seedHsl.h, sat, targetLight);
    if (evaluateContrastReadability(candidateHex, backgroundHex).ratio >= 4.5) {
      accentHex = candidateHex;
    }
  }
  const accentEval = evaluateContrastReadability(accentHex, backgroundHex);

  const candidates: ReadableForegroundCandidate[] = [
    {
      hex: whiteEval.foregroundHex,
      label: "白文字",
      ratio: whiteEval.ratio,
      grade: whiteEval.grade,
    },
    {
      hex: darkEval.foregroundHex,
      label: "濃色文字",
      ratio: darkEval.ratio,
      grade: darkEval.grade,
    },
    {
      hex: accentEval.foregroundHex,
      label: "強調色",
      ratio: accentEval.ratio,
      grade: accentEval.grade,
    },
  ].sort((a, b) => b.ratio - a.ratio);

  const best = candidates[0];
  return {
    backgroundHex,
    bestHex: best.hex,
    bestRatio: best.ratio,
    bestGrade: best.grade,
    candidates,
  };
}

// ---------------------------------------------------------------------------
// 検索・並び替え・お気に入り優先表示（Issue #671）
// ---------------------------------------------------------------------------

export type SwatchSortOrder = "registered" | "hue" | "luminance" | "name";

export const SWATCH_SORT_OPTIONS: readonly {
  readonly id: SwatchSortOrder;
  readonly label: string;
}[] = [
  { id: "registered", label: "登録順" },
  { id: "hue", label: "色相順" },
  { id: "luminance", label: "明るさ順" },
  { id: "name", label: "名前順" },
];

export interface FilterAndSortSwatchesOptions {
  readonly query: string;
  readonly sortBy: SwatchSortOrder;
  readonly favoriteHexSet?: ReadonlySet<string>;
  readonly favoritesOnly?: boolean;
}

export function isSwatchSortOrder(value: unknown): value is SwatchSortOrder {
  return value === "registered" || value === "hue" || value === "luminance" || value === "name";
}

export function filterAndSortSwatches<T extends { readonly name: string; readonly hex: string }>(
  items: readonly T[],
  options: FilterAndSortSwatchesOptions,
): T[] {
  const normalizedQuery = options.query.trim().toLowerCase();
  const queryNoHash = normalizedQuery.startsWith("#") ? normalizedQuery.slice(1) : normalizedQuery;
  const favSet = options.favoriteHexSet;

  const indexed = items
    .map((item, idx) => {
      const hexUpper = normalizeSwatchHex(item.hex, "#000000");
      return {
        item,
        idx,
        hexUpper,
        isFavorite: favSet ? favSet.has(hexUpper) : false,
      };
    })
    .filter((entry) => {
      if (options.favoritesOnly && !entry.isFavorite) {
        return false;
      }
      if (!normalizedQuery) return true;
      const nameLower = entry.item.name.toLowerCase();
      const hexLower = entry.hexUpper.toLowerCase();
      return (
        nameLower.includes(normalizedQuery) ||
        hexLower.includes(normalizedQuery) ||
        (queryNoHash.length > 0 && hexLower.slice(1).includes(queryNoHash))
      );
    });

  indexed.sort((a, b) => {
    if (a.isFavorite !== b.isFavorite) {
      return a.isFavorite ? -1 : 1;
    }
    switch (options.sortBy) {
      case "hue": {
        const ra = hexToRgb(a.hexUpper);
        const rb = hexToRgb(b.hexUpper);
        const ha = rgbToHsl(ra.r, ra.g, ra.b);
        const hb = rgbToHsl(rb.r, rb.g, rb.b);
        const aGray = ha.s < 8;
        const bGray = hb.s < 8;
        if (aGray !== bGray) return aGray ? 1 : -1;
        if (aGray && bGray) {
          const lumDiff = hb.l - ha.l;
          if (Math.abs(lumDiff) > 1e-6) return lumDiff;
          return a.idx - b.idx;
        }
        const hueDiff = ha.h - hb.h;
        if (Math.abs(hueDiff) > 1e-6) return hueDiff;
        return hb.l - ha.l || a.idx - b.idx;
      }
      case "luminance": {
        const lumDiff = computeRelativeLuminance(b.hexUpper) - computeRelativeLuminance(a.hexUpper);
        if (Math.abs(lumDiff) > 1e-6) return lumDiff;
        return a.idx - b.idx;
      }
      case "name": {
        const cmp = a.item.name.localeCompare(b.item.name, "ja");
        if (cmp !== 0) return cmp;
        return a.idx - b.idx;
      }
      default:
        return a.idx - b.idx;
    }
  });

  return indexed.map((entry) => entry.item);
}

// ---------------------------------------------------------------------------
// 外部パレット双方向交換（HEX / CSS 変数 / JSON / GIMP .gpl）（Issue #671）
// ---------------------------------------------------------------------------

export type ExternalPaletteFormat = "hex" | "css" | "json" | "gpl";

export interface ImportedPaletteEntry {
  readonly hex: string;
  readonly name: string;
}

export interface PaletteImportResult {
  readonly ok: boolean;
  readonly format: ExternalPaletteFormat;
  readonly entries: readonly ImportedPaletteEntry[];
  readonly invalidCount: number;
  readonly duplicateInInputCount: number;
  readonly error?: string;
}

const STRICT_HEX_6_RE = /^#([0-9a-fA-F]{6})$/;
const STRICT_HEX_3_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;

export function strictNormalizeHex(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const candidate = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (STRICT_HEX_6_RE.test(candidate)) {
    return candidate.toUpperCase();
  }
  const shortMatch = STRICT_HEX_3_RE.exec(candidate);
  if (shortMatch) {
    const [, r, g, b] = shortMatch;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return null;
}

function finalizeImportEntries(
  rawEntries: readonly ImportedPaletteEntry[],
  format: ExternalPaletteFormat,
  invalidCount: number,
): PaletteImportResult {
  const seen = new Set<string>();
  const entries: ImportedPaletteEntry[] = [];
  let duplicateInInputCount = 0;

  for (const raw of rawEntries) {
    const hex = strictNormalizeHex(raw.hex);
    if (!hex) continue;
    if (seen.has(hex)) {
      duplicateInInputCount += 1;
      continue;
    }
    seen.add(hex);
    const cleanedName = raw.name.trim().slice(0, 32) || describeColorInJapanese(hex);
    entries.push({ hex, name: cleanedName });
  }

  if (entries.length === 0) {
    return {
      ok: false,
      format,
      entries: [],
      invalidCount,
      duplicateInInputCount,
      error: "有効なカラーコードが見つかりませんでした",
    };
  }

  return {
    ok: true,
    format,
    entries,
    invalidCount,
    duplicateInInputCount,
  };
}

export function detectExternalPaletteFormat(raw: string): ExternalPaletteFormat {
  const trimmed = raw.trim();
  if (/^GIMP Palette\b/im.test(trimmed)) return "gpl";
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
  if (/--[a-zA-Z0-9_-]+\s*:/.test(trimmed)) return "css";
  return "hex";
}

export function parseHexPaletteInput(raw: string): PaletteImportResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      format: "hex",
      entries: [],
      invalidCount: 0,
      duplicateInInputCount: 0,
      error: "取り込むテキストが空です",
    };
  }

  const rawEntries: ImportedPaletteEntry[] = [];
  let invalidCount = 0;

  const lines = trimmed.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 1行に「色名: #RRGGBB」形式が単独である場合
    const labeledMatch =
      /^([^#,;\t]+?)\s*[:=]\s*(#[0-9a-fA-F]{3,6}|[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\s*;?$/.exec(line);
    if (labeledMatch) {
      const hex = strictNormalizeHex(labeledMatch[2]);
      if (hex) {
        rawEntries.push({ hex, name: labeledMatch[1].trim() });
      } else {
        invalidCount += 1;
      }
      continue;
    }

    // 複数 HEX トークン（カンマ・空白・セミコロン区切り）
    const tokens = line
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
    for (const token of tokens) {
      const hex = strictNormalizeHex(token);
      if (hex) {
        rawEntries.push({ hex, name: describeColorInJapanese(hex) });
      } else {
        invalidCount += 1;
      }
    }
  }

  return finalizeImportEntries(rawEntries, "hex", invalidCount);
}

export function parseCssPaletteInput(raw: string): PaletteImportResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      format: "css",
      entries: [],
      invalidCount: 0,
      duplicateInInputCount: 0,
      error: "CSS 変数テキストが空です",
    };
  }

  const rawEntries: ImportedPaletteEntry[] = [];
  let invalidCount = 0;

  const declRe = /--([a-zA-Z0-9_-]+)\s*:\s*([^;\n}]+);?(?:[ \t]*\/\*\s*([^*]*?)\s*\*\/)?/g;
  let match: RegExpExecArray | null = declRe.exec(trimmed);
  let matchedAny = false;
  while (match !== null) {
    matchedAny = true;
    const varName = match[1];
    const valueRaw = match[2].trim();
    const commentName = match[3]?.trim();
    const hex = strictNormalizeHex(valueRaw);
    if (hex) {
      const fallbackName = varName.replace(/[-_]+/g, " ").trim();
      rawEntries.push({
        hex,
        name: commentName || fallbackName || describeColorInJapanese(hex),
      });
    } else {
      invalidCount += 1;
    }
    match = declRe.exec(trimmed);
  }

  if (!matchedAny) {
    return {
      ok: false,
      format: "css",
      entries: [],
      invalidCount: 1,
      duplicateInInputCount: 0,
      error: "有効な CSS カスタムプロパティ（--name: #RRGGBB;）が見つかりませんでした",
    };
  }

  return finalizeImportEntries(rawEntries, "css", invalidCount);
}

export function parseJsonPaletteInput(raw: string): PaletteImportResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      format: "json",
      entries: [],
      invalidCount: 0,
      duplicateInInputCount: 0,
      error: "JSON テキストが空です",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      format: "json",
      entries: [],
      invalidCount: 1,
      duplicateInInputCount: 0,
      error: "JSON の構文が正しくありません",
    };
  }

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.swatches)) {
      list = obj.swatches;
    } else if (Array.isArray(obj.colors)) {
      list = obj.colors;
    }
  }

  if (!list) {
    return {
      ok: false,
      format: "json",
      entries: [],
      invalidCount: 1,
      duplicateInInputCount: 0,
      error: "JSON は配列または swatches / colors 配列を含むオブジェクトにしてください",
    };
  }

  const rawEntries: ImportedPaletteEntry[] = [];
  let invalidCount = 0;

  for (const item of list) {
    if (typeof item === "string") {
      const hex = strictNormalizeHex(item);
      if (hex) {
        rawEntries.push({ hex, name: describeColorInJapanese(hex) });
      } else {
        invalidCount += 1;
      }
      continue;
    }
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const hexCandidate =
        typeof rec.hex === "string" ? rec.hex : typeof rec.color === "string" ? rec.color : "";
      const hex = strictNormalizeHex(hexCandidate);
      if (!hex) {
        invalidCount += 1;
        continue;
      }
      const name =
        typeof rec.name === "string" && rec.name.trim().length > 0
          ? rec.name.trim()
          : describeColorInJapanese(hex);
      rawEntries.push({ hex, name });
      continue;
    }
    invalidCount += 1;
  }

  return finalizeImportEntries(rawEntries, "json", invalidCount);
}

export function parseGplPaletteInput(raw: string): PaletteImportResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      format: "gpl",
      entries: [],
      invalidCount: 0,
      duplicateInInputCount: 0,
      error: "GIMP パレット（.gpl）テキストが空です",
    };
  }

  const rawEntries: ImportedPaletteEntry[] = [];
  let invalidCount = 0;

  const lines = trimmed.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (
      line.startsWith("#") ||
      /^GIMP Palette$/i.test(line) ||
      /^Name\s*:/i.test(line) ||
      /^Columns\s*:/i.test(line)
    ) {
      continue;
    }

    const match = /^(-?\d+)\s+(-?\d+)\s+(-?\d+)(?:\s+(.*))?$/.exec(line);
    if (!match) {
      invalidCount += 1;
      continue;
    }
    const r = Number.parseInt(match[1], 10);
    const g = Number.parseInt(match[2], 10);
    const b = Number.parseInt(match[3], 10);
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
      invalidCount += 1;
      continue;
    }
    const hex = rgbToHex(r, g, b);
    const name = match[4]?.trim() || describeColorInJapanese(hex);
    rawEntries.push({ hex, name });
  }

  return finalizeImportEntries(rawEntries, "gpl", invalidCount);
}

export function parseExternalPalette(
  raw: string,
  format: ExternalPaletteFormat | "auto" = "auto",
): PaletteImportResult {
  const resolvedFormat = format === "auto" ? detectExternalPaletteFormat(raw) : format;
  switch (resolvedFormat) {
    case "css":
      return parseCssPaletteInput(raw);
    case "json":
      return parseJsonPaletteInput(raw);
    case "gpl":
      return parseGplPaletteInput(raw);
    default:
      return parseHexPaletteInput(raw);
  }
}

function toSafeCssVarSlug(name: string, index: number): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length >= 2) {
    return ascii;
  }
  return `color-${String(index + 1).padStart(2, "0")}`;
}

export function exportPaletteToCss(
  swatches: readonly { readonly name: string; readonly hex: string }[],
): string {
  const usedNames = new Map<string, number>();
  const lines = swatches.map((swatch, idx) => {
    const base = toSafeCssVarSlug(swatch.name, idx);
    const count = usedNames.get(base) ?? 0;
    usedNames.set(base, count + 1);
    const varName = count === 0 ? base : `${base}-${count + 1}`;
    const safeComment = swatch.name.replace(/\*\//g, "").trim();
    const hex = normalizeSwatchHex(swatch.hex, "#000000");
    return `  --${varName}: ${hex}; /* ${safeComment || hex} */`;
  });
  return `:root {\n${lines.join("\n")}\n}`;
}

export function exportPaletteToJson(
  swatches: readonly { readonly name: string; readonly hex: string }[],
  paletteName = "Shitateya Palette",
): string {
  return JSON.stringify(
    {
      version: 1,
      name: paletteName,
      swatches: swatches.map((swatch) => ({
        name: swatch.name,
        hex: normalizeSwatchHex(swatch.hex, "#000000"),
      })),
    },
    null,
    2,
  );
}

export function exportPaletteToGpl(
  swatches: readonly { readonly name: string; readonly hex: string }[],
  paletteName = "Shitateya Palette",
): string {
  const header = ["GIMP Palette", `Name: ${paletteName}`, "Columns: 4", "#"];
  const rows = swatches.map((swatch) => {
    const { r, g, b } = hexToRgb(swatch.hex);
    const name = swatch.name.replace(/[\r\n]+/g, " ").trim() || describeColorInJapanese(swatch.hex);
    return `${String(r).padStart(3, " ")} ${String(g).padStart(3, " ")} ${String(b).padStart(3, " ")} ${name}`;
  });
  return [...header, ...rows].join("\n");
}
