import type { SubtitleCueDto } from "../../generated/bindings";

export const DEFAULT_SUBTITLE_FONT_WEIGHT = 700;
export const MIN_SUBTITLE_FONT_WEIGHT = 100;
export const MAX_SUBTITLE_FONT_WEIGHT = 900;
export const DEFAULT_SUBTITLE_LETTER_SPACING = 0;
export const MIN_SUBTITLE_LETTER_SPACING = -10;
export const MAX_SUBTITLE_LETTER_SPACING = 50;
export const DEFAULT_TYPEWRITER_REVEAL_RATIO = 0.6;

const SUPPORTED_SUBTITLE_ANIMATIONS = new Set<string>([
  "none",
  "fade",
  "slide_up",
  "pop",
  "typewriter",
]);

function isGraphemeExtenderCodePoint(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0x3099 && cp <= 0x309a) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0xe0100 && cp <= 0xe01ef)
  );
}

/**
 * Mirrors Rust `split_typewriter_graphemes`: splits text into user-perceived character clusters
 * so Japanese characters, combining dakuten, variation selectors, and ZWJ sequences stay intact.
 */
export function splitTypewriterGraphemes(text: string): string[] {
  const codePoints = Array.from(text);
  const clusters: string[] = [];
  let i = 0;
  while (i < codePoints.length) {
    let cluster = codePoints[i];
    let afterZwj = codePoints[i] === "\u200d";
    i += 1;
    while (i < codePoints.length) {
      const next = codePoints[i];
      const nextCp = next.codePointAt(0) ?? 0;
      if (next === "\u200d") {
        cluster += next;
        i += 1;
        afterZwj = true;
        continue;
      }
      if (afterZwj || isGraphemeExtenderCodePoint(nextCp)) {
        cluster += next;
        i += 1;
        afterZwj = false;
        continue;
      }
      break;
    }
    clusters.push(cluster);
  }
  return clusters;
}

/**
 * Mirrors Rust `resolve_typewriter_reveal_duration_ms`.
 */
export function resolveTypewriterRevealDurationMs(
  cueDurationMs: number,
  configuredRevealMs?: number | null,
): number {
  const safeCueMs = Math.max(1, Math.round(Number.isFinite(cueDurationMs) ? cueDurationMs : 1));
  if (
    typeof configuredRevealMs === "number" &&
    Number.isFinite(configuredRevealMs) &&
    configuredRevealMs > 0
  ) {
    return Math.min(Math.round(configuredRevealMs), safeCueMs);
  }
  return Math.max(1, Math.min(safeCueMs, Math.round(safeCueMs * DEFAULT_TYPEWRITER_REVEAL_RATIO)));
}

/**
 * Mirrors Rust `resolve_typewriter_visible_count_for_total` with identical integer arithmetic.
 */
export function resolveTypewriterVisibleCountForTotal(
  totalGraphemes: number,
  elapsedMs: number,
  cueDurationMs: number,
  revealDurationMs?: number | null,
): number {
  if (totalGraphemes <= 0) return 0;
  if (totalGraphemes === 1) return 1;
  const effectiveRevealMs = resolveTypewriterRevealDurationMs(cueDurationMs, revealDurationMs);
  const safeElapsedMs = Math.max(0, Math.floor(Number.isFinite(elapsedMs) ? elapsedMs : 0));
  if (safeElapsedMs >= effectiveRevealMs) {
    return totalGraphemes;
  }
  const intervals = totalGraphemes - 1;
  const revealedExtra = Math.floor((safeElapsedMs * intervals) / effectiveRevealMs);
  return 1 + Math.min(intervals, revealedExtra);
}

/**
 * Mirrors Rust `resolve_typewriter_visible_graphemes`.
 */
export function resolveTypewriterVisibleGraphemes(
  text: string,
  elapsedMs: number,
  cueDurationMs: number,
  revealDurationMs?: number | null,
): number {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  let total = 0;
  for (const rawLine of normalized.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    total += splitTypewriterGraphemes(trimmed).length;
  }
  return resolveTypewriterVisibleCountForTotal(total, elapsedMs, cueDurationMs, revealDurationMs);
}

export interface SubtitleTypewriterLineSlice {
  readonly lineKey: string;
  readonly fullLine: string;
  readonly visibleText: string;
  readonly hiddenText: string;
}

export interface SubtitleTypewriterState {
  readonly active: boolean;
  readonly totalGraphemes: number;
  readonly visibleGraphemes: number;
  readonly revealDurationMs: number;
  readonly completionTimeMs: number;
  readonly visibleText: string;
  readonly lineSlices: readonly SubtitleTypewriterLineSlice[];
}

export function evaluateSubtitleTypewriterAt(
  cue: SubtitleCueDto,
  lines: readonly string[],
  playheadMs: number,
): SubtitleTypewriterState {
  const lineClusters = lines.map((line) => splitTypewriterGraphemes(line));
  const totalGraphemes = lineClusters.reduce((sum, clusters) => sum + clusters.length, 0);
  const cueDurationMs = Math.max(1, Math.round(cue.endMs - cue.startMs));
  const revealDurationMs = resolveTypewriterRevealDurationMs(
    cueDurationMs,
    cue.style.typewriterRevealMs,
  );
  const completionTimeMs = cue.startMs + revealDurationMs;

  if (cue.style.animation !== "typewriter") {
    return {
      active: false,
      totalGraphemes,
      visibleGraphemes: totalGraphemes,
      revealDurationMs,
      completionTimeMs,
      visibleText: lines.join("\n"),
      lineSlices: lines.map((line, idx) => ({
        lineKey: `line-${idx}-${line}`,
        fullLine: line,
        visibleText: line,
        hiddenText: "",
      })),
    };
  }

  const elapsedMs = Math.max(0, Math.round(playheadMs - cue.startMs));
  const visibleGraphemes = resolveTypewriterVisibleCountForTotal(
    totalGraphemes,
    elapsedMs,
    cueDurationMs,
    cue.style.typewriterRevealMs,
  );

  let remaining = visibleGraphemes;
  const lineSlices: SubtitleTypewriterLineSlice[] = [];
  const visibleLines: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const clusters = lineClusters[i];
    const take = Math.min(remaining, clusters.length);
    remaining = Math.max(0, remaining - clusters.length);
    const visibleText = clusters.slice(0, take).join("");
    const hiddenText = clusters.slice(take).join("");
    lineSlices.push({
      lineKey: `line-${i}-${lines[i]}`,
      fullLine: lines[i],
      visibleText,
      hiddenText,
    });
    if (visibleText.length > 0) {
      visibleLines.push(visibleText);
    }
  }

  return {
    active: true,
    totalGraphemes,
    visibleGraphemes,
    revealDurationMs,
    completionTimeMs,
    visibleText: visibleLines.join("\n"),
    lineSlices,
  };
}

export interface SubtitleAnimationValidationResult {
  readonly valid: boolean;
  readonly level: "ok" | "warning" | "error";
  readonly code:
    | "ok"
    | "unsupported_animation"
    | "invalid_reveal_non_positive"
    | "reveal_exceeds_cue_duration"
    | "karaoke_conflict";
  readonly message: string | null;
}

/**
 * Pre-application domain validator mirroring Rust `SubtitleCue::validate()` so
 * unreproducible animation settings are clearly surfaced before applying.
 */
export function validateSubtitleAnimationSpec(params: {
  readonly animation: string;
  readonly cueDurationMs: number;
  readonly typewriterRevealMs?: number | null;
  readonly hasActiveKaraoke?: boolean;
}): SubtitleAnimationValidationResult {
  if (!SUPPORTED_SUBTITLE_ANIMATIONS.has(params.animation)) {
    return {
      valid: false,
      level: "error",
      code: "unsupported_animation",
      message: `未対応の字幕アニメーション「${params.animation}」は納品映像で再現できないため適用できません`,
    };
  }

  const safeCueDurationMs = Math.max(
    1,
    Math.round(Number.isFinite(params.cueDurationMs) ? params.cueDurationMs : 0),
  );
  if (params.typewriterRevealMs !== undefined && params.typewriterRevealMs !== null) {
    if (!Number.isFinite(params.typewriterRevealMs) || params.typewriterRevealMs <= 0) {
      return {
        valid: false,
        level: "error",
        code: "invalid_reveal_non_positive",
        message: "タイプライターの文字送り完了時間は 1ms 以上を指定してください",
      };
    }
    if (
      params.animation === "typewriter" &&
      Math.round(params.typewriterRevealMs) > safeCueDurationMs
    ) {
      return {
        valid: false,
        level: "error",
        code: "reveal_exceeds_cue_duration",
        message: `文字送り完了時間（${Math.round(params.typewriterRevealMs)}ms）が字幕の表示時間（${safeCueDurationMs}ms）を超えているため適用できません（1〜${safeCueDurationMs}ms で指定してください）`,
      };
    }
  }

  if (params.animation === "typewriter" && params.hasActiveKaraoke) {
    return {
      valid: false,
      level: "error",
      code: "karaoke_conflict",
      message:
        "カラオケ字幕アニメーションが有効なため、タイプライター演出と同時に適用できません（先にカラオケをオフにしてください）",
    };
  }

  return { valid: true, level: "ok", code: "ok", message: null };
}

const FADE_SEC = 0.25;
const SLIDE_UP_SEC = 0.3;
const SLIDE_UP_FADE_IN_SEC = 0.2;
const SLIDE_UP_DISTANCE_PX = 24;
const POP_SEC = 0.22;
const POP_FADE_IN_SEC = 0.15;
const POP_HEIGHT_PX = 8;
const MAX_FADE_SHARE = 0.45;

const LINE_START_PROHIBITED = new Set(
  Array.from(
    "、。，．・：；？！）」』】〕〉》｝］ゝゞヽヾー〜～…‥゛゜" +
      "ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ" +
      ".,!?;:)]}%”’",
  ),
);

const LINE_END_PROHIBITED = new Set(
  Array.from('（「『【〔〈《｛［([{"“‘￥¥$').filter((c) => c !== '"'),
);

const SANS_CSS_STACK =
  '"Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, system-ui, sans-serif';
const SERIF_CSS_STACK =
  '"Noto Serif CJK JP", "Noto Serif JP", "Hiragino Mincho ProN", "Yu Mincho", serif';
const MONO_CSS_STACK = '"Noto Sans Mono CJK JP", Menlo, "Courier New", monospace';

export function isLineStartProhibited(ch: string): boolean {
  return LINE_START_PROHIBITED.has(ch);
}

export function isLineEndProhibited(ch: string): boolean {
  return LINE_END_PROHIBITED.has(ch);
}

function isAsciiChar(ch: string): boolean {
  return ch.length === 1 && ch.charCodeAt(0) < 128;
}

function isAsciiAlphaNum(ch: string): boolean {
  if (ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(ch: string): boolean {
  if (ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isAsciiUpper(ch: string): boolean {
  if (ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return code >= 65 && code <= 90;
}

function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch);
}

export function charWidthFactor(ch: string): number {
  if (isAsciiChar(ch)) {
    if (isWhitespaceChar(ch)) return 0.34;
    if (isAsciiUpper(ch) || ch === "W" || ch === "M") return 0.66;
    return 0.56;
  }
  return 1.02;
}

export function estimateSubtitleLineWidthPx(
  line: string,
  fontSizePx: number,
  letterSpacingPx = 0,
): number {
  const chars = Array.from(line);
  if (chars.length === 0) return 0;
  let width = 0;
  for (const ch of chars) {
    width += charWidthFactor(ch) * fontSizePx;
  }
  const spacing = Number.isFinite(letterSpacingPx) ? letterSpacingPx : 0;
  const total = width + Math.max(0, chars.length - 1) * spacing;
  return Math.max(fontSizePx * 0.25, total);
}

interface WrapUnit {
  text: string;
  isSpace: boolean;
  isWord: boolean;
}

function isAsciiWordPrefix(ch: string, next: string | undefined): boolean {
  return (ch === "@" || ch === "#") && next !== undefined && isAsciiAlphaNum(next);
}

function isInternalWordConnector(
  ch: string,
  prev: string | undefined,
  next: string | undefined,
): boolean {
  if (prev === undefined || next === undefined) return false;
  if (!isAsciiAlphaNum(prev) || !isAsciiAlphaNum(next)) return false;
  if (ch === "'" || ch === "’" || ch === "-" || ch === "_" || ch === "/") {
    return true;
  }
  return (ch === "." || ch === ",") && isAsciiDigit(prev) && isAsciiDigit(next);
}

function buildKinsokuUnits(line: string): WrapUnit[] {
  const chars = Array.from(line);
  const base: WrapUnit[] = [];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    if (isWhitespaceChar(ch)) {
      const start = i;
      while (i < chars.length && isWhitespaceChar(chars[i])) {
        i += 1;
      }
      base.push({
        text: chars.slice(start, i).join(""),
        isSpace: true,
        isWord: false,
      });
      continue;
    }

    if (isAsciiAlphaNum(ch) || isAsciiWordPrefix(ch, chars[i + 1])) {
      const start = i;
      i += 1;
      while (i < chars.length) {
        const c = chars[i];
        if (isAsciiAlphaNum(c) || isInternalWordConnector(c, chars[i - 1], chars[i + 1])) {
          i += 1;
        } else {
          break;
        }
      }
      base.push({
        text: chars.slice(start, i).join(""),
        isSpace: false,
        isWord: true,
      });
      continue;
    }

    base.push({
      text: ch,
      isSpace: false,
      isWord: false,
    });
    i += 1;
  }

  // Pass 1: Line-end prohibition (行末禁則) — attach opening brackets onto the following unit.
  const afterEndKinsoku: WrapUnit[] = [];
  let pendingPrefix = "";
  for (const token of base) {
    if (
      !token.isSpace &&
      !token.isWord &&
      Array.from(token.text).every((c) => isLineEndProhibited(c))
    ) {
      pendingPrefix += token.text;
      continue;
    }
    if (token.isSpace) {
      if (pendingPrefix.length > 0) {
        pendingPrefix += token.text;
      } else {
        afterEndKinsoku.push(token);
      }
      continue;
    }
    if (pendingPrefix.length > 0) {
      afterEndKinsoku.push({
        text: pendingPrefix + token.text,
        isSpace: false,
        isWord: token.isWord,
      });
      pendingPrefix = "";
    } else {
      afterEndKinsoku.push(token);
    }
  }
  if (pendingPrefix.length > 0) {
    afterEndKinsoku.push({
      text: pendingPrefix,
      isSpace: false,
      isWord: false,
    });
  }

  // Pass 2: Line-start prohibition (行頭禁則) — attach punctuation / small kana onto the preceding unit.
  const units: WrapUnit[] = [];
  for (const token of afterEndKinsoku) {
    const firstChar = Array.from(token.text)[0];
    const startsProhibited =
      !token.isSpace &&
      !token.isWord &&
      firstChar !== undefined &&
      isLineStartProhibited(firstChar);
    if (startsProhibited) {
      let lastNonSpaceIdx = -1;
      for (let idx = units.length - 1; idx >= 0; idx -= 1) {
        if (!units[idx].isSpace) {
          lastNonSpaceIdx = idx;
          break;
        }
      }
      if (lastNonSpaceIdx >= 0) {
        let trailingSpaces = "";
        for (let idx = lastNonSpaceIdx + 1; idx < units.length; idx += 1) {
          trailingSpaces += units[idx].text;
        }
        units.length = lastNonSpaceIdx + 1;
        units[lastNonSpaceIdx] = {
          ...units[lastNonSpaceIdx],
          text: units[lastNonSpaceIdx].text + trailingSpaces + token.text,
        };
        continue;
      }
    }
    units.push(token);
  }

  return units;
}

function pushOversizedUnit(
  result: string[],
  unit: string,
  fontSizePx: number,
  letterSpacingPx: number,
  maxWidthPx: number,
): void {
  let chunk = "";
  for (const ch of Array.from(unit)) {
    if (chunk.length > 0) {
      const candidate = chunk + ch;
      if (estimateSubtitleLineWidthPx(candidate, fontSizePx, letterSpacingPx) > maxWidthPx) {
        result.push(chunk.trimEnd());
        chunk = "";
        if (isWhitespaceChar(ch)) {
          continue;
        }
      }
    }
    chunk += ch;
  }
  const trimmed = chunk.trim();
  if (trimmed.length > 0) {
    result.push(trimmed);
  }
}

export function wrapSubtitleLinesKinsoku(
  text: string,
  fontSizePx: number,
  maxWidthPx: number,
  letterSpacingPx = 0,
): string[] {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const effectiveMax = Math.max(maxWidthPx, fontSizePx * 1.5);
  const result: string[] = [];

  for (const rawLine of normalized.trim().split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (estimateSubtitleLineWidthPx(trimmed, fontSizePx, letterSpacingPx) <= effectiveMax) {
      result.push(trimmed);
      continue;
    }

    const units = buildKinsokuUnits(trimmed);
    let current = "";
    let pendingSpace = "";

    for (const unit of units) {
      if (unit.isSpace) {
        if (current.length > 0) {
          pendingSpace += unit.text;
        }
        continue;
      }

      if (current.length === 0) {
        if (estimateSubtitleLineWidthPx(unit.text, fontSizePx, letterSpacingPx) <= effectiveMax) {
          current = unit.text;
        } else {
          pushOversizedUnit(result, unit.text, fontSizePx, letterSpacingPx, effectiveMax);
        }
        pendingSpace = "";
        continue;
      }

      const candidate = current + pendingSpace + unit.text;
      if (estimateSubtitleLineWidthPx(candidate, fontSizePx, letterSpacingPx) <= effectiveMax) {
        current = candidate;
        pendingSpace = "";
      } else {
        const flushed = current.trimEnd();
        if (flushed.length > 0) {
          result.push(flushed);
        }
        current = "";
        pendingSpace = "";
        if (estimateSubtitleLineWidthPx(unit.text, fontSizePx, letterSpacingPx) <= effectiveMax) {
          current = unit.text;
        } else {
          pushOversizedUnit(result, unit.text, fontSizePx, letterSpacingPx, effectiveMax);
        }
      }
    }

    const tail = current.trim();
    if (tail.length > 0) {
      result.push(tail);
    }
  }

  if (result.length === 0) {
    result.push(normalized.trim());
  }
  return result;
}

/**
 * Mirrors Rust `subtitle_scale(out_width, out_height)`: authored against a 1080px short side
 * so portrait 1080×1920 and landscape 1920×1080 display identical physical glyph height.
 */
export function computeSubtitleScale(width: number, height: number): number {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1;
  const safeH = Number.isFinite(height) && height > 0 ? height : 1;
  return Math.min(safeW, safeH) / 1080;
}

export function resolveSubtitleCssFontFamily(requestedFamily: string): string {
  const trimmed = requestedFamily.trim();
  const lower = trimmed.toLowerCase();
  const wantsSerif =
    (lower.includes("serif") && !lower.includes("sans")) ||
    lower.includes("mincho") ||
    trimmed.includes("明朝");
  const wantsMono = lower.includes("mono") || lower.includes("courier") || lower.includes("menlo");
  const fallback = wantsSerif ? SERIF_CSS_STACK : wantsMono ? MONO_CSS_STACK : SANS_CSS_STACK;

  const isGeneric =
    trimmed.length === 0 ||
    [
      "sans",
      "sans-serif",
      "sans serif",
      "serif",
      "gothic",
      "mincho",
      "mono",
      "monospace",
      "ゴシック",
      "明朝",
    ].includes(lower);
  if (isGeneric) {
    return fallback;
  }
  const quoted = trimmed.includes(" ") ? `"${trimmed.replace(/"/g, "")}"` : trimmed;
  return `${quoted}, ${fallback}`;
}

export interface SubtitleMotionEvaluation {
  readonly opacity: number;
  readonly offsetYPx: number;
}

export function evaluateSubtitleMotionAt(
  cue: SubtitleCueDto,
  playheadMs: number,
  stageWidth: number,
  stageHeight: number,
): SubtitleMotionEvaluation {
  const durationSec = Math.max(0.001, Math.max(0, cue.endMs - cue.startMs) / 1000);
  const elapsedSec = Math.max(0, Math.min(durationSec, (playheadMs - cue.startMs) / 1000));
  const scale = computeSubtitleScale(stageWidth, stageHeight);
  const capped = (sec: number) => Math.min(sec, durationSec * MAX_FADE_SHARE);

  let fadeInSec = 0;
  let fadeOutSec = 0;
  let offsetYPx = 0;

  switch (cue.style.animation) {
    case "fade":
      fadeInSec = capped(FADE_SEC);
      fadeOutSec = capped(FADE_SEC);
      break;
    case "slide_up":
      fadeInSec = capped(SLIDE_UP_FADE_IN_SEC);
      offsetYPx = Math.max(0, 1 - elapsedSec / SLIDE_UP_SEC) * SLIDE_UP_DISTANCE_PX * scale;
      break;
    case "pop":
      fadeInSec = capped(POP_FADE_IN_SEC);
      offsetYPx =
        -Math.sin(Math.min(1, Math.max(0, elapsedSec / POP_SEC)) * Math.PI) * POP_HEIGHT_PX * scale;
      break;
    default:
      break;
  }

  let opacity = 1;
  if (fadeInSec > 0) {
    opacity *= Math.max(0, Math.min(1, elapsedSec / fadeInSec));
  }
  if (fadeOutSec > 0) {
    opacity *= Math.max(0, Math.min(1, (durationSec - elapsedSec) / fadeOutSec));
  }

  return { opacity, offsetYPx };
}

export interface SubtitleOverlayLayout {
  readonly scale: number;
  readonly lines: readonly string[];
  readonly fontFamily: string;
  readonly fontSizePx: number;
  readonly fontWeight: number;
  readonly letterSpacingPx: number;
  readonly outlineWidthPx: number;
  readonly padXPx: number;
  readonly padYPx: number;
  readonly cornerRadiusPx: number;
  readonly maxTextWidthPx: number;
  readonly offsetXPx: number;
  readonly offsetYPx: number;
  readonly opacity: number;
  readonly typewriter: SubtitleTypewriterState;
}

export function computeSubtitleOverlayLayout(
  cue: SubtitleCueDto,
  stageWidth: number,
  stageHeight: number,
  playheadMs: number,
): SubtitleOverlayLayout {
  const safeW = Math.max(16, stageWidth);
  const safeH = Math.max(16, stageHeight);
  const scale = computeSubtitleScale(safeW, safeH);
  const style = cue.style;

  const fontSizePx = style.fontSize * scale;
  const rawWeight =
    typeof style.fontWeight === "number" && Number.isFinite(style.fontWeight)
      ? style.fontWeight
      : DEFAULT_SUBTITLE_FONT_WEIGHT;
  const fontWeight = Math.max(
    MIN_SUBTITLE_FONT_WEIGHT,
    Math.min(MAX_SUBTITLE_FONT_WEIGHT, Math.round(rawWeight)),
  );
  const rawSpacing =
    typeof style.letterSpacing === "number" && Number.isFinite(style.letterSpacing)
      ? style.letterSpacing
      : DEFAULT_SUBTITLE_LETTER_SPACING;
  const clampedSpacing = Math.max(
    MIN_SUBTITLE_LETTER_SPACING,
    Math.min(MAX_SUBTITLE_LETTER_SPACING, rawSpacing),
  );
  const letterSpacingPx = clampedSpacing * scale;

  const maxTextWidthPx = Math.max(fontSizePx * 2, safeW * 0.86);
  const lines = wrapSubtitleLinesKinsoku(cue.text, fontSizePx, maxTextWidthPx, letterSpacingPx);
  const motion = evaluateSubtitleMotionAt(cue, playheadMs, safeW, safeH);
  const typewriter = evaluateSubtitleTypewriterAt(cue, lines, playheadMs);

  const padXPx = Math.max(8 * scale, fontSizePx * 0.55);
  const padYPx = Math.max(6 * scale, fontSizePx * 0.32);
  const cornerRadiusPx = Math.max(4 * scale, Math.min(24 * scale, fontSizePx * 0.24));
  const outlineWidthPx = Math.max(0, (style.outlineWidth ?? 0) * scale);
  const offsetXPx = (style.offsetX ?? 0) * safeW;
  const offsetYPx = (style.offsetY ?? 0) * safeH + motion.offsetYPx;

  return {
    scale,
    lines,
    fontFamily: resolveSubtitleCssFontFamily(style.fontFamily),
    fontSizePx,
    fontWeight,
    letterSpacingPx,
    outlineWidthPx,
    padXPx,
    padYPx,
    cornerRadiusPx,
    maxTextWidthPx,
    offsetXPx,
    offsetYPx,
    opacity: motion.opacity,
    typewriter,
  };
}
