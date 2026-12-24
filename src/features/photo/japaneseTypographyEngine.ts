export const JTYPO_PACK_SCHEMA = "shitateya.japaneseTypography.v1";
export const JTYPO_STORAGE_SCHEMA = "shitateya.japaneseTypographyStorage.v1";
export const JTYPO_UNDO_LIMIT = 50;
export const JTYPO_MAX_TEXT_LEN = 4_000;
export const JTYPO_MAX_LABEL_LEN = 80;
export const JTYPO_MAX_IMPORT_BYTES = 1_048_576; // 1 MiB UTF-8
export const JTYPO_MAX_JSON_NODES = 10_000;
export const JTYPO_MAX_JSON_DEPTH = 16;
export const JTYPO_MAX_STORAGE_BYTES = 4 * 1024 * 1024; // 4 MiB UTF-8
export const JTYPO_MAX_STORAGE_NODES = 100_000;
export const JTYPO_MAX_STORAGE_DEPTH = 16;
export const JTYPO_CSV_BOM = "\uFEFF";

export const JTYPO_FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export const JTYPO_OPEN_BRACKETS = "「『（［｛〈《【";
export const JTYPO_CLOSE_BRACKETS = "」』）］｝〉》】";
export const JTYPO_PUNCTUATION = "。、，．";
export const JTYPO_KINSOKU_HEAD_CHARS = "。、，．」』）］｝〉》】！？ー々っゃゅょッャュョ";
export const JTYPO_KINSOKU_TAIL_CHARS = JTYPO_OPEN_BRACKETS;
export const JTYPO_HANGABLE_CHARS = `${JTYPO_PUNCTUATION}${JTYPO_CLOSE_BRACKETS}`;
export const JTYPO_VERTICAL_ROTATE_CHARS = "「」『』（）［］｛｝〈〉《》【】—―…〜～ー";
export const JTYPO_VERTICAL_PUNCT_OFFSET_CHARS = JTYPO_PUNCTUATION;

export type TypographyWritingMode = "vertical-rl" | "horizontal-tb";
export type RubyMode = "mono" | "group";
export type KinsokuMode = "push" | "hang" | "off";
export type TypographyPresetId =
  | "manga_bubble"
  | "anime_title"
  | "film_credits"
  | "ad_banner"
  | "youtube_thumb"
  | "vertical_narration";

export interface JapaneseTypographyConfig {
  readonly text: string;
  readonly label: string;
  readonly writingMode: TypographyWritingMode;
  readonly rubyMode: RubyMode;
  readonly rubySizeRatioPct: number; // 30..70
  readonly rubyOffsetPx: number; // -8..16
  readonly tateChuYokoEnabled: boolean;
  readonly tateChuYokoMaxDigits: 2 | 3;
  readonly yakumonoTightenPct: number; // 0..100
  readonly kinsokuMode: KinsokuMode;
  readonly trackingEm: number; // -0.2..0.6
  readonly lineHeightRatio: number; // 1.0..2.8
  readonly maxCharsPerLine: number; // 4..40
  readonly fontSizePx: number; // 14..96
  readonly showGuides: boolean;
  readonly foregroundColor: string;
  readonly accentColor: string;
  readonly backgroundColor: string;
  readonly presetId: TypographyPresetId | null;
}

export interface TypographyPresetDefinition {
  readonly id: TypographyPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly config: JapaneseTypographyConfig;
}

export interface RubyParseWarning {
  readonly code:
    | "nested_ruby"
    | "unclosed_ruby"
    | "empty_ruby"
    | "empty_base"
    | "invalid_tcy_explicit";
  readonly message: string;
  readonly offset: number;
}

export type TypographyToken =
  | {
      readonly kind: "char";
      readonly text: string;
      readonly isNewline?: boolean;
    }
  | {
      readonly kind: "ruby";
      readonly base: string;
      readonly ruby: string;
      readonly groupId: number;
    }
  | {
      readonly kind: "tcy";
      readonly text: string;
    };

export interface PositionedGlyph {
  readonly lineIndex: number;
  readonly colIndex: number;
  readonly glyph: string;
  readonly x: number;
  readonly y: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly rotationDeg: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly isTcy: boolean;
  readonly isHung: boolean;
  readonly rubyText: string | null;
  readonly rubyBaseSpan: number;
  readonly tightenBeforeEm: number;
  readonly tightenAfterEm: number;
}

export interface TypographyMetrics {
  readonly lineCount: number;
  readonly charCount: number;
  readonly rubyCount: number;
  readonly tcyCount: number;
  readonly yakumonoTightenCount: number;
  readonly kinsokuAdjustmentCount: number;
  readonly warningCount: number;
}

export interface TypographyLayoutResult {
  readonly writingMode: TypographyWritingMode;
  readonly glyphs: readonly PositionedGlyph[];
  readonly lines: readonly string[];
  readonly renderedPlainText: string;
  readonly viewBox: { readonly width: number; readonly height: number };
  readonly metrics: TypographyMetrics;
  readonly warnings: readonly RubyParseWarning[];
  readonly tokens: readonly TypographyToken[];
}

export interface TypographyPack {
  readonly schema: typeof JTYPO_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly config: JapaneseTypographyConfig;
}

export type ValidationResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export interface JsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantined?: boolean;
}

const VALID_WRITING_MODES = new Set<string>(["vertical-rl", "horizontal-tb"]);
const VALID_RUBY_MODES = new Set<string>(["mono", "group"]);
const VALID_KINSOKU_MODES = new Set<string>(["push", "hang", "off"]);
const VALID_PRESET_IDS = new Set<string>([
  "manga_bubble",
  "anime_title",
  "film_credits",
  "ad_banner",
  "youtube_thumb",
  "vertical_narration",
]);

const textEncoder = new TextEncoder();
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const KANJI_CHAR_RE = /[\p{Script=Han}々〆ヵヶ]/u;
const TCY_ALLOWED_RE = /^[0-9A-Za-z!?]+$/;

export function isForbiddenTypographyKey(key: string): boolean {
  return JTYPO_FORBIDDEN_KEYS.has(key);
}

export function normalizeTypographyProjectId(projectId?: string | null): string {
  if (typeof projectId !== "string") return "__default__";
  const trimmed = projectId.trim();
  return trimmed.length > 0 ? trimmed : "__default__";
}

export function createDefaultTypographyConfig(): JapaneseTypographyConfig {
  return {
    text: "「待ってくれ！」\n｜新世代《しんせだい》の第12話、\nついに開幕!!",
    label: "日本語組版ドキュメント",
    writingMode: "vertical-rl",
    rubyMode: "group",
    rubySizeRatioPct: 50,
    rubyOffsetPx: 2,
    tateChuYokoEnabled: true,
    tateChuYokoMaxDigits: 2,
    yakumonoTightenPct: 60,
    kinsokuMode: "push",
    trackingEm: 0.04,
    lineHeightRatio: 1.75,
    maxCharsPerLine: 10,
    fontSizePx: 28,
    showGuides: true,
    foregroundColor: "#f3f5f8",
    accentColor: "#6ba5ff",
    backgroundColor: "#141518",
    presetId: "manga_bubble",
  };
}

export const TYPOGRAPHY_NUMERIC_BOUNDS = {
  rubySizeRatioPct: { min: 30, max: 70, integer: true, label: "ルビサイズ比" },
  rubyOffsetPx: { min: -8, max: 16, integer: true, label: "ルビ間隔" },
  tateChuYokoMaxDigits: { min: 2, max: 3, integer: true, label: "縦中横最大桁数" },
  yakumonoTightenPct: { min: 0, max: 100, integer: true, label: "約物詰め強度" },
  trackingEm: { min: -0.2, max: 0.6, integer: false, label: "文字間" },
  lineHeightRatio: { min: 1.0, max: 2.8, integer: false, label: "行間倍率" },
  maxCharsPerLine: { min: 4, max: 40, integer: true, label: "1行文字数" },
  fontSizePx: { min: 14, max: 96, integer: true, label: "文字サイズ" },
} as const;

export type TypographyNumericField = keyof typeof TYPOGRAPHY_NUMERIC_BOUNDS;

export const JTYPO_PRESETS: readonly TypographyPresetDefinition[] = [
  {
    id: "manga_bubble",
    label: "漫画フキダシ縦組",
    shortLabel: "漫画フキダシ",
    description: "縦書き・約物詰め強め・縦中横有効のセリフ向け組版",
    config: createDefaultTypographyConfig(),
  },
  {
    id: "anime_title",
    label: "アニメ話数タイトル",
    shortLabel: "アニメ話数",
    description: "余白の効いた縦書き・グループルビ・強調配色",
    config: {
      text: "第12話\n「｜蒼天《そうてん》の｜境界《きょうかい》」\n最終決戦、前編!?",
      label: "アニメ話数タイトル",
      writingMode: "vertical-rl",
      rubyMode: "group",
      rubySizeRatioPct: 48,
      rubyOffsetPx: 4,
      tateChuYokoEnabled: true,
      tateChuYokoMaxDigits: 2,
      yakumonoTightenPct: 70,
      kinsokuMode: "push",
      trackingEm: 0.12,
      lineHeightRatio: 1.9,
      maxCharsPerLine: 11,
      fontSizePx: 32,
      showGuides: true,
      foregroundColor: "#f8fafc",
      accentColor: "#ebb65a",
      backgroundColor: "#141518",
      presetId: "anime_title",
    },
  },
  {
    id: "film_credits",
    label: "映画エンドロール",
    shortLabel: "映画ロール",
    description: "横書き・広めの字間と行間で整然と見せる字幕組版",
    config: {
      text: "監督　｜佐藤《さとう》　誠一\n脚本　｜高橋《たかはし》　由美\n撮影　｜中村《なかむら》　健太",
      label: "映画エンドロール",
      writingMode: "horizontal-tb",
      rubyMode: "mono",
      rubySizeRatioPct: 42,
      rubyOffsetPx: 3,
      tateChuYokoEnabled: false,
      tateChuYokoMaxDigits: 2,
      yakumonoTightenPct: 40,
      kinsokuMode: "hang",
      trackingEm: 0.18,
      lineHeightRatio: 2.1,
      maxCharsPerLine: 18,
      fontSizePx: 22,
      showGuides: false,
      foregroundColor: "#e6e8ec",
      accentColor: "#93c5fd",
      backgroundColor: "#101216",
      presetId: "film_credits",
    },
  },
  {
    id: "ad_banner",
    label: "求人・広告バナー見出し",
    shortLabel: "広告バナー",
    description: "横書き・引き締まった字間と強い約物詰めの見出し",
    config: {
      text: "【急募】｜未経験《みけいけん》歓迎！\n月給32万円〜・週休2日制",
      label: "求人・広告バナー見出し",
      writingMode: "horizontal-tb",
      rubyMode: "group",
      rubySizeRatioPct: 45,
      rubyOffsetPx: 1,
      tateChuYokoEnabled: false,
      tateChuYokoMaxDigits: 2,
      yakumonoTightenPct: 85,
      kinsokuMode: "push",
      trackingEm: -0.04,
      lineHeightRatio: 1.4,
      maxCharsPerLine: 16,
      fontSizePx: 30,
      showGuides: true,
      foregroundColor: "#fde68a",
      accentColor: "#6ee7b7",
      backgroundColor: "#1a2230",
      presetId: "ad_banner",
    },
  },
  {
    id: "youtube_thumb",
    label: "YouTube サムネ強勢",
    shortLabel: "サムネ強勢",
    description: "大文字・詰め強め・インパクト重視の横書きテロップ",
    config: {
      text: "衝撃の真実!!\n「｜99《きゅうじゅうきゅう》％が知らない」\nプロの組版術",
      label: "YouTube サムネ強勢",
      writingMode: "horizontal-tb",
      rubyMode: "group",
      rubySizeRatioPct: 40,
      rubyOffsetPx: 0,
      tateChuYokoEnabled: false,
      tateChuYokoMaxDigits: 2,
      yakumonoTightenPct: 95,
      kinsokuMode: "hang",
      trackingEm: -0.06,
      lineHeightRatio: 1.25,
      maxCharsPerLine: 12,
      fontSizePx: 38,
      showGuides: false,
      foregroundColor: "#ffffff",
      accentColor: "#e05a5a",
      backgroundColor: "#1c1f24",
      presetId: "youtube_thumb",
    },
  },
  {
    id: "vertical_narration",
    label: "縦書ナレーション",
    shortLabel: "縦ナレ",
    description: "読みやすい行間とモノルビ・ぶら下がり禁則の朗読組版",
    config: {
      text: "その日、｜雪《ゆき》は静かに\n町を包んでいた。\n——まだ、朝は来ない。",
      label: "縦書ナレーション",
      writingMode: "vertical-rl",
      rubyMode: "mono",
      rubySizeRatioPct: 52,
      rubyOffsetPx: 3,
      tateChuYokoEnabled: true,
      tateChuYokoMaxDigits: 2,
      yakumonoTightenPct: 50,
      kinsokuMode: "hang",
      trackingEm: 0.08,
      lineHeightRatio: 2.0,
      maxCharsPerLine: 12,
      fontSizePx: 26,
      showGuides: true,
      foregroundColor: "#f3f5f8",
      accentColor: "#7dd3fc",
      backgroundColor: "#141518",
      presetId: "vertical_narration",
    },
  },
];

export function cloneTypographyConfig(cfg: JapaneseTypographyConfig): JapaneseTypographyConfig {
  return { ...cfg };
}

export function applyTypographyPreset(presetId: TypographyPresetId): JapaneseTypographyConfig {
  const found = JTYPO_PRESETS.find((p) => p.id === presetId);
  return found ? cloneTypographyConfig(found.config) : createDefaultTypographyConfig();
}

export function areTypographyConfigsEqual(
  a: JapaneseTypographyConfig,
  b: JapaneseTypographyConfig,
): boolean {
  return (
    a.text === b.text &&
    a.label === b.label &&
    a.writingMode === b.writingMode &&
    a.rubyMode === b.rubyMode &&
    a.rubySizeRatioPct === b.rubySizeRatioPct &&
    a.rubyOffsetPx === b.rubyOffsetPx &&
    a.tateChuYokoEnabled === b.tateChuYokoEnabled &&
    a.tateChuYokoMaxDigits === b.tateChuYokoMaxDigits &&
    a.yakumonoTightenPct === b.yakumonoTightenPct &&
    a.kinsokuMode === b.kinsokuMode &&
    a.trackingEm === b.trackingEm &&
    a.lineHeightRatio === b.lineHeightRatio &&
    a.maxCharsPerLine === b.maxCharsPerLine &&
    a.fontSizePx === b.fontSizePx &&
    a.showGuides === b.showGuides &&
    a.foregroundColor === b.foregroundColor &&
    a.accentColor === b.accentColor &&
    a.backgroundColor === b.backgroundColor &&
    a.presetId === b.presetId
  );
}

export function resolveSafeHexColor(raw: string, fallback: string): string {
  const candidate = typeof raw === "string" ? raw.trim() : "";
  if (HEX_COLOR_RE.test(candidate)) return candidate.toLowerCase();
  return HEX_COLOR_RE.test(fallback) ? fallback.toLowerCase() : "#f3f5f8";
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true;
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function hasDisallowedTypographyControlChars(text: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x7f || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      return true;
    }
    if (code < 0x20) {
      if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) {
        continue;
      }
      return true;
    }
  }
  return false;
}

export function normalizeLineEndings(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function validateStrictTypographyText(
  raw: unknown,
  label: string,
  minLen: number,
  maxLen: number,
  allowNewlines: boolean,
): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: `${label}は文字列で指定してください。` };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: `${label}に不正な文字コード（孤立サロゲート）が含まれています。` };
  }
  if (hasDisallowedTypographyControlChars(raw, allowNewlines)) {
    return { ok: false, error: `${label}に使用できない制御文字が含まれています。` };
  }
  const normalized = allowNewlines ? normalizeLineEndings(raw) : raw;
  if (normalized.length < minLen) {
    return { ok: false, error: `${label}は ${minLen} 文字以上で入力してください。` };
  }
  if (normalized.length > maxLen) {
    return {
      ok: false,
      error: `${label}は ${maxLen} 文字以内で入力してください（現在 ${normalized.length} 文字）。`,
    };
  }
  return { ok: true, value: normalized };
}

export function validateTypographyNumericField(
  field: TypographyNumericField,
  rawValue: string | number,
): ValidationResult<number> {
  const spec = TYPOGRAPHY_NUMERIC_BOUNDS[field];
  if (typeof rawValue === "string" && rawValue.trim() === "") {
    return { ok: false, error: `${spec.label}を入力してください。` };
  }
  const num = typeof rawValue === "number" ? rawValue : Number(rawValue);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${spec.label}は有限な数値で入力してください。` };
  }
  if (spec.integer && !Number.isInteger(num)) {
    return { ok: false, error: `${spec.label}は整数で入力してください。` };
  }
  if (num < spec.min || num > spec.max) {
    return {
      ok: false,
      error: `${spec.label}は ${spec.min}〜${spec.max} の範囲で入力してください。`,
    };
  }
  return { ok: true, value: spec.integer ? num : Math.round(num * 100) / 100 };
}

export function validateTypographyConfig(raw: unknown): ValidationResult<JapaneseTypographyConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "組版設定の形式が不正です。" };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (isForbiddenTypographyKey(key)) {
      return { ok: false, error: "不正なキーが含まれています。" };
    }
  }

  const textRes = validateStrictTypographyText(obj.text, "本文", 0, JTYPO_MAX_TEXT_LEN, true);
  if (!textRes.ok) return textRes;
  const labelRes = validateStrictTypographyText(obj.label, "ラベル", 0, JTYPO_MAX_LABEL_LEN, false);
  if (!labelRes.ok) return labelRes;

  if (typeof obj.writingMode !== "string" || !VALID_WRITING_MODES.has(obj.writingMode)) {
    return { ok: false, error: "書字方向が不正です。" };
  }
  if (typeof obj.rubyMode !== "string" || !VALID_RUBY_MODES.has(obj.rubyMode)) {
    return { ok: false, error: "ルビ方式が不正です。" };
  }
  if (typeof obj.kinsokuMode !== "string" || !VALID_KINSOKU_MODES.has(obj.kinsokuMode)) {
    return { ok: false, error: "禁則処理モードが不正です。" };
  }
  if (typeof obj.tateChuYokoEnabled !== "boolean") {
    return { ok: false, error: "縦中横フラグが不正です。" };
  }
  if (typeof obj.showGuides !== "boolean") {
    return { ok: false, error: "ガイド表示フラグが不正です。" };
  }

  const ratioRes = validateTypographyNumericField(
    "rubySizeRatioPct",
    obj.rubySizeRatioPct as number,
  );
  if (!ratioRes.ok) return ratioRes;
  const offsetRes = validateTypographyNumericField("rubyOffsetPx", obj.rubyOffsetPx as number);
  if (!offsetRes.ok) return offsetRes;
  const tcyDigitsRes = validateTypographyNumericField(
    "tateChuYokoMaxDigits",
    obj.tateChuYokoMaxDigits as number,
  );
  if (!tcyDigitsRes.ok) return tcyDigitsRes;
  const tightenRes = validateTypographyNumericField(
    "yakumonoTightenPct",
    obj.yakumonoTightenPct as number,
  );
  if (!tightenRes.ok) return tightenRes;
  const trackingRes = validateTypographyNumericField("trackingEm", obj.trackingEm as number);
  if (!trackingRes.ok) return trackingRes;
  const lineHeightRes = validateTypographyNumericField(
    "lineHeightRatio",
    obj.lineHeightRatio as number,
  );
  if (!lineHeightRes.ok) return lineHeightRes;
  const maxCharsRes = validateTypographyNumericField(
    "maxCharsPerLine",
    obj.maxCharsPerLine as number,
  );
  if (!maxCharsRes.ok) return maxCharsRes;
  const fontSizeRes = validateTypographyNumericField("fontSizePx", obj.fontSizePx as number);
  if (!fontSizeRes.ok) return fontSizeRes;

  const checkHex = (v: unknown, label: string): ValidationResult<string> => {
    if (typeof v !== "string" || !HEX_COLOR_RE.test(v)) {
      return { ok: false, error: `${label}は #RRGGBB 形式で指定してください。` };
    }
    return { ok: true, value: v.toLowerCase() };
  };
  const fgRes = checkHex(obj.foregroundColor, "文字色");
  if (!fgRes.ok) return fgRes;
  const acRes = checkHex(obj.accentColor, "強調色");
  if (!acRes.ok) return acRes;
  const bgRes = checkHex(obj.backgroundColor, "背景色");
  if (!bgRes.ok) return bgRes;

  let presetId: TypographyPresetId | null = null;
  if (obj.presetId !== null && obj.presetId !== undefined) {
    if (typeof obj.presetId !== "string" || !VALID_PRESET_IDS.has(obj.presetId)) {
      return { ok: false, error: "プリセット識別子が不正です。" };
    }
    presetId = obj.presetId as TypographyPresetId;
  }

  return {
    ok: true,
    value: {
      text: textRes.value,
      label: labelRes.value,
      writingMode: obj.writingMode as TypographyWritingMode,
      rubyMode: obj.rubyMode as RubyMode,
      rubySizeRatioPct: ratioRes.value,
      rubyOffsetPx: offsetRes.value,
      tateChuYokoEnabled: obj.tateChuYokoEnabled,
      tateChuYokoMaxDigits: tcyDigitsRes.value as 2 | 3,
      yakumonoTightenPct: tightenRes.value,
      kinsokuMode: obj.kinsokuMode as KinsokuMode,
      trackingEm: trackingRes.value,
      lineHeightRatio: lineHeightRes.value,
      maxCharsPerLine: maxCharsRes.value,
      fontSizePx: fontSizeRes.value,
      showGuides: obj.showGuides,
      foregroundColor: fgRes.value,
      accentColor: acRes.value,
      backgroundColor: bgRes.value,
      presetId,
    },
  };
}

// ---------------------------------------------------------------------------
// Strict JSON scanner (depth, node count, UTF-8 bytes, duplicate decoded keys,
// prototype pollution keys, quarantined marker keys, lone surrogates, finite numbers)
// ---------------------------------------------------------------------------

export function scanStrictJsonText(
  raw: string,
  limits: JsonScanLimits,
): ValidationResult<Record<string, unknown>> {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON データは文字列である必要があります。" };
  }
  const utf8Bytes = textEncoder.encode(raw).byteLength;
  if (utf8Bytes === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  if (utf8Bytes > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString("ja-JP")} B）を超えています。`,
    };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "JSON 内に孤立サロゲートが含まれています。" };
  }

  let i = 0;
  let nodes = 0;
  const len = raw.length;

  const fail = (msg: string): { ok: false; error: string } => ({ ok: false, error: msg });
  const skipWs = () => {
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        i += 1;
      } else {
        break;
      }
    }
  };

  const countNode = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSON 値ノード数が上限（${limits.maxNodes.toLocaleString("ja-JP")}）を超えています。`;
    }
    return null;
  };

  const parseHex4 = (): number | null => {
    if (i + 4 > len) return null;
    const slice = raw.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(slice)) return null;
    i += 4;
    return Number.parseInt(slice, 16);
  };

  const parseString = (): ValidationResult<string> => {
    if (raw.charCodeAt(i) !== 0x22) return fail("JSON 文字列の開始引用符がありません。");
    i += 1;
    let out = "";
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (c === 0x22) {
        i += 1;
        return { ok: true, value: out };
      }
      if (c < 0x20 || c === 0x7f) {
        return fail("JSON 文字列内に許可されていない制御文字が含まれています。");
      }
      if (c === 0x5c) {
        i += 1;
        if (i >= len) return fail("JSON 文字列のエスケープが途中で終了しています。");
        const esc = raw.charCodeAt(i);
        i += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62) out += "\b";
        else if (esc === 0x66) out += "\f";
        else if (esc === 0x6e) out += "\n";
        else if (esc === 0x72) out += "\r";
        else if (esc === 0x74) out += "\t";
        else if (esc === 0x75) {
          const code = parseHex4();
          if (code === null) return fail("JSON の \\u エスケープが不正です。");
          if (code >= 0xd800 && code <= 0xdbff) {
            // High surrogate must be followed by \uXXXX low surrogate
            if (raw.charCodeAt(i) !== 0x5c || raw.charCodeAt(i + 1) !== 0x75) {
              return fail("JSON 内に孤立サロゲートエスケープが含まれています。");
            }
            i += 2;
            const low = parseHex4();
            if (low === null || low < 0xdc00 || low > 0xdfff) {
              return fail("JSON 内に不正なサロゲートペアが含まれています。");
            }
            out += String.fromCharCode(code, low);
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            return fail("JSON 内に孤立下位サロゲートが含まれています。");
          } else {
            out += String.fromCharCode(code);
          }
        } else {
          return fail("JSON 文字列に不正なエスケープシーケンスがあります。");
        }
      } else {
        out += raw[i];
        i += 1;
      }
    }
    return fail("JSON 文字列が閉じられていません。");
  };

  const parseNumber = (): string | null => {
    const start = i;
    if (raw.charCodeAt(i) === 0x2d) i += 1;
    if (i >= len) return "JSON 数値が不正です。";
    const first = raw.charCodeAt(i);
    if (first === 0x30) {
      i += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      i += 1;
      while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
    } else {
      return "JSON 数値が不正です。";
    }
    if (i < len && raw.charCodeAt(i) === 0x2e) {
      i += 1;
      const fracStart = i;
      while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
      if (i === fracStart) return "JSON 小数部が不正です。";
    }
    if (i < len && (raw.charCodeAt(i) === 0x65 || raw.charCodeAt(i) === 0x45)) {
      i += 1;
      if (i < len && (raw.charCodeAt(i) === 0x2b || raw.charCodeAt(i) === 0x2d)) i += 1;
      const expStart = i;
      while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
      if (i === expStart) return "JSON 指数部が不正です。";
    }
    const token = raw.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num))
      return "JSON 内に非有限数（Infinity / NaN / オーバーフロー）があります。";
    return null;
  };

  const scanValue = (depth: number): string | null => {
    skipWs();
    if (i >= len) return "JSON 値が途中で終了しています。";
    const nodeErr = countNode();
    if (nodeErr) return nodeErr;

    const c = raw.charCodeAt(i);
    if (c === 0x7b) {
      if (depth + 1 > limits.maxDepth) {
        return `JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`;
      }
      i += 1;
      skipWs();
      if (i < len && raw.charCodeAt(i) === 0x7d) {
        i += 1;
        return null;
      }
      const seenKeys: Record<string, true> = Object.create(null);
      while (i < len) {
        skipWs();
        if (i >= len || raw.charCodeAt(i) !== 0x22) {
          return "JSON オブジェクトのキーが不正です（末尾カンマの可能性があります）。";
        }
        const keyRes = parseString();
        if (!keyRes.ok) return keyRes.error;
        const decodedKey = keyRes.value;
        if (isForbiddenTypographyKey(decodedKey)) {
          return `JSON に禁止キー（${decodedKey}）が含まれています。`;
        }
        if (limits.rejectQuarantined && decodedKey === "__quarantined") {
          return "JSON に内部隔離マーカー（__quarantined）を含めることはできません。";
        }
        if (Object.hasOwn(seenKeys, decodedKey)) {
          return `JSON オブジェクト内に重複キー（${decodedKey}）があります。`;
        }
        seenKeys[decodedKey] = true;
        skipWs();
        if (i >= len || raw.charCodeAt(i) !== 0x3a) return "JSON オブジェクトに ':' がありません。";
        i += 1;
        const valErr = scanValue(depth + 1);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON オブジェクトが閉じられていません。";
        const sep = raw.charCodeAt(i);
        if (sep === 0x7d) {
          i += 1;
          return null;
        }
        if (sep !== 0x2c) return "JSON オブジェクトの区切り文字が不正です。";
        i += 1;
      }
      return "JSON オブジェクトが閉じられていません。";
    }
    if (c === 0x5b) {
      if (depth + 1 > limits.maxDepth) {
        return `JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`;
      }
      i += 1;
      skipWs();
      if (i < len && raw.charCodeAt(i) === 0x5d) {
        i += 1;
        return null;
      }
      while (i < len) {
        const valErr = scanValue(depth + 1);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON 配列が閉じられていません。";
        const sep = raw.charCodeAt(i);
        if (sep === 0x5d) {
          i += 1;
          return null;
        }
        if (sep !== 0x2c) return "JSON 配列の区切り文字が不正です。";
        i += 1;
        skipWs();
        if (i < len && raw.charCodeAt(i) === 0x5d) {
          return "JSON 配列に末尾カンマがあります。";
        }
      }
      return "JSON 配列が閉じられていません。";
    }
    if (c === 0x22) {
      const sRes = parseString();
      return sRes.ok ? null : sRes.error;
    }
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) {
      return parseNumber();
    }
    if (raw.startsWith("true", i)) {
      i += 4;
      return null;
    }
    if (raw.startsWith("false", i)) {
      i += 5;
      return null;
    }
    if (raw.startsWith("null", i)) {
      i += 4;
      return null;
    }
    return "JSON 構文が不正です。";
  };

  skipWs();
  if (i >= len || raw.charCodeAt(i) !== 0x7b) {
    return fail("JSON ルートはオブジェクトである必要があります。");
  }
  const scanErr = scanValue(0);
  if (scanErr) return fail(scanErr);
  skipWs();
  if (i !== len) {
    return fail("JSON の末尾に余分な文字が含まれています。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("JSON の解析に失敗しました。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("JSON ルートはオブジェクトである必要があります。");
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

// ---------------------------------------------------------------------------
// Ruby notation parser (Aozora explicit `｜漢字《かんじ》` & simple `漢字《かんじ》`)
// ---------------------------------------------------------------------------

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function splitMonoRuby(base: string, ruby: string, groupId: number): TypographyToken[] {
  const baseChars = Array.from(base);
  const rubyChars = Array.from(ruby);
  const n = baseChars.length;
  if (n <= 1) {
    return [{ kind: "ruby", base, ruby, groupId }];
  }
  const out: TypographyToken[] = [];
  if (rubyChars.length < n) {
    // Allocate from leading base characters; trailing base characters get empty ruby
    for (let idx = 0; idx < n; idx += 1) {
      out.push({
        kind: "ruby",
        base: baseChars[idx],
        ruby: idx < rubyChars.length ? rubyChars[idx] : "",
        groupId,
      });
    }
    return out;
  }
  for (let idx = 0; idx < n; idx += 1) {
    const start = Math.floor((idx * rubyChars.length) / n);
    const end = idx === n - 1 ? rubyChars.length : Math.floor(((idx + 1) * rubyChars.length) / n);
    out.push({
      kind: "ruby",
      base: baseChars[idx],
      ruby: rubyChars.slice(start, end).join(""),
      groupId,
    });
  }
  return out;
}

function findUnclosedStopIndex(line: string, startAfterOpen: number): number {
  let stop = line.length;
  const fromRest = line.slice(startAfterOpen);
  const nextExplicit = fromRest.search(/[｜|]/);
  if (nextExplicit >= 0) {
    stop = Math.min(stop, startAfterOpen + nextExplicit);
  }
  const nextOpen = fromRest.indexOf("《");
  if (nextOpen >= 0) {
    // Step back before any contiguous kanji run immediately preceding a following simple ruby
    let candidate = startAfterOpen + nextOpen;
    while (candidate > startAfterOpen && KANJI_CHAR_RE.test(line[candidate - 1])) {
      candidate -= 1;
    }
    if (candidate > startAfterOpen) {
      stop = Math.min(stop, candidate);
    } else {
      stop = Math.min(stop, startAfterOpen + nextOpen);
    }
  }
  return stop;
}

function classifyOpenRubySpan(
  line: string,
  openIdx: number,
):
  | { readonly kind: "simple"; readonly closeIdx: number }
  | { readonly kind: "nested"; readonly endIdx: number }
  | { readonly kind: "unclosed"; readonly stopIdx: number } {
  let depth = 1;
  let sawNestedOpen = false;
  let scan = openIdx + 1;
  while (scan < line.length) {
    const ch = line[scan];
    if (ch === "｜" || ch === "|") {
      // Explicit ruby marker appeared before matching close => this opening brace was unclosed
      return { kind: "unclosed", stopIdx: scan };
    }
    if (ch === "《") {
      sawNestedOpen = true;
      depth += 1;
    } else if (ch === "》") {
      depth -= 1;
      if (depth === 0) {
        return sawNestedOpen
          ? { kind: "nested", endIdx: scan + 1 }
          : { kind: "simple", closeIdx: scan };
      }
    }
    scan += 1;
  }
  return { kind: "unclosed", stopIdx: findUnclosedStopIndex(line, openIdx + 1) };
}

export function parseJapaneseRubyText(
  rawText: string,
  rubyMode: RubyMode,
): {
  readonly tokens: readonly TypographyToken[];
  readonly warnings: readonly RubyParseWarning[];
  readonly rubyCount: number;
} {
  const text = normalizeLineEndings(rawText);
  const lines = text.split("\n");
  const tokens: TypographyToken[] = [];
  const warnings: RubyParseWarning[] = [];
  let rubyCount = 0;
  let nextGroupId = 1;
  let globalOffset = 0;

  const pushPlain = (str: string) => {
    for (const ch of Array.from(str)) {
      tokens.push({ kind: "char", text: ch });
    }
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx];
    let pos = 0;
    let pendingPlain = "";

    const flushPlain = () => {
      if (pendingPlain) {
        pushPlain(pendingPlain);
        pendingPlain = "";
      }
    };

    while (pos < line.length) {
      const ch = line[pos];

      if (ch === "｜" || ch === "|") {
        // Explicit ruby start
        const openIdx = line.indexOf("《", pos + 1);
        const nextPipeIdx = (() => {
          const rest = line.slice(pos + 1);
          const rel = rest.search(/[｜|]/);
          return rel >= 0 ? pos + 1 + rel : -1;
        })();

        if (openIdx < 0 || (nextPipeIdx >= 0 && nextPipeIdx < openIdx)) {
          // Literal pipe (no following ruby on this segment)
          pendingPlain += ch;
          pos += 1;
          continue;
        }

        const base = line.slice(pos + 1, openIdx);
        const span = classifyOpenRubySpan(line, openIdx);

        if (span.kind === "unclosed") {
          flushPlain();
          pushPlain(line.slice(pos, span.stopIdx));
          warnings.push({
            code: "unclosed_ruby",
            message: "閉じられていないルビ記法を通常文字として保持しました。",
            offset: globalOffset + pos,
          });
          pos = span.stopIdx;
          continue;
        }

        if (span.kind === "nested") {
          flushPlain();
          pushPlain(line.slice(pos, span.endIdx));
          warnings.push({
            code: "nested_ruby",
            message: "入れ子のルビ記法を通常文字として退避しました。",
            offset: globalOffset + pos,
          });
          pos = span.endIdx;
          continue;
        }

        const closeIdx = span.closeIdx;

        const ruby = line.slice(openIdx + 1, closeIdx);
        if (base.length === 0) {
          flushPlain();
          pushPlain(line.slice(pos, closeIdx + 1));
          warnings.push({
            code: "empty_base",
            message: "親文字が空のルビ記法を通常文字として退避しました。",
            offset: globalOffset + pos,
          });
          pos = closeIdx + 1;
          continue;
        }
        if (ruby.length === 0) {
          flushPlain();
          pushPlain(line.slice(pos, closeIdx + 1));
          warnings.push({
            code: "empty_ruby",
            message: "読みが空のルビ記法を通常文字として退避しました。",
            offset: globalOffset + pos,
          });
          pos = closeIdx + 1;
          continue;
        }

        flushPlain();
        const groupId = nextGroupId;
        nextGroupId += 1;
        rubyCount += 1;
        if (rubyMode === "mono") {
          tokens.push(...splitMonoRuby(base, ruby, groupId));
        } else {
          tokens.push({ kind: "ruby", base, ruby, groupId });
        }
        pos = closeIdx + 1;
        continue;
      }

      if (ch === "《") {
        // Simple ruby: attach to preceding contiguous kanji in pendingPlain (same line only)
        const span = classifyOpenRubySpan(line, pos);

        if (span.kind === "unclosed") {
          flushPlain();
          pushPlain(line.slice(pos, span.stopIdx));
          warnings.push({
            code: "unclosed_ruby",
            message: "閉じられていないルビ記法を通常文字として保持しました。",
            offset: globalOffset + pos,
          });
          pos = span.stopIdx;
          continue;
        }

        if (span.kind === "nested") {
          flushPlain();
          pushPlain(line.slice(pos, span.endIdx));
          warnings.push({
            code: "nested_ruby",
            message: "入れ子のルビ記法を通常文字として退避しました。",
            offset: globalOffset + pos,
          });
          pos = span.endIdx;
          continue;
        }

        const closeIdx = span.closeIdx;

        const ruby = line.slice(pos + 1, closeIdx);
        // Extract trailing contiguous kanji run from pendingPlain
        const pendingChars = Array.from(pendingPlain);
        let kanjiStart = pendingChars.length;
        while (kanjiStart > 0 && KANJI_CHAR_RE.test(pendingChars[kanjiStart - 1])) {
          kanjiStart -= 1;
        }
        const precededByPipe =
          kanjiStart > 0 &&
          (pendingChars[kanjiStart - 1] === "｜" || pendingChars[kanjiStart - 1] === "|");
        const base = pendingChars.slice(kanjiStart).join("");

        if (precededByPipe || base.length === 0) {
          flushPlain();
          pushPlain(line.slice(pos, closeIdx + 1));
          warnings.push({
            code: "empty_base",
            message: "親文字となる漢字が見つからないルビ記法を通常文字として退避しました。",
            offset: globalOffset + pos,
          });
          pos = closeIdx + 1;
          continue;
        }
        if (ruby.length === 0) {
          flushPlain();
          pushPlain(line.slice(pos, closeIdx + 1));
          warnings.push({
            code: "empty_ruby",
            message: "読みが空のルビ記法を通常文字として退避しました。",
            offset: globalOffset + pos,
          });
          pos = closeIdx + 1;
          continue;
        }

        // Flush prefix before kanji, emit ruby
        const prefix = pendingChars.slice(0, kanjiStart).join("");
        if (prefix) pushPlain(prefix);
        pendingPlain = "";
        const groupId = nextGroupId;
        nextGroupId += 1;
        rubyCount += 1;
        if (rubyMode === "mono") {
          tokens.push(...splitMonoRuby(base, ruby, groupId));
        } else {
          tokens.push({ kind: "ruby", base, ruby, groupId });
        }
        pos = closeIdx + 1;
        continue;
      }

      pendingPlain += ch;
      pos += 1;
    }

    flushPlain();
    if (lineIdx < lines.length - 1) {
      tokens.push({ kind: "char", text: "\n", isNewline: true });
    }
    globalOffset += line.length + 1;
  }

  return { tokens, warnings, rubyCount };
}

// ---------------------------------------------------------------------------
// Tate-chu-yoko detection (automatic + explicit `〖...〗`)
// ---------------------------------------------------------------------------

export function tokenizeWithTateChuYoko(
  inputTokens: readonly TypographyToken[],
  options: {
    readonly writingMode: TypographyWritingMode;
    readonly enabled: boolean;
    readonly maxDigits: 2 | 3;
  },
): {
  readonly tokens: readonly TypographyToken[];
  readonly warnings: readonly RubyParseWarning[];
  readonly tcyCount: number;
} {
  const active = options.writingMode === "vertical-rl" && options.enabled;
  const maxDigits = options.maxDigits === 3 ? 3 : 2;
  const out: TypographyToken[] = [];
  const warnings: RubyParseWarning[] = [];
  let tcyCount = 0;

  let i = 0;
  while (i < inputTokens.length) {
    const tok = inputTokens[i];
    if (tok.kind !== "char" || tok.isNewline) {
      out.push(tok);
      i += 1;
      continue;
    }

    // Explicit `〖...〗`
    if (tok.text === "〖") {
      let closeIdx = -1;
      for (let j = i + 1; j < inputTokens.length; j += 1) {
        const t = inputTokens[j];
        if (t.kind !== "char" || t.isNewline) break;
        if (t.text === "〗") {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx > i) {
        const inner = inputTokens
          .slice(i + 1, closeIdx)
          .map((t) => (t.kind === "char" ? t.text : ""))
          .join("");
        const validInner =
          inner.length >= 1 && inner.length <= maxDigits && TCY_ALLOWED_RE.test(inner);
        if (active) {
          if (validInner) {
            out.push({ kind: "tcy", text: inner });
            tcyCount += 1;
          } else {
            // Keep literal raw characters and warn
            for (let k = i; k <= closeIdx; k += 1) {
              out.push(inputTokens[k]);
            }
            warnings.push({
              code: "invalid_tcy_explicit",
              message: `明示縦中横 〖${inner}〗 が無効または桁数超過（最大 ${maxDigits}）のため生文字として保持しました。`,
              offset: i,
            });
          }
        } else {
          // Horizontal mode or TCY disabled: unwrap valid explicit markers without losing text
          if (validInner) {
            for (const ch of Array.from(inner)) {
              out.push({ kind: "char", text: ch });
            }
          } else {
            for (let k = i; k <= closeIdx; k += 1) {
              out.push(inputTokens[k]);
            }
          }
        }
        i = closeIdx + 1;
        continue;
      }
    }

    // Auto detection (vertical + enabled only)
    if (active) {
      // Digit run
      if (/^[0-9]$/.test(tok.text)) {
        let j = i + 1;
        while (
          j < inputTokens.length &&
          inputTokens[j].kind === "char" &&
          !(inputTokens[j] as { isNewline?: boolean }).isNewline &&
          /^[0-9]$/.test((inputTokens[j] as { text: string }).text)
        ) {
          j += 1;
        }
        const runLen = j - i;
        if (runLen >= 2 && runLen <= maxDigits) {
          const text = inputTokens
            .slice(i, j)
            .map((t) => (t as { text: string }).text)
            .join("");
          out.push({ kind: "tcy", text });
          tcyCount += 1;
        } else {
          for (let k = i; k < j; k += 1) out.push(inputTokens[k]);
        }
        i = j;
        continue;
      }
      // Exclamation / question mark run
      if (tok.text === "!" || tok.text === "?") {
        let j = i + 1;
        while (
          j < inputTokens.length &&
          inputTokens[j].kind === "char" &&
          !(inputTokens[j] as { isNewline?: boolean }).isNewline
        ) {
          const nextCh = (inputTokens[j] as { text: string }).text;
          if (nextCh === "!" || nextCh === "?") j += 1;
          else break;
        }
        const runLen = j - i;
        if (runLen >= 2 && runLen <= maxDigits) {
          const text = inputTokens
            .slice(i, j)
            .map((t) => (t as { text: string }).text)
            .join("");
          out.push({ kind: "tcy", text });
          tcyCount += 1;
        } else {
          for (let k = i; k < j; k += 1) out.push(inputTokens[k]);
        }
        i = j;
        continue;
      }
    }

    out.push(tok);
    i += 1;
  }

  return { tokens: out, warnings, tcyCount };
}

// ---------------------------------------------------------------------------
// Layout engine (line breaking, JIS X 4051 kinsoku, yakumono tightening,
// vertical punctuation rotation, SVG coordinates & dynamic viewBox)
// ---------------------------------------------------------------------------

interface LayoutAtom {
  readonly glyph: string;
  readonly isTcy: boolean;
  readonly rubyText: string | null;
  readonly rubyBaseSpan: number;
  readonly isNewline: boolean;
}

function tokenLeadChar(atom: LayoutAtom): string {
  return Array.from(atom.glyph)[0] ?? "";
}

function tokenTailChar(atom: LayoutAtom): string {
  const arr = Array.from(atom.glyph);
  return arr[arr.length - 1] ?? "";
}

function isHeadForbidden(atom: LayoutAtom): boolean {
  if (atom.isTcy || atom.isNewline) return false;
  return JTYPO_KINSOKU_HEAD_CHARS.includes(tokenLeadChar(atom));
}

function isTailForbidden(atom: LayoutAtom): boolean {
  if (atom.isTcy || atom.isNewline) return false;
  return JTYPO_KINSOKU_TAIL_CHARS.includes(tokenTailChar(atom));
}

function isHangable(atom: LayoutAtom): boolean {
  if (atom.isTcy || atom.isNewline) return false;
  return JTYPO_HANGABLE_CHARS.includes(tokenLeadChar(atom));
}

function isOpenBracket(ch: string): boolean {
  return JTYPO_OPEN_BRACKETS.includes(ch);
}

function isCloseOrPunct(ch: string): boolean {
  return JTYPO_CLOSE_BRACKETS.includes(ch) || JTYPO_PUNCTUATION.includes(ch);
}

export function layoutJapaneseTypography(config: JapaneseTypographyConfig): TypographyLayoutResult {
  const fontSize =
    Number.isFinite(config.fontSizePx) && config.fontSizePx >= 14 && config.fontSizePx <= 96
      ? Math.round(config.fontSizePx)
      : 28;
  const maxChars =
    Number.isFinite(config.maxCharsPerLine) &&
    config.maxCharsPerLine >= 4 &&
    config.maxCharsPerLine <= 40
      ? Math.round(config.maxCharsPerLine)
      : 10;
  const trackingEm =
    Number.isFinite(config.trackingEm) && config.trackingEm >= -0.2 && config.trackingEm <= 0.6
      ? config.trackingEm
      : 0;
  const lineHeightRatio =
    Number.isFinite(config.lineHeightRatio) &&
    config.lineHeightRatio >= 1.0 &&
    config.lineHeightRatio <= 2.8
      ? config.lineHeightRatio
      : 1.75;
  const tightenPct =
    Number.isFinite(config.yakumonoTightenPct) &&
    config.yakumonoTightenPct >= 0 &&
    config.yakumonoTightenPct <= 100
      ? config.yakumonoTightenPct
      : 0;
  const tightenFactor = tightenPct / 100;
  const isVertical = config.writingMode === "vertical-rl";

  const rubyRes = parseJapaneseRubyText(config.text ?? "", config.rubyMode);
  const tcyRes = tokenizeWithTateChuYoko(rubyRes.tokens, {
    writingMode: config.writingMode,
    enabled: config.tateChuYokoEnabled,
    maxDigits: config.tateChuYokoMaxDigits,
  });

  const warnings = [...rubyRes.warnings, ...tcyRes.warnings];

  // Expand tokens to layout atoms (preserving group ruby metadata on first char)
  const atoms: LayoutAtom[] = [];
  let charCount = 0;
  for (const tok of tcyRes.tokens) {
    if (tok.kind === "char") {
      if (tok.isNewline) {
        atoms.push({
          glyph: "\n",
          isTcy: false,
          rubyText: null,
          rubyBaseSpan: 1,
          isNewline: true,
        });
      } else {
        charCount += 1;
        atoms.push({
          glyph: tok.text,
          isTcy: false,
          rubyText: null,
          rubyBaseSpan: 1,
          isNewline: false,
        });
      }
    } else if (tok.kind === "tcy") {
      charCount += Array.from(tok.text).length;
      atoms.push({
        glyph: tok.text,
        isTcy: true,
        rubyText: null,
        rubyBaseSpan: 1,
        isNewline: false,
      });
    } else {
      const baseChars = Array.from(tok.base);
      charCount += baseChars.length;
      for (let bi = 0; bi < baseChars.length; bi += 1) {
        atoms.push({
          glyph: baseChars[bi],
          isTcy: false,
          rubyText: bi === 0 ? tok.ruby : null,
          rubyBaseSpan: bi === 0 ? baseChars.length : 1,
          isNewline: false,
        });
      }
    }
  }

  // Split by explicit newlines first, then wrap with JIS X 4051 kinsoku
  interface BuiltLine {
    readonly items: LayoutAtom[];
    readonly hungFlags: boolean[];
  }
  const builtLines: BuiltLine[] = [];
  let kinsokuAdjustmentCount = 0;

  let current: LayoutAtom[] = [];
  let currentHung: boolean[] = [];

  const flushLine = () => {
    builtLines.push({ items: current, hungFlags: currentHung });
    current = [];
    currentHung = [];
  };

  for (let ai = 0; ai < atoms.length; ai += 1) {
    const atom = atoms[ai];
    if (atom.isNewline) {
      flushLine();
      continue;
    }

    if (current.length < maxChars) {
      current.push(atom);
      currentHung.push(false);
      continue;
    }

    // Line is full at maxChars
    if (config.kinsokuMode === "off") {
      flushLine();
      current.push(atom);
      currentHung.push(false);
      continue;
    }

    // Check head-forbidden character trying to start next line
    if (isHeadForbidden(atom)) {
      if (config.kinsokuMode === "hang" && isHangable(atom)) {
        // Hang punctuation / close brackets outside line end
        current.push(atom);
        currentHung.push(true);
        kinsokuAdjustmentCount += 1;
        continue;
      }
      // Push-out: move last non-tail-forbidden char(s) to next line (capped chain to prevent infinite loops)
      const moved: LayoutAtom[] = [];
      let steps = 0;
      const maxPush = Math.min(current.length - 1, Math.max(1, maxChars - 1));
      while (steps < maxPush && current.length > 1) {
        const prev = current[current.length - 1];
        if (!isHeadForbidden(prev) && !isTailForbidden(prev)) {
          moved.unshift(current.pop() as LayoutAtom);
          currentHung.pop();
          steps += 1;
          break;
        }
        moved.unshift(current.pop() as LayoutAtom);
        currentHung.pop();
        steps += 1;
      }
      kinsokuAdjustmentCount += 1;
      flushLine();
      for (const m of moved) {
        current.push(m);
        currentHung.push(false);
      }
      current.push(atom);
      currentHung.push(false);
      continue;
    }

    // Check tail-forbidden character at end of current line
    if (current.length > 0 && isTailForbidden(current[current.length - 1])) {
      const moved: LayoutAtom[] = [];
      let steps = 0;
      const maxPush = Math.min(current.length - 1, Math.max(1, maxChars - 1));
      while (
        steps < maxPush &&
        current.length > 1 &&
        isTailForbidden(current[current.length - 1])
      ) {
        moved.unshift(current.pop() as LayoutAtom);
        currentHung.pop();
        steps += 1;
      }
      kinsokuAdjustmentCount += 1;
      flushLine();
      for (const m of moved) {
        current.push(m);
        currentHung.push(false);
      }
      current.push(atom);
      currentHung.push(false);
      continue;
    }

    flushLine();
    current.push(atom);
    currentHung.push(false);
  }
  if (current.length > 0 || builtLines.length === 0) {
    flushLine();
  }

  // Compute coordinates, yakumono tightening, vertical rotation, and dynamic viewBox
  const stepAdvance = fontSize * (1 + trackingEm);
  const lineStep = fontSize * lineHeightRatio;
  const safeRubyRatio = clampFinite(config.rubySizeRatioPct, 30, 70, 50);
  const safeRubyOffset = clampFinite(config.rubyOffsetPx, -8, 16, 2);
  const rubyBand = Math.max(
    10,
    Math.round(fontSize * (safeRubyRatio / 100) + Math.max(0, safeRubyOffset)),
  );
  const padX = Math.max(24, Math.round(fontSize * 0.9 + (isVertical ? rubyBand : 0)));
  const padY = Math.max(24, Math.round(fontSize * 0.9 + (!isVertical ? rubyBand : 0)));

  const glyphs: PositionedGlyph[] = [];
  const lineStrings: string[] = [];
  let yakumonoTightenCount = 0;
  let maxCross = 0;
  let maxAlong = 0;

  for (let li = 0; li < builtLines.length; li += 1) {
    const line = builtLines[li];
    lineStrings.push(line.items.map((it) => it.glyph).join(""));
    let cursor = 0;

    for (let ci = 0; ci < line.items.length; ci += 1) {
      const atom = line.items[ci];
      const isHung = line.hungFlags[ci] ?? false;
      const prevAtom = ci > 0 ? line.items[ci - 1] : null;
      const nextAtom = ci + 1 < line.items.length ? line.items[ci + 1] : null;

      let tightenBeforeEm = 0;
      let tightenAfterEm = 0;
      if (tightenFactor > 0 && !atom.isTcy) {
        if (isOpenBracket(atom.glyph)) {
          tightenBeforeEm =
            (prevAtom && (isOpenBracket(prevAtom.glyph) || isCloseOrPunct(prevAtom.glyph))
              ? 0.5
              : 0.25) * tightenFactor;
          yakumonoTightenCount += 1;
        }
        if (isCloseOrPunct(atom.glyph)) {
          tightenAfterEm =
            (nextAtom && (isOpenBracket(nextAtom.glyph) || isCloseOrPunct(nextAtom.glyph))
              ? 0.5
              : 0.25) * tightenFactor;
          yakumonoTightenCount += 1;
        }
      }

      cursor = Math.max(0, cursor - tightenBeforeEm * fontSize);

      const rotationDeg =
        isVertical && !atom.isTcy && JTYPO_VERTICAL_ROTATE_CHARS.includes(atom.glyph) ? 90 : 0;
      let offsetX = 0;
      let offsetY = 0;
      if (isVertical && !atom.isTcy && JTYPO_VERTICAL_PUNCT_OFFSET_CHARS.includes(atom.glyph)) {
        offsetX = fontSize * 0.28;
        offsetY = -fontSize * 0.28;
      }

      let x = 0;
      let y = 0;
      if (isVertical) {
        // Right-to-left columns; provisional X measured from right edge then normalized after maxCross
        x = -(li * lineStep);
        y = padY + cursor + fontSize * 0.5;
        maxCross = Math.max(maxCross, li * lineStep + fontSize + rubyBand);
        maxAlong = Math.max(maxAlong, cursor + fontSize * (isHung ? 1.5 : 1.1));
      } else {
        x = padX + cursor + fontSize * 0.5;
        y = padY + li * lineStep + rubyBand * 0.5 + fontSize * 0.5;
        maxAlong = Math.max(maxAlong, cursor + fontSize * (isHung ? 1.5 : 1.1));
        maxCross = Math.max(maxCross, li * lineStep + fontSize + rubyBand);
      }

      glyphs.push({
        lineIndex: li,
        colIndex: ci,
        glyph: atom.glyph,
        x: Number.isFinite(x) ? x : 0,
        y: Number.isFinite(y) ? y : 0,
        cellWidth: fontSize,
        cellHeight: fontSize,
        rotationDeg,
        offsetX,
        offsetY,
        isTcy: atom.isTcy,
        isHung,
        rubyText: atom.rubyText,
        rubyBaseSpan: atom.rubyBaseSpan,
        tightenBeforeEm,
        tightenAfterEm,
      });

      const advance = Math.max(fontSize * 0.45, stepAdvance - tightenAfterEm * fontSize);
      cursor += advance;
    }
  }

  const width = Math.max(180, Math.ceil((isVertical ? maxCross : maxAlong) + padX * 2));
  const height = Math.max(140, Math.ceil((isVertical ? maxAlong : maxCross) + padY * 2));

  // Shift vertical-rl columns so rightmost column sits cleanly inside viewBox
  const normalizedGlyphs = isVertical
    ? glyphs.map((g) => ({
        ...g,
        x: Math.round((width - padX - fontSize * 0.5 + g.x) * 100) / 100,
        y: Math.round(g.y * 100) / 100,
      }))
    : glyphs.map((g) => ({
        ...g,
        x: Math.round(g.x * 100) / 100,
        y: Math.round(g.y * 100) / 100,
      }));

  return {
    writingMode: config.writingMode,
    glyphs: normalizedGlyphs,
    lines: lineStrings,
    renderedPlainText: lineStrings.join("\n"),
    viewBox: { width, height },
    metrics: {
      lineCount: config.text.length === 0 ? 0 : builtLines.length,
      charCount,
      rubyCount: rubyRes.rubyCount,
      tcyCount: tcyRes.tcyCount,
      yakumonoTightenCount: tightenFactor === 0 ? 0 : yakumonoTightenCount,
      kinsokuAdjustmentCount,
      warningCount: warnings.length,
    },
    warnings,
    tokens: tcyRes.tokens,
  };
}

// ---------------------------------------------------------------------------
// Exporters (SVG / HTML <ruby> / JSON / CSV / Markdown) + security defenses
// ---------------------------------------------------------------------------

function escapeXml(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    if (code === 0x7f) continue;
    const ch = raw[i];
    if (ch === "&") out += "&amp;";
    else if (ch === "<") out += "&lt;";
    else if (ch === ">") out += "&gt;";
    else if (ch === '"') out += "&quot;";
    else if (ch === "'") out += "&#39;";
    else out += ch;
  }
  return out;
}

/** Single-pass regex redacting local paths (incl. extensionless `file:///Users/...`) while keeping `http(s)://`, `v1.0`, `1/2`. */
const SINGLE_PASS_LOCAL_PATH_RE =
  /https?:\/\/[^\s"'<>|)\]、。，．」』）]+|file:\/\/\/(?:Users|home|private\/var|var\/folders|tmp|opt|etc|mnt|media|Volumes)\/[^\s"'<>|)\]、。，．」』）]+(?:\s+v\d+(?:\.\d+)*)?|file:\/\/[^\s"'<>|)\]、。，．」』）]+|\\\\[A-Za-z0-9._-]+\\[^\s"'<>|)\]、。，．」』）]+|(?<![A-Za-z0-9_])[A-Za-z]:(?:\\|\/(?!\/))(?:[^\\\s"'<>|)\]、。，．」』）]+(?:\\|\/))*[^\\\s"'<>|)\]、。，．」』）]*|(?<!\w)\/(?:Users|home|private\/var|var\/folders|tmp|opt|etc|mnt|media|Volumes)\/[^\s"'<>|)\]、。，．」』）]+/gi;

export function redactLocalPathsSinglePass(text: string): string {
  if (!text) return "";
  return text.replace(SINGLE_PASS_LOCAL_PATH_RE, (match) =>
    /^https?:\/\//i.test(match) ? match : "[ローカルパス除去]",
  );
}

function isInvisibleOrSpaceCode(code: number): boolean {
  return (
    code <= 0x20 ||
    code === 0x7f ||
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x2060 ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function hasCsvFormulaPrefix(raw: string): boolean {
  let i = 0;
  while (i < raw.length) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0d) {
      return true;
    }
    if (isInvisibleOrSpaceCode(code)) {
      i += 1;
      continue;
    }
    const ch = raw[i];
    return ch === "=" || ch === "+" || ch === "-" || ch === "@";
  }
  return false;
}

function escapeCsvCell(raw: string): string {
  const isPlainNumber = /^-?\d+(?:\.\d+)?$/.test(raw);
  const safe = !isPlainNumber && hasCsvFormulaPrefix(raw) ? `'${raw}` : raw;
  const cleaned = safe.replace(/\uFEFF/g, "");
  if (/[",\r\n]/.test(cleaned)) {
    return `"${cleaned.replace(/"/g, '""')}"`;
  }
  return cleaned;
}

function neutralizeMarkdownSchemes(raw: string): string {
  // Remove invisible BOM / zero-width chars between scheme letters for detection and neutralization
  const stripped = raw.replace(/[\uFEFF\u200B-\u200F\u2060]/g, "");
  const neutralized = stripped.replace(
    /(?:j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t|d\s*a\s*t\s*a|f\s*i\s*l\s*e)\s*:/gi,
    "[危険スキーム遮断]:",
  );
  return neutralized;
}

function escapeMarkdownSinglePass(raw: string): string {
  const noPaths = redactLocalPathsSinglePass(raw);
  const noSchemes = neutralizeMarkdownSchemes(noPaths);
  const oneLine = noSchemes.replace(/[\r\n]+/g, " / ").replace(/\t/g, " ");
  return oneLine.replace(/[|\\`<>[\]()*_{}#]/g, (m) => `\\${m}`);
}

function formatFiniteOrDash(value: number): string {
  return Number.isFinite(value) ? String(value) : "—";
}

export function exportTypographySvg(config: JapaneseTypographyConfig): string {
  const layout = layoutJapaneseTypography(config);
  const fg = resolveSafeHexColor(config.foregroundColor, "#f3f5f8");
  const accent = resolveSafeHexColor(config.accentColor, "#6ba5ff");
  const bg = resolveSafeHexColor(config.backgroundColor, "#141518");
  const vw = Math.max(1, Number.isFinite(layout.viewBox.width) ? layout.viewBox.width : 200);
  const vh = Math.max(1, Number.isFinite(layout.viewBox.height) ? layout.viewBox.height : 140);
  const fontSize = Math.round(clampFinite(config.fontSizePx, 14, 96, 28));
  const safeRubyRatio = clampFinite(config.rubySizeRatioPct, 30, 70, 50);
  const safeRubyOffset = clampFinite(config.rubyOffsetPx, -8, 16, 2);
  const rubySize = Math.max(8, Math.round(fontSize * (safeRubyRatio / 100)));
  const isVertical = config.writingMode === "vertical-rl";

  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw} ${vh}" width="${vw}" height="${vh}" role="img" aria-label="${escapeXml(config.label || "日本語組版プレビュー")}">`,
    `<rect x="0" y="0" width="${vw}" height="${vh}" fill="${bg}" />`,
  ];

  for (const g of layout.glyphs) {
    if (!Number.isFinite(g.x) || !Number.isFinite(g.y)) continue;
    const gx = g.x + g.offsetX;
    const gy = g.y + g.offsetY;
    if (config.showGuides && g.isTcy) {
      parts.push(
        `<rect data-guide="tcy" x="${(g.x - fontSize * 0.48).toFixed(1)}" y="${(g.y - fontSize * 0.48).toFixed(1)}" width="${(fontSize * 0.96).toFixed(1)}" height="${(fontSize * 0.96).toFixed(1)}" fill="none" stroke="${accent}" stroke-width="1" stroke-dasharray="2 2" />`,
      );
    }
    if (config.showGuides && g.isHung) {
      parts.push(
        `<circle data-guide="kinsoku" cx="${g.x.toFixed(1)}" cy="${g.y.toFixed(1)}" r="${(fontSize * 0.48).toFixed(1)}" fill="none" stroke="${accent}" stroke-width="1.2" />`,
      );
    }
    const transform =
      g.rotationDeg !== 0
        ? ` transform="rotate(${g.rotationDeg} ${gx.toFixed(1)} ${gy.toFixed(1)})"`
        : "";
    const textSize = g.isTcy ? Math.max(10, Math.round(fontSize * 0.62)) : fontSize;
    parts.push(
      `<text x="${gx.toFixed(1)}" y="${gy.toFixed(1)}" fill="${fg}" font-size="${textSize}" font-family="'Noto Sans JP','Hiragino Sans',sans-serif" text-anchor="middle" dominant-baseline="central"${transform}>${escapeXml(g.glyph)}</text>`,
    );
    if (g.rubyText) {
      const rubyChars = Array.from(g.rubyText);
      const rx = isVertical
        ? g.x + fontSize * 0.62 + safeRubyOffset
        : g.x + (g.rubyBaseSpan - 1) * fontSize * 0.5;
      const ryStart = isVertical
        ? g.y +
          (g.rubyBaseSpan - 1) * fontSize * 0.5 -
          ((rubyChars.length - 1) * rubySize * 1.04) / 2
        : g.y - fontSize * 0.65 - safeRubyOffset;
      if (config.showGuides) {
        if (isVertical) {
          const boxH = Math.max(rubySize * 1.3, rubyChars.length * rubySize * 1.06 + 4);
          const boxW = rubySize * 1.3;
          const cy = g.y + (g.rubyBaseSpan - 1) * fontSize * 0.5;
          parts.push(
            `<rect data-guide="ruby" x="${(rx - boxW * 0.5).toFixed(1)}" y="${(cy - boxH * 0.5).toFixed(1)}" width="${boxW.toFixed(1)}" height="${boxH.toFixed(1)}" fill="none" stroke="${accent}" stroke-width="0.9" opacity="0.7" />`,
          );
        } else {
          const boxW = Math.max(rubySize * 1.3, rubyChars.length * rubySize * 1.04 + 4);
          const boxH = rubySize * 1.3;
          parts.push(
            `<rect data-guide="ruby" x="${(rx - boxW * 0.5).toFixed(1)}" y="${(ryStart - boxH * 0.5).toFixed(1)}" width="${boxW.toFixed(1)}" height="${boxH.toFixed(1)}" fill="none" stroke="${accent}" stroke-width="0.9" opacity="0.7" />`,
          );
        }
      }
      if (isVertical) {
        for (let ri = 0; ri < rubyChars.length; ri += 1) {
          const ry = ryStart + ri * rubySize * 1.04;
          parts.push(
            `<text x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" fill="${accent}" font-size="${rubySize}" font-family="'Noto Sans JP','Hiragino Sans',sans-serif" text-anchor="middle" dominant-baseline="central">${escapeXml(rubyChars[ri])}</text>`,
          );
        }
      } else {
        parts.push(
          `<text x="${rx.toFixed(1)}" y="${ryStart.toFixed(1)}" fill="${accent}" font-size="${rubySize}" font-family="'Noto Sans JP','Hiragino Sans',sans-serif" text-anchor="middle" dominant-baseline="central">${escapeXml(g.rubyText)}</text>`,
        );
      }
    }
  }

  parts.push("</svg>");
  return parts.join("\n");
}

export function exportTypographyHtmlRuby(config: JapaneseTypographyConfig): string {
  const layout = layoutJapaneseTypography(config);
  const fg = resolveSafeHexColor(config.foregroundColor, "#f3f5f8");
  const bg = resolveSafeHexColor(config.backgroundColor, "#141518");
  const bodyParts: string[] = [];

  for (const tok of layout.tokens) {
    if (tok.kind === "char") {
      bodyParts.push(tok.isNewline ? "<br />" : escapeXml(tok.text));
    } else if (tok.kind === "tcy") {
      bodyParts.push(`<span class="tcy">${escapeXml(tok.text)}</span>`);
    } else {
      bodyParts.push(`<ruby>${escapeXml(tok.base)}<rt>${escapeXml(tok.ruby)}</rt></ruby>`);
    }
  }

  const safeFontSize = Math.round(clampFinite(config.fontSizePx, 14, 96, 28));
  const safeLineHeight = clampFinite(config.lineHeightRatio, 1.0, 2.8, 1.75);
  const safeTracking = clampFinite(config.trackingEm, -0.2, 0.6, 0);
  const safeRubyRatio = Math.round(clampFinite(config.rubySizeRatioPct, 30, 70, 50));
  const writingCss = config.writingMode === "vertical-rl" ? "vertical-rl" : "horizontal-tb";
  return [
    `<article class="shitateya-jtypo" data-label="${escapeXml(config.label)}" style="writing-mode:${writingCss};color:${fg};background:${bg};font-size:${safeFontSize}px;line-height:${safeLineHeight};letter-spacing:${safeTracking}em;">`,
    `  <style>.shitateya-jtypo .tcy{text-combine-upright:all;-webkit-text-combine:horizontal;}.shitateya-jtypo rt{font-size:${safeRubyRatio}%;}</style>`,
    `  <p>${bodyParts.join("")}</p>`,
    `</article>`,
  ].join("\n");
}

export function exportTypographyPackJson(
  config: JapaneseTypographyConfig,
  exportedAt = new Date().toISOString(),
): string {
  const pack: TypographyPack = {
    schema: JTYPO_PACK_SCHEMA,
    exportedAt,
    config: cloneTypographyConfig(config),
  };
  return JSON.stringify(pack, null, 2);
}

export function exportTypographyCsv(config: JapaneseTypographyConfig): string {
  const layout = layoutJapaneseTypography(config);
  const header = [
    "label",
    "writingMode",
    "rubyMode",
    "rubySizeRatioPct",
    "rubyOffsetPx",
    "tateChuYokoEnabled",
    "tateChuYokoMaxDigits",
    "yakumonoTightenPct",
    "kinsokuMode",
    "trackingEm",
    "lineHeightRatio",
    "maxCharsPerLine",
    "fontSizePx",
    "lineCount",
    "rubyCount",
    "tcyCount",
    "yakumonoTightenCount",
    "kinsokuAdjustmentCount",
    "warningCount",
    "text",
  ].join(",");

  const safeLabel = redactLocalPathsSinglePass(config.label);
  const safeText = redactLocalPathsSinglePass(config.text);
  const row = [
    escapeCsvCell(safeLabel),
    escapeCsvCell(config.writingMode),
    escapeCsvCell(config.rubyMode),
    escapeCsvCell(String(config.rubySizeRatioPct)),
    escapeCsvCell(String(config.rubyOffsetPx)),
    escapeCsvCell(String(config.tateChuYokoEnabled)),
    escapeCsvCell(String(config.tateChuYokoMaxDigits)),
    escapeCsvCell(String(config.yakumonoTightenPct)),
    escapeCsvCell(config.kinsokuMode),
    escapeCsvCell(String(config.trackingEm)),
    escapeCsvCell(String(config.lineHeightRatio)),
    escapeCsvCell(String(config.maxCharsPerLine)),
    escapeCsvCell(String(config.fontSizePx)),
    escapeCsvCell(String(layout.metrics.lineCount)),
    escapeCsvCell(String(layout.metrics.rubyCount)),
    escapeCsvCell(String(layout.metrics.tcyCount)),
    escapeCsvCell(String(layout.metrics.yakumonoTightenCount)),
    escapeCsvCell(String(layout.metrics.kinsokuAdjustmentCount)),
    escapeCsvCell(String(layout.metrics.warningCount)),
    escapeCsvCell(safeText),
  ].join(",");

  return `${JTYPO_CSV_BOM}${header}\n${row}\n`;
}

export function exportTypographyMarkdown(config: JapaneseTypographyConfig): string {
  const layout = layoutJapaneseTypography(config);
  const m = layout.metrics;
  return [
    `# ${escapeMarkdownSinglePass(config.label || "日本語組版ドキュメント")}`,
    "",
    `- 書字方向: ${escapeMarkdownSinglePass(config.writingMode === "vertical-rl" ? "縦書き (vertical-rl)" : "横書き (horizontal-tb)")}`,
    `- ルビ方式: ${escapeMarkdownSinglePass(config.rubyMode === "mono" ? "モノルビ" : "グループルビ")}（比率 ${formatFiniteOrDash(config.rubySizeRatioPct)}% / 間隔 ${formatFiniteOrDash(config.rubyOffsetPx)}px）`,
    `- 縦中横: ${config.tateChuYokoEnabled ? `有効（最大 ${formatFiniteOrDash(config.tateChuYokoMaxDigits)} 桁）` : "無効"}`,
    `- 約物詰め: ${formatFiniteOrDash(config.yakumonoTightenPct)}%（適用 ${formatFiniteOrDash(m.yakumonoTightenCount)} 回）`,
    `- 禁則処理: ${escapeMarkdownSinglePass(config.kinsokuMode)}（補正 ${formatFiniteOrDash(m.kinsokuAdjustmentCount)} 回）`,
    `- 組版指標: 行数 ${formatFiniteOrDash(m.lineCount)} / 文字数 ${formatFiniteOrDash(m.charCount)} / ルビ ${formatFiniteOrDash(m.rubyCount)} / 縦中横 ${formatFiniteOrDash(m.tcyCount)} / 警告 ${formatFiniteOrDash(m.warningCount)}`,
    "",
    "## 本文",
    "",
    escapeMarkdownSinglePass(config.text),
    "",
  ].join("\n");
}

export function importTypographyPackJson(
  rawJson: string,
): ValidationResult<JapaneseTypographyConfig> {
  const scanRes = scanStrictJsonText(rawJson, {
    maxBytes: JTYPO_MAX_IMPORT_BYTES,
    maxNodes: JTYPO_MAX_JSON_NODES,
    maxDepth: JTYPO_MAX_JSON_DEPTH,
    rejectQuarantined: true,
  });
  if (!scanRes.ok) return scanRes;
  const obj = scanRes.value;
  if (obj.schema !== JTYPO_PACK_SCHEMA) {
    return {
      ok: false,
      error: `未対応のスキーマです（期待値: ${JTYPO_PACK_SCHEMA}）。`,
    };
  }
  return validateTypographyConfig(obj.config);
}
