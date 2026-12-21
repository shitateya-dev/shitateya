/**
 * DaVinci Resolve カラーページ級の映像計器（Rec.709 / ITU-R BT.709）純粋 TypeScript 解析エンジン。
 *
 * - Luma Waveform（水平 64〜128 列 × IRE 0〜100 垂直分布 + 平均/最小/最大 IRE・白飛び/黒つぶれクリップ率）
 * - RGB Parade（R/G/B 3 チャンネル個別分布 + 各チャンネル平均・色被りバランス指標）
 * - Vectorscope（Rec.709 Cb/Cr 極座標プロット・75% 6 原色ターゲット・肌色 I-Line 123° 一致度・最大彩度）
 * - 色補正パラメータ（露出・彩度・色温度）からのリアルタイム合成サンプルフレーム生成
 */

export const REC709_KR = 0.2126;
export const REC709_KG = 0.7152;
export const REC709_KB = 0.0722;

const REC709_CB_DENOM = 2 * (1 - REC709_KB); // 1.8556
const REC709_CR_DENOM = 2 * (1 - REC709_KR); // 1.5748

/** 放送・グレーディング標準の精密 IRE 目盛 */
export const IRE_GRID_TICKS = [0, 20, 40, 60, 80, 100] as const;

/** 安全域ガイドライン（シャドウ黒浮き下限 / ハイライト安全上限 IRE） */
export const SAFE_LOW_IRE = 10;
export const SAFE_HIGH_IRE = 90;

/** 肌色基準軸（Skin-Tone I-Line）の Rec.709 極座標角度（度） */
export const VECTORSCOPE_SKIN_TONE_ANGLE_DEG = 123;

/** Rec.709 100% 彩度（Green/Magenta 約 0.596）を円内へ収める正規化半径 */
export const VECTORSCOPE_MAX_CHROMA = 0.62;

/** 白飛び / 黒つぶれ判定しきい値（IRE とフレーム占有率） */
export const HIGHLIGHT_CLIP_IRE_THRESHOLD = 98.5;
export const SHADOW_CLIP_IRE_THRESHOLD = 1.5;
export const CLIP_WARNING_RATIO_THRESHOLD = 0.01;

export type VectorscopeTargetId = "R" | "Mg" | "B" | "Cy" | "G" | "Yl";

export type ParadeDominantCast =
  "neutral" | "red" | "green" | "blue" | "yellow" | "cyan" | "magenta";

export interface Rec709Sample {
  /** Rec.709 ルマ Y (0..1) */
  y: number;
  /** IRE (0..100) */
  ire: number;
  /** Rec.709 色差 Cb (-0.5..+0.5) */
  cb: number;
  /** Rec.709 色差 Cr (-0.5..+0.5) */
  cr: number;
  /** ベクトルスコープ正規化 X 座標 (-1..+1) */
  normX: number;
  /** ベクトルスコープ正規化 Y 座標 (-1..+1、上が +Cr) */
  normY: number;
  /** 極座標角度 (0..360 度、0°=+Cb 右、90°=+Cr 上、123°=肌色 I-Line) */
  angleDeg: number;
  /** Cb/Cr ユークリッド彩度ベクトル長 */
  chroma: number;
  /** 正規化ベクトル半径 (0..1+) */
  radius: number;
}

export interface VectorscopeTarget {
  id: VectorscopeTargetId;
  label: string;
  colorHex: string;
  /** 75% Rec.709 原色の Cb/Cr 座標 */
  cb: number;
  cr: number;
  /** 正規化座標 (-1..+1) */
  normX: number;
  normY: number;
  /** 極座標角度 (0..360 度) */
  angleDeg: number;
  /** 正規化半径 (0..1) */
  radius: number;
}

export interface WaveformColumnStat {
  column: number;
  minIre: number;
  maxIre: number;
  meanIre: number;
}

export interface LumaWaveformData {
  columns: number;
  rows: number;
  /** 長さ columns * rows、各セル 0..1 の正規化密度（row 0 = 0 IRE, row rows-1 = 100 IRE） */
  density: Float32Array;
  maxBinCount: number;
  columnStats: WaveformColumnStat[];
  avgIre: number;
  minIre: number;
  maxIre: number;
  highlightClipRatio: number;
  shadowClipRatio: number;
  highlightClipped: boolean;
  shadowClipped: boolean;
  pixelCount: number;
}

export interface ParadeChannelData {
  channel: "r" | "g" | "b";
  columns: number;
  rows: number;
  density: Float32Array;
  maxBinCount: number;
  columnStats: WaveformColumnStat[];
  avgIre: number;
  minIre: number;
  maxIre: number;
  highlightClipRatio: number;
  shadowClipRatio: number;
}

export interface RgbParadeData {
  r: ParadeChannelData;
  g: ParadeChannelData;
  b: ParadeChannelData;
  meanRgbIre: readonly [number, number, number];
  /** 正なら赤寄り（暖色）、負なら青寄り（寒色） */
  redBlueBalance: number;
  /** 正なら緑寄り、負ならマゼンタ寄り */
  greenMagentaBalance: number;
  /** max(R,G,B) - min(R,G,B) の IRE 偏り指標 */
  imbalanceScore: number;
  dominantCast: ParadeDominantCast;
  pixelCount: number;
}

export interface VectorscopeData {
  gridSize: number;
  /** 長さ gridSize * gridSize、0..1 の正規化密度 */
  density: Float32Array;
  /** 各セルの代表色相セクタ（0=無彩色, 1=R, 2=Mg, 3=B, 4=Cy, 5=G, 6=Yl） */
  hueSector: Uint8Array;
  maxBinCount: number;
  targets: readonly VectorscopeTarget[];
  skinToneAngleDeg: number;
  /** フレーム内最大彩度（%、75% ターゲット基準相当の 0..100+ スケール） */
  maxSaturation: number;
  /** 正規化最大ベクトル半径 (0..1) */
  maxRadius: number;
  /** 全ピクセル平均ベクトル半径 (0..1) */
  meanRadius: number;
  /** 有彩色ピクセル平均ベクトル半径 (0..1) */
  chromaticMeanRadius: number;
  meanCb: number;
  meanCr: number;
  meanAngleDeg: number;
  /** 肌色 I-Line (123°) との一致度 (0..100%) */
  skinToneAlignment: number;
  /** 肌色 I-Line からの彩度重み付き平均角度誤差（度） */
  skinToneAngularErrorDeg: number;
  /** 有彩色ピクセルのうち I-Line ±12° 以内に入る割合 (0..1) */
  skinTonePixelRatio: number;
  /** 有彩色ピクセルの占有率 (0..1) */
  chromaticPixelRatio: number;
  /** Rec.709 100% 放送安全色域内か */
  broadcastSafe: boolean;
  pixelCount: number;
}

export interface ScopeHistogramData {
  bins: number;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  luma: Float32Array;
  pixelCount: number;
}

export interface VideoScopeAnalysis {
  width: number;
  height: number;
  waveform: LumaWaveformData;
  parade: RgbParadeData;
  vectorscope: VectorscopeData;
  histogram: ScopeHistogramData;
}

export interface ScopeRgbaFrame {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export interface ScopeColorGradeParams {
  /** 露出 EV 相当（-2.0 〜 +2.0、既定 0） */
  exposure?: number;
  /** 彩度（-1.0 〜 +1.0、既定 0。-1 で完全モノクロ、+1 で高彩度） */
  saturation?: number;
  /** 色温度（-1.0 〜 +1.0、既定 0。負で青寄り、正で赤/暖色寄り） */
  temperature?: number;
  /** 色かぶり補正（-1.0 〜 +1.0、既定 0） */
  tint?: number;
  /** コントラスト（-1.0 〜 +1.0、既定 0） */
  contrast?: number;
}

export interface WaveformOptions {
  columns?: number;
  rows?: number;
}

export interface ParadeOptions {
  columns?: number;
  rows?: number;
}

export interface VectorscopeOptions {
  gridSize?: number;
}

export interface VideoScopeAnalysisOptions {
  waveformColumns?: number;
  waveformRows?: number;
  paradeColumns?: number;
  paradeRows?: number;
  vectorscopeGridSize?: number;
  histogramBins?: number;
}

export interface SampleFrameOptions {
  width?: number;
  height?: number;
  scene?: "portrait_chart" | "color_bars";
}

export interface ScopePlotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScopeTraceLayer {
  id: string;
  opacity: number;
  path: string;
}

export interface VectorscopeTraceLayer {
  id: string;
  color: string;
  opacity: number;
  path: string;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function normalizeAngleDeg(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

/** 2 つの角度（度）の最小なす角 (0..180°) を返す */
export function angularDistanceDeg(angleA: number, angleB: number): number {
  const diff = Math.abs(normalizeAngleDeg(angleA) - normalizeAngleDeg(angleB));
  return diff > 180 ? 360 - diff : diff;
}

/** 正規化 RGB (0..1) から Rec.709 Y/Cb/Cr および極座標ベクトルを算出する */
export function rgbNormToRec709(r: number, g: number, b: number): Rec709Sample {
  const rc = clampNumber(r, 0, 1);
  const gc = clampNumber(g, 0, 1);
  const bc = clampNumber(b, 0, 1);
  const y = REC709_KR * rc + REC709_KG * gc + REC709_KB * bc;
  const cb = (bc - y) / REC709_CB_DENOM;
  const cr = (rc - y) / REC709_CR_DENOM;
  const chroma = Math.hypot(cb, cr);
  const normX = cb / VECTORSCOPE_MAX_CHROMA;
  const normY = cr / VECTORSCOPE_MAX_CHROMA;
  const angleDeg = chroma > 1e-6 ? normalizeAngleDeg((Math.atan2(cr, cb) * 180) / Math.PI) : 0;
  const radius = chroma / VECTORSCOPE_MAX_CHROMA;
  return {
    y,
    ire: y * 100,
    cb,
    cr,
    normX,
    normY,
    angleDeg,
    chroma,
    radius,
  };
}

/** 8bit RGBA バイト値 (0..255) から Rec.709 値を算出する */
export function rgbByteToRec709(rByte: number, gByte: number, bByte: number): Rec709Sample {
  return rgbNormToRec709(rByte / 255, gByte / 255, bByte / 255);
}

function createTarget(
  id: VectorscopeTargetId,
  label: string,
  colorHex: string,
  r75: number,
  g75: number,
  b75: number,
): VectorscopeTarget {
  const sample = rgbNormToRec709(r75, g75, b75);
  return {
    id,
    label,
    colorHex,
    cb: sample.cb,
    cr: sample.cr,
    normX: sample.normX,
    normY: sample.normY,
    angleDeg: sample.angleDeg,
    radius: sample.radius,
  };
}

/** Rec.709 75% カラーバー 6 原色ターゲット座標（[R, Mg, B, Cy, G, Yl]） */
export const VECTORSCOPE_TARGETS: readonly VectorscopeTarget[] = [
  createTarget("R", "Red", "#f05a5a", 0.75, 0, 0),
  createTarget("Mg", "Magenta", "#df65d8", 0.75, 0, 0.75),
  createTarget("B", "Blue", "#5b95ff", 0, 0, 0.75),
  createTarget("Cy", "Cyan", "#48cfe0", 0, 0.75, 0.75),
  createTarget("G", "Green", "#49cf78", 0, 0.75, 0),
  createTarget("Yl", "Yellow", "#e8cf4d", 0.75, 0.75, 0),
];

function resolveValidPixelGrid(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): { safeWidth: number; safeHeight: number; pixelCount: number } {
  const safeWidth = Math.max(0, Math.floor(width));
  const safeHeight = Math.max(0, Math.floor(height));
  const maxPixelsByBuffer = Math.floor(rgba.length / 4);
  const expected = safeWidth * safeHeight;
  if (safeWidth === 0 || safeHeight === 0 || maxPixelsByBuffer === 0) {
    return { safeWidth: 0, safeHeight: 0, pixelCount: 0 };
  }
  const pixelCount = Math.min(expected, maxPixelsByBuffer);
  return { safeWidth, safeHeight, pixelCount };
}

function normalizeColumnDensity(
  counts: Uint32Array,
  columns: number,
  rows: number,
): { density: Float32Array; maxBinCount: number } {
  const density = new Float32Array(columns * rows);
  let globalMax = 0;

  for (let col = 0; col < columns; col += 1) {
    let colMax = 0;
    const colOffset = col * rows;
    for (let row = 0; row < rows; row += 1) {
      const c = counts[colOffset + row];
      if (c > colMax) colMax = c;
      if (c > globalMax) globalMax = c;
    }
    if (colMax === 0) continue;
    // 対数圧縮で微小なハイライト/シャドウ分布も視認可能にする
    const denom = Math.log1p(colMax);
    for (let row = 0; row < rows; row += 1) {
      const c = counts[colOffset + row];
      if (c > 0) {
        density[colOffset + row] = Math.log1p(c) / denom;
      }
    }
  }

  return { density, maxBinCount: globalMax };
}

/**
 * 1. Luma Waveform（水平 64〜128 列 × IRE 0〜100 垂直分布 + 統計・白飛び/黒つぶれクリップ率）
 */
export function computeLumaWaveform(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: WaveformOptions = {},
): LumaWaveformData {
  const columns = Math.round(clampNumber(options.columns ?? 96, 64, 128));
  const rows = Math.round(clampNumber(options.rows ?? 64, 32, 128));
  const { safeWidth, pixelCount } = resolveValidPixelGrid(rgba, width, height);

  const counts = new Uint32Array(columns * rows);
  const colMin = new Float32Array(columns).fill(100);
  const colMax = new Float32Array(columns).fill(0);
  const colSum = new Float64Array(columns);
  const colSamples = new Uint32Array(columns);

  if (pixelCount === 0) {
    return {
      columns,
      rows,
      density: new Float32Array(columns * rows),
      maxBinCount: 0,
      columnStats: Array.from({ length: columns }, (_, column) => ({
        column,
        minIre: 0,
        maxIre: 0,
        meanIre: 0,
      })),
      avgIre: 0,
      minIre: 0,
      maxIre: 0,
      highlightClipRatio: 0,
      shadowClipRatio: 0,
      highlightClipped: false,
      shadowClipped: false,
      pixelCount: 0,
    };
  }

  let totalIre = 0;
  let globalMinIre = 100;
  let globalMaxIre = 0;
  let highlightClipCount = 0;
  let shadowClipCount = 0;

  for (let p = 0; p < pixelCount; p += 1) {
    const idx = p * 4;
    const r = rgba[idx] / 255;
    const g = rgba[idx + 1] / 255;
    const b = rgba[idx + 2] / 255;
    const y = REC709_KR * r + REC709_KG * g + REC709_KB * b;
    const ire = y * 100;

    totalIre += ire;
    if (ire < globalMinIre) globalMinIre = ire;
    if (ire > globalMaxIre) globalMaxIre = ire;
    if (ire >= HIGHLIGHT_CLIP_IRE_THRESHOLD) highlightClipCount += 1;
    if (ire <= SHADOW_CLIP_IRE_THRESHOLD) shadowClipCount += 1;

    const x = p % safeWidth;
    const col = Math.min(columns - 1, Math.floor((x * columns) / safeWidth));
    const row = Math.min(rows - 1, Math.max(0, Math.round(y * (rows - 1))));

    counts[col * rows + row] += 1;
    if (ire < colMin[col]) colMin[col] = ire;
    if (ire > colMax[col]) colMax[col] = ire;
    colSum[col] += ire;
    colSamples[col] += 1;
  }

  const { density, maxBinCount } = normalizeColumnDensity(counts, columns, rows);
  const columnStats: WaveformColumnStat[] = [];
  for (let col = 0; col < columns; col += 1) {
    const n = colSamples[col];
    columnStats.push({
      column: col,
      minIre: n > 0 ? colMin[col] : 0,
      maxIre: n > 0 ? colMax[col] : 0,
      meanIre: n > 0 ? colSum[col] / n : 0,
    });
  }

  const highlightClipRatio = highlightClipCount / pixelCount;
  const shadowClipRatio = shadowClipCount / pixelCount;

  return {
    columns,
    rows,
    density,
    maxBinCount,
    columnStats,
    avgIre: totalIre / pixelCount,
    minIre: globalMinIre,
    maxIre: globalMaxIre,
    highlightClipRatio,
    shadowClipRatio,
    highlightClipped: highlightClipRatio >= CLIP_WARNING_RATIO_THRESHOLD,
    shadowClipped: shadowClipRatio >= CLIP_WARNING_RATIO_THRESHOLD,
    pixelCount,
  };
}

function classifyParadeCast(avgR: number, avgG: number, avgB: number): ParadeDominantCast {
  const maxVal = Math.max(avgR, avgG, avgB);
  const minVal = Math.min(avgR, avgG, avgB);
  if (maxVal - minVal < 3.0) {
    return "neutral";
  }

  const midVal = avgR + avgG + avgB - maxVal - minVal;
  const topGap = maxVal - midVal;
  const bottomGap = midVal - minVal;

  // 2 チャンネルが共に高い場合は補色系（黄・シアン・マゼンタ）
  if (topGap < bottomGap * 0.45) {
    if (minVal === avgB) return "yellow";
    if (minVal === avgR) return "cyan";
    return "magenta";
  }

  if (maxVal === avgR) return "red";
  if (maxVal === avgG) return "green";
  return "blue";
}

function buildEmptyParadeChannel(
  channel: "r" | "g" | "b",
  columns: number,
  rows: number,
): ParadeChannelData {
  return {
    channel,
    columns,
    rows,
    density: new Float32Array(columns * rows),
    maxBinCount: 0,
    columnStats: Array.from({ length: columns }, (_, column) => ({
      column,
      minIre: 0,
      maxIre: 0,
      meanIre: 0,
    })),
    avgIre: 0,
    minIre: 0,
    maxIre: 0,
    highlightClipRatio: 0,
    shadowClipRatio: 0,
  };
}

/**
 * 2. RGB Parade（R/G/B 3 チャンネル個別分布 + 各チャンネル平均・偏りバランス指標）
 */
export function computeRgbParade(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: ParadeOptions = {},
): RgbParadeData {
  const columns = Math.round(clampNumber(options.columns ?? 64, 32, 128));
  const rows = Math.round(clampNumber(options.rows ?? 64, 32, 128));
  const { safeWidth, pixelCount } = resolveValidPixelGrid(rgba, width, height);

  if (pixelCount === 0) {
    return {
      r: buildEmptyParadeChannel("r", columns, rows),
      g: buildEmptyParadeChannel("g", columns, rows),
      b: buildEmptyParadeChannel("b", columns, rows),
      meanRgbIre: [0, 0, 0],
      redBlueBalance: 0,
      greenMagentaBalance: 0,
      imbalanceScore: 0,
      dominantCast: "neutral",
      pixelCount: 0,
    };
  }

  const channels: readonly ("r" | "g" | "b")[] = ["r", "g", "b"];
  const countsArr = [
    new Uint32Array(columns * rows),
    new Uint32Array(columns * rows),
    new Uint32Array(columns * rows),
  ];
  const colMinArr = [
    new Float32Array(columns).fill(100),
    new Float32Array(columns).fill(100),
    new Float32Array(columns).fill(100),
  ];
  const colMaxArr = [
    new Float32Array(columns).fill(0),
    new Float32Array(columns).fill(0),
    new Float32Array(columns).fill(0),
  ];
  const colSumArr = [
    new Float64Array(columns),
    new Float64Array(columns),
    new Float64Array(columns),
  ];
  const colSamples = new Uint32Array(columns);

  const totalIre = [0, 0, 0];
  const minIre = [100, 100, 100];
  const maxIre = [0, 0, 0];
  const hiClip = [0, 0, 0];
  const loClip = [0, 0, 0];

  for (let p = 0; p < pixelCount; p += 1) {
    const idx = p * 4;
    const x = p % safeWidth;
    const col = Math.min(columns - 1, Math.floor((x * columns) / safeWidth));
    colSamples[col] += 1;

    for (let ch = 0; ch < 3; ch += 1) {
      const v = rgba[idx + ch] / 255;
      const ire = v * 100;
      totalIre[ch] += ire;
      if (ire < minIre[ch]) minIre[ch] = ire;
      if (ire > maxIre[ch]) maxIre[ch] = ire;
      if (ire >= HIGHLIGHT_CLIP_IRE_THRESHOLD) hiClip[ch] += 1;
      if (ire <= SHADOW_CLIP_IRE_THRESHOLD) loClip[ch] += 1;

      const row = Math.min(rows - 1, Math.max(0, Math.round(v * (rows - 1))));
      countsArr[ch][col * rows + row] += 1;
      if (ire < colMinArr[ch][col]) colMinArr[ch][col] = ire;
      if (ire > colMaxArr[ch][col]) colMaxArr[ch][col] = ire;
      colSumArr[ch][col] += ire;
    }
  }

  const finalized = channels.map((channel, ch): ParadeChannelData => {
    const { density, maxBinCount } = normalizeColumnDensity(countsArr[ch], columns, rows);
    const columnStats: WaveformColumnStat[] = [];
    for (let col = 0; col < columns; col += 1) {
      const n = colSamples[col];
      columnStats.push({
        column: col,
        minIre: n > 0 ? colMinArr[ch][col] : 0,
        maxIre: n > 0 ? colMaxArr[ch][col] : 0,
        meanIre: n > 0 ? colSumArr[ch][col] / n : 0,
      });
    }
    return {
      channel,
      columns,
      rows,
      density,
      maxBinCount,
      columnStats,
      avgIre: totalIre[ch] / pixelCount,
      minIre: minIre[ch],
      maxIre: maxIre[ch],
      highlightClipRatio: hiClip[ch] / pixelCount,
      shadowClipRatio: loClip[ch] / pixelCount,
    };
  });

  const [rData, gData, bData] = finalized;
  const avgR = rData.avgIre;
  const avgG = gData.avgIre;
  const avgB = bData.avgIre;
  const redBlueBalance = avgR - avgB;
  const greenMagentaBalance = avgG - (avgR + avgB) * 0.5;
  const imbalanceScore = Math.max(avgR, avgG, avgB) - Math.min(avgR, avgG, avgB);

  return {
    r: rData,
    g: gData,
    b: bData,
    meanRgbIre: [avgR, avgG, avgB],
    redBlueBalance,
    greenMagentaBalance,
    imbalanceScore,
    dominantCast: classifyParadeCast(avgR, avgG, avgB),
    pixelCount,
  };
}

function classifyVectorscopeHueSector(angleDeg: number, radius: number): number {
  if (radius < 0.045) return 0; // Neutral center
  let bestSector = 1;
  let bestDist = 360;
  for (let i = 0; i < VECTORSCOPE_TARGETS.length; i += 1) {
    const dist = angularDistanceDeg(angleDeg, VECTORSCOPE_TARGETS[i].angleDeg);
    if (dist < bestDist) {
      bestDist = dist;
      bestSector = i + 1;
    }
  }
  return bestSector;
}

/**
 * 3. Vectorscope（Rec.709 Cb/Cr 極座標プロット・6 原色ターゲット・肌色 I-Line 123° 一致度・最大彩度）
 */
export function computeVectorscope(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: VectorscopeOptions = {},
): VectorscopeData {
  const gridSize = Math.round(clampNumber(options.gridSize ?? 56, 32, 96));
  const { pixelCount } = resolveValidPixelGrid(rgba, width, height);

  const counts = new Uint32Array(gridSize * gridSize);
  const hueSector = new Uint8Array(gridSize * gridSize);

  if (pixelCount === 0) {
    return {
      gridSize,
      density: new Float32Array(gridSize * gridSize),
      hueSector,
      maxBinCount: 0,
      targets: VECTORSCOPE_TARGETS,
      skinToneAngleDeg: VECTORSCOPE_SKIN_TONE_ANGLE_DEG,
      maxSaturation: 0,
      maxRadius: 0,
      meanRadius: 0,
      chromaticMeanRadius: 0,
      meanCb: 0,
      meanCr: 0,
      meanAngleDeg: 0,
      skinToneAlignment: 0,
      skinToneAngularErrorDeg: 0,
      skinTonePixelRatio: 0,
      chromaticPixelRatio: 0,
      broadcastSafe: true,
      pixelCount: 0,
    };
  }

  let sumCb = 0;
  let sumCr = 0;
  let sumRadius = 0;
  let maxRadius = 0;
  let chromaticCount = 0;
  let chromaticRadiusSum = 0;
  let skinAlignmentWeightSum = 0;
  let skinWeightTotal = 0;
  let skinErrorWeightSum = 0;
  let skinBandCount = 0;

  // 有彩色判定しきい値（無彩色グレーの角度ノイズを除外）
  const CHROMATIC_RADIUS_MIN = 0.03;
  // 肌色 I-Line ガウス評価の標準偏差（度）: 誤差 2° -> 98%, 20°(純赤) -> 13%
  const SKIN_GAUSS_SIGMA = 10;
  const SKIN_BAND_TOLERANCE_DEG = 12;

  for (let p = 0; p < pixelCount; p += 1) {
    const idx = p * 4;
    const sample = rgbByteToRec709(rgba[idx], rgba[idx + 1], rgba[idx + 2]);

    sumCb += sample.cb;
    sumCr += sample.cr;
    sumRadius += sample.radius;
    if (sample.radius > maxRadius) maxRadius = sample.radius;

    if (sample.radius >= CHROMATIC_RADIUS_MIN) {
      chromaticCount += 1;
      chromaticRadiusSum += sample.radius;
      const deltaDeg = angularDistanceDeg(sample.angleDeg, VECTORSCOPE_SKIN_TONE_ANGLE_DEG);
      const align = Math.exp(-(deltaDeg * deltaDeg) / (2 * SKIN_GAUSS_SIGMA * SKIN_GAUSS_SIGMA));
      const weight = sample.radius;
      skinAlignmentWeightSum += align * weight;
      skinErrorWeightSum += deltaDeg * weight;
      skinWeightTotal += weight;
      if (deltaDeg <= SKIN_BAND_TOLERANCE_DEG) {
        skinBandCount += 1;
      }
    }

    const gx = Math.min(
      gridSize - 1,
      Math.max(0, Math.round((sample.normX + 1) * 0.5 * (gridSize - 1))),
    );
    const gy = Math.min(
      gridSize - 1,
      Math.max(0, Math.round((1 - sample.normY) * 0.5 * (gridSize - 1))),
    );
    const cellIdx = gy * gridSize + gx;
    counts[cellIdx] += 1;
    if (counts[cellIdx] === 1 || hueSector[cellIdx] === 0) {
      hueSector[cellIdx] = classifyVectorscopeHueSector(sample.angleDeg, sample.radius);
    }
  }

  let maxBinCount = 0;
  for (let i = 0; i < counts.length; i += 1) {
    if (counts[i] > maxBinCount) maxBinCount = counts[i];
  }

  const density = new Float32Array(gridSize * gridSize);
  if (maxBinCount > 0) {
    const denom = Math.log1p(maxBinCount);
    for (let i = 0; i < counts.length; i += 1) {
      if (counts[i] > 0) {
        density[i] = Math.log1p(counts[i]) / denom;
      }
    }
  }

  const meanCb = sumCb / pixelCount;
  const meanCr = sumCr / pixelCount;
  const meanVecChroma = Math.hypot(meanCb, meanCr);
  const meanAngleDeg =
    meanVecChroma > 1e-6 ? normalizeAngleDeg((Math.atan2(meanCr, meanCb) * 180) / Math.PI) : 0;

  const skinToneAlignment =
    skinWeightTotal > 0 ? clampNumber((skinAlignmentWeightSum / skinWeightTotal) * 100, 0, 100) : 0;
  const skinToneAngularErrorDeg = skinWeightTotal > 0 ? skinErrorWeightSum / skinWeightTotal : 0;
  const skinTonePixelRatio = chromaticCount > 0 ? skinBandCount / chromaticCount : 0;

  return {
    gridSize,
    density,
    hueSector,
    maxBinCount,
    targets: VECTORSCOPE_TARGETS,
    skinToneAngleDeg: VECTORSCOPE_SKIN_TONE_ANGLE_DEG,
    maxSaturation: clampNumber(maxRadius * 100, 0, 120),
    maxRadius: clampNumber(maxRadius, 0, 1.2),
    meanRadius: sumRadius / pixelCount,
    chromaticMeanRadius: chromaticCount > 0 ? chromaticRadiusSum / chromaticCount : 0,
    meanCb,
    meanCr,
    meanAngleDeg,
    skinToneAlignment,
    skinToneAngularErrorDeg,
    skinTonePixelRatio,
    chromaticPixelRatio: chromaticCount / pixelCount,
    broadcastSafe: maxRadius <= 0.98,
    pixelCount,
  };
}

/** 4-Up 並置パネル第 4 スロット用の軽量 RGB + Luma ヒストグラム算出 */
export function computeScopeHistogram(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  bins = 64,
): ScopeHistogramData {
  const safeBins = Math.round(clampNumber(bins, 16, 256));
  const { pixelCount } = resolveValidPixelGrid(rgba, width, height);

  const rCounts = new Uint32Array(safeBins);
  const gCounts = new Uint32Array(safeBins);
  const bCounts = new Uint32Array(safeBins);
  const lCounts = new Uint32Array(safeBins);

  if (pixelCount === 0) {
    return {
      bins: safeBins,
      r: new Float32Array(safeBins),
      g: new Float32Array(safeBins),
      b: new Float32Array(safeBins),
      luma: new Float32Array(safeBins),
      pixelCount: 0,
    };
  }

  for (let p = 0; p < pixelCount; p += 1) {
    const idx = p * 4;
    const rb = rgba[idx];
    const gb = rgba[idx + 1];
    const bb = rgba[idx + 2];
    const lb = REC709_KR * rb + REC709_KG * gb + REC709_KB * bb;

    rCounts[Math.min(safeBins - 1, Math.floor((rb * safeBins) / 256))] += 1;
    gCounts[Math.min(safeBins - 1, Math.floor((gb * safeBins) / 256))] += 1;
    bCounts[Math.min(safeBins - 1, Math.floor((bb * safeBins) / 256))] += 1;
    lCounts[Math.min(safeBins - 1, Math.floor((lb * safeBins) / 256))] += 1;
  }

  let maxCount = 1;
  for (let i = 0; i < safeBins; i += 1) {
    maxCount = Math.max(maxCount, rCounts[i], gCounts[i], bCounts[i], lCounts[i]);
  }
  const logDenom = Math.log1p(maxCount);

  const r = new Float32Array(safeBins);
  const g = new Float32Array(safeBins);
  const b = new Float32Array(safeBins);
  const luma = new Float32Array(safeBins);
  for (let i = 0; i < safeBins; i += 1) {
    r[i] = Math.log1p(rCounts[i]) / logDenom;
    g[i] = Math.log1p(gCounts[i]) / logDenom;
    b[i] = Math.log1p(bCounts[i]) / logDenom;
    luma[i] = Math.log1p(lCounts[i]) / logDenom;
  }

  return {
    bins: safeBins,
    r,
    g,
    b,
    luma,
    pixelCount,
  };
}

/** 1 枚の RGBA フレームから 4 計器（Waveform / RGB Parade / Vectorscope / Histogram）を一括解析する */
export function analyzeVideoScopes(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: VideoScopeAnalysisOptions = {},
): VideoScopeAnalysis {
  return {
    width: Math.max(0, Math.floor(width)),
    height: Math.max(0, Math.floor(height)),
    waveform: computeLumaWaveform(rgba, width, height, {
      columns: options.waveformColumns,
      rows: options.waveformRows,
    }),
    parade: computeRgbParade(rgba, width, height, {
      columns: options.paradeColumns,
      rows: options.paradeRows,
    }),
    vectorscope: computeVectorscope(rgba, width, height, {
      gridSize: options.vectorscopeGridSize,
    }),
    histogram: computeScopeHistogram(rgba, width, height, options.histogramBins),
  };
}

function gradePixelRgb(
  rIn: number,
  gIn: number,
  bIn: number,
  exposure: number,
  saturation: number,
  temperature: number,
  tint: number,
  contrast: number,
): readonly [number, number, number] {
  // 1. 露出（EV 倍率）
  const gain = 2 ** clampNumber(exposure, -3, 3);
  let r = rIn * gain;
  let g = gIn * gain;
  let b = bIn * gain;

  // 2. 色温度（正=暖色赤寄り、負=寒色青寄り）＆ティント
  const temp = clampNumber(temperature, -1, 1);
  const tintVal = clampNumber(tint, -1, 1);
  r *= 1 + temp * 0.38;
  b *= 1 - temp * 0.38;
  g *= 1 - tintVal * 0.22;

  // 3. コントラスト（0.5 軸）
  const contrastFactor = 1 + clampNumber(contrast, -1, 1) * 0.75;
  r = (r - 0.5) * contrastFactor + 0.5;
  g = (g - 0.5) * contrastFactor + 0.5;
  b = (b - 0.5) * contrastFactor + 0.5;

  // 4. 彩度（Rec.709 ルマを基準に伸縮: -1 で無彩色、+1 で 2 倍）
  const satFactor = clampNumber(1 + saturation, 0, 2.5);
  const y = REC709_KR * r + REC709_KG * g + REC709_KB * b;
  r = y + (r - y) * satFactor;
  g = y + (g - y) * satFactor;
  b = y + (b - y) * satFactor;

  return [
    Math.round(clampNumber(r, 0, 1) * 255),
    Math.round(clampNumber(g, 0, 1) * 255),
    Math.round(clampNumber(b, 0, 1) * 255),
  ];
}

/** 任意の RGBA バッファへ露出・彩度・色温度・ティント・コントラストを非破壊適用した新しい配列を返す */
export function applyColorGradeToRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  grade: ScopeColorGradeParams = {},
): Uint8ClampedArray {
  const { pixelCount } = resolveValidPixelGrid(rgba, width, height);
  const out = new Uint8ClampedArray(pixelCount * 4);
  const exposure = grade.exposure ?? 0;
  const saturation = grade.saturation ?? 0;
  const temperature = grade.temperature ?? 0;
  const tint = grade.tint ?? 0;
  const contrast = grade.contrast ?? 0;

  for (let p = 0; p < pixelCount; p += 1) {
    const idx = p * 4;
    const [r, g, b] = gradePixelRgb(
      rgba[idx] / 255,
      rgba[idx + 1] / 255,
      rgba[idx + 2] / 255,
      exposure,
      saturation,
      temperature,
      tint,
      contrast,
    );
    out[idx] = r;
    out[idx + 1] = g;
    out[idx + 2] = b;
    out[idx + 3] = rgba[idx + 3] ?? 255;
  }
  return out;
}

/**
 * 4. 色補正パラメータ（露出・彩度・色温度）からリアルタイム合成サンプルフレームを生成する補助関数。
 * 実ピクセル未取得時でも、人物肌色（I-Line 123°）・階調ランプ・6 色カラーパッチにより計器の追従を即座に確認できる。
 */
export function generateGradedSampleFrame(
  grade: ScopeColorGradeParams = {},
  options: SampleFrameOptions = {},
): ScopeRgbaFrame {
  const width = Math.round(clampNumber(options.width ?? 96, 16, 256));
  const height = Math.round(clampNumber(options.height ?? 54, 16, 256));
  const scene = options.scene ?? "portrait_chart";

  const exposure = grade.exposure ?? 0;
  const saturation = grade.saturation ?? 0;
  const temperature = grade.temperature ?? 0;
  const tint = grade.tint ?? 0;
  const contrast = grade.contrast ?? 0;

  const data = new Uint8ClampedArray(width * height * 4);

  const colorBarPatches: readonly (readonly [number, number, number])[] = [
    [0.75, 0.75, 0.75], // Gray 75%
    [0.75, 0.75, 0.0], // Yellow
    [0.0, 0.75, 0.75], // Cyan
    [0.0, 0.75, 0.0], // Green
    [0.75, 0.0, 0.75], // Magenta
    [0.75, 0.0, 0.0], // Red
    [0.0, 0.0, 0.75], // Blue
  ];

  for (let y = 0; y < height; y += 1) {
    const ny = height > 1 ? y / (height - 1) : 0;
    for (let x = 0; x < width; x += 1) {
      const nx = width > 1 ? x / (width - 1) : 0;
      let baseR = 0.5;
      let baseG = 0.5;
      let baseB = 0.5;

      if (scene === "color_bars") {
        const barIndex = Math.min(
          colorBarPatches.length - 1,
          Math.floor(nx * colorBarPatches.length),
        );
        const [pr, pg, pb] = colorBarPatches[barIndex];
        const verticalTone = 0.85 - ny * 0.25;
        baseR = pr * verticalTone;
        baseG = pg * verticalTone;
        baseB = pb * verticalTone;
      } else {
        // portrait_chart: 背景の階調グラデーション + 中央の肌色ポートレート領域 + 下部カラーパッチ
        const dx = (nx - 0.5) / 0.24;
        const dy = (ny - 0.44) / 0.28;
        const distSq = dx * dx + dy * dy;

        if (distSq <= 1.0) {
          // 肌色ポートレート（Rec.709 I-Line 123° 近傍の立体陰影）
          const shade = 0.82 + 0.18 * (1 - Math.sqrt(distSq)) - dx * 0.07 - dy * 0.05;
          baseR = 0.82 * shade;
          baseG = 0.565 * shade;
          baseB = 0.445 * shade;
        } else if (ny >= 0.8) {
          // 下部 6 色カラーリファレンス帯（弱めの実用彩度）
          const patchIdx = Math.min(5, Math.floor(nx * 6));
          const refs: readonly (readonly [number, number, number])[] = [
            [0.64, 0.24, 0.24],
            [0.62, 0.56, 0.22],
            [0.24, 0.58, 0.3],
            [0.22, 0.54, 0.58],
            [0.24, 0.36, 0.64],
            [0.58, 0.26, 0.56],
          ];
          const [pr, pg, pb] = refs[patchIdx];
          baseR = pr;
          baseG = pg;
          baseB = pb;
        } else {
          // ニュートラル明暗階調ランプ（左シャドウ 14 IRE → 右ハイライト 86 IRE）
          const ramp = 0.14 + nx * 0.68 + (1 - ny) * 0.06;
          baseR = ramp;
          baseG = ramp;
          baseB = ramp;
        }
      }

      const [r, g, b] = gradePixelRgb(
        baseR,
        baseG,
        baseB,
        exposure,
        saturation,
        temperature,
        tint,
        contrast,
      );
      const offset = (y * width + x) * 4;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      data[offset + 3] = 255;
    }
  }

  return { data, width, height };
}

function fmt(n: number): string {
  return n.toFixed(1);
}

/** Waveform / Parade の 2D 密度マップを 4 階調の軽量 SVG パスへ変換する */
export function buildWaveformTraceLayers(
  density: Float32Array,
  columns: number,
  rows: number,
  plotRect: ScopePlotRect,
  gain = 1.5,
): ScopeTraceLayer[] {
  const safeGain = clampNumber(gain, 0.4, 3.5);
  const buckets: [string[], string[], string[], string[]] = [[], [], [], []];
  const cellW = Math.max(1.2, plotRect.width / Math.max(1, columns));
  const cellH = plotRect.height / Math.max(1, rows);

  for (let col = 0; col < columns; col += 1) {
    const x = plotRect.x + (col / Math.max(1, columns)) * plotRect.width;
    const colOffset = col * rows;
    for (let row = 0; row < rows; row += 1) {
      const raw = density[colOffset + row];
      if (raw <= 0.01) continue;
      const boosted = Math.min(1, raw * safeGain);
      const bucketIdx = boosted >= 0.78 ? 3 : boosted >= 0.5 ? 2 : boosted >= 0.25 ? 1 : 0;
      const y = plotRect.y + plotRect.height - ((row + 0.5) / rows) * plotRect.height;
      buckets[bucketIdx].push(`M${fmt(x)} ${fmt(y)}h${fmt(cellW)}`);
    }
  }

  const baseOpacities = [0.22, 0.45, 0.72, 0.96];
  // セル高さに応じた視認性維持
  void cellH;
  return buckets
    .map((segs, idx) => ({
      id: `tier-${idx}`,
      opacity: baseOpacities[idx],
      path: segs.join(""),
    }))
    .filter((layer) => layer.path.length > 0);
}

/** Waveform / Parade 列ごとの min-max 帯と平均ラインの SVG パスを生成する */
export function buildWaveformEnvelopePaths(
  columnStats: readonly WaveformColumnStat[],
  plotRect: ScopePlotRect,
): { bandPath: string; meanPath: string } {
  if (columnStats.length === 0) {
    return { bandPath: "", meanPath: "" };
  }
  const n = columnStats.length;
  const xAt = (i: number) =>
    plotRect.x + (n === 1 ? plotRect.width * 0.5 : (i / (n - 1)) * plotRect.width);
  const yAt = (ire: number) =>
    plotRect.y + plotRect.height - (clampNumber(ire, 0, 100) / 100) * plotRect.height;

  const upper: string[] = [];
  const lower: string[] = [];
  const mean: string[] = [];

  for (let i = 0; i < n; i += 1) {
    const st = columnStats[i];
    const x = fmt(xAt(i));
    upper.push(`${i === 0 ? "M" : "L"}${x} ${fmt(yAt(st.maxIre))}`);
    mean.push(`${i === 0 ? "M" : "L"}${x} ${fmt(yAt(st.meanIre))}`);
  }
  for (let i = n - 1; i >= 0; i -= 1) {
    const st = columnStats[i];
    lower.push(`L${fmt(xAt(i))} ${fmt(yAt(st.minIre))}`);
  }

  return {
    bandPath: `${upper.join(" ")} ${lower.join(" ")} Z`,
    meanPath: mean.join(" "),
  };
}

const VECTORSCOPE_SECTOR_COLORS: readonly string[] = [
  "#c9d3e0", // 0: Neutral
  "#f26161", // 1: Red
  "#e26cd8", // 2: Magenta
  "#5f9aff", // 3: Blue
  "#4fd4e6", // 4: Cyan
  "#52d981", // 5: Green
  "#eed654", // 6: Yellow
];

/** Vectorscope 2D 密度マップを色相別の軽量 SVG パスへ変換する（DaVinci Colorize 調） */
export function buildVectorscopeTraceLayers(
  vectorscope: VectorscopeData,
  cx: number,
  cy: number,
  radius: number,
  gain = 1.5,
): VectorscopeTraceLayer[] {
  const safeGain = clampNumber(gain, 0.4, 3.5);
  const { gridSize, density, hueSector } = vectorscope;
  // sector (0..6) × tier (0=soft, 1=core)
  const segsByKey = new Map<string, { color: string; opacity: number; segs: string[] }>();
  const cellSpan = (radius * 2) / Math.max(1, gridSize - 1);
  const dotSize = Math.max(1.8, cellSpan * 0.85);

  for (let gy = 0; gy < gridSize; gy += 1) {
    const normY = 1 - (gy / Math.max(1, gridSize - 1)) * 2;
    for (let gx = 0; gx < gridSize; gx += 1) {
      const cellIdx = gy * gridSize + gx;
      const raw = density[cellIdx];
      if (raw <= 0.01) continue;
      const normX = (gx / Math.max(1, gridSize - 1)) * 2 - 1;
      const boosted = Math.min(1, raw * safeGain);
      const tier = boosted >= 0.48 ? 1 : 0;
      const sector = Math.min(VECTORSCOPE_SECTOR_COLORS.length - 1, hueSector[cellIdx] ?? 0);
      const key = `s${sector}-t${tier}`;
      let entry = segsByKey.get(key);
      if (!entry) {
        entry = {
          color: VECTORSCOPE_SECTOR_COLORS[sector],
          opacity: tier === 1 ? 0.92 : 0.4,
          segs: [],
        };
        segsByKey.set(key, entry);
      }
      const px = cx + normX * radius - dotSize * 0.5;
      const py = cy - normY * radius;
      entry.segs.push(`M${fmt(px)} ${fmt(py)}h${fmt(dotSize)}`);
    }
  }

  const layers: VectorscopeTraceLayer[] = [];
  for (const [id, entry] of segsByKey.entries()) {
    layers.push({
      id,
      color: entry.color,
      opacity: entry.opacity,
      path: entry.segs.join(""),
    });
  }
  return layers;
}

/** 4-Up ヒストグラム用の SVG ストローク＆塗りつぶしパスを生成する */
export function buildHistogramSvgPath(
  bins: Float32Array,
  plotRect: ScopePlotRect,
): { strokePath: string; fillPath: string } {
  if (bins.length === 0) {
    return { strokePath: "", fillPath: "" };
  }
  const n = bins.length;
  const pts: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const x = plotRect.x + (n === 1 ? 0 : (i / (n - 1)) * plotRect.width);
    const y = plotRect.y + plotRect.height - clampNumber(bins[i], 0, 1) * plotRect.height;
    pts.push(`${i === 0 ? "M" : "L"}${fmt(x)} ${fmt(y)}`);
  }
  const strokePath = pts.join(" ");
  const bottomY = fmt(plotRect.y + plotRect.height);
  const fillPath = `${strokePath} L${fmt(plotRect.x + plotRect.width)} ${bottomY} L${fmt(plotRect.x)} ${bottomY} Z`;
  return { strokePath, fillPath };
}
