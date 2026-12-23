/**
 * Pure domain calculation, validation, and safe export engine for Motion Graphics
 * Templates (MOGRT / Essential Graphics / Fusion Titles style) with Responsive
 * Design - Time intro/outro protection. (Issue #1268)
 *
 * Zero DOM / React / Rust / IPC dependencies.
 */

export const MOGRT_PACK_SCHEMA = "shitateya.mogrt-template-pack" as const;
export const MOGRT_PACK_VERSION = 1 as const;
export const MOGRT_STORAGE_KEY = "shitateya.mogrt_templates.v1" as const;
export const MOGRT_STORAGE_SCHEMA = "shitateya.mogrt-storage-envelope" as const;
export const MOGRT_STORAGE_VERSION = 1 as const;

export const MAX_MOGRT_TEMPLATES = 24;
export const MAX_MOGRT_HISTORY = 50;
export const MAX_MOGRT_PACK_BYTES = 1_048_576; // 1 MiB
export const MAX_MOGRT_PACK_NODES = 10_000;
export const MAX_MOGRT_STORAGE_BYTES = 4_194_304; // 4 MiB
export const MAX_MOGRT_STORAGE_NODES = 100_000;
export const MAX_MOGRT_JSON_DEPTH = 16;
export const MAX_KINETIC_TOKENS = 48;
export const MAX_TEXT_LENGTH = 120;
export const MAX_NAME_LENGTH = 60;
export const MAX_AFFIX_LENGTH = 16;

export const CSV_UTF8_BOM = "\uFEFF" as const;

export type MotionGraphicsCategory =
  "lower-third" | "kinetic-type" | "promo-badge" | "title-card" | "social-cta" | "stat-counter";

export type MotionGraphicsEasingId =
  "linear" | "ease-out-cubic" | "ease-in-out-cubic" | "overshoot-back" | "spring-snap";

export type MotionGraphicsAspectRatio = "16:9" | "9:16" | "1:1";
export type MotionGraphicsKineticUnit = "word" | "char";
export type MotionGraphicsColorRole = "accent" | "ok" | "warn" | "danger" | "panel" | "surface";
export type MotionGraphicsTextColorRole = "primary" | "on-solid" | "secondary";
export type MotionGraphicsAnchor =
  "bottom-left" | "bottom-center" | "center" | "top-left" | "top-right";

export interface MotionGraphicsColorTokens {
  readonly bgRole: MotionGraphicsColorRole;
  readonly accentRole: MotionGraphicsColorRole;
  readonly textRole: MotionGraphicsTextColorRole;
}

export interface MotionGraphicsTiming {
  readonly introSec: number;
  readonly outroSec: number;
  readonly totalDurationSec: number;
  readonly easing: MotionGraphicsEasingId;
}

export interface MotionGraphicsCounterConfig {
  readonly startValue: number;
  readonly endValue: number;
  readonly decimals: number;
  readonly useGrouping: boolean;
  readonly prefix: string;
  readonly suffix: string;
}

export interface MotionGraphicsTemplate {
  readonly id: string;
  readonly category: MotionGraphicsCategory;
  readonly name: string;
  readonly primaryText: string;
  readonly secondaryText: string;
  readonly fontSizePx: number;
  readonly offsetXPct: number;
  readonly offsetYPct: number;
  readonly anchor: MotionGraphicsAnchor;
  readonly colors: MotionGraphicsColorTokens;
  readonly timing: MotionGraphicsTiming;
  readonly kineticUnit: MotionGraphicsKineticUnit;
  readonly staggerSec: number;
  readonly counter: MotionGraphicsCounterConfig;
  readonly locked: boolean;
}

export interface MotionGraphicsPackV1 {
  readonly schema: typeof MOGRT_PACK_SCHEMA;
  readonly version: typeof MOGRT_PACK_VERSION;
  readonly templates: readonly MotionGraphicsTemplate[];
}

export interface MotionGraphicsCategoryMeta {
  readonly id: MotionGraphicsCategory;
  readonly labelJa: string;
  readonly summaryJa: string;
}

export const MOGRT_CATEGORIES: readonly MotionGraphicsCategoryMeta[] = [
  {
    id: "lower-third",
    labelJa: "ローワーサード",
    summaryJa: "肩書きと氏名の帯表示",
  },
  {
    id: "kinetic-type",
    labelJa: "キネティックタイポ",
    summaryJa: "1語／1文字ずつ登場する強調文字",
  },
  {
    id: "promo-badge",
    labelJa: "訴求バッジ",
    summaryJa: "時給・キャンペーン強調タグ",
  },
  {
    id: "title-card",
    labelJa: "タイトルカード",
    summaryJa: "チャプター見出し・章扉",
  },
  {
    id: "social-cta",
    labelJa: "SNS 誘導バー",
    summaryJa: "フォロー・登録案内バー",
  },
  {
    id: "stat-counter",
    labelJa: "数値カウントアップ",
    summaryJa: "実績数値の補間表示",
  },
] as const;

export const MOGRT_EASING_OPTIONS: ReadonlyArray<{
  readonly id: MotionGraphicsEasingId;
  readonly labelJa: string;
}> = [
  { id: "linear", labelJa: "リニア" },
  { id: "ease-out-cubic", labelJa: "イーズアウト" },
  { id: "ease-in-out-cubic", labelJa: "イーズインアウト" },
  { id: "overshoot-back", labelJa: "オーバーシュート" },
  { id: "spring-snap", labelJa: "スプリングスナップ" },
] as const;

export const MOGRT_ASPECT_OPTIONS: ReadonlyArray<{
  readonly id: MotionGraphicsAspectRatio;
  readonly labelJa: string;
  readonly width: number;
  readonly height: number;
  readonly safeTopPct: number;
  readonly safeBottomPct: number;
  readonly safeLeftPct: number;
  readonly safeRightPct: number;
}> = [
  {
    id: "16:9",
    labelJa: "16:9 横型",
    width: 1920,
    height: 1080,
    safeTopPct: 10,
    safeBottomPct: 10,
    safeLeftPct: 8,
    safeRightPct: 8,
  },
  {
    id: "9:16",
    labelJa: "9:16 縦型",
    width: 1080,
    height: 1920,
    safeTopPct: 12,
    safeBottomPct: 18,
    safeLeftPct: 8,
    safeRightPct: 8,
  },
  {
    id: "1:1",
    labelJa: "1:1 正方形",
    width: 1080,
    height: 1080,
    safeTopPct: 10,
    safeBottomPct: 10,
    safeLeftPct: 10,
    safeRightPct: 10,
  },
] as const;

export const MOGRT_COLOR_ROLE_OPTIONS: ReadonlyArray<{
  readonly id: MotionGraphicsColorRole;
  readonly labelJa: string;
  readonly cssVar: string;
  readonly exportHex: string;
}> = [
  { id: "accent", labelJa: "ブルー", cssVar: "var(--accent-focus)", exportHex: "#4b8df8" },
  { id: "ok", labelJa: "グリーン", cssVar: "var(--status-ok)", exportHex: "#3fb97a" },
  { id: "warn", labelJa: "アンバー", cssVar: "var(--status-warn)", exportHex: "#d9a441" },
  { id: "danger", labelJa: "レッド", cssVar: "var(--status-danger)", exportHex: "#e05a5a" },
  { id: "panel", labelJa: "パネル", cssVar: "var(--bg-panel)", exportHex: "#1e2024" },
  { id: "surface", labelJa: "サーフェス", cssVar: "var(--bg-surface)", exportHex: "#25282e" },
] as const;

export const MOGRT_TEXT_ROLE_OPTIONS: ReadonlyArray<{
  readonly id: MotionGraphicsTextColorRole;
  readonly labelJa: string;
  readonly cssVar: string;
  readonly exportHex: string;
}> = [
  { id: "primary", labelJa: "標準文字", cssVar: "var(--text-primary)", exportHex: "#e6e8ec" },
  { id: "on-solid", labelJa: "強調上文字", cssVar: "var(--accent-on-solid)", exportHex: "#111318" },
  { id: "secondary", labelJa: "補助文字", cssVar: "var(--text-secondary)", exportHex: "#b0b6c2" },
] as const;

export const MOGRT_ANCHOR_OPTIONS: ReadonlyArray<{
  readonly id: MotionGraphicsAnchor;
  readonly labelJa: string;
}> = [
  { id: "bottom-left", labelJa: "左下" },
  { id: "bottom-center", labelJa: "下中央" },
  { id: "center", labelJa: "中央" },
  { id: "top-left", labelJa: "左上" },
  { id: "top-right", labelJa: "右上" },
] as const;

const CATEGORY_SET = new Set<MotionGraphicsCategory>(MOGRT_CATEGORIES.map((c) => c.id));
const EASING_SET = new Set<MotionGraphicsEasingId>(MOGRT_EASING_OPTIONS.map((e) => e.id));
const COLOR_ROLE_SET = new Set<MotionGraphicsColorRole>(MOGRT_COLOR_ROLE_OPTIONS.map((c) => c.id));
const TEXT_ROLE_SET = new Set<MotionGraphicsTextColorRole>(
  MOGRT_TEXT_ROLE_OPTIONS.map((c) => c.id),
);
const ANCHOR_SET = new Set<MotionGraphicsAnchor>(MOGRT_ANCHOR_OPTIONS.map((a) => a.id));
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function formatCategoryLabelJa(category: MotionGraphicsCategory): string {
  return MOGRT_CATEGORIES.find((c) => c.id === category)?.labelJa ?? "テンプレート";
}

export function formatEasingLabelJa(easing: MotionGraphicsEasingId): string {
  return MOGRT_EASING_OPTIONS.find((e) => e.id === easing)?.labelJa ?? "イーズアウト";
}

export function formatAspectLabelJa(aspect: MotionGraphicsAspectRatio): string {
  return MOGRT_ASPECT_OPTIONS.find((a) => a.id === aspect)?.labelJa ?? "16:9 横型";
}

export function resolveColorCssVar(role: MotionGraphicsColorRole): string {
  return MOGRT_COLOR_ROLE_OPTIONS.find((c) => c.id === role)?.cssVar ?? "var(--accent-focus)";
}

export function resolveTextCssVar(role: MotionGraphicsTextColorRole): string {
  return MOGRT_TEXT_ROLE_OPTIONS.find((c) => c.id === role)?.cssVar ?? "var(--text-primary)";
}

function resolveColorExportHex(role: MotionGraphicsColorRole): string {
  return MOGRT_COLOR_ROLE_OPTIONS.find((c) => c.id === role)?.exportHex ?? "#4b8df8";
}

function resolveTextExportHex(role: MotionGraphicsTextColorRole): string {
  return MOGRT_TEXT_ROLE_OPTIONS.find((c) => c.id === role)?.exportHex ?? "#e6e8ec";
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  const clamped = value === 0 ? 0 : value;
  return clamped;
}

export function normalizeZero(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  return value;
}

export function stripControlChars(input: string, preserveNewlines = false): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (preserveNewlines && (code === 0x09 || code === 0x0a)) {
      out += input[i];
      continue;
    }
    if (code <= 0x1f || code === 0x7f) continue;
    out += input[i];
  }
  return out;
}

export function hasControlChars(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function hasLoneSurrogate(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = input.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function utf8ByteLength(input: string): number {
  return new TextEncoder().encode(input).length;
}

function makeTemplateId(category: MotionGraphicsCategory, seq: number): string {
  return `mogrt_${category.replace(/-/g, "_")}_${seq}`;
}

export function createTemplateFromCategory(
  category: MotionGraphicsCategory,
  seq = 1,
): MotionGraphicsTemplate {
  const safeSeq = Math.max(1, Math.floor(clampFinite(seq, 1, 99999, 1)));
  const baseCounter: MotionGraphicsCounterConfig = {
    startValue: 0,
    endValue: 125000,
    decimals: 0,
    useGrouping: true,
    prefix: "¥",
    suffix: "",
  };
  switch (category) {
    case "lower-third":
      return {
        id: makeTemplateId(category, safeSeq),
        category,
        name: `ローワーサード ${safeSeq}`,
        primaryText: "山田 太郎",
        secondaryText: "映像ディレクター・編集担当",
        fontSizePx: 38,
        offsetXPct: 0,
        offsetYPct: 0,
        anchor: "bottom-left",
        colors: { bgRole: "panel", accentRole: "accent", textRole: "primary" },
        timing: { introSec: 0.6, outroSec: 0.5, totalDurationSec: 5.0, easing: "ease-out-cubic" },
        kineticUnit: "word",
        staggerSec: 0.08,
        counter: baseCounter,
        locked: false,
      };
    case "kinetic-type":
      return {
        id: makeTemplateId(category, safeSeq),
        category,
        name: `キネティックタイポ ${safeSeq}`,
        primaryText: "今すぐ 差がつく 映像編集",
        secondaryText: "リズム重視の強調テロップ",
        fontSizePx: 54,
        offsetXPct: 0,
        offsetYPct: 0,
        anchor: "center",
        colors: { bgRole: "surface", accentRole: "warn", textRole: "primary" },
        timing: { introSec: 0.9, outroSec: 0.45, totalDurationSec: 3.5, easing: "overshoot-back" },
        kineticUnit: "word",
        staggerSec: 0.14,
        counter: baseCounter,
        locked: false,
      };
    case "promo-badge":
      return {
        id: makeTemplateId(category, safeSeq),
        category,
        name: `訴求バッジ ${safeSeq}`,
        primaryText: "期間限定 20% OFF",
        secondaryText: "キャンペーン実施中",
        fontSizePx: 32,
        offsetXPct: 0,
        offsetYPct: 0,
        anchor: "top-right",
        colors: { bgRole: "danger", accentRole: "warn", textRole: "on-solid" },
        timing: { introSec: 0.45, outroSec: 0.35, totalDurationSec: 4.0, easing: "spring-snap" },
        kineticUnit: "word",
        staggerSec: 0.08,
        counter: baseCounter,
        locked: false,
      };
    case "title-card":
      return {
        id: makeTemplateId(category, safeSeq),
        category,
        name: `タイトルカード ${safeSeq}`,
        primaryText: "第1章 はじめに",
        secondaryText: "全体の構成とポイント",
        fontSizePx: 62,
        offsetXPct: 0,
        offsetYPct: 0,
        anchor: "center",
        colors: { bgRole: "panel", accentRole: "accent", textRole: "primary" },
        timing: {
          introSec: 0.8,
          outroSec: 0.7,
          totalDurationSec: 4.5,
          easing: "ease-in-out-cubic",
        },
        kineticUnit: "char",
        staggerSec: 0.04,
        counter: baseCounter,
        locked: false,
      };
    case "social-cta":
      return {
        id: makeTemplateId(category, safeSeq),
        category,
        name: `SNS 誘導バー ${safeSeq}`,
        primaryText: "チャンネル登録・フォロー",
        secondaryText: "@shitateya_studio",
        fontSizePx: 30,
        offsetXPct: 0,
        offsetYPct: 0,
        anchor: "bottom-center",
        colors: { bgRole: "accent", accentRole: "ok", textRole: "on-solid" },
        timing: { introSec: 0.5, outroSec: 0.5, totalDurationSec: 4.0, easing: "ease-out-cubic" },
        kineticUnit: "word",
        staggerSec: 0.08,
        counter: baseCounter,
        locked: false,
      };
    case "stat-counter":
      return {
        id: makeTemplateId(category, safeSeq),
        category,
        name: `数値カウントアップ ${safeSeq}`,
        primaryText: "累計再生数",
        secondaryText: "直近30日間の実績",
        fontSizePx: 58,
        offsetXPct: 0,
        offsetYPct: 0,
        anchor: "center",
        colors: { bgRole: "panel", accentRole: "ok", textRole: "primary" },
        timing: { introSec: 1.2, outroSec: 0.5, totalDurationSec: 4.5, easing: "ease-out-cubic" },
        kineticUnit: "word",
        staggerSec: 0.08,
        counter: {
          startValue: 0,
          endValue: 128500,
          decimals: 0,
          useGrouping: true,
          prefix: "",
          suffix: " 回",
        },
        locked: false,
      };
  }
}

export function createDefaultTemplates(): MotionGraphicsTemplate[] {
  return [
    createTemplateFromCategory("lower-third", 1),
    createTemplateFromCategory("kinetic-type", 2),
    createTemplateFromCategory("stat-counter", 3),
  ];
}

export function cloneTemplate(tpl: MotionGraphicsTemplate): MotionGraphicsTemplate {
  return {
    ...tpl,
    colors: { ...tpl.colors },
    timing: { ...tpl.timing },
    counter: { ...tpl.counter },
  };
}

/**
 * Evaluates one of the 5 named easing curves.
 * All curves guarantee f(0) === 0, f(1) === 1, and finite outputs.
 * linear / ease-out-cubic / ease-in-out-cubic strictly stay inside [0, 1].
 * overshoot-back / spring-snap permit overshoot strictly inside (0, 1).
 */
export function evaluateEasing(easing: MotionGraphicsEasingId, progress: number): number {
  const t = clampFinite(progress, 0, 1, 0);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  switch (easing) {
    case "linear":
      return t;
    case "ease-out-cubic": {
      const inv = 1 - t;
      return clampFinite(1 - inv * inv * inv, 0, 1, t);
    }
    case "ease-in-out-cubic": {
      const val = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      return clampFinite(val, 0, 1, t);
    }
    case "overshoot-back": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      const inv = t - 1;
      return normalizeZero(1 + c3 * inv * inv * inv + c1 * inv * inv);
    }
    case "spring-snap": {
      const raw = (x: number) => 1 - Math.exp(-7 * x) * Math.cos(11 * x);
      const endOffset = raw(1) - 1;
      const val = raw(t) - t * endOffset;
      return normalizeZero(val);
    }
  }
}

export interface ResponsiveTimeEvaluation {
  readonly timeSec: number;
  readonly totalDurationSec: number;
  readonly introSec: number;
  readonly outroSec: number;
  readonly effectiveIntroSec: number;
  readonly effectiveOutroSec: number;
  readonly holdSec: number;
  readonly scale: number;
  readonly phase: "intro" | "hold" | "outro";
  readonly rawProgress: number;
  readonly easedProgress: number;
}

/**
 * Responsive Design - Time evaluator.
 * Preserves exact intro/outro speed in seconds whenever totalDurationSec >= introSec + outroSec.
 * Proportionally scales intro/outro down with holdSec = 0 when totalDurationSec < introSec + outroSec.
 */
export function evaluateResponsiveTime(
  timing: MotionGraphicsTiming,
  timeSecInput: number,
): ResponsiveTimeEvaluation {
  const totalDurationSec = clampFinite(timing.totalDurationSec, 0.2, 120, 4.0);
  const introSec = clampFinite(timing.introSec, 0, 60, 0.6);
  const outroSec = clampFinite(timing.outroSec, 0, 60, 0.6);
  const timeSec = clampFinite(timeSecInput, 0, totalDurationSec, 0);

  const rawSum = introSec + outroSec;
  let scale = 1;
  let effectiveIntroSec = introSec;
  let effectiveOutroSec = outroSec;
  let holdSec = Math.max(0, totalDurationSec - rawSum);

  if (rawSum > totalDurationSec && rawSum > 0) {
    scale = totalDurationSec / rawSum;
    effectiveIntroSec = introSec * scale;
    effectiveOutroSec = outroSec * scale;
    holdSec = 0;
  }

  let phase: "intro" | "hold" | "outro" = "hold";
  let rawProgress = 1;
  const outroStart = totalDurationSec - effectiveOutroSec;

  if (effectiveIntroSec > 0 && timeSec < effectiveIntroSec) {
    phase = "intro";
    rawProgress = clampFinite(timeSec / effectiveIntroSec, 0, 1, 0);
  } else if (effectiveOutroSec > 0 && timeSec > outroStart) {
    phase = "outro";
    rawProgress = clampFinite((totalDurationSec - timeSec) / effectiveOutroSec, 0, 1, 0);
  } else {
    phase = "hold";
    rawProgress = 1;
  }

  const easedProgress = evaluateEasing(timing.easing, rawProgress);
  return {
    timeSec: normalizeZero(timeSec),
    totalDurationSec,
    introSec,
    outroSec,
    effectiveIntroSec: normalizeZero(effectiveIntroSec),
    effectiveOutroSec: normalizeZero(effectiveOutroSec),
    holdSec: normalizeZero(holdSec),
    scale: normalizeZero(scale),
    phase,
    rawProgress: normalizeZero(rawProgress),
    easedProgress: normalizeZero(easedProgress),
  };
}

export function splitKineticTokens(text: string, unit: MotionGraphicsKineticUnit): string[] {
  const cleaned = stripControlChars(text, false);
  if (unit === "char") {
    return Array.from(cleaned).filter((ch) => ch.trim().length > 0);
  }
  return cleaned
    .split(/[\s\u3000]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export interface KineticTokenState {
  readonly index: number;
  readonly token: string;
  readonly startSec: number;
  readonly endSec: number;
  readonly progress: number;
  readonly easedProgress: number;
}

export function evaluateKineticTokens(
  template: MotionGraphicsTemplate,
  timeEval: ResponsiveTimeEvaluation,
): KineticTokenState[] {
  const rawTokens = splitKineticTokens(template.primaryText, template.kineticUnit);
  const tokens = rawTokens.length > 0 ? rawTokens : [""];
  const activeCount = Math.min(tokens.length, MAX_KINETIC_TOKENS);
  const effIntro = timeEval.effectiveIntroSec;
  const safeStagger = clampFinite(template.staggerSec, 0, 5, 0.08);
  const denom = Math.max(1, activeCount - 1);
  const step = effIntro > 0 ? Math.min(safeStagger, (effIntro * 0.65) / denom) : 0;
  const itemDur = effIntro > 0 ? effIntro - step * (activeCount - 1) : 0;

  return tokens.map((token, index) => {
    const clampedIdx = Math.min(index, MAX_KINETIC_TOKENS - 1);
    const startSec = step * clampedIdx;
    const endSec = startSec + itemDur;

    if (timeEval.phase === "outro") {
      return {
        index,
        token,
        startSec: normalizeZero(startSec),
        endSec: normalizeZero(endSec),
        progress: timeEval.rawProgress,
        easedProgress: timeEval.easedProgress,
      };
    }

    if (effIntro <= 0 || itemDur <= 0 || timeEval.phase === "hold") {
      return {
        index,
        token,
        startSec: normalizeZero(startSec),
        endSec: normalizeZero(endSec),
        progress: 1,
        easedProgress: 1,
      };
    }

    const raw = clampFinite((timeEval.timeSec - startSec) / itemDur, 0, 1, 0);
    return {
      index,
      token,
      startSec: normalizeZero(startSec),
      endSec: normalizeZero(endSec),
      progress: normalizeZero(raw),
      easedProgress: normalizeZero(evaluateEasing(template.timing.easing, raw)),
    };
  });
}

export interface StatCounterEvaluation {
  readonly numericValue: number;
  readonly formatted: string;
}

export function evaluateStatCounter(
  config: MotionGraphicsCounterConfig,
  progress: number,
): StatCounterEvaluation {
  const start = clampFinite(config.startValue, -1e12, 1e12, 0);
  const end = clampFinite(config.endValue, -1e12, 1e12, 0);
  const decimals = Math.round(clampFinite(config.decimals, 0, 4, 0));
  const p = clampFinite(progress, 0, 1, 0);

  let rawValue: number;
  if (p <= 0) {
    rawValue = start;
  } else if (p >= 1) {
    rawValue = end;
  } else {
    rawValue = start + (end - start) * p;
  }
  const numericValue = normalizeZero(rawValue);
  const fixedStr = numericValue.toFixed(decimals);
  const roundedVal = normalizeZero(Number(fixedStr));
  const [intPartRaw, fracPart] = Math.abs(roundedVal).toFixed(decimals).split(".");
  const sign = roundedVal < 0 ? "-" : "";
  const intPart = config.useGrouping
    ? intPartRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    : intPartRaw;
  const numBody = fracPart !== undefined ? `${sign}${intPart}.${fracPart}` : `${sign}${intPart}`;
  const prefix = stripControlChars(config.prefix ?? "", false).slice(0, MAX_AFFIX_LENGTH);
  const suffix = stripControlChars(config.suffix ?? "", false).slice(0, MAX_AFFIX_LENGTH);
  return { numericValue: roundedVal, formatted: `${prefix}${numBody}${suffix}` };
}

export interface SafeAreaGeometry {
  readonly width: number;
  readonly height: number;
  readonly safeX: number;
  readonly safeY: number;
  readonly safeW: number;
  readonly safeH: number;
  readonly boxX: number;
  readonly boxY: number;
  readonly boxW: number;
  readonly boxH: number;
  readonly textAlign: "left" | "center" | "right";
}

export function computeSafeAreaLayout(
  template: MotionGraphicsTemplate,
  aspect: MotionGraphicsAspectRatio,
): SafeAreaGeometry {
  const spec = MOGRT_ASPECT_OPTIONS.find((a) => a.id === aspect) ?? MOGRT_ASPECT_OPTIONS[0];
  const safeX = (spec.width * spec.safeLeftPct) / 100;
  const safeY = (spec.height * spec.safeTopPct) / 100;
  const safeW = (spec.width * (100 - spec.safeLeftPct - spec.safeRightPct)) / 100;
  const safeH = (spec.height * (100 - spec.safeTopPct - spec.safeBottomPct)) / 100;

  const baseWRatio =
    template.category === "lower-third"
      ? aspect === "9:16"
        ? 0.92
        : 0.56
      : template.category === "promo-badge"
        ? aspect === "9:16"
          ? 0.68
          : 0.36
        : template.category === "social-cta"
          ? aspect === "9:16"
            ? 0.88
            : 0.62
          : 0.86;
  const boxW = Math.max(120, Math.min(safeW, safeW * baseWRatio));
  const fontScale = clampFinite(template.fontSizePx, 14, 120, 38);
  const boxH = Math.max(
    90,
    Math.min(
      safeH * 0.6,
      template.category === "title-card" || template.category === "stat-counter"
        ? fontScale * 3.2
        : fontScale * 2.55,
    ),
  );

  let baseX = safeX;
  let baseY = safeY + (safeH - boxH) / 2;
  let textAlign: "left" | "center" | "right" = "left";

  switch (template.anchor) {
    case "bottom-left":
      baseX = safeX;
      baseY = safeY + safeH - boxH;
      textAlign = "left";
      break;
    case "bottom-center":
      baseX = safeX + (safeW - boxW) / 2;
      baseY = safeY + safeH - boxH;
      textAlign = "center";
      break;
    case "center":
      baseX = safeX + (safeW - boxW) / 2;
      baseY = safeY + (safeH - boxH) / 2;
      textAlign = "center";
      break;
    case "top-left":
      baseX = safeX;
      baseY = safeY;
      textAlign = "left";
      break;
    case "top-right":
      baseX = safeX + safeW - boxW;
      baseY = safeY;
      textAlign = "right";
      break;
  }

  const dx = (clampFinite(template.offsetXPct, -50, 50, 0) / 100) * safeW;
  const dy = (clampFinite(template.offsetYPct, -50, 50, 0) / 100) * safeH;
  const boxX = clampFinite(baseX + dx, safeX, safeX + Math.max(0, safeW - boxW), safeX);
  const boxY = clampFinite(baseY + dy, safeY, safeY + Math.max(0, safeH - boxH), safeY);

  return {
    width: spec.width,
    height: spec.height,
    safeX: normalizeZero(safeX),
    safeY: normalizeZero(safeY),
    safeW: normalizeZero(safeW),
    safeH: normalizeZero(safeH),
    boxX: normalizeZero(boxX),
    boxY: normalizeZero(boxY),
    boxW: normalizeZero(boxW),
    boxH: normalizeZero(boxH),
    textAlign,
  };
}

export function escapeXml(raw: string): string {
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtNum(value: number, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0";
  return String(normalizeZero(Number(value.toFixed(digits))));
}

/**
 * Generates a standalone XML-escaped SVG frame for export.
 * Uses dedicated safe HEX palette resolved from semantic color roles.
 */
export function buildStandaloneSvgFrame(
  template: MotionGraphicsTemplate,
  aspect: MotionGraphicsAspectRatio,
  timeSec: number,
  showSafeGuides = false,
): string {
  const timeEval = evaluateResponsiveTime(template.timing, timeSec);
  const layout = computeSafeAreaLayout(template, aspect);
  const bgHex = resolveColorExportHex(template.colors.bgRole);
  const accentHex = resolveColorExportHex(template.colors.accentRole);
  const textHex = resolveTextExportHex(template.colors.textRole);
  const opacity = clampFinite(timeEval.rawProgress, 0, 1, 1);
  const slideOffset = (1 - timeEval.easedProgress) * 48;
  const tx =
    template.anchor === "top-right"
      ? slideOffset
      : -slideOffset * (layout.textAlign === "left" ? 1 : 0);
  const ty = layout.textAlign === "center" ? slideOffset * 0.6 : 0;

  const headlineText =
    template.category === "stat-counter"
      ? evaluateStatCounter(template.counter, timeEval.easedProgress).formatted
      : template.primaryText;
  const subText =
    template.category === "stat-counter"
      ? `${template.primaryText}${template.secondaryText ? ` / ${template.secondaryText}` : ""}`
      : template.secondaryText;

  const fontSize = clampFinite(template.fontSizePx, 14, 120, 38);
  const subSize = Math.max(14, Math.round(fontSize * 0.46));
  const textX =
    layout.textAlign === "center"
      ? layout.boxX + layout.boxW / 2
      : layout.textAlign === "right"
        ? layout.boxX + layout.boxW - 28
        : layout.boxX + 34;
  const textAnchor =
    layout.textAlign === "center" ? "middle" : layout.textAlign === "right" ? "end" : "start";

  const guideSvg = showSafeGuides
    ? `<rect x="${fmtNum(layout.safeX)}" y="${fmtNum(layout.safeY)}" width="${fmtNum(layout.safeW)}" height="${fmtNum(layout.safeH)}" fill="none" stroke="#4b8df8" stroke-dasharray="12 8" stroke-width="2" />`
    : "";

  const headlineMarkup =
    template.category === "kinetic-type"
      ? evaluateKineticTokens(template, timeEval)
          .map(
            (tk) =>
              `<tspan fill-opacity="${fmtNum(clampFinite(tk.progress, 0, 1, 1), 3)}">${escapeXml(tk.token)}${template.kineticUnit === "word" ? " " : ""}</tspan>`,
          )
          .join("")
      : escapeXml(headlineText);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}">`,
    `<rect x="0" y="0" width="${layout.width}" height="${layout.height}" fill="#141518" />`,
    guideSvg,
    `<g opacity="${fmtNum(opacity, 3)}" transform="translate(${fmtNum(tx)}, ${fmtNum(ty)})">`,
    `<rect x="${fmtNum(layout.boxX)}" y="${fmtNum(layout.boxY)}" width="${fmtNum(layout.boxW)}" height="${fmtNum(layout.boxH)}" rx="10" fill="${escapeXml(bgHex)}" stroke="${escapeXml(accentHex)}" stroke-width="3" />`,
    `<rect x="${fmtNum(layout.boxX)}" y="${fmtNum(layout.boxY)}" width="12" height="${fmtNum(layout.boxH)}" rx="4" fill="${escapeXml(accentHex)}" />`,
    `<text x="${fmtNum(textX)}" y="${fmtNum(layout.boxY + layout.boxH * 0.48)}" text-anchor="${textAnchor}" font-family="sans-serif" font-size="${fmtNum(fontSize, 0)}" font-weight="700" fill="${escapeXml(textHex)}">${headlineMarkup}</text>`,
    `<text x="${fmtNum(textX)}" y="${fmtNum(layout.boxY + layout.boxH * 0.78)}" text-anchor="${textAnchor}" font-family="sans-serif" font-size="${fmtNum(subSize, 0)}" fill="${escapeXml(textHex)}" fill-opacity="0.86">${escapeXml(subText)}</text>`,
    `</g>`,
    `</svg>`,
  ].join("\n");
}

function sanitizeCssIdentifier(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40);
  if (!cleaned || /^[0-9]/.test(cleaned)) return fallback;
  return cleaned;
}

const CSS_DANGEROUS_PATTERN = /(?:;|}|{|\/\*|\*\/|url\s*\(|@import|expression\s*\(|javascript:)/gi;

function sanitizeCssValue(raw: string, fallback: string): string {
  const trimmed = stripControlChars(raw, false).trim();
  if (!trimmed || CSS_DANGEROUS_PATTERN.test(trimmed)) {
    CSS_DANGEROUS_PATTERN.lastIndex = 0;
    return fallback;
  }
  CSS_DANGEROUS_PATTERN.lastIndex = 0;
  return trimmed;
}

function easingToCssTiming(easing: MotionGraphicsEasingId): string {
  switch (easing) {
    case "linear":
      return "linear";
    case "ease-out-cubic":
      return "cubic-bezier(0.33, 1, 0.68, 1)";
    case "ease-in-out-cubic":
      return "cubic-bezier(0.65, 0, 0.35, 1)";
    case "overshoot-back":
      return "cubic-bezier(0.34, 1.56, 0.64, 1)";
    case "spring-snap":
      return "cubic-bezier(0.22, 1.38, 0.36, 1)";
  }
}

export function exportCssKeyframes(template: MotionGraphicsTemplate): string {
  const timeEval = evaluateResponsiveTime(template.timing, 0);
  const total = timeEval.totalDurationSec;
  const introEndPct = clampFinite((timeEval.effectiveIntroSec / total) * 100, 0, 100, 15);
  const outroStartPct = clampFinite(
    ((total - timeEval.effectiveOutroSec) / total) * 100,
    introEndPct,
    100,
    85,
  );
  const animName = sanitizeCssIdentifier(`mogrt-${template.category}`, "mogrt-template");
  const bg = sanitizeCssValue(resolveColorExportHex(template.colors.bgRole), "#1e2024");
  const accent = sanitizeCssValue(resolveColorExportHex(template.colors.accentRole), "#4b8df8");
  const fg = sanitizeCssValue(resolveTextExportHex(template.colors.textRole), "#e6e8ec");
  const easingCss = sanitizeCssValue(easingToCssTiming(template.timing.easing), "ease-out");
  const fontSize = Math.round(clampFinite(template.fontSizePx, 14, 120, 38));

  return [
    `@keyframes ${animName} {`,
    `  0% { opacity: 0; transform: translate3d(-24px, 0, 0); }`,
    `  ${fmtNum(introEndPct, 2)}% { opacity: 1; transform: translate3d(0, 0, 0); }`,
    `  ${fmtNum(outroStartPct, 2)}% { opacity: 1; transform: translate3d(0, 0, 0); }`,
    `  100% { opacity: 0; transform: translate3d(24px, 0, 0); }`,
    `}`,
    `.${animName} {`,
    `  background-color: ${bg};`,
    `  border-left: 6px solid ${accent};`,
    `  color: ${fg};`,
    `  font-size: ${fontSize}px;`,
    `  animation: ${animName} ${fmtNum(total, 2)}s ${easingCss} both;`,
    `}`,
  ].join("\n");
}

/**
 * Strips local filesystem paths (file://localhost, space-containing file:///,
 * UNIX /Users|/home|..., Windows C:\..., UNC \\server\share\...) while keeping
 * surrounding ordinary text and ratios like 1/2 intact.
 */
export function redactLocalPaths(input: string): string {
  let out = input;
  // file://localhost/... or file:///...
  // Allow spaces ONLY when terminating at a known file extension; otherwise stop at whitespace.
  out = out.replace(
    /file:\/\/(?:localhost)?\/(?:[^\r\n"'<>|]*?\.(?:mp4|mov|m4v|mkv|webm|avi|png|jpe?g|webp|avif|gif|svg|psd|wav|mp3|aac|flac|ogg|json|csv|md|txt|pdf|zip|srt|vtt|ass|xml|edl|fcpxml|sht)(?=$|[\s"'<>|)\]、。）」])|[^\s"'<>|)]+)/gi,
    "[パス除去]",
  );
  // UNC paths \\server\share\...
  out = out.replace(/\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._$-]+(?:\\[^\s"'<>|]*)*/g, "[パス除去]");
  // Windows drive paths C:\...
  out = out.replace(/\b[A-Za-z]:\\[^\s"'<>|]+/g, "[パス除去]");
  // UNIX absolute sensitive roots (preserve ratios like 1/2 and normal words)
  out = out.replace(
    /(?:^|(?<=[\s(["'`=:：]))\/(?:Users|home|tmp|var|etc|opt|mnt|Volumes|private)\/[^\s"'<>|)]+/g,
    "[パス除去]",
  );
  return out;
}

function isFormulaStartAfterIgnoredPrefix(input: string): boolean {
  let i = 0;
  while (i < input.length) {
    const code = input.charCodeAt(i);
    // Skip regular whitespace, NBSP, embedded BOM, and control chars
    if (code <= 0x20 || code === 0x7f || code === 0x00a0 || code === 0xfeff) {
      i += 1;
      continue;
    }
    const ch = input[i];
    return ch === "=" || ch === "+" || ch === "-" || ch === "@";
  }
  return false;
}

export function escapeCsvCell(raw: string | number | boolean): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  if (typeof raw === "boolean") {
    return raw ? "はい" : "いいえ";
  }
  const redacted = redactLocalPaths(String(raw));
  const flattened = stripControlChars(redacted, true)
    .replace(/\uFEFF/g, "")
    .replace(/\r\n/g, " ")
    .replace(/\n/g, " ")
    .replace(/\t/g, " ");
  // Check original redacted string as well so leading \t or \r still triggers formula guard
  const formulaRisk = /^[\t\r]/.test(redacted) || isFormulaStartAfterIgnoredPrefix(redacted);
  const safe = formulaRisk ? `'${flattened}` : flattened;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportMotionGraphicsCsv(
  templates: readonly MotionGraphicsTemplate[],
  aspect: MotionGraphicsAspectRatio,
): string {
  const header = [
    "テンプレート名",
    "カテゴリ",
    "主文言",
    "副文言",
    "画面比率",
    "全体尺(秒)",
    "導入保護(秒)",
    "退場保護(秒)",
    "実導入(秒)",
    "実退場(秒)",
    "保持(秒)",
    "縮小倍率",
    "イージング",
    "ロック",
  ]
    .map((h) => escapeCsvCell(h))
    .join(",");

  const rows = templates.map((tpl) => {
    const ev = evaluateResponsiveTime(tpl.timing, 0);
    return [
      escapeCsvCell(tpl.name),
      escapeCsvCell(formatCategoryLabelJa(tpl.category)),
      escapeCsvCell(tpl.primaryText),
      escapeCsvCell(tpl.secondaryText),
      escapeCsvCell(aspect),
      escapeCsvCell(ev.totalDurationSec),
      escapeCsvCell(ev.introSec),
      escapeCsvCell(ev.outroSec),
      escapeCsvCell(Number(ev.effectiveIntroSec.toFixed(3))),
      escapeCsvCell(Number(ev.effectiveOutroSec.toFixed(3))),
      escapeCsvCell(Number(ev.holdSec.toFixed(3))),
      escapeCsvCell(Number(ev.scale.toFixed(3))),
      escapeCsvCell(formatEasingLabelJa(tpl.timing.easing)),
      escapeCsvCell(tpl.locked),
    ].join(",");
  });

  // Always emit exactly one leading BOM
  return `${CSV_UTF8_BOM}${[header, ...rows].join("\n")}`;
}

export function escapeMarkdownCell(raw: string): string {
  const cleaned = stripControlChars(redactLocalPaths(raw), false).replace(/\uFEFF/g, "");
  return cleaned.replace(/[\\|*_`<>[\]]/g, (ch) => `\\${ch}`);
}

export function formatFiniteMarkdownNumber(value: number, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return String(normalizeZero(Number(value.toFixed(digits))));
}

export function exportMotionGraphicsMarkdown(
  templates: readonly MotionGraphicsTemplate[],
  aspect: MotionGraphicsAspectRatio,
): string {
  const lines: string[] = [
    "# モーショングラフィックス・テンプレート仕様書",
    "",
    `- 画面比率: ${escapeMarkdownCell(formatAspectLabelJa(aspect))}`,
    `- 件数: ${formatFiniteMarkdownNumber(templates.length, 0)} 件`,
    "",
    "| 名前 | カテゴリ | 主文言 | 全体尺(秒) | 導入保護(秒) | 退場保護(秒) | 保持(秒) | イージング |",
    "| :--- | :--- | :--- | ---: | ---: | ---: | ---: | :--- |",
  ];

  for (const tpl of templates) {
    const rawTotal = tpl.timing.totalDurationSec;
    const rawIntro = tpl.timing.introSec;
    const rawOutro = tpl.timing.outroSec;
    const allFinite =
      Number.isFinite(rawTotal) && Number.isFinite(rawIntro) && Number.isFinite(rawOutro);
    const ev = evaluateResponsiveTime(tpl.timing, 0);
    lines.push(
      `| ${escapeMarkdownCell(tpl.name)} | ${escapeMarkdownCell(formatCategoryLabelJa(tpl.category))} | ${escapeMarkdownCell(tpl.primaryText)} | ${allFinite ? formatFiniteMarkdownNumber(rawTotal) : "—"} | ${allFinite ? formatFiniteMarkdownNumber(rawIntro) : "—"} | ${allFinite ? formatFiniteMarkdownNumber(rawOutro) : "—"} | ${allFinite ? formatFiniteMarkdownNumber(ev.holdSec) : "—"} | ${escapeMarkdownCell(formatEasingLabelJa(tpl.timing.easing))} |`,
    );
  }
  return lines.join("\n");
}

export function serializeMotionGraphicsPackJson(
  templates: readonly MotionGraphicsTemplate[],
): string {
  const pack: MotionGraphicsPackV1 = {
    schema: MOGRT_PACK_SCHEMA,
    version: MOGRT_PACK_VERSION,
    templates: templates.map((t) => cloneTemplate(t)),
  };
  return JSON.stringify(pack, null, 2);
}

/* -------------------------------------------------------------------------- */
/* Strict JSON Structural Scanner (no prototype pollution, duplicate keys,    */
/* trailing garbage, lone surrogates, control chars, or non-finite numbers)   */
/* -------------------------------------------------------------------------- */

export interface StrictJsonLimitOptions {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export interface StrictJsonInspectSuccess {
  readonly ok: true;
  readonly value: Record<string, unknown>;
  readonly bytes: number;
  readonly nodes: number;
  readonly maxDepthSeen: number;
  readonly topLevelSlices: Map<string, string>;
}

export interface StrictJsonInspectFailure {
  readonly ok: false;
  readonly errorJa: string;
}

export function inspectStrictJsonObject(
  raw: string,
  limits: StrictJsonLimitOptions,
): StrictJsonInspectSuccess | StrictJsonInspectFailure {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, errorJa: "JSON データが空です。" };
  }
  const bytes = utf8ByteLength(raw);
  if (bytes > limits.maxBytes) {
    return {
      ok: false,
      errorJa: `JSON サイズ上限（${limits.maxBytes.toLocaleString("ja-JP")} B）を超えています。`,
    };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, errorJa: "不正な文字コード（孤立サロゲート）が含まれています。" };
  }

  let i = 0;
  const n = raw.length;
  let nodes = 0;
  let maxDepthSeen = 0;
  const topLevelSlices = new Map<string, string>();

  const bumpNode = (): void => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      throw new Error(
        `JSON ノード数上限（${limits.maxNodes.toLocaleString("ja-JP")}）を超えています。`,
      );
    }
  };

  const skipWs = (): void => {
    while (i < n) {
      const code = raw.charCodeAt(i);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        i += 1;
        continue;
      }
      break;
    }
  };

  const parseHex4 = (): number => {
    if (i + 4 > n) throw new Error("エスケープ表記が途中で切れています。");
    const hex = raw.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
      throw new Error("不正な Unicode エスケープが含まれています。");
    }
    i += 4;
    return Number.parseInt(hex, 16);
  };

  const parseString = (): string => {
    if (raw[i] !== '"') throw new Error("文字列の開始引用符がありません。");
    i += 1;
    let out = "";
    while (i < n) {
      const ch = raw[i];
      const code = raw.charCodeAt(i);
      if (ch === '"') {
        i += 1;
        return out;
      }
      if (code <= 0x1f || code === 0x7f) {
        throw new Error("文字列内に不正な制御文字が含まれています。");
      }
      if (ch === "\\") {
        i += 1;
        if (i >= n) throw new Error("エスケープが途中で終了しています。");
        const esc = raw[i];
        i += 1;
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
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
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
            const u1 = parseHex4();
            if (u1 >= 0xd800 && u1 <= 0xdbff) {
              if (raw[i] !== "\\" || raw[i + 1] !== "u") {
                throw new Error("不正な孤立サロゲートエスケープが含まれています。");
              }
              i += 2;
              const u2 = parseHex4();
              if (!(u2 >= 0xdc00 && u2 <= 0xdfff)) {
                throw new Error("不正な孤立サロゲートエスケープが含まれています。");
              }
              out += String.fromCharCode(u1, u2);
            } else if (u1 >= 0xdc00 && u1 <= 0xdfff) {
              throw new Error("不正な孤立サロゲートエスケープが含まれています。");
            } else {
              out += String.fromCharCode(u1);
            }
            break;
          }
          default:
            throw new Error("不正なエスケープ文字が含まれています。");
        }
        continue;
      }
      out += ch;
      i += 1;
    }
    throw new Error("文字列の終了引用符がありません。");
  };

  const parseNumber = (): number => {
    const start = i;
    if (raw[i] === "-") i += 1;
    if (i >= n) throw new Error("数値が不正です。");
    if (raw[i] === "0") {
      i += 1;
    } else if (raw[i] >= "1" && raw[i] <= "9") {
      while (i < n && raw[i] >= "0" && raw[i] <= "9") i += 1;
    } else {
      throw new Error("数値が不正です。");
    }
    if (i < n && raw[i] === ".") {
      i += 1;
      if (i >= n || raw[i] < "0" || raw[i] > "9") throw new Error("小数部が不正です。");
      while (i < n && raw[i] >= "0" && raw[i] <= "9") i += 1;
    }
    if (i < n && (raw[i] === "e" || raw[i] === "E")) {
      i += 1;
      if (i < n && (raw[i] === "+" || raw[i] === "-")) i += 1;
      if (i >= n || raw[i] < "0" || raw[i] > "9") throw new Error("指数部が不正です。");
      while (i < n && raw[i] >= "0" && raw[i] <= "9") i += 1;
    }
    const token = raw.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      throw new Error("非有限数（NaN / Infinity）は許可されていません。");
    }
    return normalizeZero(num);
  };

  const parseValue = (depth: number, recordTopLevelSlices: boolean): unknown => {
    skipWs();
    if (i >= n) throw new Error("JSON が途中で終了しています。");
    const ch = raw[i];
    if (ch === "{") {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        throw new Error(`JSON のネスト深さ上限（${limits.maxDepth}）を超えています。`);
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      bumpNode();
      i += 1;
      skipWs();
      const obj: Record<string, unknown> = Object.create(null);
      const seenKeys = new Set<string>();
      if (raw[i] === "}") {
        i += 1;
        return obj;
      }
      while (true) {
        skipWs();
        if (raw[i] !== '"') throw new Error("オブジェクトキーが文字列ではありません。");
        const key = parseString();
        if (FORBIDDEN_KEYS.has(key)) {
          throw new Error("禁止されたキーが含まれています。");
        }
        if (seenKeys.has(key)) {
          throw new Error(`重複したキー（${key}）が含まれています。`);
        }
        seenKeys.add(key);
        skipWs();
        if (raw[i] !== ":") throw new Error("コロン（:）が不足しています。");
        i += 1;
        skipWs();
        const valStart = i;
        const val = parseValue(nextDepth, false);
        const valEnd = i;
        if (recordTopLevelSlices) {
          topLevelSlices.set(key, raw.slice(valStart, valEnd));
        }
        obj[key] = val;
        skipWs();
        if (raw[i] === "}") {
          i += 1;
          return obj;
        }
        if (raw[i] !== ",") throw new Error("オブジェクト区切り文字（,）が不正です。");
        i += 1;
      }
    }
    if (ch === "[") {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        throw new Error(`JSON のネスト深さ上限（${limits.maxDepth}）を超えています。`);
      }
      if (nextDepth > maxDepthSeen) maxDepthSeen = nextDepth;
      bumpNode();
      i += 1;
      skipWs();
      const arr: unknown[] = [];
      if (raw[i] === "]") {
        i += 1;
        return arr;
      }
      while (true) {
        arr.push(parseValue(nextDepth, false));
        skipWs();
        if (raw[i] === "]") {
          i += 1;
          return arr;
        }
        if (raw[i] !== ",") throw new Error("配列区切り文字（,）が不正です。");
        i += 1;
      }
    }
    if (ch === '"') {
      bumpNode();
      return parseString();
    }
    if (ch === "t" && raw.slice(i, i + 4) === "true") {
      bumpNode();
      i += 4;
      return true;
    }
    if (ch === "f" && raw.slice(i, i + 5) === "false") {
      bumpNode();
      i += 5;
      return false;
    }
    if (ch === "n" && raw.slice(i, i + 4) === "null") {
      bumpNode();
      i += 4;
      return null;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      bumpNode();
      return parseNumber();
    }
    throw new Error("不正な JSON 構文が含まれています。");
  };

  try {
    skipWs();
    if (raw[i] !== "{") {
      return { ok: false, errorJa: "JSON のルートは単一オブジェクトである必要があります。" };
    }
    const root = parseValue(0, true) as Record<string, unknown>;
    skipWs();
    if (i !== n) {
      return { ok: false, errorJa: "JSON 末尾に余計な文字が含まれています。" };
    }
    return {
      ok: true,
      value: root,
      bytes,
      nodes,
      maxDepthSeen,
      topLevelSlices,
    };
  } catch (err) {
    return {
      ok: false,
      errorJa: err instanceof Error ? err.message : "JSON 形式が不正です。",
    };
  }
}

function validateSafeText(
  value: unknown,
  labelJa: string,
  maxLen: number,
  allowEmpty: boolean,
): { ok: true; value: string } | { ok: false; errorJa: string } {
  if (typeof value !== "string") {
    return { ok: false, errorJa: `${labelJa}が文字列ではありません。` };
  }
  if (hasControlChars(value)) {
    return { ok: false, errorJa: `${labelJa}に制御文字が含まれています。` };
  }
  if (hasLoneSurrogate(value)) {
    return { ok: false, errorJa: `${labelJa}に不正な文字コードが含まれています。` };
  }
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) {
    return { ok: false, errorJa: `${labelJa}が空です。` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, errorJa: `${labelJa}が長すぎます（最大 ${maxLen} 文字）。` };
  }
  return { ok: true, value: trimmed };
}

function validateFiniteNumber(
  value: unknown,
  labelJa: string,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; errorJa: string } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, errorJa: `${labelJa}が有効な数値ではありません。` };
  }
  if (value < min || value > max) {
    return { ok: false, errorJa: `${labelJa}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(value) };
}

export function validateTemplateRecord(
  value: unknown,
  index: number,
): { ok: true; template: MotionGraphicsTemplate } | { ok: false; errorJa: string } {
  const prefix = `テンプレート ${index + 1} 件目: `;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, errorJa: `${prefix}データ形式が不正です。` };
  }
  const rec = value as Record<string, unknown>;
  const idRes = validateSafeText(rec.id, `${prefix}識別子`, 80, false);
  if (!idRes.ok) return idRes;
  if (!/^[A-Za-z0-9_-]+$/.test(idRes.value)) {
    return { ok: false, errorJa: `${prefix}識別子に不正な文字が含まれています。` };
  }
  if (
    typeof rec.category !== "string" ||
    !CATEGORY_SET.has(rec.category as MotionGraphicsCategory)
  ) {
    return { ok: false, errorJa: `${prefix}カテゴリが不正です。` };
  }
  const nameRes = validateSafeText(rec.name, `${prefix}名前`, MAX_NAME_LENGTH, false);
  if (!nameRes.ok) return nameRes;
  const primaryRes = validateSafeText(rec.primaryText, `${prefix}主文言`, MAX_TEXT_LENGTH, false);
  if (!primaryRes.ok) return primaryRes;
  const secondaryRes = validateSafeText(
    rec.secondaryText ?? "",
    `${prefix}副文言`,
    MAX_TEXT_LENGTH,
    true,
  );
  if (!secondaryRes.ok) return secondaryRes;
  const fontSizeRes = validateFiniteNumber(rec.fontSizePx, `${prefix}文字サイズ`, 14, 120);
  if (!fontSizeRes.ok) return fontSizeRes;
  const offsetXRes = validateFiniteNumber(rec.offsetXPct, `${prefix}横位置`, -50, 50);
  if (!offsetXRes.ok) return offsetXRes;
  const offsetYRes = validateFiniteNumber(rec.offsetYPct, `${prefix}縦位置`, -50, 50);
  if (!offsetYRes.ok) return offsetYRes;
  if (typeof rec.anchor !== "string" || !ANCHOR_SET.has(rec.anchor as MotionGraphicsAnchor)) {
    return { ok: false, errorJa: `${prefix}基準位置が不正です。` };
  }
  if (!rec.colors || typeof rec.colors !== "object" || Array.isArray(rec.colors)) {
    return { ok: false, errorJa: `${prefix}配色設定が不正です。` };
  }
  const colors = rec.colors as Record<string, unknown>;
  if (
    typeof colors.bgRole !== "string" ||
    !COLOR_ROLE_SET.has(colors.bgRole as MotionGraphicsColorRole) ||
    typeof colors.accentRole !== "string" ||
    !COLOR_ROLE_SET.has(colors.accentRole as MotionGraphicsColorRole) ||
    typeof colors.textRole !== "string" ||
    !TEXT_ROLE_SET.has(colors.textRole as MotionGraphicsTextColorRole)
  ) {
    return { ok: false, errorJa: `${prefix}配色トークンが不正です。` };
  }
  if (!rec.timing || typeof rec.timing !== "object" || Array.isArray(rec.timing)) {
    return { ok: false, errorJa: `${prefix}時間保護設定が不正です。` };
  }
  const timing = rec.timing as Record<string, unknown>;
  const introRes = validateFiniteNumber(timing.introSec, `${prefix}導入保護秒数`, 0, 60);
  if (!introRes.ok) return introRes;
  const outroRes = validateFiniteNumber(timing.outroSec, `${prefix}退場保護秒数`, 0, 60);
  if (!outroRes.ok) return outroRes;
  const totalRes = validateFiniteNumber(timing.totalDurationSec, `${prefix}全体尺`, 0.2, 120);
  if (!totalRes.ok) return totalRes;
  if (
    typeof timing.easing !== "string" ||
    !EASING_SET.has(timing.easing as MotionGraphicsEasingId)
  ) {
    return { ok: false, errorJa: `${prefix}イージング指定が不正です。` };
  }
  if (rec.kineticUnit !== "word" && rec.kineticUnit !== "char") {
    return { ok: false, errorJa: `${prefix}キネティック分割単位が不正です。` };
  }
  const staggerRes = validateFiniteNumber(rec.staggerSec, `${prefix}時間差`, 0, 5);
  if (!staggerRes.ok) return staggerRes;

  if (!rec.counter || typeof rec.counter !== "object" || Array.isArray(rec.counter)) {
    return { ok: false, errorJa: `${prefix}数値カウントアップ設定が不正です。` };
  }
  const counter = rec.counter as Record<string, unknown>;
  const startRes = validateFiniteNumber(counter.startValue, `${prefix}開始数値`, -1e12, 1e12);
  if (!startRes.ok) return startRes;
  const endRes = validateFiniteNumber(counter.endValue, `${prefix}終了数値`, -1e12, 1e12);
  if (!endRes.ok) return endRes;
  const decRes = validateFiniteNumber(counter.decimals, `${prefix}小数桁`, 0, 4);
  if (!decRes.ok) return decRes;
  if (typeof counter.useGrouping !== "boolean") {
    return { ok: false, errorJa: `${prefix}カンマ区切り指定が不正です。` };
  }
  const prefixRes = validateSafeText(
    counter.prefix ?? "",
    `${prefix}接頭辞`,
    MAX_AFFIX_LENGTH,
    true,
  );
  if (!prefixRes.ok) return prefixRes;
  const suffixRes = validateSafeText(
    counter.suffix ?? "",
    `${prefix}接尾辞`,
    MAX_AFFIX_LENGTH,
    true,
  );
  if (!suffixRes.ok) return suffixRes;
  if (typeof rec.locked !== "boolean") {
    return { ok: false, errorJa: `${prefix}ロック状態が不正です。` };
  }

  return {
    ok: true,
    template: {
      id: idRes.value,
      category: rec.category as MotionGraphicsCategory,
      name: nameRes.value,
      primaryText: primaryRes.value,
      secondaryText: secondaryRes.value,
      fontSizePx: fontSizeRes.value,
      offsetXPct: offsetXRes.value,
      offsetYPct: offsetYRes.value,
      anchor: rec.anchor as MotionGraphicsAnchor,
      colors: {
        bgRole: colors.bgRole as MotionGraphicsColorRole,
        accentRole: colors.accentRole as MotionGraphicsColorRole,
        textRole: colors.textRole as MotionGraphicsTextColorRole,
      },
      timing: {
        introSec: introRes.value,
        outroSec: outroRes.value,
        totalDurationSec: totalRes.value,
        easing: timing.easing as MotionGraphicsEasingId,
      },
      kineticUnit: rec.kineticUnit,
      staggerSec: staggerRes.value,
      counter: {
        startValue: startRes.value,
        endValue: endRes.value,
        decimals: Math.round(decRes.value),
        useGrouping: counter.useGrouping,
        prefix: prefixRes.value,
        suffix: suffixRes.value,
      },
      locked: rec.locked,
    },
  };
}

export function validateTemplatesList(
  value: unknown,
): { ok: true; templates: MotionGraphicsTemplate[] } | { ok: false; errorJa: string } {
  if (!Array.isArray(value)) {
    return { ok: false, errorJa: "テンプレート一覧が配列ではありません。" };
  }
  if (value.length > MAX_MOGRT_TEMPLATES) {
    return {
      ok: false,
      errorJa: `テンプレート上限（最大 ${MAX_MOGRT_TEMPLATES} 件）を超えています。`,
    };
  }
  const templates: MotionGraphicsTemplate[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const res = validateTemplateRecord(value[i], i);
    if (!res.ok) return res;
    if (seenIds.has(res.template.id)) {
      return { ok: false, errorJa: "テンプレート識別子が重複しています。" };
    }
    seenIds.add(res.template.id);
    templates.push(res.template);
  }
  return { ok: true, templates };
}

export function parseMotionGraphicsPackJson(
  raw: string,
): { ok: true; pack: MotionGraphicsPackV1 } | { ok: false; errorJa: string } {
  const inspected = inspectStrictJsonObject(raw, {
    maxBytes: MAX_MOGRT_PACK_BYTES,
    maxNodes: MAX_MOGRT_PACK_NODES,
    maxDepth: MAX_MOGRT_JSON_DEPTH,
  });
  if (!inspected.ok) return inspected;

  const root = inspected.value;
  if (root.schema !== MOGRT_PACK_SCHEMA) {
    return { ok: false, errorJa: "共有パックの形式識別子が一致しません。" };
  }
  if (root.version !== MOGRT_PACK_VERSION) {
    return { ok: false, errorJa: "対応していない共有パックバージョンです。" };
  }
  const listRes = validateTemplatesList(root.templates);
  if (!listRes.ok) return listRes;

  return {
    ok: true,
    pack: {
      schema: MOGRT_PACK_SCHEMA,
      version: MOGRT_PACK_VERSION,
      templates: listRes.templates,
    },
  };
}
