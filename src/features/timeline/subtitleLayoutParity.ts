import type { SubtitleCueDto } from "../../generated/bindings";

export const DEFAULT_SUBTITLE_FONT_WEIGHT = 700;
export const MIN_SUBTITLE_FONT_WEIGHT = 100;
export const MAX_SUBTITLE_FONT_WEIGHT = 900;
export const DEFAULT_SUBTITLE_LETTER_SPACING = 0;
export const MIN_SUBTITLE_LETTER_SPACING = -10;
export const MAX_SUBTITLE_LETTER_SPACING = 50;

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
  };
}
