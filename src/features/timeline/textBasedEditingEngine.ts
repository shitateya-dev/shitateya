import type {
  SubtitleCueDto,
  SubtitleCueDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { cloneSubtitleStyle, parseSubtitleFile } from "./subtitleFileCodec";

// ---------------------------------------------------------------------------
// Text-Based Video Editing Domain Engine (Issue #1231)
// Pure deterministic transcript document builder, boundary-safe filler &
// long-pause detector, multi-track ripple delete/reorder planner, and
// bounded JSON / Markdown interchange codec.
// ---------------------------------------------------------------------------

export const DEFAULT_LONG_PAUSE_MS = 600;
export const MIN_LONG_PAUSE_MS = 100;
export const MAX_LONG_PAUSE_MS = 30_000;

export const MAX_TEXT_EDIT_JSON_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_TEXT_EDIT_JSON_DEPTH = 16;
export const MAX_TEXT_EDIT_JSON_NODES = 10_000;

export const DEFAULT_JAPANESE_FILLERS: readonly string[] = Object.freeze([
  "えーっと",
  "えーと",
  "えっと",
  "あのー",
  "あの",
  "うーん",
  "うんー",
  "そのー",
  "まあ",
  "まー",
  "えー",
  "あー",
  "なんというか",
]);

export const DEFAULT_ENGLISH_FILLERS: readonly string[] = Object.freeze([
  "you know",
  "sort of",
  "kind of",
  "basically",
  "um",
  "uh",
  "erm",
  "er",
  "like",
  "well",
]);

export const DEFAULT_FILLER_DICTIONARY: readonly string[] = Object.freeze([
  ...DEFAULT_JAPANESE_FILLERS,
  ...DEFAULT_ENGLISH_FILLERS,
]);

export type TranscriptSourceKind = "timeline" | "srt" | "vtt";
export type TranscriptBlockKind = "speech" | "silence";

export interface FillerMatch {
  readonly token: string;
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface TranscriptBlock {
  readonly id: string;
  readonly kind: TranscriptBlockKind;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly text: string;
  readonly speakerLabel: string | null;
  readonly cueId: string | null;
  readonly cue: SubtitleCueDto | null;
  readonly fillers: readonly FillerMatch[];
  readonly hasFiller: boolean;
  readonly isLongPause: boolean;
}

export interface TranscriptDocument {
  readonly sourceKind: TranscriptSourceKind;
  readonly subtitleTrackId: string | null;
  readonly blocks: readonly TranscriptBlock[];
  readonly totalSourceDurationMs: number;
  readonly longPauseThresholdMs: number;
  readonly speechCount: number;
  readonly silenceCount: number;
  readonly fillerBlockCount: number;
  readonly longPauseCount: number;
  readonly overlapNormalizedCount: number;
  readonly warnings: readonly string[];
}

export interface BuildTranscriptOptions {
  readonly sourceKind: TranscriptSourceKind;
  readonly subtitleTrackId?: string | null;
  readonly timelineDurationMs?: number;
  readonly longPauseThresholdMs?: number;
  readonly customFillers?: readonly string[];
  readonly includeDefaultFillers?: boolean;
}

export interface KeptSourceSegment {
  readonly blockId: string;
  readonly kind: TranscriptBlockKind | "tail";
  readonly text: string;
  readonly speakerLabel: string | null;
  readonly cue: SubtitleCueDto | null;
  readonly sourceStartMs: number;
  readonly sourceEndMs: number;
  readonly durationMs: number;
  readonly destStartMs: number;
  readonly destEndMs: number;
}

export interface TextBasedTimelineEditInput {
  readonly cutBlockIds: readonly string[] | ReadonlySet<string>;
  readonly speechOrderIds?: readonly string[];
  readonly lockedTrackIds?: readonly string[];
  readonly excludedTrackIds?: readonly string[];
  readonly targetSubtitleTrackId?: string | null;
  readonly syncSubtitles?: boolean;
}

export interface TextBasedEditTrackDiff {
  readonly trackId: string;
  readonly trackName: string;
  readonly trackKind: TimelineTrackDto_Serialize["kind"];
  readonly status: "updated" | "protected" | "unchanged";
  readonly reason: string | null;
  readonly beforeClipCount: number;
  readonly afterClipCount: number;
  readonly beforeEndMs: number;
  readonly afterEndMs: number;
}

export interface TextBasedTimelineEditPlan {
  readonly projectId: string;
  readonly baseRevision: number;
  readonly sourceKind: TranscriptSourceKind;
  readonly targetSubtitleTrackId: string | null;
  readonly syncSubtitles: boolean;
  readonly canApply: boolean;
  readonly rejectReason: string | null;
  readonly cutBlockIds: readonly string[];
  readonly speechOrderIds: readonly string[];
  readonly protectedTrackIds: readonly string[];
  readonly excludedTrackIds: readonly string[];
  readonly keptSegments: readonly KeptSourceSegment[];
  readonly beforeTargetEndMs: number;
  readonly editedTracksEndMs: number;
  readonly segmentSavedMs: number;
  readonly savedMs: number;
  readonly beforeTimelineTotalDurationMs: number;
  readonly timelineTotalDurationMs: number;
  readonly cutBlockCount: number;
  readonly cutSpeechCount: number;
  readonly cutSilenceCount: number;
  readonly reorderedCount: number;
  readonly trackDiffs: readonly TextBasedEditTrackDiff[];
  readonly warnings: readonly string[];
  readonly nextTimeline: TimelineSnapshotDto_Serialize;
}

export interface ExportedTextEditPlanJson {
  readonly version: 1;
  readonly projectId: string;
  readonly revision: number;
  readonly longPauseThresholdMs: number;
  readonly cutBlockIds: string[];
  readonly speechOrderIds: string[];
  readonly excludedTrackIds: string[];
  readonly syncSubtitles: boolean;
  readonly summary: {
    readonly beforeTargetEndMs: number;
    readonly editedTracksEndMs: number;
    readonly savedMs: number;
    readonly cutSpeechCount: number;
    readonly cutSilenceCount: number;
    readonly reorderedCount: number;
  };
  readonly keptSegments: Array<{
    readonly blockId: string;
    readonly kind: TranscriptBlockKind | "tail";
    readonly sourceStartMs: number;
    readonly sourceEndMs: number;
    readonly destStartMs: number;
    readonly destEndMs: number;
  }>;
}

export type ParseTextEditPlanResult =
  | { readonly ok: true; readonly data: ExportedTextEditPlanJson }
  | { readonly ok: false; readonly error: string };

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

// Japanese boundary characters: punctuation, whitespace, brackets, quotes
const JP_BOUNDARY_RE = /[\s、。,.!?！？・\n\r\t「」『』（）()[\]"'“”‘’〜~…:;]/;
const ASCII_WORD_RE = /[A-Za-z0-9']/;

export function clampLongPauseThresholdMs(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LONG_PAUSE_MS;
  return Math.max(MIN_LONG_PAUSE_MS, Math.min(MAX_LONG_PAUSE_MS, Math.round(value)));
}

export function formatShortDurationLabel(ms: number): string {
  const clamped = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const totalTenths = Math.round(clamped / 100);
  const tenths = totalTenths % 10;
  const totalSec = Math.floor(totalTenths / 10);
  const secs = totalSec % 60;
  const mins = Math.floor(totalSec / 60);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

export function normalizeFillerWord(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

function buildEffectiveFillers(
  customFillers: readonly string[] | undefined,
  includeDefaults: boolean,
): string[] {
  const seen = new Set<string>();
  const combined: string[] = [];
  const source = [...(includeDefaults ? DEFAULT_FILLER_DICTIONARY : []), ...(customFillers ?? [])];
  for (const raw of source) {
    const clean = normalizeFillerWord(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(clean);
  }
  // Match longest phrases first (e.g. "えーっと" before "えー", "you know" before "well")
  combined.sort((a, b) => b.length - a.length);
  return combined;
}

function isAsciiPhrase(phrase: string): boolean {
  return /^[A-Za-z0-9' ]+$/.test(phrase);
}

function isValidBoundaryChar(ch: string | undefined, ascii: boolean): boolean {
  if (ch === undefined) return true;
  if (ascii) {
    return !ASCII_WORD_RE.test(ch);
  }
  return JP_BOUNDARY_RE.test(ch);
}

/**
 * Detects filler words using strict boundary rules so ordinary words like
 * "あの人", "まあまあ", "dislike", "unlikely", or "album" never trigger false positives.
 */
export function detectFillersInText(
  text: string,
  customFillers?: readonly string[],
  includeDefaults = true,
): FillerMatch[] {
  if (!text) return [];
  const fillers = buildEffectiveFillers(customFillers, includeDefaults);
  if (fillers.length === 0) return [];

  const lowerText = text.toLowerCase();
  const occupied: Array<[number, number]> = [];
  const matches: FillerMatch[] = [];

  const overlapsOccupied = (start: number, end: number): boolean =>
    occupied.some(([s, e]) => start < e && end > s);

  for (const phrase of fillers) {
    const ascii = isAsciiPhrase(phrase);
    const needle = ascii ? phrase.toLowerCase() : phrase;
    const haystack = ascii ? lowerText : text;
    let searchFrom = 0;

    while (searchFrom < haystack.length) {
      const idx = haystack.indexOf(needle, searchFrom);
      if (idx < 0) break;
      const end = idx + needle.length;
      searchFrom = idx + 1;

      const before = idx > 0 ? text[idx - 1] : undefined;
      const after = end < text.length ? text[end] : undefined;
      if (!isValidBoundaryChar(before, ascii) || !isValidBoundaryChar(after, ascii)) {
        continue;
      }
      if (overlapsOccupied(idx, end)) {
        continue;
      }
      occupied.push([idx, end]);
      matches.push({
        token: text.slice(idx, end),
        startIndex: idx,
        endIndex: end,
      });
    }
  }

  matches.sort((a, b) => a.startIndex - b.startIndex);
  return matches;
}

function extractSpeakerPrefix(text: string): { speakerLabel: string | null; cleanText: string } {
  const trimmed = text.trim();
  const bracketMatch = /^\[([^\]]{1,24})\]\s*(.+)$/s.exec(trimmed);
  if (bracketMatch) {
    return {
      speakerLabel: bracketMatch[1].trim() || null,
      cleanText: bracketMatch[2].trim(),
    };
  }
  const jpBracketMatch = /^【([^】]{1,24})】\s*(.+)$/s.exec(trimmed);
  if (jpBracketMatch) {
    return {
      speakerLabel: jpBracketMatch[1].trim() || null,
      cleanText: jpBracketMatch[2].trim(),
    };
  }
  return { speakerLabel: null, cleanText: trimmed };
}

/**
 * Builds an alternating chronological transcript document (speech + silence gap blocks)
 * from timeline subtitle cues or parsed SRT/VTT cues. Overlapping cues are safely normalized.
 */
export function buildTranscriptDocument(
  cues: readonly SubtitleCueDto[],
  options: BuildTranscriptOptions,
): TranscriptDocument {
  const longPauseThresholdMs = clampLongPauseThresholdMs(
    options.longPauseThresholdMs ?? DEFAULT_LONG_PAUSE_MS,
  );
  const warnings: string[] = [];

  const sortedValid = cues
    .filter(
      (cue) =>
        cue &&
        Number.isFinite(cue.startMs) &&
        Number.isFinite(cue.endMs) &&
        cue.text.trim().length > 0,
    )
    .map((cue, idx) => {
      const startMs = Math.max(0, Math.round(cue.startMs));
      const endMs = Math.round(cue.endMs);
      return {
        cue: {
          ...cue,
          id: cue.id || `cue_${idx + 1}`,
          startMs,
          endMs,
          text: cue.text.trim(),
          style: cloneSubtitleStyle(cue.style),
        },
        origIdx: idx,
      };
    })
    .filter(({ cue }) => cue.endMs > cue.startMs)
    .sort((a, b) => {
      if (a.cue.startMs !== b.cue.startMs) return a.cue.startMs - b.cue.startMs;
      if (a.cue.endMs !== b.cue.endMs) return a.cue.endMs - b.cue.endMs;
      return a.origIdx - b.origIdx;
    });

  const blocks: TranscriptBlock[] = [];
  const usedSpeechIds = new Set<string>();
  let cursorMs = 0;
  let overlapNormalizedCount = 0;
  let speechCount = 0;
  let silenceCount = 0;
  let fillerBlockCount = 0;
  let longPauseCount = 0;
  let silenceSeq = 0;

  const pushSilence = (startMs: number, endMs: number): void => {
    const durationMs = endMs - startMs;
    if (durationMs <= 0) return;
    silenceSeq += 1;
    const isLongPause = durationMs >= longPauseThresholdMs;
    if (isLongPause) longPauseCount += 1;
    silenceCount += 1;
    blocks.push({
      id: `sil_${silenceSeq}_${startMs}_${endMs}`,
      kind: "silence",
      startMs,
      endMs,
      durationMs,
      text: `（沈黙 ${(durationMs / 1000).toFixed(1)}秒）`,
      speakerLabel: null,
      cueId: null,
      cue: null,
      fillers: [],
      hasFiller: false,
      isLongPause,
    });
  };

  for (const { cue } of sortedValid) {
    let startMs = cue.startMs;
    const endMs = cue.endMs;

    if (startMs < cursorMs) {
      overlapNormalizedCount += 1;
      startMs = cursorMs;
      if (endMs <= startMs) {
        continue;
      }
    }

    if (startMs > cursorMs) {
      pushSilence(cursorMs, startMs);
    }

    const { speakerLabel, cleanText } = extractSpeakerPrefix(cue.text);
    const fillers = detectFillersInText(
      cleanText,
      options.customFillers,
      options.includeDefaultFillers ?? true,
    );
    const hasFiller = fillers.length > 0;
    if (hasFiller) fillerBlockCount += 1;
    speechCount += 1;

    let blockId = `sp_${cue.id}`;
    let dupSeq = 2;
    while (usedSpeechIds.has(blockId)) {
      blockId = `sp_${cue.id}_${dupSeq}`;
      dupSeq += 1;
    }
    usedSpeechIds.add(blockId);

    blocks.push({
      id: blockId,
      kind: "speech",
      startMs,
      endMs,
      durationMs: endMs - startMs,
      text: cleanText,
      speakerLabel,
      cueId: cue.id,
      cue: {
        ...cue,
        startMs,
        endMs,
        style: cloneSubtitleStyle(cue.style),
      },
      fillers,
      hasFiller,
      isLongPause: false,
    });
    cursorMs = endMs;
  }

  const requestedDurationMs =
    options.timelineDurationMs !== undefined && Number.isFinite(options.timelineDurationMs)
      ? Math.max(0, Math.round(options.timelineDurationMs))
      : 0;

  if (blocks.length > 0 && requestedDurationMs > cursorMs) {
    pushSilence(cursorMs, requestedDurationMs);
    cursorMs = requestedDurationMs;
  }

  if (overlapNormalizedCount > 0) {
    warnings.push(
      `重複していた字幕 ${overlapNormalizedCount} 件を時系列順・非重複区間へ正規化しました`,
    );
  }

  return {
    sourceKind: options.sourceKind,
    subtitleTrackId: options.subtitleTrackId ?? null,
    blocks,
    totalSourceDurationMs: Math.max(cursorMs, requestedDurationMs),
    longPauseThresholdMs,
    speechCount,
    silenceCount,
    fillerBlockCount,
    longPauseCount,
    overlapNormalizedCount,
    warnings,
  };
}

export function buildTranscriptFromSubtitleText(
  rawText: string,
  options: Omit<BuildTranscriptOptions, "sourceKind"> & {
    readonly format?: "auto" | "srt" | "vtt";
  },
):
  | { readonly ok: true; readonly doc: TranscriptDocument }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "SRT または VTT テキストを入力してください。" };
  }
  const parsed = parseSubtitleFile(trimmed, { format: options.format ?? "auto" });
  if (parsed.cues.length === 0) {
    const firstWarning = parsed.warnings[0]?.reason ?? "有効な字幕ブロックが見つかりませんでした。";
    return { ok: false, error: `字幕を読み込めませんでした: ${firstWarning}` };
  }
  const sourceKind: TranscriptSourceKind = parsed.format === "vtt" ? "vtt" : "srt";
  const doc = buildTranscriptDocument(parsed.cues, {
    ...options,
    sourceKind,
  });
  return { ok: true, doc };
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function computeTrackEndMs(track: TimelineTrackDto_Serialize): number {
  let maxEnd = 0;
  for (const clip of track.clips) {
    const end = Math.max(0, clip.startMs) + Math.max(0, clip.durationMs);
    if (end > maxEnd) maxEnd = end;
  }
  for (const cue of track.subtitleCues) {
    if (cue.endMs > maxEnd) maxEnd = cue.endMs;
  }
  return maxEnd;
}

export function computeTimelineMaxEndMs(tracks: readonly TimelineTrackDto_Serialize[]): number {
  let maxEnd = 0;
  for (const track of tracks) {
    const end = computeTrackEndMs(track);
    if (end > maxEnd) maxEnd = end;
  }
  return maxEnd;
}

function resolveSpeechOrder(
  doc: TranscriptDocument,
  requestedOrder?: readonly string[],
): { order: string[]; reorderedCount: number } {
  const naturalSpeechIds = doc.blocks.filter((b) => b.kind === "speech").map((b) => b.id);
  const validSet = new Set(naturalSpeechIds);
  const seen = new Set<string>();
  const order: string[] = [];

  if (requestedOrder) {
    for (const id of requestedOrder) {
      if (validSet.has(id) && !seen.has(id)) {
        seen.add(id);
        order.push(id);
      }
    }
  }
  for (const id of naturalSpeechIds) {
    if (!seen.has(id)) {
      seen.add(id);
      order.push(id);
    }
  }

  let reorderedCount = 0;
  for (let i = 0; i < naturalSpeechIds.length; i += 1) {
    if (naturalSpeechIds[i] !== order[i]) {
      reorderedCount += 1;
    }
  }
  return { order, reorderedCount };
}

function buildKeptSegments(
  doc: TranscriptDocument,
  cutSet: ReadonlySet<string>,
  speechOrderIds: readonly string[],
  reorderedCount: number,
  extraTargetEndMs: number,
): KeptSourceSegment[] {
  const blockById = new Map(doc.blocks.map((b) => [b.id, b]));
  const rawKept: Array<{
    blockId: string;
    kind: TranscriptBlockKind | "tail";
    text: string;
    speakerLabel: string | null;
    cue: SubtitleCueDto | null;
    sourceStartMs: number;
    sourceEndMs: number;
  }> = [];

  if (reorderedCount === 0) {
    for (const block of doc.blocks) {
      if (cutSet.has(block.id)) continue;
      rawKept.push({
        blockId: block.id,
        kind: block.kind,
        text: block.text,
        speakerLabel: block.speakerLabel,
        cue: block.cue,
        sourceStartMs: block.startMs,
        sourceEndMs: block.endMs,
      });
    }
  } else {
    // Preserve leading silence in place if kept, and attach each kept interior/trailing silence
    // to its immediately preceding speech block so reordering never duplicates or drops blocks.
    const leadingSilences: TranscriptBlock[] = [];
    const trailingBySpeechId = new Map<string, TranscriptBlock[]>();
    let lastSpeechId: string | null = null;

    for (const block of doc.blocks) {
      if (block.kind === "speech") {
        lastSpeechId = block.id;
        trailingBySpeechId.set(block.id, []);
      } else if (lastSpeechId === null) {
        leadingSilences.push(block);
      } else {
        trailingBySpeechId.get(lastSpeechId)?.push(block);
      }
    }

    for (const sil of leadingSilences) {
      if (cutSet.has(sil.id)) continue;
      rawKept.push({
        blockId: sil.id,
        kind: "silence",
        text: sil.text,
        speakerLabel: null,
        cue: null,
        sourceStartMs: sil.startMs,
        sourceEndMs: sil.endMs,
      });
    }

    for (const speechId of speechOrderIds) {
      const sp = blockById.get(speechId);
      if (!sp) continue;
      if (!cutSet.has(sp.id)) {
        rawKept.push({
          blockId: sp.id,
          kind: "speech",
          text: sp.text,
          speakerLabel: sp.speakerLabel,
          cue: sp.cue,
          sourceStartMs: sp.startMs,
          sourceEndMs: sp.endMs,
        });
      }
      const attached = trailingBySpeechId.get(speechId) ?? [];
      for (const sil of attached) {
        if (cutSet.has(sil.id)) continue;
        rawKept.push({
          blockId: sil.id,
          kind: "silence",
          text: sil.text,
          speakerLabel: null,
          cue: null,
          sourceStartMs: sil.startMs,
          sourceEndMs: sil.endMs,
        });
      }
    }
  }

  // Keep any clip range that extends beyond the transcript document end so it isn't dropped
  if (extraTargetEndMs > doc.totalSourceDurationMs && rawKept.length > 0) {
    rawKept.push({
      blockId: "__tail__",
      kind: "tail",
      text: "（字幕終了後の区間）",
      speakerLabel: null,
      cue: null,
      sourceStartMs: doc.totalSourceDurationMs,
      sourceEndMs: extraTargetEndMs,
    });
  }

  const segments: KeptSourceSegment[] = [];
  let destCursor = 0;
  for (const item of rawKept) {
    const durationMs = Math.max(0, item.sourceEndMs - item.sourceStartMs);
    if (durationMs <= 0) continue;
    segments.push({
      blockId: item.blockId,
      kind: item.kind,
      text: item.text,
      speakerLabel: item.speakerLabel,
      cue: item.cue,
      sourceStartMs: item.sourceStartMs,
      sourceEndMs: item.sourceEndMs,
      durationMs,
      destStartMs: destCursor,
      destEndMs: destCursor + durationMs,
    });
    destCursor += durationMs;
  }

  return segments;
}

function allocateUniqueClipId(
  baseId: string,
  preferredFirst: boolean,
  usedIds: Set<string>,
): string {
  const cleanBase = baseId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "clip";
  if (preferredFirst && !usedIds.has(cleanBase)) {
    usedIds.add(cleanBase);
    return cleanBase;
  }
  let suffix = 1;
  while (usedIds.has(`${cleanBase}_t${suffix}`)) {
    suffix += 1;
  }
  const chosen = `${cleanBase}_t${suffix}`;
  usedIds.add(chosen);
  return chosen;
}

function hasAuxTimelineElements(tl: TimelineSnapshotDto_Serialize): boolean {
  return Boolean(
    (tl.markers && tl.markers.length > 0) ||
      (tl.adjustmentClips && tl.adjustmentClips.length > 0) ||
      (tl.audioSplitEdits && tl.audioSplitEdits.length > 0) ||
      (tl.speedRamps && tl.speedRamps.length > 0) ||
      (tl.duckingRules && tl.duckingRules.length > 0) ||
      (tl.clipTrackMattes && Object.keys(tl.clipTrackMattes).length > 0),
  );
}

/**
 * Deterministic multi-track ripple delete & reorder planner.
 * Computes exact clip slicing, `sourceInMs` recalculation, keyframe remapping,
 * frame-aligned fields (for video clips with frame metadata), subtitle synchronization,
 * and strict protection of locked/excluded tracks.
 */
export function planTextBasedTimelineEdit(
  timeline: TimelineSnapshotDto_Serialize,
  doc: TranscriptDocument,
  input: TextBasedTimelineEditInput,
): TextBasedTimelineEditPlan {
  const cutSet = new Set<string>(
    Array.isArray(input.cutBlockIds) ? input.cutBlockIds : Array.from(input.cutBlockIds),
  );
  const validBlockIds = new Set(doc.blocks.map((b) => b.id));
  const normalizedCutIds = Array.from(cutSet).filter((id) => validBlockIds.has(id));
  const normalizedCutSet = new Set(normalizedCutIds);

  const lockedTrackIds = Array.from(new Set(input.lockedTrackIds ?? []));
  const excludedTrackIds = Array.from(new Set(input.excludedTrackIds ?? []));
  const protectedSet = new Set<string>([...lockedTrackIds, ...excludedTrackIds]);

  const defaultSubtitleTrackId =
    input.targetSubtitleTrackId ??
    doc.subtitleTrackId ??
    timeline.tracks.find((t) => t.kind === "subtitle")?.id ??
    null;
  const syncSubtitles = input.syncSubtitles ?? true;

  const { order: speechOrderIds, reorderedCount } = resolveSpeechOrder(doc, input.speechOrderIds);

  let cutSpeechCount = 0;
  let cutSilenceCount = 0;
  for (const block of doc.blocks) {
    if (!normalizedCutSet.has(block.id)) continue;
    if (block.kind === "speech") cutSpeechCount += 1;
    else cutSilenceCount += 1;
  }

  // Compute pre-edit span of editable tracks (excluding locked/excluded and unsynced subtitle tracks)
  let beforeTargetEndMs = 0;
  for (const track of timeline.tracks) {
    if (protectedSet.has(track.id)) continue;
    if (track.kind === "subtitle" && (!syncSubtitles || track.id !== defaultSubtitleTrackId)) {
      continue;
    }
    const end = computeTrackEndMs(track);
    if (end > beforeTargetEndMs) beforeTargetEndMs = end;
  }

  const keptSpeechCount = doc.speechCount - cutSpeechCount;
  const warnings: string[] = [...doc.warnings];

  const keptSegments = buildKeptSegments(
    doc,
    normalizedCutSet,
    speechOrderIds,
    reorderedCount,
    beforeTargetEndMs,
  );

  const keptDurationMs =
    keptSegments.length > 0 ? keptSegments[keptSegments.length - 1].destEndMs : 0;

  let canApply = true;
  let rejectReason: string | null = null;

  if (doc.blocks.length === 0) {
    canApply = false;
    rejectReason =
      "会話ドキュメントが空のため適用できません。字幕を追加するか SRT/VTT を読み込んでください。";
  } else if (doc.speechCount > 0 && keptSpeechCount === 0) {
    canApply = false;
    rejectReason =
      "すべての発話が削除対象のため、タイムラインを空にできません。少なくとも1件の発話を残してください。";
  } else if (keptSegments.length === 0 || keptDurationMs <= 0) {
    canApply = false;
    rejectReason = "維持される区間が 0 秒になるため適用できません。";
  }

  if (doc.sourceKind !== "timeline" && !syncSubtitles) {
    warnings.push("外部 SRT/VTT の仮ドキュメントのため、既存字幕トラックは変更されません");
  }

  if (cutSilenceCount + cutSpeechCount + reorderedCount > 0 && hasAuxTimelineElements(timeline)) {
    warnings.push(
      "マーカー・調整クリップ・音声ダッキング等の付随要素は削除せず維持されます（位置の手動確認を推奨）",
    );
  }

  // Reserve IDs used on protected tracks so generated slices never collide
  const usedClipIds = new Set<string>();
  for (const track of timeline.tracks) {
    if (protectedSet.has(track.id)) {
      for (const clip of track.clips) {
        usedClipIds.add(clip.id);
      }
    }
  }

  const fps = Number.isFinite(timeline.fps) && timeline.fps > 0 ? timeline.fps : 30;
  const trackDiffs: TextBasedEditTrackDiff[] = [];
  const nextTracks: TimelineTrackDto_Serialize[] = [];

  for (const track of timeline.tracks) {
    const beforeEndMs = computeTrackEndMs(track);
    if (protectedSet.has(track.id)) {
      const cloned = deepClone(track);
      nextTracks.push(cloned);
      const isLocked = lockedTrackIds.includes(track.id);
      const reason = isLocked ? "タイムラインロック中のため保護" : "除外指定のため保護";
      warnings.push(`保護トラック「${track.name}」は変更しませんでした（${reason}）`);
      trackDiffs.push({
        trackId: track.id,
        trackName: track.name,
        trackKind: track.kind,
        status: "protected",
        reason,
        beforeClipCount: track.clips.length,
        afterClipCount: cloned.clips.length,
        beforeEndMs,
        afterEndMs: beforeEndMs,
      });
      continue;
    }

    if (track.kind === "subtitle") {
      if (!syncSubtitles || track.id !== defaultSubtitleTrackId) {
        const cloned = deepClone(track);
        nextTracks.push(cloned);
        if (track.id !== defaultSubtitleTrackId && track.subtitleCues.length > 0) {
          warnings.push(`別字幕トラック「${track.name}」は対象外のため維持しました`);
        }
        trackDiffs.push({
          trackId: track.id,
          trackName: track.name,
          trackKind: track.kind,
          status: "unchanged",
          reason: !syncSubtitles ? "字幕同期オフのため維持" : "対象字幕トラック以外のため維持",
          beforeClipCount: track.subtitleCues.length,
          afterClipCount: cloned.subtitleCues.length,
          beforeEndMs,
          afterEndMs: beforeEndMs,
        });
        continue;
      }

      const nextCues: SubtitleCueDto_Serialize[] = [];
      for (const seg of keptSegments) {
        if (seg.kind !== "speech" || !seg.cue) continue;
        nextCues.push({
          id: seg.cue.id,
          startMs: seg.destStartMs,
          endMs: seg.destEndMs,
          text: seg.cue.text,
          style: deepClone(cloneSubtitleStyle(seg.cue.style)) as SubtitleCueDto_Serialize["style"],
        });
      }
      nextCues.sort((a, b) => a.startMs - b.startMs);

      const updatedTrack: TimelineTrackDto_Serialize = {
        ...deepClone(track),
        subtitleCues: nextCues,
      };
      nextTracks.push(updatedTrack);
      trackDiffs.push({
        trackId: track.id,
        trackName: track.name,
        trackKind: track.kind,
        status: "updated",
        reason: null,
        beforeClipCount: track.subtitleCues.length,
        afterClipCount: nextCues.length,
        beforeEndMs,
        afterEndMs: computeTrackEndMs(updatedTrack),
      });
      continue;
    }

    // Video / Audio track slicing + ripple relocation
    const sliceCountByClipId = new Map<string, number>();
    const nextClips: TimelineClipDto_Serialize[] = [];

    for (const seg of keptSegments) {
      for (const clip of track.clips) {
        const clipStart = Math.max(0, clip.startMs);
        const clipEnd = clipStart + Math.max(0, clip.durationMs);
        const overlapStart = Math.max(clipStart, seg.sourceStartMs);
        const overlapEnd = Math.min(clipEnd, seg.sourceEndMs);
        if (overlapEnd <= overlapStart) continue;
        sliceCountByClipId.set(clip.id, (sliceCountByClipId.get(clip.id) ?? 0) + 1);
      }
    }

    const emittedIndexByClipId = new Map<string, number>();
    for (const seg of keptSegments) {
      for (const clip of track.clips) {
        const clipStart = Math.max(0, clip.startMs);
        const clipEnd = clipStart + Math.max(0, clip.durationMs);
        const overlapStart = Math.max(clipStart, seg.sourceStartMs);
        const overlapEnd = Math.min(clipEnd, seg.sourceEndMs);
        if (overlapEnd <= overlapStart) continue;

        const sliceIndex = emittedIndexByClipId.get(clip.id) ?? 0;
        const totalSlices = sliceCountByClipId.get(clip.id) ?? 1;
        emittedIndexByClipId.set(clip.id, sliceIndex + 1);

        const localOffsetMs = overlapStart - clipStart;
        const sliceDurationMs = overlapEnd - overlapStart;
        const nextStartMs = seg.destStartMs + (overlapStart - seg.sourceStartMs);
        const nextSourceInMs = Math.max(0, Math.round(clip.sourceInMs + localOffsetMs));
        const nextClipId = allocateUniqueClipId(clip.id, sliceIndex === 0, usedClipIds);

        const remappedKeyframes = (clip.keyframes ?? [])
          .filter(
            (kf) => kf.timeMs >= localOffsetMs && kf.timeMs <= localOffsetMs + sliceDurationMs,
          )
          .map((kf, kfIdx) => ({
            ...deepClone(kf),
            id: totalSlices === 1 ? kf.id : `${kf.id}_s${sliceIndex + 1}_${kfIdx + 1}`,
            timeMs: Math.max(0, Math.round(kf.timeMs - localOffsetMs)),
          }));

        const clonedClip: TimelineClipDto_Serialize = {
          ...deepClone(clip),
          id: nextClipId,
          startMs: nextStartMs,
          durationMs: sliceDurationMs,
          sourceInMs: nextSourceInMs,
          transitionIn: sliceIndex === 0 ? deepClone(clip.transitionIn) : null,
          fadeInMs: sliceIndex === 0 ? (clip.fadeInMs ?? undefined) : undefined,
          fadeOutMs: sliceIndex === totalSlices - 1 ? (clip.fadeOutMs ?? undefined) : undefined,
          keyframes: remappedKeyframes,
        };

        nextClips.push(clonedClip);
      }
    }

    nextClips.sort((a, b) =>
      a.startMs !== b.startMs ? a.startMs - b.startMs : a.id.localeCompare(b.id),
    );

    // Assign monotonic non-overlapping frame spans across sorted video clips to prevent
    // independent-rounding collisions that push V1 out of sync with A1.
    if (track.kind === "video") {
      let prevEndFrame = 0;
      for (const clonedClip of nextClips) {
        if (
          clonedClip.startFrame === undefined &&
          clonedClip.durationFrames === undefined &&
          clonedClip.sourceInFrame === undefined
        ) {
          continue;
        }
        const desiredStartFrame = Math.round((clonedClip.startMs * fps) / 1000);
        const startFrame = Math.max(prevEndFrame, desiredStartFrame);
        const desiredEndFrame = Math.round(
          ((clonedClip.startMs + clonedClip.durationMs) * fps) / 1000,
        );
        const endFrame = Math.max(startFrame + 1, desiredEndFrame);
        clonedClip.startFrame = startFrame;
        clonedClip.durationFrames = endFrame - startFrame;
        if (clonedClip.sourceInFrame !== undefined) {
          clonedClip.sourceInFrame = Math.max(0, Math.round((clonedClip.sourceInMs * fps) / 1000));
        }
        prevEndFrame = endFrame;
      }
    }

    const updatedTrack: TimelineTrackDto_Serialize = {
      ...deepClone(track),
      clips: nextClips,
    };
    nextTracks.push(updatedTrack);
    trackDiffs.push({
      trackId: track.id,
      trackName: track.name,
      trackKind: track.kind,
      status: "updated",
      reason: null,
      beforeClipCount: track.clips.length,
      afterClipCount: nextClips.length,
      beforeEndMs,
      afterEndMs: computeTrackEndMs(updatedTrack),
    });
  }

  let editedTracksEndMs = 0;
  for (const diff of trackDiffs) {
    if (diff.status === "updated" && diff.afterEndMs > editedTracksEndMs) {
      editedTracksEndMs = diff.afterEndMs;
    }
  }

  const timelineTotalDurationMs = computeTimelineMaxEndMs(nextTracks);
  const segmentSavedMs = Math.max(0, doc.totalSourceDurationMs - keptDurationMs);
  const savedMs = Math.max(0, beforeTargetEndMs - editedTracksEndMs);

  const nextTimeline: TimelineSnapshotDto_Serialize = {
    ...deepClone(timeline),
    tracks: nextTracks,
    totalDurationMs: timelineTotalDurationMs,
    revision: timeline.revision + 1,
  };

  return {
    projectId: timeline.projectId,
    baseRevision: timeline.revision,
    sourceKind: doc.sourceKind,
    targetSubtitleTrackId: defaultSubtitleTrackId,
    syncSubtitles,
    canApply,
    rejectReason,
    cutBlockIds: normalizedCutIds,
    speechOrderIds,
    protectedTrackIds: Array.from(protectedSet),
    excludedTrackIds,
    keptSegments,
    beforeTargetEndMs,
    editedTracksEndMs,
    segmentSavedMs,
    savedMs,
    beforeTimelineTotalDurationMs: timeline.totalDurationMs,
    timelineTotalDurationMs,
    cutBlockCount: cutSpeechCount + cutSilenceCount,
    cutSpeechCount,
    cutSilenceCount,
    reorderedCount,
    trackDiffs,
    warnings: Array.from(new Set(warnings)),
    nextTimeline,
  };
}

export function exportTextEditPlanToJson(
  plan: TextBasedTimelineEditPlan,
  longPauseThresholdMs: number,
): string {
  const payload: ExportedTextEditPlanJson = {
    version: 1,
    projectId: plan.projectId,
    revision: plan.baseRevision,
    longPauseThresholdMs: clampLongPauseThresholdMs(longPauseThresholdMs),
    cutBlockIds: [...plan.cutBlockIds],
    speechOrderIds: [...plan.speechOrderIds],
    excludedTrackIds: [...plan.excludedTrackIds],
    syncSubtitles: plan.syncSubtitles,
    summary: {
      beforeTargetEndMs: plan.beforeTargetEndMs,
      editedTracksEndMs: plan.editedTracksEndMs,
      savedMs: plan.savedMs,
      cutSpeechCount: plan.cutSpeechCount,
      cutSilenceCount: plan.cutSilenceCount,
      reorderedCount: plan.reorderedCount,
    },
    keptSegments: plan.keptSegments.map((seg) => ({
      blockId: seg.blockId,
      kind: seg.kind,
      sourceStartMs: seg.sourceStartMs,
      sourceEndMs: seg.sourceEndMs,
      destStartMs: seg.destStartMs,
      destEndMs: seg.destEndMs,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export function exportTextEditPlanToMarkdown(
  plan: TextBasedTimelineEditPlan,
  doc: TranscriptDocument,
): string {
  const cutSet = new Set(plan.cutBlockIds);
  const lines: string[] = [
    "# テキストベース編集 カット指示書",
    "",
    `- プロジェクト ID: ${plan.projectId}`,
    `- 基準リビジョン: ${plan.baseRevision}`,
    `- 編集対象トラック尺: ${formatShortDurationLabel(plan.beforeTargetEndMs)} → ${formatShortDurationLabel(plan.editedTracksEndMs)} (-${(plan.savedMs / 1000).toFixed(1)}秒)`,
    `- 全体タイムライン総尺（保護トラック込み）: ${formatShortDurationLabel(plan.beforeTimelineTotalDurationMs)} → ${formatShortDurationLabel(plan.timelineTotalDurationMs)}`,
    `- カット件数: 発話 ${plan.cutSpeechCount} 件 / 沈黙 ${plan.cutSilenceCount} 件 / 並べ替え ${plan.reorderedCount} 件`,
    "",
    "## セグメント一覧",
    "",
    "| 状態 | 種別 | 元区間 | 内容 |",
    "| :--- | :--- | :--- | :--- |",
  ];

  for (const block of doc.blocks) {
    const state = cutSet.has(block.id) ? "カット" : "維持";
    const kind = block.kind === "speech" ? "発話" : block.isLongPause ? "長ポーズ" : "沈黙";
    const range = `${formatShortDurationLabel(block.startMs)} - ${formatShortDurationLabel(block.endMs)}`;
    const content = escapeMarkdownCell(block.text);
    lines.push(`| ${state} | ${kind} | ${range} | ${content} |`);
  }

  if (plan.warnings.length > 0) {
    lines.push("", "## 警告・注意事項", "");
    for (const warning of plan.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Validates raw JSON text for UTF-8 byte limit, prototype-pollution keys (including
 * unicode-escaped variants), control-character keys, nesting depth, and node count.
 */
function inspectRawJsonSafety(raw: string): string | null {
  const byteLength = new TextEncoder().encode(raw).byteLength;
  if (byteLength > MAX_TEXT_EDIT_JSON_BYTES) {
    return `JSON サイズが上限（1 MiB）を超えています（${byteLength.toLocaleString()} bytes）。`;
  }

  // Decode string literals while scanning structure so \u005f\u005fproto\u005f\u005f is caught
  let i = 0;
  const n = raw.length;
  let depth = 0;
  let nodes = 0;

  const skipWs = () => {
    while (i < n && /\s/.test(raw[i])) i += 1;
  };

  const readJsonString = (): { value: string; rawOk: boolean } | null => {
    if (raw[i] !== '"') return null;
    const start = i;
    i += 1;
    while (i < n) {
      const ch = raw[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        try {
          const decoded = JSON.parse(raw.slice(start, i)) as string;
          return { value: decoded, rawOk: true };
        } catch {
          return null;
        }
      }
      i += 1;
    }
    return null;
  };

  while (i < n) {
    skipWs();
    if (i >= n) break;
    const ch = raw[i];

    if (ch === "{" || ch === "[") {
      depth += 1;
      nodes += 1;
      if (depth > MAX_TEXT_EDIT_JSON_DEPTH) {
        return `JSON の入れ子深さが上限（${MAX_TEXT_EDIT_JSON_DEPTH}）を超えています。`;
      }
      if (nodes > MAX_TEXT_EDIT_JSON_NODES) {
        return `JSON のノード数が上限（${MAX_TEXT_EDIT_JSON_NODES.toLocaleString()}）を超えています。`;
      }
      i += 1;
      continue;
    }

    if (ch === "}" || ch === "]") {
      depth = Math.max(0, depth - 1);
      i += 1;
      continue;
    }

    if (ch === "," || ch === ":") {
      i += 1;
      continue;
    }

    if (ch === '"') {
      const parsedStr = readJsonString();
      if (!parsedStr) {
        return "JSON の文字列リテラルが不正です。";
      }
      skipWs();
      const isObjectKey = raw[i] === ":";
      if (isObjectKey) {
        if (FORBIDDEN_JSON_KEYS.has(parsedStr.value)) {
          return `禁止されたオブジェクトキー「${parsedStr.value}」が含まれています。`;
        }
        if (hasControlChar(parsedStr.value)) {
          return "制御文字を含む不正なキーが含まれています。";
        }
      }
      nodes += 1;
      if (nodes > MAX_TEXT_EDIT_JSON_NODES) {
        return `JSON のノード数が上限（${MAX_TEXT_EDIT_JSON_NODES.toLocaleString()}）を超えています。`;
      }
      continue;
    }

    // Primitive literal (number / true / false / null)
    while (i < n && !/[\s,\]}:]/.test(raw[i])) {
      i += 1;
    }
    nodes += 1;
    if (nodes > MAX_TEXT_EDIT_JSON_NODES) {
      return `JSON のノード数が上限（${MAX_TEXT_EDIT_JSON_NODES.toLocaleString()}）を超えています。`;
    }
  }

  return null;
}

function validateStringArrayNoDuplicates(
  raw: unknown,
  fieldName: string,
): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: `${fieldName} が配列ではありません。` };
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.trim().length === 0) {
      return { ok: false, error: `${fieldName} に空または文字列以外の要素があります。` };
    }
    if (seen.has(item)) {
      return { ok: false, error: `${fieldName} に重複 ID「${item}」が含まれています。` };
    }
    seen.add(item);
    out.push(item);
  }
  return { ok: true, value: out };
}

export function parseTextEditPlanJson(
  raw: string,
  expected: {
    readonly projectId: string;
    readonly revision: number;
    readonly validBlockIds?: ReadonlySet<string>;
  },
): ParseTextEditPlanResult {
  if (!raw || raw.trim().length === 0) {
    return { ok: false, error: "読み込む JSON テキストを入力してください。" };
  }

  const safetyError = inspectRawJsonSafety(raw);
  if (safetyError) {
    return { ok: false, error: safetyError };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "JSON の構文が不正です。" };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "編集計画 JSON のルートはオブジェクトである必要があります。" };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) {
    return { ok: false, error: "未対応の編集計画 JSON バージョンです（version: 1 が必要）。" };
  }
  if (typeof obj.projectId !== "string" || obj.projectId !== expected.projectId) {
    return {
      ok: false,
      error: `プロジェクト ID が一致しません（期待: ${expected.projectId}）。`,
    };
  }
  if (
    typeof obj.revision !== "number" ||
    !Number.isInteger(obj.revision) ||
    obj.revision !== expected.revision
  ) {
    return {
      ok: false,
      error: `リビジョンが一致しません（期待: rev.${expected.revision}）。`,
    };
  }
  if (
    typeof obj.longPauseThresholdMs !== "number" ||
    !Number.isFinite(obj.longPauseThresholdMs) ||
    obj.longPauseThresholdMs < MIN_LONG_PAUSE_MS ||
    obj.longPauseThresholdMs > MAX_LONG_PAUSE_MS
  ) {
    return {
      ok: false,
      error: `longPauseThresholdMs は ${MIN_LONG_PAUSE_MS}〜${MAX_LONG_PAUSE_MS} の有限数値である必要があります。`,
    };
  }

  const cutCheck = validateStringArrayNoDuplicates(obj.cutBlockIds, "cutBlockIds");
  if (!cutCheck.ok) return cutCheck;
  const orderCheck = validateStringArrayNoDuplicates(obj.speechOrderIds, "speechOrderIds");
  if (!orderCheck.ok) return orderCheck;
  const exclCheck = validateStringArrayNoDuplicates(obj.excludedTrackIds, "excludedTrackIds");
  if (!exclCheck.ok) return exclCheck;

  if (typeof obj.syncSubtitles !== "boolean") {
    return { ok: false, error: "syncSubtitles は真偽値である必要があります。" };
  }

  if (!Array.isArray(obj.keptSegments)) {
    return { ok: false, error: "keptSegments が配列ではありません。" };
  }
  const seenSegIds = new Set<string>();
  const keptSegments: ExportedTextEditPlanJson["keptSegments"] = [];
  for (const segRaw of obj.keptSegments) {
    if (!segRaw || typeof segRaw !== "object" || Array.isArray(segRaw)) {
      return { ok: false, error: "keptSegments に不正な要素があります。" };
    }
    const seg = segRaw as Record<string, unknown>;
    if (typeof seg.blockId !== "string" || seg.blockId.trim().length === 0) {
      return { ok: false, error: "keptSegments の blockId が不正です。" };
    }
    if (seenSegIds.has(seg.blockId)) {
      return { ok: false, error: `keptSegments に重複 ID「${seg.blockId}」があります。` };
    }
    seenSegIds.add(seg.blockId);
    if (seg.kind !== "speech" && seg.kind !== "silence" && seg.kind !== "tail") {
      return { ok: false, error: `keptSegments の kind「${String(seg.kind)}」が不正です。` };
    }
    const nums = [seg.sourceStartMs, seg.sourceEndMs, seg.destStartMs, seg.destEndMs];
    if (!nums.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
      return { ok: false, error: "keptSegments の時刻は 0 以上の有限数値である必要があります。" };
    }
    const sourceStartMs = seg.sourceStartMs as number;
    const sourceEndMs = seg.sourceEndMs as number;
    const destStartMs = seg.destStartMs as number;
    const destEndMs = seg.destEndMs as number;
    if (sourceEndMs <= sourceStartMs || destEndMs <= destStartMs) {
      return { ok: false, error: "keptSegments の終了時刻は開始時刻より大きい必要があります。" };
    }
    keptSegments.push({
      blockId: seg.blockId,
      kind: seg.kind,
      sourceStartMs,
      sourceEndMs,
      destStartMs,
      destEndMs,
    });
  }

  if (expected.validBlockIds) {
    for (const id of [...cutCheck.value, ...orderCheck.value]) {
      if (!expected.validBlockIds.has(id)) {
        return {
          ok: false,
          error: `現在の会話ドキュメントに存在しないブロック ID「${id}」が参照されています。`,
        };
      }
    }
    for (const seg of keptSegments) {
      if (seg.blockId !== "__tail__" && !expected.validBlockIds.has(seg.blockId)) {
        return {
          ok: false,
          error: `現在の会話ドキュメントに存在しないセグメント ID「${seg.blockId}」が参照されています。`,
        };
      }
    }
  }

  const summaryRaw = obj.summary;
  if (!summaryRaw || typeof summaryRaw !== "object" || Array.isArray(summaryRaw)) {
    return { ok: false, error: "summary オブジェクトが不足しています。" };
  }
  const s = summaryRaw as Record<string, unknown>;
  const sNums = [
    s.beforeTargetEndMs,
    s.editedTracksEndMs,
    s.savedMs,
    s.cutSpeechCount,
    s.cutSilenceCount,
    s.reorderedCount,
  ];
  if (!sNums.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)) {
    return { ok: false, error: "summary の数値フィールドが不正です。" };
  }

  return {
    ok: true,
    data: {
      version: 1,
      projectId: obj.projectId,
      revision: obj.revision,
      longPauseThresholdMs: obj.longPauseThresholdMs,
      cutBlockIds: cutCheck.value,
      speechOrderIds: orderCheck.value,
      excludedTrackIds: exclCheck.value,
      syncSubtitles: obj.syncSubtitles,
      summary: {
        beforeTargetEndMs: s.beforeTargetEndMs as number,
        editedTracksEndMs: s.editedTracksEndMs as number,
        savedMs: s.savedMs as number,
        cutSpeechCount: s.cutSpeechCount as number,
        cutSilenceCount: s.cutSilenceCount as number,
        reorderedCount: s.reorderedCount as number,
      },
      keptSegments,
    },
  };
}
