import { DEFAULT_SUBTITLE_STYLE } from "../../app/studioTypes";
import type { SubtitleCueDto, SubtitleStyleDto } from "../../generated/bindings";

export type SubtitleFileFormat = "srt" | "vtt" | "ass";

export interface SubtitleParseWarning {
  line: number;
  reason: string;
}

export interface SubtitleParseResult {
  format: SubtitleFileFormat;
  cues: SubtitleCueDto[];
  skippedCount: number;
  warnings: SubtitleParseWarning[];
}

export interface ParseSubtitleFileOptions {
  format?: SubtitleFileFormat | "auto";
  fileName?: string;
  baseStyle?: SubtitleStyleDto;
  idPrefix?: string;
}

export interface ShiftSubtitleTimingOptions {
  minStartMs?: number;
  minDurationMs?: number;
}

export interface ResolveSubtitleOverlapsOptions {
  minGapMs?: number;
  minDurationMs?: number;
}

export interface ResolveSubtitleOverlapsResult {
  cues: SubtitleCueDto[];
  adjustedCount: number;
}

export interface ExportAssOptions {
  title?: string;
  playResX?: number;
  playResY?: number;
}

export const SUBTITLE_FONT_FAMILY_OPTIONS: readonly { id: string; label: string }[] = [
  { id: "Sans", label: "標準ゴシック (Sans)" },
  { id: "Noto Sans JP", label: "Noto Sans JP" },
  { id: "Noto Serif JP", label: "Noto Serif JP（明朝）" },
  { id: "Hiragino Kaku Gothic ProN", label: "ヒラギノ角ゴ" },
  { id: "Yu Gothic", label: "游ゴシック" },
  { id: "Meiryo", label: "メイリオ" },
  { id: "monospace", label: "等幅 (Monospace)" },
];

const DEFAULT_MIN_DURATION_MS = 200;

export function cloneSubtitleStyle(style: SubtitleStyleDto): SubtitleStyleDto {
  return {
    fontFamily: style.fontFamily,
    fontSize: style.fontSize,
    fontWeight: style.fontWeight ?? DEFAULT_SUBTITLE_STYLE.fontWeight,
    colorHex: style.colorHex,
    outlineColorHex: style.outlineColorHex,
    outlineWidth: style.outlineWidth,
    backgroundHex: style.backgroundHex,
    backgroundOpacity: style.backgroundOpacity,
    position: style.position,
    offsetX: style.offsetX,
    offsetY: style.offsetY,
    letterSpacing: style.letterSpacing ?? DEFAULT_SUBTITLE_STYLE.letterSpacing,
    animation: style.animation,
    ...(style.typewriterRevealMs !== undefined
      ? { typewriterRevealMs: style.typewriterRevealMs }
      : {}),
  };
}

export function normalizeSubtitleRawText(raw: string): string {
  const withoutBom = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  return withoutBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function detectSubtitleFormat(raw: string, fileName?: string): SubtitleFileFormat {
  const lowerName = fileName?.trim().toLowerCase() ?? "";
  if (lowerName.endsWith(".vtt")) return "vtt";
  if (lowerName.endsWith(".ass") || lowerName.endsWith(".ssa")) return "ass";
  if (lowerName.endsWith(".srt")) return "srt";

  const normalized = normalizeSubtitleRawText(raw);
  const firstNonEmpty = normalized
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  if (firstNonEmpty && /^WEBVTT(?:\s|$|-)/i.test(firstNonEmpty)) {
    return "vtt";
  }
  if (
    /^\[Script Info\]/im.test(normalized) ||
    /^\[Events\]/im.test(normalized) ||
    /^Dialogue\s*:/im.test(normalized)
  ) {
    return "ass";
  }
  return "srt";
}

function parseFractionalMilliseconds(fraction: string): number | null {
  if (!/^\d{1,3}$/.test(fraction)) return null;
  if (fraction.length === 1) return Number(fraction) * 100;
  if (fraction.length === 2) return Number(fraction) * 10;
  return Number(fraction);
}

export function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const millis = clamped % 1000;
  const totalSec = Math.floor(clamped / 1000);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

export function parseSrtTimestamp(raw: string): number | null {
  const trimmed = raw.trim();
  const match = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = parseFractionalMilliseconds(match[4]);
  if (millis === null || minutes >= 60 || seconds >= 60) return null;
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + millis;
}

export function formatVttTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const millis = clamped % 1000;
  const totalSec = Math.floor(clamped / 1000);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

export function parseVttTimestamp(raw: string): number | null {
  const token = raw.trim().split(/\s+/)[0] ?? "";
  const fullMatch = /^(\d{1,3}):(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(token);
  if (fullMatch) {
    const hours = Number(fullMatch[1]);
    const minutes = Number(fullMatch[2]);
    const seconds = Number(fullMatch[3]);
    const millis = parseFractionalMilliseconds(fullMatch[4]);
    if (millis === null || minutes >= 60 || seconds >= 60) return null;
    return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + millis;
  }

  const shortMatch = /^(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(token);
  if (shortMatch) {
    const minutes = Number(shortMatch[1]);
    const seconds = Number(shortMatch[2]);
    const millis = parseFractionalMilliseconds(shortMatch[3]);
    if (millis === null || minutes >= 60 || seconds >= 60) return null;
    return minutes * 60_000 + seconds * 1000 + millis;
  }

  return null;
}

export function formatAssTimestamp(ms: number): string {
  const totalCentiseconds = Math.max(0, Math.round(ms / 10));
  const centis = totalCentiseconds % 100;
  const totalSec = Math.floor(totalCentiseconds / 100);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

export function parseAssTimestamp(raw: string): number | null {
  const trimmed = raw.trim();
  const match = /^(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = parseFractionalMilliseconds(match[4]);
  if (millis === null || minutes >= 60 || seconds >= 60) return null;
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + millis;
}

interface RawLineBlock {
  startLine: number;
  lines: string[];
}

function splitIntoIndexedBlocks(normalized: string): RawLineBlock[] {
  const rawLines = normalized.split("\n");
  const blocks: RawLineBlock[] = [];
  let current: RawLineBlock | null = null;

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (line.trim() === "") {
      if (current) {
        blocks.push(current);
        current = null;
      }
      continue;
    }
    if (!current) {
      current = { startLine: i + 1, lines: [line] };
    } else {
      current.lines.push(line);
    }
  }

  if (current) {
    blocks.push(current);
  }
  return blocks;
}

function sortCuesChronologically(cues: readonly SubtitleCueDto[]): SubtitleCueDto[] {
  return cues
    .map((cue, index) => ({ cue, index }))
    .sort((a, b) => {
      if (a.cue.startMs !== b.cue.startMs) return a.cue.startMs - b.cue.startMs;
      if (a.cue.endMs !== b.cue.endMs) return a.cue.endMs - b.cue.endMs;
      return a.index - b.index;
    })
    .map((entry) => entry.cue);
}

export function parseSrtSubtitles(
  raw: string,
  options: Omit<ParseSubtitleFileOptions, "format"> = {},
): SubtitleParseResult {
  const normalized = normalizeSubtitleRawText(raw);
  const baseStyle = options.baseStyle ?? DEFAULT_SUBTITLE_STYLE;
  const idPrefix = options.idPrefix ?? "cue_srt";
  const blocks = splitIntoIndexedBlocks(normalized);

  const cues: SubtitleCueDto[] = [];
  const warnings: SubtitleParseWarning[] = [];
  let skippedCount = 0;

  for (const block of blocks) {
    const timeIdx = block.lines.findIndex((line) => line.includes("-->"));
    if (timeIdx < 0) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine,
        reason: "タイムコード行 (-->) が見つからないためスキップしました",
      });
      continue;
    }

    const timingLine = block.lines[timeIdx];
    const arrowParts = timingLine.split("-->");
    if (arrowParts.length !== 2) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: "タイムコード区切り (-->) の形式が不正です",
      });
      continue;
    }

    const startToken = arrowParts[0].trim();
    const endToken = arrowParts[1].trim().split(/\s+/)[0] ?? "";
    const startMs = parseSrtTimestamp(startToken);
    const endMs = parseSrtTimestamp(endToken);

    if (startMs === null || endMs === null) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: `SRT タイムコードを解析できません: "${timingLine.trim()}"`,
      });
      continue;
    }

    if (endMs <= startMs) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: "終了時刻が開始時刻以下のためスキップしました",
      });
      continue;
    }

    const text = block.lines
      .slice(timeIdx + 1)
      .join("\n")
      .trim();

    if (!text) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: "字幕本文が空のためスキップしました",
      });
      continue;
    }

    cues.push({
      id: `${idPrefix}_${cues.length + 1}`,
      startMs,
      endMs,
      text,
      style: cloneSubtitleStyle(baseStyle),
    });
  }

  return {
    format: "srt",
    cues: sortCuesChronologically(cues),
    skippedCount,
    warnings,
  };
}

export function parseVttSubtitles(
  raw: string,
  options: Omit<ParseSubtitleFileOptions, "format"> = {},
): SubtitleParseResult {
  const normalized = normalizeSubtitleRawText(raw);
  const baseStyle = options.baseStyle ?? DEFAULT_SUBTITLE_STYLE;
  const idPrefix = options.idPrefix ?? "cue_vtt";
  const blocks = splitIntoIndexedBlocks(normalized);

  const cues: SubtitleCueDto[] = [];
  const warnings: SubtitleParseWarning[] = [];
  let skippedCount = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const firstTrimmed = block.lines[0]?.trim() ?? "";

    // Skip standard WebVTT header and metadata blocks (NOTE / STYLE / REGION)
    if (i === 0 && /^WEBVTT(?:\s|$|-)/i.test(firstTrimmed)) {
      continue;
    }
    if (/^(?:NOTE|STYLE|REGION)(?:\s|$)/i.test(firstTrimmed)) {
      continue;
    }

    const timeIdx = block.lines.findIndex((line) => line.includes("-->"));
    if (timeIdx < 0) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine,
        reason: "WebVTT タイムコード行が見つからないためスキップしました",
      });
      continue;
    }

    const timingLine = block.lines[timeIdx];
    const arrowParts = timingLine.split("-->");
    if (arrowParts.length !== 2) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: "WebVTT タイムコード区切りが不正です",
      });
      continue;
    }

    const startMs = parseVttTimestamp(arrowParts[0]);
    const endMs = parseVttTimestamp(arrowParts[1]);
    if (startMs === null || endMs === null) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: `WebVTT タイムコードを解析できません: "${timingLine.trim()}"`,
      });
      continue;
    }

    if (endMs <= startMs) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: "終了時刻が開始時刻以下のためスキップしました",
      });
      continue;
    }

    const text = block.lines
      .slice(timeIdx + 1)
      .join("\n")
      .trim();

    if (!text) {
      skippedCount += 1;
      warnings.push({
        line: block.startLine + timeIdx,
        reason: "字幕本文が空のためスキップしました",
      });
      continue;
    }

    cues.push({
      id: `${idPrefix}_${cues.length + 1}`,
      startMs,
      endMs,
      text,
      style: cloneSubtitleStyle(baseStyle),
    });
  }

  return {
    format: "vtt",
    cues: sortCuesChronologically(cues),
    skippedCount,
    warnings,
  };
}

function cleanAssDialogueText(rawText: string): string {
  // Strip ASS override tags {...}, preserve explicit line breaks (\N, \n) and hard spaces (\h)
  return rawText
    .replace(/\{[^}]*\}/g, "")
    .replace(/\\N/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\h/g, " ")
    .trim();
}

function splitAssFields(payload: string, fieldCount: number): string[] {
  if (fieldCount <= 1) return [payload];
  const result: string[] = [];
  let start = 0;
  for (let i = 0; i < fieldCount - 1; i += 1) {
    const commaIdx = payload.indexOf(",", start);
    if (commaIdx < 0) {
      result.push(payload.slice(start));
      return result;
    }
    result.push(payload.slice(start, commaIdx));
    start = commaIdx + 1;
  }
  result.push(payload.slice(start));
  return result;
}

const DEFAULT_ASS_EVENT_FIELDS = [
  "layer",
  "start",
  "end",
  "style",
  "name",
  "marginl",
  "marginr",
  "marginv",
  "effect",
  "text",
];

export function parseAssSubtitles(
  raw: string,
  options: Omit<ParseSubtitleFileOptions, "format"> = {},
): SubtitleParseResult {
  const normalized = normalizeSubtitleRawText(raw);
  const baseStyle = options.baseStyle ?? DEFAULT_SUBTITLE_STYLE;
  const idPrefix = options.idPrefix ?? "cue_ass";
  const lines = normalized.split("\n");

  let currentSection = "";
  let eventFields = DEFAULT_ASS_EVENT_FIELDS;
  const cues: SubtitleCueDto[] = [];
  const warnings: SubtitleParseWarning[] = [];
  let skippedCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith(";")) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim().toLowerCase();
      continue;
    }

    const inEvents = currentSection === "" || currentSection === "events";
    if (!inEvents) continue;

    if (/^Format\s*:/i.test(trimmed)) {
      const payload = trimmed.slice(trimmed.indexOf(":") + 1);
      const parsedFields = payload
        .split(",")
        .map((field) => field.trim().toLowerCase())
        .filter(Boolean);
      if (parsedFields.length > 0) {
        eventFields = parsedFields;
      }
      continue;
    }

    if (!/^Dialogue\s*:/i.test(trimmed)) continue;

    const payload = trimmed.slice(trimmed.indexOf(":") + 1).trimStart();
    const columns = splitAssFields(payload, eventFields.length);
    const startIdx = eventFields.indexOf("start");
    const endIdx = eventFields.indexOf("end");
    const textIdx = eventFields.indexOf("text");

    if (
      startIdx < 0 ||
      endIdx < 0 ||
      textIdx < 0 ||
      columns.length <= Math.max(startIdx, endIdx, textIdx)
    ) {
      skippedCount += 1;
      warnings.push({
        line: lineNo,
        reason: "ASS Dialogue 行の列数が不足しています",
      });
      continue;
    }

    const startMs = parseAssTimestamp(columns[startIdx]);
    const endMs = parseAssTimestamp(columns[endIdx]);
    if (startMs === null || endMs === null) {
      skippedCount += 1;
      warnings.push({
        line: lineNo,
        reason: `ASS タイムコードを解析できません: "${columns[startIdx]} -> ${columns[endIdx]}"`,
      });
      continue;
    }

    if (endMs <= startMs) {
      skippedCount += 1;
      warnings.push({
        line: lineNo,
        reason: "終了時刻が開始時刻以下のためスキップしました",
      });
      continue;
    }

    const text = cleanAssDialogueText(columns[textIdx]);
    if (!text) {
      skippedCount += 1;
      warnings.push({
        line: lineNo,
        reason: "字幕本文が空のためスキップしました",
      });
      continue;
    }

    cues.push({
      id: `${idPrefix}_${cues.length + 1}`,
      startMs,
      endMs,
      text,
      style: cloneSubtitleStyle(baseStyle),
    });
  }

  return {
    format: "ass",
    cues: sortCuesChronologically(cues),
    skippedCount,
    warnings,
  };
}

export function parseSubtitleFile(
  raw: string,
  options: ParseSubtitleFileOptions = {},
): SubtitleParseResult {
  const format =
    options.format && options.format !== "auto"
      ? options.format
      : detectSubtitleFormat(raw, options.fileName);

  if (format === "vtt") {
    return parseVttSubtitles(raw, options);
  }
  if (format === "ass") {
    return parseAssSubtitles(raw, options);
  }
  return parseSrtSubtitles(raw, options);
}

export function exportSubtitlesToSrt(cues: readonly SubtitleCueDto[]): string {
  const sorted = sortCuesChronologically(cues);
  if (sorted.length === 0) return "";

  return `${sorted
    .map((cue, idx) => {
      const start = Math.max(0, Math.round(cue.startMs));
      const end = Math.max(start + 1, Math.round(cue.endMs));
      const cleanText = normalizeSubtitleRawText(cue.text).trim();
      return `${idx + 1}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${cleanText}`;
    })
    .join("\n\n")}\n`;
}

export function exportSubtitlesToVtt(cues: readonly SubtitleCueDto[]): string {
  const sorted = sortCuesChronologically(cues);
  if (sorted.length === 0) return "WEBVTT\n";

  const body = sorted
    .map((cue) => {
      const start = Math.max(0, Math.round(cue.startMs));
      const end = Math.max(start + 1, Math.round(cue.endMs));
      const cleanText = normalizeSubtitleRawText(cue.text).trim();
      return `${formatVttTimestamp(start)} --> ${formatVttTimestamp(end)}\n${cleanText}`;
    })
    .join("\n\n");

  return `WEBVTT\n\n${body}\n`;
}

function hexColorToAssBgr(hex: string, alpha = 0): string {
  const cleaned = hex.replace(/^#/, "").trim();
  const normalized =
    cleaned.length === 3
      ? `${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`
      : cleaned.padEnd(6, "0").slice(0, 6);
  const r = normalized.slice(0, 2).toUpperCase();
  const g = normalized.slice(2, 4).toUpperCase();
  const b = normalized.slice(4, 6).toUpperCase();
  const a = Math.max(0, Math.min(255, Math.round(alpha)))
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
  return `&H${a}${b}${g}${r}`;
}

export function exportSubtitlesToAss(
  cues: readonly SubtitleCueDto[],
  options: ExportAssOptions = {},
): string {
  const sorted = sortCuesChronologically(cues);
  const title = options.title?.trim() || "Shitateya Subtitles";
  const playResX = options.playResX ?? 1920;
  const playResY = options.playResY ?? 1080;
  const refStyle = sorted[0]?.style ?? DEFAULT_SUBTITLE_STYLE;

  const alignment = refStyle.position === "top" ? 8 : refStyle.position === "center" ? 5 : 2;
  const primaryColor = hexColorToAssBgr(refStyle.colorHex || "#ffffff", 0);
  const outlineColor = hexColorToAssBgr(refStyle.outlineColorHex || "#000000", 0);
  const backAlpha = Math.round((1 - (refStyle.backgroundOpacity ?? 0.45)) * 255);
  const backColor = hexColorToAssBgr(refStyle.backgroundHex || "#000000", backAlpha);
  const outlineWidth = Math.max(0, refStyle.outlineWidth ?? 2);
  const boldFlag = (refStyle.fontWeight ?? DEFAULT_SUBTITLE_STYLE.fontWeight) >= 600 ? -1 : 0;
  const spacing = Number((refStyle.letterSpacing ?? 0).toFixed(2));

  const header = [
    "[Script Info]",
    `Title: ${title}`,
    "ScriptType: v4.00+",
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${refStyle.fontFamily || "Sans"},${Math.round(refStyle.fontSize)},${primaryColor},${primaryColor},${outlineColor},${backColor},${boldFlag},0,0,0,100,100,${spacing},0,1,${outlineWidth},0,${alignment},40,40,48,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = sorted.map((cue) => {
    const start = Math.max(0, Math.round(cue.startMs));
    const end = Math.max(start + 10, Math.round(cue.endMs));
    const text = normalizeSubtitleRawText(cue.text).trim().replace(/\n/g, "\\N");
    return `Dialogue: 0,${formatAssTimestamp(start)},${formatAssTimestamp(end)},Default,,0,0,0,,${text}`;
  });

  return `${[...header, ...events].join("\n")}\n`;
}

export function applyStyleToAllCues(
  cues: readonly SubtitleCueDto[],
  sourceStyle: SubtitleStyleDto,
): SubtitleCueDto[] {
  return cues.map((cue) => ({
    ...cue,
    style: cloneSubtitleStyle(sourceStyle),
  }));
}

export function shiftSubtitleCuesTiming(
  cues: readonly SubtitleCueDto[],
  offsetMs: number,
  options: ShiftSubtitleTimingOptions = {},
): SubtitleCueDto[] {
  const delta = Math.round(offsetMs);
  const minStartMs = Math.max(0, Math.round(options.minStartMs ?? 0));
  const minDurationMs = Math.max(1, Math.round(options.minDurationMs ?? DEFAULT_MIN_DURATION_MS));

  const shifted = cues.map((cue) => {
    const nextStart = Math.max(minStartMs, Math.round(cue.startMs + delta));
    const shiftedEnd = Math.round(cue.endMs + delta);
    const nextEnd = Math.max(nextStart + minDurationMs, shiftedEnd);
    return {
      ...cue,
      startMs: nextStart,
      endMs: nextEnd,
      style: cloneSubtitleStyle(cue.style),
    };
  });

  return sortCuesChronologically(shifted);
}

export function countOverlappingSubtitlePairs(cues: readonly SubtitleCueDto[]): number {
  const sorted = sortCuesChronologically(cues);
  let overlaps = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i - 1].endMs > sorted[i].startMs) {
      overlaps += 1;
    }
  }
  return overlaps;
}

export function resolveSubtitleOverlaps(
  cues: readonly SubtitleCueDto[],
  options: ResolveSubtitleOverlapsOptions = {},
): ResolveSubtitleOverlapsResult {
  const minGapMs = Math.max(0, Math.round(options.minGapMs ?? 0));
  const minDurationMs = Math.max(1, Math.round(options.minDurationMs ?? DEFAULT_MIN_DURATION_MS));

  const sorted = sortCuesChronologically(cues).map((cue) => ({
    ...cue,
    startMs: Math.max(0, Math.round(cue.startMs)),
    endMs: Math.max(Math.max(0, Math.round(cue.startMs)) + minDurationMs, Math.round(cue.endMs)),
    style: cloneSubtitleStyle(cue.style),
  }));

  const originalById = new Map(cues.map((cue) => [cue.id, cue]));

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const requiredStart = prev.endMs + minGapMs;
    if (curr.startMs >= requiredStart) {
      continue;
    }

    const trimCandidateEnd = curr.startMs - minGapMs;
    if (trimCandidateEnd >= prev.startMs + minDurationMs) {
      // Prefer trimming the tail of the preceding cue so the next cue stays anchored to speech onset
      prev.endMs = trimCandidateEnd;
    } else {
      // Preceding cue cannot shrink further: keep minimum duration and push the following cue forward
      const currDuration = Math.max(minDurationMs, curr.endMs - curr.startMs);
      prev.endMs = Math.max(prev.startMs + minDurationMs, Math.min(prev.endMs, trimCandidateEnd));
      curr.startMs = prev.endMs + minGapMs;
      curr.endMs = curr.startMs + currDuration;
    }
  }

  let adjustedCount = 0;
  for (const cue of sorted) {
    const original = originalById.get(cue.id);
    if (!original || original.startMs !== cue.startMs || original.endMs !== cue.endMs) {
      adjustedCount += 1;
    }
  }

  return {
    cues: sorted,
    adjustedCount,
  };
}
