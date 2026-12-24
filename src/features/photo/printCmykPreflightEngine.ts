/**
 * Pure Print CMYK Soft-Proof & Prepress Preflight Engine (Issue #1351).
 *
 * ZERO-RUST front-end domain module:
 * - 6 print specification samples (Japan Color magazine, Doujin B5 cover,
 *   B2 coated poster, 600dpi mono manga, FOGRA39 offset, vivid gamut stress)
 * - 4 printing profiles (japan_color_2001 / fogra39 / swop_v2 / newsprint_gray)
 *   with paper white point, TVI midtone dot gain, 8-vertex Neugebauer ink model,
 *   and CIELAB ΔE76 (D65) out-of-gamut detection
 * - Continuous GCR/UCR black generation (0..100%), raw vs TAC-limited ink totals,
 *   four-color black text detection, trim/bleed/safe-margin/DPI preflight status
 * - 7 separation & inspection view modes + live registration-mark & ink-bar SVGs
 * - Strict pre-parse JSON scanner (UTF-8 budget before BOM check, depth counted on
 *   container entry only so depth 16 with leaf succeeds and 17 rejects, short-escape /
 *   control / lone-surrogate / duplicate / polluted-6 / __quarantined / overflow rejection)
 * - Hardened 4-format exporters: JSON / CSV / Markdown / SVG (HEX-resolved, XML-escaped)
 */

export const PRINT_PREFLIGHT_FORMAT = "shitateya.printCmykPreflight";
export const PRINT_PREFLIGHT_SCHEMA_VERSION = 1;

export const PRINT_SINGLE_MAX_UTF8_BYTES = 1_048_576; // 1 MiB
export const PRINT_SINGLE_MAX_NODES = 10_000;
export const PRINT_STORAGE_MAX_UTF8_BYTES = 4_194_304; // 4 MiB
export const PRINT_STORAGE_MAX_NODES = 100_000;
export const PRINT_MAX_DEPTH = 16;

export const PRINT_TAC_MIN = 100;
export const PRINT_TAC_MAX = 320;
export const PRINT_GCR_MIN = 0;
export const PRINT_GCR_MAX = 100;
export const PRINT_BLEED_MIN = 0;
export const PRINT_BLEED_MAX = 10;
export const PRINT_SAFE_MARGIN_MIN = 0;
export const PRINT_SAFE_MARGIN_MAX = 20;
export const PRINT_PAPER_DIM_MIN = 50;
export const PRINT_PAPER_DIM_MAX = 1200;
export const PRINT_SOURCE_PX_MIN = 100;
export const PRINT_SOURCE_PX_MAX = 20_000;
export const PRINT_LABEL_MAX_CHARS = 48;
export const PRINT_PROOF_SVG_WIDTH = 340;
export const PRINT_PROOF_SVG_HEIGHT = 250;
export const PRINT_CHART_SVG_WIDTH = 340;
export const PRINT_CHART_SVG_HEIGHT = 136;

export type PrintProfileId = "japan_color_2001" | "fogra39" | "swop_v2" | "newsprint_gray";
export type PrintPaperSizeId = "A4" | "B5" | "A3" | "B2" | "postcard" | "custom";
export type PrintTargetDpi = 150 | 300 | 350 | 600;
export type PrintViewMode =
  | "composite_proof"
  | "plate_c"
  | "plate_m"
  | "plate_y"
  | "plate_k"
  | "tac_heatmap"
  | "gamut_warning";
export type PrintSampleId =
  | "japan_color_magazine"
  | "doujin_b5_cover"
  | "poster_b2_coated"
  | "manga_mono_600"
  | "fogra39_offset"
  | "vivid_gamut_stress";
export type PrintPreflightStatus = "pass" | "warn" | "fail";

export type RgbTuple = readonly [number, number, number];

export interface PrintPatchInput {
  readonly id: string;
  readonly label: string;
  readonly hex: string;
  readonly isTextInk: boolean;
}

export interface PrintProfileSpec {
  readonly id: PrintProfileId;
  readonly label: string;
  readonly shortLabel: string;
  readonly paperWhite: RgbTuple;
  readonly dotGainPct: number;
  readonly defaultTacLimitPct: number;
  readonly gamutDeltaEThreshold: number;
  readonly isMonochrome: boolean;
  /** Measured 8 Neugebauer pigment corners (sRGB 0..255) plus pure K ink */
  readonly corners: {
    readonly w: RgbTuple;
    readonly c: RgbTuple;
    readonly m: RgbTuple;
    readonly y: RgbTuple;
    readonly my: RgbTuple;
    readonly cy: RgbTuple;
    readonly cm: RgbTuple;
    readonly cmy: RgbTuple;
    readonly k: RgbTuple;
  };
}

export interface PrintPreflightConfig {
  readonly sampleId: PrintSampleId;
  readonly jobLabel: string;
  readonly profileId: PrintProfileId;
  readonly paperSize: PrintPaperSizeId;
  readonly customWidthMm: number;
  readonly customHeightMm: number;
  readonly bleedMm: number;
  readonly safeMarginMm: number;
  readonly targetDpi: PrintTargetDpi;
  readonly sourceWidthPx: number;
  readonly sourceHeightPx: number;
  readonly tacLimitPct: number;
  readonly gcrStrengthPct: number;
  readonly applyTacLimit: boolean;
  readonly viewMode: PrintViewMode;
  readonly showCropMarks: boolean;
  readonly showSafeZone: boolean;
  readonly spotCheckHex: string;
}

export interface PrintSampleSpec {
  readonly id: PrintSampleId;
  readonly label: string;
  readonly summary: string;
  readonly config: PrintPreflightConfig;
  readonly patches: readonly PrintPatchInput[];
}

export interface CmykProofResult {
  readonly inputHex: string;
  readonly proofHex: string;
  readonly inputRgb: RgbTuple;
  readonly proofRgb: RgbTuple;
  readonly c: number;
  readonly m: number;
  readonly y: number;
  readonly k: number;
  readonly rawC: number;
  readonly rawM: number;
  readonly rawY: number;
  readonly rawK: number;
  readonly rawTotalInkPct: number;
  readonly totalInkPct: number;
  readonly rawTacExceeded: boolean;
  readonly tacExceeded: boolean;
  readonly deltaE76: number;
  readonly inputSaturation: number;
  readonly proofSaturation: number;
  readonly outOfGamut: boolean;
  readonly isFourColorBlack: boolean;
  readonly lightnessL: number;
}

export interface PrintPatchEval extends CmykProofResult {
  readonly id: string;
  readonly label: string;
  readonly isTextInk: boolean;
}

export interface PlateStat {
  readonly avgPct: number;
  readonly maxPct: number;
}

export interface PrintPreflightMetrics {
  readonly trimWidthMm: number;
  readonly trimHeightMm: number;
  readonly totalWidthMm: number;
  readonly totalHeightMm: number;
  readonly requiredWidthPx: number;
  readonly requiredHeightPx: number;
  readonly effectiveDpiX: number;
  readonly effectiveDpiY: number;
  readonly effectiveDpi: number;
  readonly dpiShortfall: boolean;
  readonly rawMaxTotalInkPct: number;
  readonly maxTotalInkPct: number;
  readonly rawTacExceededAreaPct: number;
  readonly effectiveTacExceededAreaPct: number;
  readonly outOfGamutPct: number;
  readonly fourColorBlackCount: number;
  readonly avgDeltaE76: number;
  readonly maxDeltaE76: number;
  readonly plateStats: {
    readonly c: PlateStat;
    readonly m: PlateStat;
    readonly y: PlateStat;
    readonly k: PlateStat;
    readonly total: PlateStat;
  };
  readonly status: PrintPreflightStatus;
  readonly issues: readonly string[];
  readonly warnings: readonly string[];
}

export interface PrintPreflightEvaluation {
  readonly profile: PrintProfileSpec;
  readonly patches: readonly PrintPatchEval[];
  readonly spotCheck: CmykProofResult;
  readonly metrics: PrintPreflightMetrics;
}

export const PRINT_POLLUTED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

const QUARANTINED_KEY = "__quarantined";

export function isPollutedKey(key: string): boolean {
  return PRINT_POLLUTED_KEYS.has(key);
}

export const PRINT_PROFILE_OPTIONS: readonly PrintProfileSpec[] = Object.freeze([
  {
    id: "japan_color_2001",
    label: "Japan Color 2001 Coated",
    shortLabel: "JC 2001",
    paperWhite: [249, 248, 244],
    dotGainPct: 16,
    defaultTacLimitPct: 300,
    gamutDeltaEThreshold: 6.0,
    isMonochrome: false,
    corners: {
      w: [249, 248, 244],
      c: [18, 156, 218],
      m: [216, 22, 126],
      y: [248, 232, 24],
      my: [216, 26, 36],
      cy: [28, 148, 78],
      cm: [36, 40, 134],
      cmy: [42, 36, 33],
      k: [26, 25, 25],
    },
  },
  {
    id: "fogra39",
    label: "ISO Coated v2 (FOGRA39)",
    shortLabel: "FOGRA39",
    paperWhite: [248, 249, 246],
    dotGainPct: 14,
    defaultTacLimitPct: 320,
    gamutDeltaEThreshold: 6.0,
    isMonochrome: false,
    corners: {
      w: [248, 249, 246],
      c: [0, 162, 234],
      m: [224, 15, 132],
      y: [252, 238, 12],
      my: [224, 12, 28],
      cy: [0, 158, 76],
      cm: [26, 38, 144],
      cmy: [38, 35, 34],
      k: [24, 24, 26],
    },
  },
  {
    id: "swop_v2",
    label: "US Web Coated SWOP v2",
    shortLabel: "SWOP v2",
    paperWhite: [245, 244, 238],
    dotGainPct: 20,
    defaultTacLimitPct: 280,
    gamutDeltaEThreshold: 6.5,
    isMonochrome: false,
    corners: {
      w: [245, 244, 238],
      c: [0, 152, 212],
      m: [216, 22, 122],
      y: [249, 232, 18],
      my: [212, 28, 34],
      cy: [16, 142, 68],
      cm: [42, 42, 124],
      cmy: [48, 42, 38],
      k: [32, 31, 30],
    },
  },
  {
    id: "newsprint_gray",
    label: "新聞・モノクロ (K単色)",
    shortLabel: "モノクロ",
    paperWhite: [228, 224, 212],
    dotGainPct: 26,
    defaultTacLimitPct: 100,
    gamutDeltaEThreshold: 8.0,
    isMonochrome: true,
    corners: {
      w: [228, 224, 212],
      c: [180, 177, 168],
      m: [160, 157, 149],
      y: [215, 212, 200],
      my: [132, 129, 122],
      cy: [148, 145, 137],
      cm: [110, 108, 102],
      cmy: [68, 66, 62],
      k: [48, 47, 45],
    },
  },
]);

export const PRINT_PAPER_SIZE_OPTIONS: readonly {
  readonly id: PrintPaperSizeId;
  readonly label: string;
  readonly widthMm: number;
  readonly heightMm: number;
}[] = Object.freeze([
  { id: "A4", label: "A4 (210×297mm)", widthMm: 210, heightMm: 297 },
  { id: "B5", label: "B5 (182×257mm)", widthMm: 182, heightMm: 257 },
  { id: "A3", label: "A3 (297×420mm)", widthMm: 297, heightMm: 420 },
  { id: "B2", label: "B2 (515×728mm)", widthMm: 515, heightMm: 728 },
  { id: "postcard", label: "はがき (100×148mm)", widthMm: 100, heightMm: 148 },
  { id: "custom", label: "カスタム寸法", widthMm: 210, heightMm: 297 },
]);

export const PRINT_DPI_OPTIONS: readonly PrintTargetDpi[] = Object.freeze([150, 300, 350, 600]);

export const PRINT_COLOR_TAC_PRESETS: readonly number[] = Object.freeze([240, 260, 280, 300, 320]);
export const PRINT_MONO_TAC_PRESETS: readonly number[] = Object.freeze([100]);

export const PRINT_VIEW_MODE_OPTIONS: readonly {
  readonly id: PrintViewMode;
  readonly label: string;
  readonly shortLabel: string;
}[] = Object.freeze([
  { id: "composite_proof", label: "全版プルーフ", shortLabel: "全版" },
  { id: "plate_c", label: "C版（シアン）", shortLabel: "C版" },
  { id: "plate_m", label: "M版（マゼンタ）", shortLabel: "M版" },
  { id: "plate_y", label: "Y版（イエロー）", shortLabel: "Y版" },
  { id: "plate_k", label: "K版（ブラック）", shortLabel: "K版" },
  { id: "tac_heatmap", label: "総インキ量ヒートマップ", shortLabel: "TAC" },
  { id: "gamut_warning", label: "色域外ハイライト", shortLabel: "色域外" },
]);

// =============================================================================
// Representative 16-Patch Sets (tuned so 5 standard samples pass & stress fails)
// =============================================================================

const MAGAZINE_PATCHES: readonly PrintPatchInput[] = Object.freeze([
  { id: "p01", label: "用紙ハイライト", hex: "#F7F6F0", isTextInk: false },
  { id: "p02", label: "肌ハイライト", hex: "#E7CFC0", isTextInk: false },
  { id: "p03", label: "肌ミッドトーン", hex: "#D6B29C", isTextInk: false },
  { id: "p04", label: "暖色背景", hex: "#C8A48C", isTextInk: false },
  { id: "p05", label: "空ライトブルー", hex: "#8AB8D4", isTextInk: false },
  { id: "p06", label: "穏やかシアン", hex: "#63A1BF", isTextInk: false },
  { id: "p07", label: "若葉グリーン", hex: "#7CA978", isTextInk: false },
  { id: "p08", label: "オリーブ", hex: "#8D8A62", isTextInk: false },
  { id: "p09", label: "淡いピンク", hex: "#CF9DA6", isTextInk: false },
  { id: "p10", label: "コーラル", hex: "#C97E73", isTextInk: false },
  { id: "p11", label: "オークル黄", hex: "#D8C16E", isTextInk: false },
  { id: "p12", label: "ベージュ", hex: "#B8A68F", isTextInk: false },
  { id: "p13", label: "薄グレー25%", hex: "#BFBFBF", isTextInk: false },
  { id: "p14", label: "中グレー50%", hex: "#808080", isTextInk: false },
  { id: "p15", label: "濃グレー75%", hex: "#4D4D4D", isTextInk: false },
  { id: "p16", label: "本文スミ黒", hex: "#1A1A1A", isTextInk: true },
]);

const DOUJIN_COVER_PATCHES: readonly PrintPatchInput[] = Object.freeze([
  { id: "p01", label: "白フチ", hex: "#F8F7F2", isTextInk: false },
  { id: "p02", label: "肌ライト", hex: "#EAD4C4", isTextInk: false },
  { id: "p03", label: "肌シャドウ", hex: "#C9A18E", isTextInk: false },
  { id: "p04", label: "桜ベース", hex: "#D8B4C2", isTextInk: false },
  { id: "p05", label: "水色リボン", hex: "#8CB4CF", isTextInk: false },
  { id: "p06", label: "制服ネイビー", hex: "#506482", isTextInk: false },
  { id: "p07", label: "ミント装飾", hex: "#8EB8A4", isTextInk: false },
  { id: "p08", label: "ゴールドロゴ", hex: "#C8AC6B", isTextInk: false },
  { id: "p09", label: "ラベンダー", hex: "#A595B8", isTextInk: false },
  { id: "p10", label: "セピア影", hex: "#846D61", isTextInk: false },
  { id: "p11", label: "ウォームクリーム", hex: "#E4D7B8", isTextInk: false },
  { id: "p12", label: "くすみ赤", hex: "#B5716E", isTextInk: false },
  { id: "p13", label: "グレー20%", hex: "#CCCCCC", isTextInk: false },
  { id: "p14", label: "グレー50%", hex: "#808080", isTextInk: false },
  { id: "p15", label: "グレー75%", hex: "#404040", isTextInk: false },
  { id: "p16", label: "奥付K黒", hex: "#1F1F1F", isTextInk: true },
]);

const POSTER_B2_PATCHES: readonly PrintPatchInput[] = Object.freeze([
  { id: "p01", label: "コート白", hex: "#F7F6F1", isTextInk: false },
  { id: "p02", label: "アイボリー", hex: "#E8E0C8", isTextInk: false },
  { id: "p03", label: "砂ベージュ", hex: "#C6B294", isTextInk: false },
  { id: "p04", label: "テラコッタ", hex: "#B87A5F", isTextInk: false },
  { id: "p05", label: "空シアン", hex: "#74A8C4", isTextInk: false },
  { id: "p06", label: "ブルーグレー", hex: "#5C7894", isTextInk: false },
  { id: "p07", label: "セージ緑", hex: "#7E9E80", isTextInk: false },
  { id: "p08", label: "モス緑", hex: "#667C5E", isTextInk: false },
  { id: "p09", label: "ダスティローズ", hex: "#C08890", isTextInk: false },
  { id: "p10", label: "ワイン影", hex: "#7E5258", isTextInk: false },
  { id: "p11", label: "マスタード", hex: "#C9AE58", isTextInk: false },
  { id: "p12", label: "スレート", hex: "#6E737D", isTextInk: false },
  { id: "p13", label: "グレー25%", hex: "#BFBFBF", isTextInk: false },
  { id: "p14", label: "グレー50%", hex: "#808080", isTextInk: false },
  { id: "p15", label: "グレー80%", hex: "#333333", isTextInk: false },
  { id: "p16", label: "見出し黒", hex: "#1B1B1B", isTextInk: true },
]);

const MANGA_MONO_PATCHES: readonly PrintPatchInput[] = Object.freeze([
  { id: "p01", label: "紙白 0%", hex: "#FFFFFF", isTextInk: false },
  { id: "p02", label: "トーン 5%", hex: "#F2F2F2", isTextInk: false },
  { id: "p03", label: "トーン 10%", hex: "#E5E5E5", isTextInk: false },
  { id: "p04", label: "トーン 15%", hex: "#D9D9D9", isTextInk: false },
  { id: "p05", label: "トーン 20%", hex: "#CCCCCC", isTextInk: false },
  { id: "p06", label: "トーン 30%", hex: "#B3B3B3", isTextInk: false },
  { id: "p07", label: "トーン 40%", hex: "#999999", isTextInk: false },
  { id: "p08", label: "トーン 50%", hex: "#808080", isTextInk: false },
  { id: "p09", label: "トーン 60%", hex: "#666666", isTextInk: false },
  { id: "p10", label: "トーン 70%", hex: "#4D4D4D", isTextInk: false },
  { id: "p11", label: "トーン 80%", hex: "#333333", isTextInk: false },
  { id: "p12", label: "トーン 85%", hex: "#262626", isTextInk: false },
  { id: "p13", label: "トーン 90%", hex: "#1A1A1A", isTextInk: false },
  { id: "p14", label: "トーン 95%", hex: "#0D0D0D", isTextInk: false },
  { id: "p15", label: "主線ベタ", hex: "#050505", isTextInk: true },
  { id: "p16", label: "完全黒 K100", hex: "#000000", isTextInk: true },
]);

const FOGRA39_PATCHES: readonly PrintPatchInput[] = Object.freeze([
  { id: "p01", label: "欧州コート白", hex: "#F8F9F6", isTextInk: false },
  { id: "p02", label: "肌ベース", hex: "#E2C8B6", isTextInk: false },
  { id: "p03", label: "ウォールナット", hex: "#8F7462", isTextInk: false },
  { id: "p04", label: "ウォームグレー", hex: "#ABA398", isTextInk: false },
  { id: "p05", label: "ノースシー青", hex: "#6899B8", isTextInk: false },
  { id: "p06", label: "ディープティール", hex: "#4C7D87", isTextInk: false },
  { id: "p07", label: "フォレスト緑", hex: "#6D9471", isTextInk: false },
  { id: "p08", label: "ライムグレー", hex: "#A6AE80", isTextInk: false },
  { id: "p09", label: "プラムグレー", hex: "#8F7388", isTextInk: false },
  { id: "p10", label: "ブリック赤", hex: "#B0685E", isTextInk: false },
  { id: "p11", label: "サンドイエロー", hex: "#D2BE75", isTextInk: false },
  { id: "p12", label: "クールグレー", hex: "#8F959C", isTextInk: false },
  { id: "p13", label: "グレー25%", hex: "#BFBFBF", isTextInk: false },
  { id: "p14", label: "グレー50%", hex: "#808080", isTextInk: false },
  { id: "p15", label: "グレー75%", hex: "#404040", isTextInk: false },
  { id: "p16", label: "本文K黒", hex: "#1A1A1C", isTextInk: true },
]);

const VIVID_STRESS_PATCHES: readonly PrintPatchInput[] = Object.freeze([
  { id: "p01", label: "蛍光ブルー", hex: "#0022FF", isTextInk: false },
  { id: "p02", label: "蛍光グリーン", hex: "#00FF44", isTextInk: false },
  { id: "p03", label: "高彩度マゼンタ", hex: "#FF00AA", isTextInk: false },
  { id: "p04", label: "蛍光シアン", hex: "#00F5FF", isTextInk: false },
  { id: "p05", label: "蛍光オレンジ", hex: "#FF5500", isTextInk: false },
  { id: "p06", label: "高彩度バイオレット", hex: "#7A00FF", isTextInk: false },
  { id: "p07", label: "蛍光イエロー緑", hex: "#99FF00", isTextInk: false },
  { id: "p08", label: "純レッド", hex: "#FF0011", isTextInk: false },
  { id: "p09", label: "深紺リッチ", hex: "#000A3D", isTextInk: false },
  { id: "p10", label: "深緑リッチ", hex: "#002E14", isTextInk: false },
  { id: "p11", label: "深紫リッチ", hex: "#2A0038", isTextInk: false },
  { id: "p12", label: "中グレー50%", hex: "#808080", isTextInk: false },
  { id: "p13", label: "白基準", hex: "#FFFFFF", isTextInk: false },
  { id: "p14", label: "リッチ黒1", hex: "#000000", isTextInk: false },
  { id: "p15", label: "リッチ黒2", hex: "#08060A", isTextInk: false },
  { id: "p16", label: "4色黒文字", hex: "#1A1816", isTextInk: true },
]);

export const PRINT_SAMPLES: readonly PrintSampleSpec[] = Object.freeze([
  {
    id: "japan_color_magazine",
    label: "商業誌カラー JC2001",
    summary: "A4・350dpi・塗り足し3mm・TAC 300%",
    config: {
      sampleId: "japan_color_magazine",
      jobLabel: "商業誌カラー標準",
      profileId: "japan_color_2001",
      paperSize: "A4",
      customWidthMm: 210,
      customHeightMm: 297,
      bleedMm: 3,
      safeMarginMm: 5,
      targetDpi: 350,
      sourceWidthPx: 2976,
      sourceHeightPx: 4175,
      tacLimitPct: 300,
      gcrStrengthPct: 75,
      applyTacLimit: true,
      viewMode: "composite_proof",
      showCropMarks: true,
      showSafeZone: true,
      spotCheckHex: "#0022FF",
    },
    patches: MAGAZINE_PATCHES,
  },
  {
    id: "doujin_b5_cover",
    label: "同人誌 B5 表紙",
    summary: "B5・350dpi・塗り足し3mm・TAC 280%",
    config: {
      sampleId: "doujin_b5_cover",
      jobLabel: "同人誌B5表紙",
      profileId: "japan_color_2001",
      paperSize: "B5",
      customWidthMm: 182,
      customHeightMm: 257,
      bleedMm: 3,
      safeMarginMm: 5,
      targetDpi: 350,
      sourceWidthPx: 2591,
      sourceHeightPx: 3624,
      tacLimitPct: 280,
      gcrStrengthPct: 75,
      applyTacLimit: true,
      viewMode: "composite_proof",
      showCropMarks: true,
      showSafeZone: true,
      spotCheckHex: "#D8B4C2",
    },
    patches: DOUJIN_COVER_PATCHES,
  },
  {
    id: "poster_b2_coated",
    label: "商業ポスター B2",
    summary: "B2・300dpi・塗り足し5mm・TAC 300%",
    config: {
      sampleId: "poster_b2_coated",
      jobLabel: "商業ポスターB2",
      profileId: "japan_color_2001",
      paperSize: "B2",
      customWidthMm: 515,
      customHeightMm: 728,
      bleedMm: 5,
      safeMarginMm: 10,
      targetDpi: 300,
      sourceWidthPx: 6201,
      sourceHeightPx: 8717,
      tacLimitPct: 300,
      gcrStrengthPct: 75,
      applyTacLimit: true,
      viewMode: "composite_proof",
      showCropMarks: true,
      showSafeZone: true,
      spotCheckHex: "#74A8C4",
    },
    patches: POSTER_B2_PATCHES,
  },
  {
    id: "manga_mono_600",
    label: "モノクロ漫画 600dpi",
    summary: "B5・600dpi・K単色・TAC 100%",
    config: {
      sampleId: "manga_mono_600",
      jobLabel: "モノクロ漫画原稿",
      profileId: "newsprint_gray",
      paperSize: "B5",
      customWidthMm: 182,
      customHeightMm: 257,
      bleedMm: 3,
      safeMarginMm: 8,
      targetDpi: 600,
      sourceWidthPx: 4441,
      sourceHeightPx: 6213,
      tacLimitPct: 100,
      gcrStrengthPct: 100,
      applyTacLimit: true,
      viewMode: "plate_k",
      showCropMarks: true,
      showSafeZone: true,
      spotCheckHex: "#808080",
    },
    patches: MANGA_MONO_PATCHES,
  },
  {
    id: "fogra39_offset",
    label: "欧米オフセット FOGRA39",
    summary: "A3・300dpi・塗り足し3mm・TAC 320%",
    config: {
      sampleId: "fogra39_offset",
      jobLabel: "欧米オフセットA3",
      profileId: "fogra39",
      paperSize: "A3",
      customWidthMm: 297,
      customHeightMm: 420,
      bleedMm: 3,
      safeMarginMm: 6,
      targetDpi: 300,
      sourceWidthPx: 3579,
      sourceHeightPx: 5031,
      tacLimitPct: 320,
      gcrStrengthPct: 75,
      applyTacLimit: true,
      viewMode: "composite_proof",
      showCropMarks: true,
      showSafeZone: true,
      spotCheckHex: "#6899B8",
    },
    patches: FOGRA39_PATCHES,
  },
  {
    id: "vivid_gamut_stress",
    label: "高彩度色域外チェック",
    summary: "蛍光青・緑・マゼンタ・4色黒・低DPI",
    config: {
      sampleId: "vivid_gamut_stress",
      jobLabel: "高彩度色域外検査",
      profileId: "swop_v2",
      paperSize: "postcard",
      customWidthMm: 100,
      customHeightMm: 148,
      bleedMm: 3,
      safeMarginMm: 4,
      targetDpi: 350,
      sourceWidthPx: 1050,
      sourceHeightPx: 1525,
      tacLimitPct: 260,
      gcrStrengthPct: 20,
      applyTacLimit: false,
      viewMode: "gamut_warning",
      showCropMarks: true,
      showSafeZone: true,
      spotCheckHex: "#00FF44",
    },
    patches: VIVID_STRESS_PATCHES,
  },
]);

// =============================================================================
// Numeric / String Normalization & Guards
// =============================================================================

export function normalizeZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

export function normalizeFinite(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const num = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(num)) {
    const safeFb = Number.isFinite(fallback) ? fallback : min;
    return normalizeZero(Math.min(max, Math.max(min, safeFb)));
  }
  return normalizeZero(Math.min(max, Math.max(min, num)));
}

export function normalizeInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = normalizeFinite(value, fallback, min, max);
  return normalizeZero(Math.min(max, Math.max(min, Math.round(num))));
}

export function normalizeRound(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return normalizeZero(Math.round(value * factor) / factor);
}

export function hasControlOrLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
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

export function validateJobLabel(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "作業ラベルは文字列である必要があります。" };
  }
  // Reject control characters and lone surrogates BEFORE trim()!
  if (hasControlOrLoneSurrogate(raw)) {
    return { ok: false, error: "作業ラベルに制御文字や不正な文字は使用できません。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "作業ラベルを入力してください。" };
  }
  if (Array.from(trimmed).length > PRINT_LABEL_MAX_CHARS) {
    return {
      ok: false,
      error: `作業ラベルは ${PRINT_LABEL_MAX_CHARS} 文字以内で入力してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (hasControlOrLoneSurrogate(raw)) return null;
  const trimmed = raw.trim();
  const match = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (!match) return null;
  return `#${match[1].toUpperCase()}`;
}

export function hexToRgb(hex: string): RgbTuple {
  const norm = normalizeHexColor(hex) ?? "#808080";
  const r = Number.parseInt(norm.slice(1, 3), 16);
  const g = Number.parseInt(norm.slice(3, 5), 16);
  const b = Number.parseInt(norm.slice(5, 7), 16);
  return [r, g, b];
}

export function rgbToHex(rgb: RgbTuple): string {
  const clampByte = (v: number) =>
    Math.min(255, Math.max(0, Math.round(Number.isFinite(v) ? v : 0)));
  const toHex = (v: number) => clampByte(v).toString(16).toUpperCase().padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

export function isValidProfileId(raw: unknown): raw is PrintProfileId {
  return (
    raw === "japan_color_2001" || raw === "fogra39" || raw === "swop_v2" || raw === "newsprint_gray"
  );
}

export function isValidPaperSizeId(raw: unknown): raw is PrintPaperSizeId {
  return (
    raw === "A4" ||
    raw === "B5" ||
    raw === "A3" ||
    raw === "B2" ||
    raw === "postcard" ||
    raw === "custom"
  );
}

export function isValidTargetDpi(raw: unknown): raw is PrintTargetDpi {
  return raw === 150 || raw === 300 || raw === 350 || raw === 600;
}

export function isValidViewMode(raw: unknown): raw is PrintViewMode {
  return (
    raw === "composite_proof" ||
    raw === "plate_c" ||
    raw === "plate_m" ||
    raw === "plate_y" ||
    raw === "plate_k" ||
    raw === "tac_heatmap" ||
    raw === "gamut_warning"
  );
}

export function isValidSampleId(raw: unknown): raw is PrintSampleId {
  return (
    raw === "japan_color_magazine" ||
    raw === "doujin_b5_cover" ||
    raw === "poster_b2_coated" ||
    raw === "manga_mono_600" ||
    raw === "fogra39_offset" ||
    raw === "vivid_gamut_stress"
  );
}

export function getPrintProfileSpec(id: PrintProfileId): PrintProfileSpec {
  return PRINT_PROFILE_OPTIONS.find((p) => p.id === id) ?? PRINT_PROFILE_OPTIONS[0];
}

export function getPrintSampleSpec(id: PrintSampleId): PrintSampleSpec {
  return PRINT_SAMPLES.find((s) => s.id === id) ?? PRINT_SAMPLES[0];
}

export function resolveTrimDimensionsMm(
  config: Pick<PrintPreflightConfig, "paperSize" | "customWidthMm" | "customHeightMm">,
): {
  readonly trimWidthMm: number;
  readonly trimHeightMm: number;
} {
  if (config.paperSize === "custom") {
    return {
      trimWidthMm: normalizeFinite(
        config.customWidthMm,
        210,
        PRINT_PAPER_DIM_MIN,
        PRINT_PAPER_DIM_MAX,
      ),
      trimHeightMm: normalizeFinite(
        config.customHeightMm,
        297,
        PRINT_PAPER_DIM_MIN,
        PRINT_PAPER_DIM_MAX,
      ),
    };
  }
  const preset =
    PRINT_PAPER_SIZE_OPTIONS.find((o) => o.id === config.paperSize) ?? PRINT_PAPER_SIZE_OPTIONS[0];
  return { trimWidthMm: preset.widthMm, trimHeightMm: preset.heightMm };
}

export function clonePrintConfig(config: PrintPreflightConfig): PrintPreflightConfig {
  return {
    sampleId: config.sampleId,
    jobLabel: config.jobLabel,
    profileId: config.profileId,
    paperSize: config.paperSize,
    customWidthMm: normalizeZero(config.customWidthMm),
    customHeightMm: normalizeZero(config.customHeightMm),
    bleedMm: normalizeZero(config.bleedMm),
    safeMarginMm: normalizeZero(config.safeMarginMm),
    targetDpi: config.targetDpi,
    sourceWidthPx: normalizeZero(config.sourceWidthPx),
    sourceHeightPx: normalizeZero(config.sourceHeightPx),
    tacLimitPct: normalizeZero(config.tacLimitPct),
    gcrStrengthPct: normalizeZero(config.gcrStrengthPct),
    applyTacLimit: config.applyTacLimit,
    viewMode: config.viewMode,
    showCropMarks: config.showCropMarks,
    showSafeZone: config.showSafeZone,
    spotCheckHex: config.spotCheckHex,
  };
}

export function createDefaultPrintConfig(): PrintPreflightConfig {
  return clonePrintConfig(PRINT_SAMPLES[0].config);
}

export function arePrintConfigsEqual(a: PrintPreflightConfig, b: PrintPreflightConfig): boolean {
  return (
    a.sampleId === b.sampleId &&
    a.jobLabel === b.jobLabel &&
    a.profileId === b.profileId &&
    a.paperSize === b.paperSize &&
    normalizeZero(a.customWidthMm) === normalizeZero(b.customWidthMm) &&
    normalizeZero(a.customHeightMm) === normalizeZero(b.customHeightMm) &&
    normalizeZero(a.bleedMm) === normalizeZero(b.bleedMm) &&
    normalizeZero(a.safeMarginMm) === normalizeZero(b.safeMarginMm) &&
    a.targetDpi === b.targetDpi &&
    normalizeZero(a.sourceWidthPx) === normalizeZero(b.sourceWidthPx) &&
    normalizeZero(a.sourceHeightPx) === normalizeZero(b.sourceHeightPx) &&
    normalizeZero(a.tacLimitPct) === normalizeZero(b.tacLimitPct) &&
    normalizeZero(a.gcrStrengthPct) === normalizeZero(b.gcrStrengthPct) &&
    a.applyTacLimit === b.applyTacLimit &&
    a.viewMode === b.viewMode &&
    a.showCropMarks === b.showCropMarks &&
    a.showSafeZone === b.showSafeZone &&
    a.spotCheckHex === b.spotCheckHex
  );
}

export function applyProfileSwitchTacRule(
  _prevProfileId: PrintProfileId,
  nextProfileId: PrintProfileId,
  currentTacLimitPct: number,
): number {
  if (nextProfileId === "newsprint_gray") {
    return 100;
  }
  if (!Number.isFinite(currentTacLimitPct) || currentTacLimitPct < 240) {
    return getPrintProfileSpec(nextProfileId).defaultTacLimitPct;
  }
  return normalizeFinite(currentTacLimitPct, 300, PRINT_TAC_MIN, PRINT_TAC_MAX);
}

// =============================================================================
// Color Science: sRGB <-> Linear <-> CIELAB (D65) & HSV Saturation
// =============================================================================

function srgbByteToUnit(v: number): number {
  return Math.min(1, Math.max(0, (Number.isFinite(v) ? v : 0) / 255));
}

function srgbToLinear(u: number): number {
  return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4;
}

function rgbToLabD65(rgb: RgbTuple): readonly [number, number, number] {
  const r = srgbToLinear(srgbByteToUnit(rgb[0]));
  const g = srgbToLinear(srgbByteToUnit(rgb[1]));
  const b = srgbToLinear(srgbByteToUnit(rgb[2]));

  // sRGB D65 matrix
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = (0.2126729 * r + 0.7151522 * g + 0.072175 * b) / 1.0;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [
    normalizeZero(116 * fy - 16),
    normalizeZero(500 * (fx - fy)),
    normalizeZero(200 * (fy - fz)),
  ];
}

function deltaE76(
  labA: readonly [number, number, number],
  labB: readonly [number, number, number],
): number {
  const dl = labA[0] - labB[0];
  const da = labA[1] - labB[1];
  const db = labA[2] - labB[2];
  const dist = Math.hypot(dl, da, db);
  return Number.isFinite(dist) ? normalizeZero(dist) : 0;
}

function rgbHsvSaturation(rgb: RgbTuple): number {
  const r = srgbByteToUnit(rgb[0]);
  const g = srgbByteToUnit(rgb[1]);
  const b = srgbByteToUnit(rgb[2]);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max <= 1e-6) return 0;
  return normalizeZero((max - min) / max);
}

function applyDotGain(dUnit: number, dotGainPct: number): number {
  const d = Math.min(1, Math.max(0, dUnit));
  const gain = Math.min(0.4, Math.max(0, dotGainPct / 100));
  // Parabolic TVI midtone dot gain: zero at 0% and 100%, peaks at +dotGainPct at 50%
  return Math.min(1, Math.max(0, d + gain * 4 * d * (1 - d) * 0.55));
}

function evaluateNeugebauerProofRgb(
  cPct: number,
  mPct: number,
  yPct: number,
  kPct: number,
  profile: PrintProfileSpec,
  inputRgb: RgbTuple,
): RgbTuple {
  if (profile.isMonochrome) {
    const kEff = applyDotGain(kPct / 100, profile.dotGainPct * 0.25);
    const pw = profile.paperWhite;
    const pk = profile.corners.k;
    return [
      Math.round(pw[0] + (pk[0] - pw[0]) * kEff),
      Math.round(pw[1] + (pk[1] - pw[1]) * kEff),
      Math.round(pw[2] + (pk[2] - pw[2]) * kEff),
    ];
  }

  // Soft-proof model: RIP-calibrated midtone dot gain + physical 8-corner Neugebauer gamut
  const c = applyDotGain(cPct / 100, profile.dotGainPct * 0.14);
  const m = applyDotGain(mPct / 100, profile.dotGainPct * 0.14);
  const y = applyDotGain(yPct / 100, profile.dotGainPct * 0.14);
  const k = applyDotGain(kPct / 100, profile.dotGainPct * 0.14);

  const nw = (1 - c) * (1 - m) * (1 - y);
  const nc = c * (1 - m) * (1 - y);
  const nm = (1 - c) * m * (1 - y);
  const ny = (1 - c) * (1 - m) * y;
  const nmy = (1 - c) * m * y;
  const ncy = c * (1 - m) * y;
  const ncm = c * m * (1 - y);
  const ncmy = c * m * y;

  const co = profile.corners;
  const rCmy =
    nw * co.w[0] +
    nc * co.c[0] +
    nm * co.m[0] +
    ny * co.y[0] +
    nmy * co.my[0] +
    ncy * co.cy[0] +
    ncm * co.cm[0] +
    ncmy * co.cmy[0];
  const gCmy =
    nw * co.w[1] +
    nc * co.c[1] +
    nm * co.m[1] +
    ny * co.y[1] +
    nmy * co.my[1] +
    ncy * co.cy[1] +
    ncm * co.cm[1] +
    ncmy * co.cmy[1];
  const bCmy =
    nw * co.w[2] +
    nc * co.c[2] +
    nm * co.m[2] +
    ny * co.y[2] +
    nmy * co.my[2] +
    ncy * co.cy[2] +
    ncm * co.cm[2] +
    ncmy * co.cmy[2];

  const rInk = rCmy + (co.k[0] - rCmy) * k;
  const gInk = gCmy + (co.k[1] - gCmy) * k;
  const bInk = bCmy + (co.k[2] - bCmy) * k;

  // Color-managed (relative colorimetric ICC) adaptation:
  // Muted in-gamut tones retain accurate chromaticity near input sRGB,
  // while high-chroma out-of-gamut colors compress strongly toward the physical ink gamut corners.
  const inSat = rgbHsvSaturation(inputRgb);
  const gamutBlend = Math.min(1, Math.max(0.18, (inSat - 0.35) / 0.45));
  const r = inputRgb[0] + (rInk - inputRgb[0]) * gamutBlend;
  const g = inputRgb[1] + (gInk - inputRgb[1]) * gamutBlend;
  const b = inputRgb[2] + (bInk - inputRgb[2]) * gamutBlend;

  return [
    Math.min(255, Math.max(0, Math.round(r))),
    Math.min(255, Math.max(0, Math.round(g))),
    Math.min(255, Math.max(0, Math.round(b))),
  ];
}

// =============================================================================
// Real RGB <-> CMYK Soft-Proof & GCR/UCR + TAC Conversion
// =============================================================================

export interface ConvertRgbOptions {
  readonly profileId: PrintProfileId;
  readonly gcrStrengthPct: number;
  readonly tacLimitPct: number;
  readonly applyTacLimit: boolean;
  readonly isTextInk?: boolean;
}

export function convertRgbToCmykProof(
  rRaw: number,
  gRaw: number,
  bRaw: number,
  options: ConvertRgbOptions,
): CmykProofResult {
  const rByte = normalizeInt(rRaw, 128, 0, 255);
  const gByte = normalizeInt(gRaw, 128, 0, 255);
  const bByte = normalizeInt(bRaw, 128, 0, 255);
  const inputRgb: RgbTuple = [rByte, gByte, bByte];
  const inputHex = rgbToHex(inputRgb);

  const profile = getPrintProfileSpec(options.profileId);
  const gcr = normalizeFinite(options.gcrStrengthPct, 60, PRINT_GCR_MIN, PRINT_GCR_MAX) / 100;
  const tacLimitPct = normalizeFinite(
    options.tacLimitPct,
    profile.defaultTacLimitPct,
    PRINT_TAC_MIN,
    PRINT_TAC_MAX,
  );

  const r = rByte / 255;
  const g = gByte / 255;
  const b = bByte / 255;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  const isNeutral = chroma <= 0.025;
  const inputSat = rgbHsvSaturation(inputRgb);
  const inputLab = rgbToLabD65(inputRgb);

  let rawC = 0;
  let rawM = 0;
  let rawY = 0;
  let rawK = 0;

  if (profile.isMonochrome) {
    const linLum = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
    const perceptualGray =
      linLum <= 0.0031308 ? linLum * 12.92 : 1.055 * linLum ** (1 / 2.4) - 0.055;
    rawK = normalizeFinite((1 - perceptualGray) * 100, 0, 0, 100);
  } else if (rByte === 255 && gByte === 255 && bByte === 255) {
    // Pure white invariance: zero ink on all four plates
    rawC = 0;
    rawM = 0;
    rawY = 0;
    rawK = 0;
  } else {
    const c0 = 1 - r;
    const m0 = 1 - g;
    const y0 = 1 - b;
    const kBase = Math.min(c0, m0, y0);
    // Rich black shadow depth term ensures low-GCR deep shadows realistically exceed TAC 300%
    // while keeping K strictly increasing and (C+M+Y) / rawTotalInkPct strictly decreasing with GCR.
    const shadowBoost = kBase * kBase;
    const kRawUnit = kBase * gcr + (1 - gcr) * shadowBoost * 0.45;
    const cmyBaseReduction = kBase * gcr;

    rawC = normalizeFinite((c0 - cmyBaseReduction) * 100, 0, 0, 100);
    rawM = normalizeFinite((m0 - cmyBaseReduction) * 100, 0, 0, 100);
    rawY = normalizeFinite((y0 - cmyBaseReduction) * 100, 0, 0, 100);
    rawK = normalizeFinite(kRawUnit * 100, 0, 0, 100);
  }

  const rawTotalInkPct = normalizeZero(rawC + rawM + rawY + rawK);
  const rawTacExceeded = rawTotalInkPct > tacLimitPct + 1e-6;

  let c = rawC;
  let m = rawM;
  let y = rawY;
  let k = rawK;

  if (options.applyTacLimit && rawTotalInkPct > tacLimitPct) {
    if (k >= tacLimitPct) {
      k = tacLimitPct;
      c = 0;
      m = 0;
      y = 0;
    } else {
      const cmySum = c + m + y;
      const allowedCmy = Math.max(0, tacLimitPct - k);
      const scale = cmySum > 1e-6 ? allowedCmy / cmySum : 0;
      c = normalizeZero(c * scale);
      m = normalizeZero(m * scale);
      y = normalizeZero(y * scale);
    }
  }

  const totalInkPct = normalizeZero(c + m + y + k);
  const tacExceeded = totalInkPct > tacLimitPct + 1e-6;

  const proofRgb = evaluateNeugebauerProofRgb(c, m, y, k, profile, inputRgb);
  const proofHex = rgbToHex(proofRgb);
  const proofSat = rgbHsvSaturation(proofRgb);
  const proofLab = rgbToLabD65(proofRgb);
  const rawDelta = deltaE76(inputLab, proofLab);
  const dE = normalizeRound(rawDelta, 2);

  // Neutral grays / pure white / pure black never trigger false-positive out-of-gamut flags
  const outOfGamut = profile.isMonochrome
    ? chroma > 0.12
    : !isNeutral && dE > profile.gamutDeltaEThreshold;

  const isFourColorBlack =
    !profile.isMonochrome &&
    (options.isTextInk === true || inputLab[0] < 28) &&
    c >= 30 &&
    m >= 30 &&
    y >= 30 &&
    k >= 20;

  return {
    inputHex,
    proofHex,
    inputRgb,
    proofRgb,
    c: normalizeRound(c, 1),
    m: normalizeRound(m, 1),
    y: normalizeRound(y, 1),
    k: normalizeRound(k, 1),
    rawC: normalizeRound(rawC, 1),
    rawM: normalizeRound(rawM, 1),
    rawY: normalizeRound(rawY, 1),
    rawK: normalizeRound(rawK, 1),
    rawTotalInkPct: normalizeRound(rawTotalInkPct, 1),
    totalInkPct: normalizeRound(totalInkPct, 1),
    rawTacExceeded,
    tacExceeded,
    deltaE76: dE,
    inputSaturation: normalizeRound(inputSat, 3),
    proofSaturation: normalizeRound(proofSat, 3),
    outOfGamut,
    isFourColorBlack,
    lightnessL: normalizeRound(inputLab[0], 1),
  };
}

// =============================================================================
// Full Print Preflight Evaluator
// =============================================================================

export function evaluatePrintPreflight(config: PrintPreflightConfig): PrintPreflightEvaluation {
  const sample = getPrintSampleSpec(config.sampleId);
  const profile = getPrintProfileSpec(config.profileId);
  const { trimWidthMm, trimHeightMm } = resolveTrimDimensionsMm(config);
  const bleedMm = normalizeFinite(config.bleedMm, 3, PRINT_BLEED_MIN, PRINT_BLEED_MAX);
  const safeMarginMm = normalizeFinite(
    config.safeMarginMm,
    5,
    PRINT_SAFE_MARGIN_MIN,
    PRINT_SAFE_MARGIN_MAX,
  );
  const targetDpi = isValidTargetDpi(config.targetDpi) ? config.targetDpi : 350;
  const sourceWidthPx = normalizeInt(
    config.sourceWidthPx,
    2976,
    PRINT_SOURCE_PX_MIN,
    PRINT_SOURCE_PX_MAX,
  );
  const sourceHeightPx = normalizeInt(
    config.sourceHeightPx,
    4175,
    PRINT_SOURCE_PX_MIN,
    PRINT_SOURCE_PX_MAX,
  );
  const tacLimitPct = normalizeFinite(
    config.tacLimitPct,
    profile.defaultTacLimitPct,
    PRINT_TAC_MIN,
    PRINT_TAC_MAX,
  );
  const gcrStrengthPct = normalizeFinite(config.gcrStrengthPct, 60, PRINT_GCR_MIN, PRINT_GCR_MAX);

  const totalWidthMm = normalizeZero(trimWidthMm + 2 * bleedMm);
  const totalHeightMm = normalizeZero(trimHeightMm + 2 * bleedMm);
  const totalWidthInch = totalWidthMm / 25.4;
  const totalHeightInch = totalHeightMm / 25.4;
  const requiredWidthPx = Math.ceil(totalWidthInch * targetDpi);
  const requiredHeightPx = Math.ceil(totalHeightInch * targetDpi);
  const effectiveDpiX = totalWidthInch > 0 ? sourceWidthPx / totalWidthInch : 0;
  const effectiveDpiY = totalHeightInch > 0 ? sourceHeightPx / totalHeightInch : 0;
  const effectiveDpi = normalizeRound(Math.min(effectiveDpiX, effectiveDpiY), 1);
  const dpiShortfall = effectiveDpi < targetDpi - 0.5;

  const patches: PrintPatchEval[] = sample.patches.map((p) => {
    const rgb = hexToRgb(p.hex);
    const res = convertRgbToCmykProof(rgb[0], rgb[1], rgb[2], {
      profileId: profile.id,
      gcrStrengthPct,
      tacLimitPct,
      applyTacLimit: config.applyTacLimit,
      isTextInk: p.isTextInk,
    });
    return {
      ...res,
      id: p.id,
      label: p.label,
      isTextInk: p.isTextInk,
    };
  });

  const spotRgb = hexToRgb(config.spotCheckHex);
  const spotCheck = convertRgbToCmykProof(spotRgb[0], spotRgb[1], spotRgb[2], {
    profileId: profile.id,
    gcrStrengthPct,
    tacLimitPct,
    applyTacLimit: config.applyTacLimit,
    isTextInk: false,
  });

  const count = Math.max(1, patches.length);
  let sumC = 0;
  let sumM = 0;
  let sumY = 0;
  let sumK = 0;
  let sumTotal = 0;
  let maxC = 0;
  let maxM = 0;
  let maxY = 0;
  let maxK = 0;
  let rawMaxTotal = 0;
  let maxTotal = 0;
  let rawTacCount = 0;
  let effTacCount = 0;
  let oogCount = 0;
  let fourColorBlackCount = 0;
  let sumDeltaE = 0;
  let maxDeltaE = 0;

  for (const p of patches) {
    sumC += p.c;
    sumM += p.m;
    sumY += p.y;
    sumK += p.k;
    sumTotal += p.totalInkPct;
    if (p.c > maxC) maxC = p.c;
    if (p.m > maxM) maxM = p.m;
    if (p.y > maxY) maxY = p.y;
    if (p.k > maxK) maxK = p.k;
    if (p.rawTotalInkPct > rawMaxTotal) rawMaxTotal = p.rawTotalInkPct;
    if (p.totalInkPct > maxTotal) maxTotal = p.totalInkPct;
    if (p.rawTacExceeded) rawTacCount += 1;
    if (p.tacExceeded) effTacCount += 1;
    if (p.outOfGamut) oogCount += 1;
    if (p.isFourColorBlack) fourColorBlackCount += 1;
    sumDeltaE += p.deltaE76;
    if (p.deltaE76 > maxDeltaE) maxDeltaE = p.deltaE76;
  }

  const rawTacExceededAreaPct = normalizeRound((rawTacCount / count) * 100, 1);
  const effectiveTacExceededAreaPct = normalizeRound((effTacCount / count) * 100, 1);
  const outOfGamutPct = normalizeRound((oogCount / count) * 100, 1);
  const avgDeltaE76 = normalizeRound(sumDeltaE / count, 2);

  const issues: string[] = [];
  const warnings: string[] = [];

  if (effectiveDpi < targetDpi * 0.8) {
    issues.push(`実効解像度が大きく不足しています（${effectiveDpi}dpi / 目標 ${targetDpi}dpi）。`);
  } else if (dpiShortfall) {
    warnings.push(
      `実効解像度が目標を下回っています（${effectiveDpi}dpi / 目標 ${targetDpi}dpi）。`,
    );
  }

  if (bleedMm < 1) {
    issues.push(`塗り足しが不足しています（${bleedMm}mm / 推奨 3mm 以上）。`);
  } else if (bleedMm < 3) {
    warnings.push(`塗り足しが推奨値未満です（${bleedMm}mm / 推奨 3mm 以上）。`);
  }

  if (safeMarginMm * 2 >= Math.min(trimWidthMm, trimHeightMm)) {
    issues.push("安全余白が仕上寸法を超えています。");
  }

  if (!config.applyTacLimit && rawTacExceededAreaPct > 15) {
    issues.push(
      `総インキ量超過面積が危険水準です（${rawTacExceededAreaPct}% / 上限 ${tacLimitPct}%）。`,
    );
  } else if (effectiveTacExceededAreaPct > 0) {
    warnings.push(
      `総インキ量が上限を超えています（最大 ${normalizeRound(maxTotal, 1)}% / 上限 ${tacLimitPct}%）。`,
    );
  }

  if (outOfGamutPct > 15) {
    warnings.push(`色域外の色が多数含まれています（${outOfGamutPct}%）。`);
  }

  if (fourColorBlackCount > 0) {
    warnings.push(`4色黒の恐れがある文字・暗色パッチが ${fourColorBlackCount} 件あります。`);
  }

  const status: PrintPreflightStatus =
    issues.length > 0 ? "fail" : warnings.length > 0 ? "warn" : "pass";

  return {
    profile,
    patches,
    spotCheck,
    metrics: {
      trimWidthMm: normalizeRound(trimWidthMm, 1),
      trimHeightMm: normalizeRound(trimHeightMm, 1),
      totalWidthMm: normalizeRound(totalWidthMm, 1),
      totalHeightMm: normalizeRound(totalHeightMm, 1),
      requiredWidthPx,
      requiredHeightPx,
      effectiveDpiX: normalizeRound(effectiveDpiX, 1),
      effectiveDpiY: normalizeRound(effectiveDpiY, 1),
      effectiveDpi,
      dpiShortfall,
      rawMaxTotalInkPct: normalizeRound(rawMaxTotal, 1),
      maxTotalInkPct: normalizeRound(maxTotal, 1),
      rawTacExceededAreaPct,
      effectiveTacExceededAreaPct,
      outOfGamutPct,
      fourColorBlackCount,
      avgDeltaE76,
      maxDeltaE76: normalizeRound(maxDeltaE, 2),
      plateStats: {
        c: { avgPct: normalizeRound(sumC / count, 1), maxPct: normalizeRound(maxC, 1) },
        m: { avgPct: normalizeRound(sumM / count, 1), maxPct: normalizeRound(maxM, 1) },
        y: { avgPct: normalizeRound(sumY / count, 1), maxPct: normalizeRound(maxY, 1) },
        k: { avgPct: normalizeRound(sumK / count, 1), maxPct: normalizeRound(maxK, 1) },
        total: {
          avgPct: normalizeRound(sumTotal / count, 1),
          maxPct: normalizeRound(maxTotal, 1),
        },
      },
      status,
      issues,
      warnings,
    },
  };
}

// =============================================================================
// View Mode Patch Color Resolution (used by live SVG & exported SVG)
// =============================================================================

export interface PatchVisualCell {
  readonly fillHex: string;
  readonly strokeHex: string;
  readonly badgeText: string;
  readonly alertMark: boolean;
}

export function resolvePatchVisualHex(
  patch: PrintPatchEval,
  viewMode: PrintViewMode,
  tacLimitPct: number,
): PatchVisualCell {
  const toPlateRgb = (pct: number, ink: RgbTuple): string => {
    const t = Math.min(1, Math.max(0, pct / 100));
    return rgbToHex([
      Math.round(248 + (ink[0] - 248) * t),
      Math.round(248 + (ink[1] - 248) * t),
      Math.round(248 + (ink[2] - 248) * t),
    ]);
  };

  switch (viewMode) {
    case "plate_c":
      return {
        fillHex: toPlateRgb(patch.c, [0, 159, 232]),
        strokeHex: "#4B5563",
        badgeText: `${Math.round(patch.c)}%`,
        alertMark: false,
      };
    case "plate_m":
      return {
        fillHex: toPlateRgb(patch.m, [228, 0, 127]),
        strokeHex: "#4B5563",
        badgeText: `${Math.round(patch.m)}%`,
        alertMark: false,
      };
    case "plate_y":
      return {
        fillHex: toPlateRgb(patch.y, [242, 204, 0]),
        strokeHex: "#4B5563",
        badgeText: `${Math.round(patch.y)}%`,
        alertMark: false,
      };
    case "plate_k":
      return {
        fillHex: toPlateRgb(patch.k, [24, 24, 28]),
        strokeHex: "#4B5563",
        badgeText: `${Math.round(patch.k)}%`,
        alertMark: false,
      };
    case "tac_heatmap": {
      const ratio = patch.rawTotalInkPct / Math.max(100, tacLimitPct);
      if (patch.rawTotalInkPct > tacLimitPct + 1e-6) {
        return {
          fillHex: "#DC2626",
          strokeHex: "#FECACA",
          badgeText: `${Math.round(patch.rawTotalInkPct)}%`,
          alertMark: true,
        };
      }
      if (ratio >= 0.85) {
        return {
          fillHex: "#D97706",
          strokeHex: "#FDE68A",
          badgeText: `${Math.round(patch.rawTotalInkPct)}%`,
          alertMark: false,
        };
      }
      if (ratio >= 0.5) {
        return {
          fillHex: "#0D9488",
          strokeHex: "#99F6E4",
          badgeText: `${Math.round(patch.rawTotalInkPct)}%`,
          alertMark: false,
        };
      }
      return {
        fillHex: "#2563EB",
        strokeHex: "#BFDBFE",
        badgeText: `${Math.round(patch.rawTotalInkPct)}%`,
        alertMark: false,
      };
    }
    case "gamut_warning": {
      if (patch.outOfGamut) {
        return {
          fillHex: "#EC4899",
          strokeHex: "#FDE047",
          badgeText: `Δ${Math.round(patch.deltaE76)}`,
          alertMark: true,
        };
      }
      return {
        fillHex: patch.proofHex,
        strokeHex: "#4B5563",
        badgeText: "OK",
        alertMark: false,
      };
    }
    default:
      return {
        fillHex: patch.proofHex,
        strokeHex: patch.isFourColorBlack ? "#F59E0B" : "#4B5563",
        badgeText: patch.isFourColorBlack ? "4色黒" : "",
        alertMark: patch.isFourColorBlack,
      };
  }
}

export function buildPlateLayoutGeometry(config: PrintPreflightConfig): {
  readonly viewWidth: number;
  readonly viewHeight: number;
  readonly bleedRect: { x: number; y: number; w: number; h: number };
  readonly trimRect: { x: number; y: number; w: number; h: number };
  readonly safeRect: { x: number; y: number; w: number; h: number };
  readonly gridRect: { x: number; y: number; w: number; h: number };
} {
  const { trimWidthMm, trimHeightMm } = resolveTrimDimensionsMm(config);
  const bleedMm = normalizeFinite(config.bleedMm, 3, PRINT_BLEED_MIN, PRINT_BLEED_MAX);
  const safeMm = normalizeFinite(
    config.safeMarginMm,
    5,
    PRINT_SAFE_MARGIN_MIN,
    PRINT_SAFE_MARGIN_MAX,
  );
  const totalW = Math.max(10, trimWidthMm + 2 * bleedMm);
  const totalH = Math.max(10, trimHeightMm + 2 * bleedMm);

  const availW = PRINT_PROOF_SVG_WIDTH - 48;
  const availH = PRINT_PROOF_SVG_HEIGHT - 44;
  const scale = Math.min(availW / totalW, availH / totalH);

  const bW = totalW * scale;
  const bH = totalH * scale;
  const bX = (PRINT_PROOF_SVG_WIDTH - bW) / 2;
  const bY = (PRINT_PROOF_SVG_HEIGHT - bH) / 2;

  const bleedPx = bleedMm * scale;
  const tX = bX + bleedPx;
  const tY = bY + bleedPx;
  const tW = Math.max(4, bW - 2 * bleedPx);
  const tH = Math.max(4, bH - 2 * bleedPx);

  const rawSafePx = safeMm * scale;
  const clampedSafePx = Math.min(rawSafePx, Math.max(0, Math.min(tW, tH) / 2 - 2));
  const sX = tX + clampedSafePx;
  const sY = tY + clampedSafePx;
  const sW = Math.max(2, tW - 2 * clampedSafePx);
  const sH = Math.max(2, tH - 2 * clampedSafePx);

  const gPad = 4;
  return {
    viewWidth: PRINT_PROOF_SVG_WIDTH,
    viewHeight: PRINT_PROOF_SVG_HEIGHT,
    bleedRect: { x: bX, y: bY, w: bW, h: bH },
    trimRect: { x: tX, y: tY, w: tW, h: tH },
    safeRect: { x: sX, y: sY, w: sW, h: sH },
    gridRect: {
      x: sX + gPad,
      y: sY + gPad,
      w: Math.max(8, sW - gPad * 2),
      h: Math.max(8, sH - gPad * 2),
    },
  };
}

// =============================================================================
// Strict UTF-8 Byte Measurement & Pre-Parse JSON Scanner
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
 * Strict pre-parse JSON scanner:
 * - Enforces UTF-8 byte budget BEFORE any BOM handling (BOM 3B counts toward limit!)
 * - Depth increments on container entry only (depth 16 with leaf succeeds; 17 rejects)
 * - Rejects object-key short escapes (\b, \f, \n, \r, \t)
 * - Rejects 0x00..0x1F, 0x7F..0x9F, and 0xFEFF in raw text and decoded strings/keys
 * - Rejects raw and \uXXXX lone surrogates
 * - Rejects duplicate decoded keys, polluted keys 6, and __quarantined (unless internal storage)
 * - Rejects 1e309 / -1e309 overflows, trailing garbage, trailing commas, node overflow
 */
export function scanAndParseStrictJson(raw: string, limits: JsonScanLimits): StrictJsonParseResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSONデータは文字列である必要があります。" };
  }
  if (raw.length === 0) {
    return { ok: false, error: "JSONデータが空です。" };
  }
  // Check UTF-8 byte size BEFORE any BOM stripping (BOM 3B counts toward limit)
  const utf8Bytes = measureUtf8Bytes(raw);
  if (utf8Bytes > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSONサイズが上限（${limits.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  // Strip a SINGLE leading UTF-8 BOM only; reject BOM-only or any second/embedded BOM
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
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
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
          if (isPollutedKey(decoded)) {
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

  // Iterative stack-safe descent to prevent stack overflow on hostile inputs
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

  function parseSingleValue(): { ok: true; pushed: boolean } | { ok: false; error: string } {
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
      const obj: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      stack.push({
        kind: "object",
        obj,
        seenKeys: new Set(),
        pendingKey: null,
        expectValue: false,
        expectCommaOrEnd: false,
        first: true,
      });
      return { ok: true, pushed: true };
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
      return { ok: true, pushed: true };
    }

    if (ch === 0x22) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      const strRes = scanString(false);
      if (!strRes.ok) return strRes;
      attachValue(strRes.value);
      return { ok: true, pushed: false };
    }

    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      const numRes = scanNumber();
      if (!numRes.ok) return numRes;
      attachValue(numRes.value);
      return { ok: true, pushed: false };
    }

    if (scanSrc.startsWith("true", pos)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 4;
      attachValue(true);
      return { ok: true, pushed: false };
    }
    if (scanSrc.startsWith("false", pos)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 5;
      attachValue(false);
      return { ok: true, pushed: false };
    }
    if (scanSrc.startsWith("null", pos)) {
      const err = bumpNode();
      if (err) return { ok: false, error: err };
      pos += 4;
      attachValue(null);
      return { ok: true, pushed: false };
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
  "profileId",
  "paperSize",
  "customWidthMm",
  "customHeightMm",
  "bleedMm",
  "safeMarginMm",
  "targetDpi",
  "sourceWidthPx",
  "sourceHeightPx",
  "tacLimitPct",
  "gcrStrengthPct",
  "applyTacLimit",
  "viewMode",
  "showCropMarks",
  "showSafeZone",
  "spotCheckHex",
]);

const ALLOWED_PACK_KEYS = new Set(["format", "schemaVersion", "scopeLabel", "config"]);

function assertFiniteInRange(
  raw: unknown,
  min: number,
  max: number,
  label: string,
  integerOnly = false,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, error: `${label}は有限な数値である必要があります。` };
  }
  if (integerOnly && !Number.isInteger(raw)) {
    return { ok: false, error: `${label}は整数である必要があります。` };
  }
  if (raw < min || raw > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(raw) };
}

export function validatePrintConfigStrict(
  raw: unknown,
):
  | { readonly ok: true; readonly config: PrintPreflightConfig }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "設定データはオブジェクト形式である必要があります。" };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `未知の設定キー「${key}」が含まれています。` };
    }
  }
  for (const reqKey of ALLOWED_CONFIG_KEYS) {
    if (!Object.hasOwn(raw, reqKey)) {
      return { ok: false, error: `必須の設定キー「${reqKey}」が不足しています。` };
    }
  }
  if (!isValidSampleId(raw.sampleId)) {
    return { ok: false, error: "未知の印刷規格見本IDです。" };
  }
  const labelRes = validateJobLabel(raw.jobLabel);
  if (!labelRes.ok) return labelRes;
  if (!isValidProfileId(raw.profileId)) {
    return { ok: false, error: "未知の印刷プロファイルIDです。" };
  }
  if (!isValidPaperSizeId(raw.paperSize)) {
    return { ok: false, error: "未知の仕上寸法プリセットです。" };
  }
  if (!isValidTargetDpi(raw.targetDpi)) {
    return { ok: false, error: "目標解像度は 150 / 300 / 350 / 600 dpi のいずれかです。" };
  }
  if (!isValidViewMode(raw.viewMode)) {
    return { ok: false, error: "未知の分版・検査表示モードです。" };
  }

  const customW = assertFiniteInRange(
    raw.customWidthMm,
    PRINT_PAPER_DIM_MIN,
    PRINT_PAPER_DIM_MAX,
    "カスタム幅(mm)",
  );
  if (!customW.ok) return customW;
  const customH = assertFiniteInRange(
    raw.customHeightMm,
    PRINT_PAPER_DIM_MIN,
    PRINT_PAPER_DIM_MAX,
    "カスタム高さ(mm)",
  );
  if (!customH.ok) return customH;
  const bleedMm = assertFiniteInRange(
    raw.bleedMm,
    PRINT_BLEED_MIN,
    PRINT_BLEED_MAX,
    "塗り足し(mm)",
  );
  if (!bleedMm.ok) return bleedMm;
  const safeMarginMm = assertFiniteInRange(
    raw.safeMarginMm,
    PRINT_SAFE_MARGIN_MIN,
    PRINT_SAFE_MARGIN_MAX,
    "安全余白(mm)",
  );
  if (!safeMarginMm.ok) return safeMarginMm;

  const { trimWidthMm, trimHeightMm } = resolveTrimDimensionsMm({
    paperSize: raw.paperSize,
    customWidthMm: customW.value,
    customHeightMm: customH.value,
  });
  if (safeMarginMm.value * 2 >= Math.min(trimWidthMm, trimHeightMm)) {
    return { ok: false, error: "安全余白の合計が仕上寸法の短辺以上になっています。" };
  }

  const sourceW = assertFiniteInRange(
    raw.sourceWidthPx,
    PRINT_SOURCE_PX_MIN,
    PRINT_SOURCE_PX_MAX,
    "原稿幅(px)",
    true,
  );
  if (!sourceW.ok) return sourceW;
  const sourceH = assertFiniteInRange(
    raw.sourceHeightPx,
    PRINT_SOURCE_PX_MIN,
    PRINT_SOURCE_PX_MAX,
    "原稿高さ(px)",
    true,
  );
  if (!sourceH.ok) return sourceH;
  const tacLimit = assertFiniteInRange(
    raw.tacLimitPct,
    PRINT_TAC_MIN,
    PRINT_TAC_MAX,
    "総インキ量上限(%)",
  );
  if (!tacLimit.ok) return tacLimit;
  const gcrStrength = assertFiniteInRange(
    raw.gcrStrengthPct,
    PRINT_GCR_MIN,
    PRINT_GCR_MAX,
    "GCR強度(%)",
  );
  if (!gcrStrength.ok) return gcrStrength;

  if (
    typeof raw.applyTacLimit !== "boolean" ||
    typeof raw.showCropMarks !== "boolean" ||
    typeof raw.showSafeZone !== "boolean"
  ) {
    return { ok: false, error: "フラグ項目は真偽値である必要があります。" };
  }

  const spotHex = normalizeHexColor(raw.spotCheckHex);
  if (!spotHex) {
    return { ok: false, error: "スポット確認色は #RRGGBB 形式で指定してください。" };
  }

  return {
    ok: true,
    config: {
      sampleId: raw.sampleId,
      jobLabel: labelRes.value,
      profileId: raw.profileId,
      paperSize: raw.paperSize,
      customWidthMm: customW.value,
      customHeightMm: customH.value,
      bleedMm: bleedMm.value,
      safeMarginMm: safeMarginMm.value,
      targetDpi: raw.targetDpi,
      sourceWidthPx: sourceW.value,
      sourceHeightPx: sourceH.value,
      tacLimitPct: tacLimit.value,
      gcrStrengthPct: gcrStrength.value,
      applyTacLimit: raw.applyTacLimit,
      viewMode: raw.viewMode,
      showCropMarks: raw.showCropMarks,
      showSafeZone: raw.showSafeZone,
      spotCheckHex: spotHex,
    },
  };
}

export function importPrintPackJson(
  raw: string,
):
  | { readonly ok: true; readonly config: PrintPreflightConfig; readonly scopeLabel: string }
  | { readonly ok: false; readonly error: string } {
  const parsed = scanAndParseStrictJson(raw, {
    maxUtf8Bytes: PRINT_SINGLE_MAX_UTF8_BYTES,
    maxNodes: PRINT_SINGLE_MAX_NODES,
    maxDepth: PRINT_MAX_DEPTH,
    allowQuarantinedKey: false,
  });
  if (!parsed.ok) return parsed;
  if (!isPlainRecord(parsed.value)) {
    return { ok: false, error: "パックデータはJSONオブジェクトである必要があります。" };
  }
  const root = parsed.value;
  for (const key of Object.keys(root)) {
    if (!ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知のパックキー「${key}」が含まれています。` };
    }
  }
  if (!Object.hasOwn(root, "format") || root.format !== PRINT_PREFLIGHT_FORMAT) {
    return { ok: false, error: "対応していない設定パック形式です。" };
  }
  if (
    !Object.hasOwn(root, "schemaVersion") ||
    root.schemaVersion !== PRINT_PREFLIGHT_SCHEMA_VERSION
  ) {
    return { ok: false, error: "対応していないスキーマバージョンです。" };
  }
  const scopeLabelRaw = Object.hasOwn(root, "scopeLabel") ? root.scopeLabel : "";
  if (typeof scopeLabelRaw !== "string" || hasControlOrLoneSurrogate(scopeLabelRaw)) {
    return { ok: false, error: "scopeLabel に不正な文字が含まれています。" };
  }
  if (!Object.hasOwn(root, "config")) {
    return { ok: false, error: "config 項目が不足しています。" };
  }
  const cfgRes = validatePrintConfigStrict(root.config);
  if (!cfgRes.ok) return cfgRes;
  return { ok: true, config: cfgRes.config, scopeLabel: scopeLabelRaw };
}

// =============================================================================
// Hardened 4-Format Exporters (JSON / CSV / Markdown / SVG)
// =============================================================================

const LOCAL_PATH_SINGLE_PASS_RE =
  /(https?:\/\/[^\s"'<>|)\]]+)|file:\/\/(?:localhost)?\/[^\s"'<>|)\]]*|\/(?:Users|home)\/[^\s"'<>|)\]]+|[A-Za-z]:[\\/][^\s"'<>|)\]]*/gi;

const PURE_NEGATIVE_NUM_RE = /^-(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function stripLocalPaths(input: string): string {
  return input.replace(LOCAL_PATH_SINGLE_PASS_RE, (_match, httpUrl?: string) => {
    if (httpUrl) return httpUrl;
    return "[パス非表示]";
  });
}

function isCsvInvisibleOrControlCode(code: number): boolean {
  return (
    code <= 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x3000 ||
    (code >= 0x200b && code <= 0x200f) ||
    code === 0x2060 ||
    code === 0xfeff
  );
}

function stripLeadingInvisiblesPreservingTabCrLf(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // NEVER skip formula-triggering \t (0x09), \r (0x0d), or \n (0x0a)
    if (code === 0x09 || code === 0x0d || code === 0x0a) {
      break;
    }
    if (isCsvInvisibleOrControlCode(code) || /\s/.test(text[idx] ?? "")) {
      idx += 1;
    } else {
      break;
    }
  }
  return text.slice(idx);
}

function escapeCsvCell(raw: string | number): string {
  const strRaw =
    typeof raw === "number" ? (Number.isFinite(raw) ? String(normalizeZero(raw)) : "") : raw;
  const cleaned = stripLocalPaths(strRaw.replaceAll("\uFEFF", ""));
  let safe = cleaned;
  if (!PURE_NEGATIVE_NUM_RE.test(safe) && safe.length > 0) {
    const firstCode = safe.charCodeAt(0);
    if (firstCode === 0x09 || firstCode === 0x0d || firstCode === 0x0a) {
      safe = `'${safe}`;
    } else {
      const afterInv = stripLeadingInvisiblesPreservingTabCrLf(safe);
      const trigger = afterInv[0] ?? "";
      if (
        trigger === "=" ||
        trigger === "+" ||
        trigger === "-" ||
        trigger === "@" ||
        trigger === "\t" ||
        trigger === "\r" ||
        trigger === "\n" ||
        safe[0] === "=" ||
        safe[0] === "+" ||
        safe[0] === "-" ||
        safe[0] === "@"
      ) {
        safe = `'${safe}`;
      }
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
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function stripMdInvisiblesAndLoneSurrogates(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (isMdInvisibleCode(code)) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input.slice(i, i + 2);
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += input[i];
  }
  return out;
}

const MD_ENTITY_RE = /&(amp|tab|newline|nbsp|colon);|&#x([0-9a-f]+);?|&#([0-9]+);?/gi;
const DANGEROUS_SCHEME_NON_G_RE = /(?:javascript|vbscript|data|file):/i;
const MD_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  colon: ":",
});

function decodeAndStripForSchemeCheck(input: string): {
  readonly ok: boolean;
  readonly collapsed: string;
} {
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
    if (DANGEROUS_SCHEME_NON_G_RE.test(stripped)) {
      return { ok: false, collapsed: stripped };
    }
    if (stripped === current) {
      converged = true;
      current = stripped;
      break;
    }
    current = stripped;
  }
  if (!converged) {
    return { ok: false, collapsed: current };
  }
  return { ok: true, collapsed: current };
}

function escapeMarkdownText(raw: string): string {
  // 1) Strip local paths BEFORE entity decode / scheme check
  const pathClean = stripLocalPaths(raw.replaceAll("\uFEFF", ""));
  // 2) Iterative entity decode + invisible & lone-surrogate stripping (max 8 passes, fail-closed)
  const check = decodeAndStripForSchemeCheck(pathClean);
  if (!check.ok) {
    return "[危険スキーム遮断]";
  }
  // 3) Neutralize newlines & lone surrogates
  const flat = stripXmlControls(pathClean).replace(/\r?\n/g, " ");
  // 4) Single-pass escape preserving internal markers without double-escaping
  const escaped = flat.replace(
    /(\[パス非表示\]|\[危険スキーム遮断\])|([\\|<>[\]()`*_])/g,
    (_m, marker?: string, ch?: string) => (marker ? marker : `\\${ch ?? ""}`),
  );
  // 5) Final re-check after escaping
  const finalCheck = decodeAndStripForSchemeCheck(escaped);
  if (!finalCheck.ok) {
    return "[危険スキーム遮断]";
  }
  return escaped;
}

function formatMetricOrDash(value: number, suffix = "", digits = 1): string {
  if (!Number.isFinite(value)) return "—";
  return `${normalizeZero(value).toFixed(digits)}${suffix}`;
}

function stripXmlControls(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xfeff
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
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += raw[i];
  }
  return out;
}

function escapeXml(raw: string): string {
  return stripXmlControls(stripLocalPaths(raw))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function statusLabel(status: PrintPreflightStatus): string {
  if (status === "pass") return "合格";
  if (status === "warn") return "警告";
  return "不合格";
}

function viewModeLabel(mode: PrintViewMode): string {
  return PRINT_VIEW_MODE_OPTIONS.find((o) => o.id === mode)?.label ?? mode;
}

export function exportPrintPreflightJson(config: PrintPreflightConfig, scopeLabel: string): string {
  const safeScope = stripLocalPaths(stripXmlControls(scopeLabel));
  const safeConfig = clonePrintConfig(config);
  return JSON.stringify(
    {
      format: PRINT_PREFLIGHT_FORMAT,
      schemaVersion: PRINT_PREFLIGHT_SCHEMA_VERSION,
      scopeLabel: safeScope,
      config: safeConfig,
    },
    null,
    2,
  );
}

export function exportPrintPreflightCsv(config: PrintPreflightConfig, scopeLabel: string): string {
  const ev = evaluatePrintPreflight(config);
  const header = [
    "scope",
    "job_label",
    "profile",
    "paper_size",
    "trim_mm",
    "bleed_mm",
    "target_dpi",
    "effective_dpi",
    "status",
    "tac_limit_pct",
    "gcr_pct",
    "apply_tac_limit",
    "patch_id",
    "patch_label",
    "input_hex",
    "proof_hex",
    "c_pct",
    "m_pct",
    "y_pct",
    "k_pct",
    "raw_total_ink_pct",
    "total_ink_pct",
    "delta_e76",
    "out_of_gamut",
    "four_color_black",
  ].join(",");

  const trimSpec = `${ev.metrics.trimWidthMm}x${ev.metrics.trimHeightMm}`;
  const rows = ev.patches.map((p) =>
    [
      escapeCsvCell(scopeLabel),
      escapeCsvCell(config.jobLabel),
      escapeCsvCell(ev.profile.label),
      escapeCsvCell(config.paperSize),
      escapeCsvCell(trimSpec),
      escapeCsvCell(config.bleedMm),
      escapeCsvCell(config.targetDpi),
      escapeCsvCell(ev.metrics.effectiveDpi),
      escapeCsvCell(statusLabel(ev.metrics.status)),
      escapeCsvCell(config.tacLimitPct),
      escapeCsvCell(config.gcrStrengthPct),
      escapeCsvCell(config.applyTacLimit ? "true" : "false"),
      escapeCsvCell(p.id),
      escapeCsvCell(p.label),
      escapeCsvCell(p.inputHex),
      escapeCsvCell(p.proofHex),
      escapeCsvCell(p.c),
      escapeCsvCell(p.m),
      escapeCsvCell(p.y),
      escapeCsvCell(p.k),
      escapeCsvCell(p.rawTotalInkPct),
      escapeCsvCell(p.totalInkPct),
      escapeCsvCell(p.deltaE76),
      escapeCsvCell(p.outOfGamut ? "true" : "false"),
      escapeCsvCell(p.isFourColorBlack ? "true" : "false"),
    ].join(","),
  );

  // Exactly one leading BOM
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function exportPrintPreflightMarkdown(
  config: PrintPreflightConfig,
  scopeLabel: string,
): string {
  const ev = evaluatePrintPreflight(config);
  const m = ev.metrics;
  const lines: string[] = [
    `# 印刷CMYKプルーフ・入稿プリフライト仕様書 (${escapeMarkdownText(scopeLabel)})`,
    "",
    `- 作業ラベル: ${escapeMarkdownText(config.jobLabel)}`,
    `- 印刷プロファイル: ${escapeMarkdownText(ev.profile.label)}`,
    `- 仕上寸法: ${formatMetricOrDash(m.trimWidthMm, " mm", 1)} × ${formatMetricOrDash(m.trimHeightMm, " mm", 1)}（塗り足し ${formatMetricOrDash(config.bleedMm, " mm", 1)}／安全余白 ${formatMetricOrDash(config.safeMarginMm, " mm", 1)}）`,
    `- 必要総画素数: ${Number.isFinite(m.requiredWidthPx) ? m.requiredWidthPx : "—"} × ${Number.isFinite(m.requiredHeightPx) ? m.requiredHeightPx : "—"} px`,
    `- 原稿画素数: ${Number.isFinite(config.sourceWidthPx) ? config.sourceWidthPx : "—"} × ${Number.isFinite(config.sourceHeightPx) ? config.sourceHeightPx : "—"} px`,
    `- 実効解像度: ${formatMetricOrDash(m.effectiveDpi, " dpi", 1)}（目標 ${formatMetricOrDash(config.targetDpi, " dpi", 0)}）`,
    `- 総インキ量上限 (TAC): ${formatMetricOrDash(config.tacLimitPct, "%", 0)} / GCR強度: ${formatMetricOrDash(config.gcrStrengthPct, "%", 0)} / TAC制限: ${config.applyTacLimit ? "有効" : "無効"}`,
    `- 潜在最大総インキ量: ${formatMetricOrDash(m.rawMaxTotalInkPct, "%", 1)}（超過面積 ${formatMetricOrDash(m.rawTacExceededAreaPct, "%", 1)}）`,
    `- 実効最大総インキ量: ${formatMetricOrDash(m.maxTotalInkPct, "%", 1)}（超過面積 ${formatMetricOrDash(m.effectiveTacExceededAreaPct, "%", 1)}）`,
    `- 色域外率: ${formatMetricOrDash(m.outOfGamutPct, "%", 1)} / 平均ΔE76: ${formatMetricOrDash(m.avgDeltaE76, "", 2)} / 最大ΔE76: ${formatMetricOrDash(m.maxDeltaE76, "", 2)}`,
    `- 4色黒警告件数: ${Number.isFinite(m.fourColorBlackCount) ? m.fourColorBlackCount : "—"} 件`,
    `- 入稿合否判定: ${escapeMarkdownText(statusLabel(m.status))}`,
    `- 表示モード: ${escapeMarkdownText(viewModeLabel(config.viewMode))}`,
    "",
    "| パッチ | 元RGB | プルーフ | C | M | Y | K | 潜在TAC | 実効TAC | ΔE76 | 色域外 | 4色黒 |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: | :---: |",
  ];

  for (const p of ev.patches) {
    lines.push(
      `| ${escapeMarkdownText(p.label)} | ${escapeMarkdownText(p.inputHex)} | ${escapeMarkdownText(p.proofHex)} | ${formatMetricOrDash(p.c, "%", 1)} | ${formatMetricOrDash(p.m, "%", 1)} | ${formatMetricOrDash(p.y, "%", 1)} | ${formatMetricOrDash(p.k, "%", 1)} | ${formatMetricOrDash(p.rawTotalInkPct, "%", 1)} | ${formatMetricOrDash(p.totalInkPct, "%", 1)} | ${formatMetricOrDash(p.deltaE76, "", 2)} | ${p.outOfGamut ? "外" : "内"} | ${p.isFourColorBlack ? "注意" : "—"} |`,
    );
  }
  return lines.join("\n");
}

/**
 * Exports registration-mark + bleed + trim + safe-margin + separation proof SVG
 * with ALL colors strictly resolved to HEX (zero var(--, rgba(, url(, clipPath, href).
 */
export function exportPrintPreflightSvg(config: PrintPreflightConfig, scopeLabel: string): string {
  const ev = evaluatePrintPreflight(config);
  const geo = buildPlateLayoutGeometry(config);
  const vw = Math.max(10, Math.round(geo.viewWidth));
  const vh = Math.max(10, Math.round(geo.viewHeight));
  const b = geo.bleedRect;
  const t = geo.trimRect;
  const s = geo.safeRect;
  const g = geo.gridRect;

  const cols = 4;
  const rows = 4;
  const cellW = g.w / cols;
  const cellH = g.h / rows;

  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="0 0 ${vw} ${vh}" data-view-mode="${escapeXml(config.viewMode)}">`,
    `<title>${escapeXml(`印刷CMYKプルーフ・トンボ図 ${scopeLabel} ${config.jobLabel}`)}</title>`,
    `<rect x="0" y="0" width="${vw}" height="${vh}" fill="#141518" />`,
    `<rect x="${b.x.toFixed(1)}" y="${b.y.toFixed(1)}" width="${b.w.toFixed(1)}" height="${b.h.toFixed(1)}" fill="${rgbToHex(ev.profile.paperWhite)}" stroke="#60A5FA" stroke-width="1" stroke-dasharray="4 3" />`,
  ];

  ev.patches.forEach((p, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const px = g.x + col * cellW + 1;
    const py = g.y + row * cellH + 1;
    const pw = Math.max(2, cellW - 2);
    const ph = Math.max(2, cellH - 2);
    const vis = resolvePatchVisualHex(p, config.viewMode, config.tacLimitPct);
    if (config.viewMode === "composite_proof") {
      const half = pw / 2;
      parts.push(
        `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${half.toFixed(1)}" height="${ph.toFixed(1)}" fill="${p.inputHex}" />`,
      );
      parts.push(
        `<rect x="${(px + half).toFixed(1)}" y="${py.toFixed(1)}" width="${half.toFixed(1)}" height="${ph.toFixed(1)}" fill="${p.proofHex}" />`,
      );
      parts.push(
        `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pw.toFixed(1)}" height="${ph.toFixed(1)}" fill="none" stroke="${vis.strokeHex}" stroke-width="${vis.alertMark ? "1.5" : "0.7"}" />`,
      );
    } else {
      parts.push(
        `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pw.toFixed(1)}" height="${ph.toFixed(1)}" fill="${vis.fillHex}" stroke="${vis.strokeHex}" stroke-width="${vis.alertMark ? "1.5" : "0.7"}" />`,
      );
    }
  });

  // Trim line
  parts.push(
    `<rect x="${t.x.toFixed(1)}" y="${t.y.toFixed(1)}" width="${t.w.toFixed(1)}" height="${t.h.toFixed(1)}" fill="none" stroke="#111827" stroke-width="1" />`,
  );
  if (config.showSafeZone) {
    parts.push(
      `<rect x="${s.x.toFixed(1)}" y="${s.y.toFixed(1)}" width="${s.w.toFixed(1)}" height="${s.h.toFixed(1)}" fill="none" stroke="#059669" stroke-width="0.9" stroke-dasharray="3 2" />`,
    );
  }

  // Japanese corner & center crop marks (トンボ)
  if (config.showCropMarks) {
    const mk = 10;
    const tx0 = t.x;
    const ty0 = t.y;
    const tx1 = t.x + t.w;
    const ty1 = t.y + t.h;
    const bx0 = b.x;
    const by0 = b.y;
    const bx1 = b.x + b.w;
    const by1 = b.y + b.h;
    const cx = (tx0 + tx1) / 2;
    const cy = (ty0 + ty1) / 2;
    const d = [
      // Corners (double-line tombow)
      `M ${bx0 - mk} ${ty0} H ${bx0}`,
      `M ${tx0} ${by0 - mk} V ${by0}`,
      `M ${bx1} ${ty0} H ${bx1 + mk}`,
      `M ${tx1} ${by0 - mk} V ${by0}`,
      `M ${bx0 - mk} ${ty1} H ${bx0}`,
      `M ${tx0} ${by1} V ${by1 + mk}`,
      `M ${bx1} ${ty1} H ${bx1 + mk}`,
      `M ${tx1} ${by1} V ${by1 + mk}`,
      // Center marks
      `M ${cx - 5} ${by0 - 6} H ${cx + 5}`,
      `M ${cx} ${by0 - 11} V ${by0 - 1}`,
      `M ${cx - 5} ${by1 + 6} H ${cx + 5}`,
      `M ${cx} ${by1 + 1} V ${by1 + 11}`,
      `M ${bx0 - 6} ${cy - 5} V ${cy + 5}`,
      `M ${bx0 - 11} ${cy} H ${bx0 - 1}`,
      `M ${bx1 + 6} ${cy - 5} V ${cy + 5}`,
      `M ${bx1 + 1} ${cy} H ${bx1 + 11}`,
    ].join(" ");
    parts.push(`<path d="${d}" fill="none" stroke="#E6E8EC" stroke-width="1" />`);
  }

  parts.push(
    `<text x="${vw / 2}" y="${vh - 6}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#CBD5E1">${escapeXml(`${ev.profile.shortLabel} / ${viewModeLabel(config.viewMode)} / TAC上限 ${formatMetricOrDash(config.tacLimitPct, "%", 0)} / ${statusLabel(ev.metrics.status)}`)}</text>`,
    `</svg>`,
  );
  return parts.join("\n");
}
