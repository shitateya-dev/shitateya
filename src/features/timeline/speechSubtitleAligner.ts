import { DEFAULT_SUBTITLE_STYLE } from "../../app/studioTypes";
import type { SubtitleCueDto, SubtitleStyleDto } from "../../generated/bindings";
import { cloneSubtitleStyle, normalizeSubtitleRawText } from "./subtitleFileCodec";

/** Alias for generated SubtitleCueDto used across subtitle alignment workflows. */
export type SubtitleCue = SubtitleCueDto;

export interface SpeechRegion {
  readonly startMs: number;
  readonly endMs: number;
  readonly peakDb: number;
  readonly avgDb: number;
}

export interface SilenceRegion {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

export interface SpeechRegionDetectionOptions {
  readonly thresholdDb?: number;
  readonly minSpeechMs?: number;
  readonly minSilenceMs?: number;
  readonly padMs?: number;
  readonly hopMs?: number;
}

export interface SpeechRegionDetectionResult {
  readonly durationMs: number;
  readonly speechRegions: SpeechRegion[];
  readonly silenceRegions: SilenceRegion[];
}

export interface AlignScriptOptions {
  readonly maxCharsPerLine?: number;
  readonly defaultDurationMs?: number;
  readonly startOffsetMs?: number;
  readonly minCueDurationMs?: number;
  readonly baseStyle?: SubtitleStyleDto;
  readonly idPrefix?: string;
}

export interface JumpCutTrimRange {
  readonly startMs: number;
  readonly endMs: number;
  readonly trimDurationMs: number;
  readonly originalSilenceMs: number;
}

export interface JumpCutPlan {
  readonly originalDurationMs: number;
  readonly trimmedDurationMs: number;
  readonly totalSavedMs: number;
  readonly savedRatio: number;
  readonly trimRanges: JumpCutTrimRange[];
  readonly summaryLabel: string;
}

export interface DecodedAudioBufferLike {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly duration?: number;
  getChannelData(channel: number): Float32Array;
}

export interface AudioContextDecodeLike {
  decodeAudioData(audioData: ArrayBuffer): Promise<DecodedAudioBufferLike>;
  close?: () => Promise<void> | void;
}

export interface DecodedMonoPcm {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly durationMs: number;
}

export const DEFAULT_SPEECH_THRESHOLD_DB = -35;
export const DEFAULT_MIN_SPEECH_MS = 180;
export const DEFAULT_MIN_SILENCE_MS = 280;
export const DEFAULT_SPEECH_PAD_MS = 60;
export const DEFAULT_HOP_MS = 20;
export const DEFAULT_MAX_CHARS_PER_LINE = 18;
export const DEFAULT_FALLBACK_DURATION_MS = 10_000;
export const DEFAULT_MIN_KEEP_SILENCE_MS = 250;

const SILENCE_FLOOR_DB = -120;
const SILENCE_FLOOR_AMP = 1e-6;

const CLOSING_BRACKETS = new Set(["」", "』", "】", "）", ")", "]", '"', "'", "”", "’"]);
const JAPANESE_SENTENCE_ENDERS = new Set(["。", "！", "？"]);
const KINSOKU_NO_LINE_START = new Set([
  "。",
  "、",
  "！",
  "？",
  "・",
  "，",
  "．",
  "」",
  "』",
  "】",
  "）",
  ")",
  "]",
  ",",
  ".",
  "!",
  "?",
  ":",
  ";",
]);
const PREFERRED_BREAK_AFTER = new Set(["、", "，", "・", "　", " ", ",", ";", ":"]);

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundDb(db: number): number {
  if (!Number.isFinite(db)) return SILENCE_FLOOR_DB;
  return Math.round(Math.max(SILENCE_FLOOR_DB, db) * 10) / 10;
}

export function amplitudeToDbfs(amplitude: number): number {
  const abs = Math.abs(amplitude);
  if (!Number.isFinite(abs) || abs <= SILENCE_FLOOR_AMP) {
    return SILENCE_FLOOR_DB;
  }
  return 20 * Math.log10(abs);
}

function measurePcmRegionLevels(
  samples: Float32Array,
  sampleRate: number,
  startMs: number,
  endMs: number,
): { peakDb: number; avgDb: number } {
  const startIdx = Math.max(0, Math.min(samples.length, Math.floor((startMs / 1000) * sampleRate)));
  const endIdx = Math.max(
    startIdx + 1,
    Math.min(samples.length, Math.ceil((endMs / 1000) * sampleRate)),
  );
  if (startIdx >= samples.length || endIdx <= startIdx) {
    return { peakDb: SILENCE_FLOOR_DB, avgDb: SILENCE_FLOOR_DB };
  }

  let sumSq = 0;
  let peak = 0;
  for (let i = startIdx; i < endIdx; i += 1) {
    const val = samples[i];
    const abs = Math.abs(val);
    if (abs > peak) peak = abs;
    sumSq += val * val;
  }
  const rms = Math.sqrt(sumSq / (endIdx - startIdx));
  return {
    peakDb: roundDb(amplitudeToDbfs(peak)),
    avgDb: roundDb(amplitudeToDbfs(rms)),
  };
}

interface RawSpan {
  startMs: number;
  endMs: number;
}

function mergeCloseSpans(spans: readonly RawSpan[], maxGapMs: number): RawSpan[] {
  if (spans.length === 0) return [];
  const merged: RawSpan[] = [{ startMs: spans[0].startMs, endMs: spans[0].endMs }];
  for (let i = 1; i < spans.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = spans[i];
    if (curr.startMs - prev.endMs < maxGapMs) {
      prev.endMs = Math.max(prev.endMs, curr.endMs);
    } else {
      merged.push({ startMs: curr.startMs, endMs: curr.endMs });
    }
  }
  return merged;
}

/**
 * Detects speech regions and silence gaps from mono PCM audio samples using
 * windowed RMS energy in dBFS (default 20ms hop).
 */
export function detectSpeechRegionsFromPcm(
  samples: Float32Array,
  sampleRate: number,
  options: SpeechRegionDetectionOptions = {},
): SpeechRegionDetectionResult {
  if (samples.length === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { durationMs: 0, speechRegions: [], silenceRegions: [] };
  }

  const thresholdDb = clampNumber(options.thresholdDb ?? DEFAULT_SPEECH_THRESHOLD_DB, -90, -1);
  const minSpeechMs = Math.round(
    clampNumber(options.minSpeechMs ?? DEFAULT_MIN_SPEECH_MS, 20, 10_000),
  );
  const minSilenceMs = Math.round(
    clampNumber(options.minSilenceMs ?? DEFAULT_MIN_SILENCE_MS, 20, 30_000),
  );
  const padMs = Math.round(clampNumber(options.padMs ?? DEFAULT_SPEECH_PAD_MS, 0, 2000));
  const hopMs = Math.round(clampNumber(options.hopMs ?? DEFAULT_HOP_MS, 5, 100));

  const durationMs = Math.round((samples.length / sampleRate) * 1000);
  const hopSamples = Math.max(1, Math.round((sampleRate * hopMs) / 1000));

  // 1. Collect active windows whose RMS energy meets or exceeds thresholdDb
  const activeWindows: RawSpan[] = [];
  for (let offset = 0; offset < samples.length; offset += hopSamples) {
    const end = Math.min(samples.length, offset + hopSamples);
    let sumSq = 0;
    for (let i = offset; i < end; i += 1) {
      const s = samples[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / (end - offset));
    const rmsDb = amplitudeToDbfs(rms);
    if (rmsDb >= thresholdDb) {
      const startMs = Math.round((offset / sampleRate) * 1000);
      const endMs = Math.round((end / sampleRate) * 1000);
      if (endMs > startMs) {
        activeWindows.push({ startMs, endMs });
      }
    }
  }

  // 2. Merge runs separated by brief pauses (< minSilenceMs), then discard brief clicks (< minSpeechMs)
  const bridged = mergeCloseSpans(activeWindows, minSilenceMs);
  const filtered = bridged.filter((span) => span.endMs - span.startMs >= minSpeechMs);

  // 3. Apply comfortable pre/post padding and re-merge any padded overlaps/touching boundaries
  const padded = filtered.map((span) => ({
    startMs: Math.max(0, span.startMs - padMs),
    endMs: Math.min(durationMs, span.endMs + padMs),
  }));
  const finalSpans = mergeCloseSpans(padded, 1);

  const speechRegions: SpeechRegion[] = finalSpans.map((span) => {
    const { peakDb, avgDb } = measurePcmRegionLevels(samples, sampleRate, span.startMs, span.endMs);
    return {
      startMs: span.startMs,
      endMs: span.endMs,
      peakDb,
      avgDb,
    };
  });

  // 4. Derive silence gaps: interior gaps between speech regions, plus leading/trailing silence >= minSilenceMs
  const silenceRegions: SilenceRegion[] = [];
  if (speechRegions.length === 0) {
    if (durationMs >= minSilenceMs) {
      silenceRegions.push({ startMs: 0, endMs: durationMs, durationMs });
    }
  } else {
    const first = speechRegions[0];
    if (first.startMs >= minSilenceMs) {
      silenceRegions.push({
        startMs: 0,
        endMs: first.startMs,
        durationMs: first.startMs,
      });
    }

    for (let i = 1; i < speechRegions.length; i += 1) {
      const prev = speechRegions[i - 1];
      const curr = speechRegions[i];
      const gap = curr.startMs - prev.endMs;
      if (gap > 0) {
        silenceRegions.push({
          startMs: prev.endMs,
          endMs: curr.startMs,
          durationMs: gap,
        });
      }
    }

    const last = speechRegions[speechRegions.length - 1];
    const trailingGap = durationMs - last.endMs;
    if (trailingGap >= minSilenceMs) {
      silenceRegions.push({
        startMs: last.endMs,
        endMs: durationMs,
        durationMs: trailingGap,
      });
    }
  }

  return {
    durationMs,
    speechRegions,
    silenceRegions,
  };
}

/**
 * Splits a pasted Japanese/English script into utterance segments using line breaks
 * and sentence-ending punctuation (。！？!? and English period before whitespace).
 */
export function splitScriptIntoUtterances(scriptText: string): string[] {
  const normalized = normalizeSubtitleRawText(scriptText).trim();
  if (!normalized) return [];

  const utterances: string[] = [];
  const rawLines = normalized.split("\n");

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;

    const chars = Array.from(line);
    let buffer: string[] = [];

    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      buffer.push(ch);

      const isJpEnd = JAPANESE_SENTENCE_ENDERS.has(ch);
      const isAsciiBangOrQuestion = ch === "!" || ch === "?";
      const isEnglishPeriodEnd =
        ch === "." &&
        (i === chars.length - 1 || /\s/.test(chars[i + 1])) &&
        !(i > 0 && /\d/.test(chars[i - 1]) && i + 1 < chars.length && /\d/.test(chars[i + 1]));

      if (!isJpEnd && !isAsciiBangOrQuestion && !isEnglishPeriodEnd) {
        continue;
      }

      // Keep repeated punctuation (e.g. "！！", "!?") and closing quotes ("」", "）") attached
      while (
        i + 1 < chars.length &&
        (JAPANESE_SENTENCE_ENDERS.has(chars[i + 1]) ||
          chars[i + 1] === "!" ||
          chars[i + 1] === "?" ||
          CLOSING_BRACKETS.has(chars[i + 1]))
      ) {
        i += 1;
        buffer.push(chars[i]);
      }

      const segment = buffer.join("").trim();
      if (segment) {
        utterances.push(segment);
      }
      buffer = [];
    }

    const tail = buffer.join("").trim();
    if (tail) {
      utterances.push(tail);
    }
  }

  return utterances;
}

/**
 * Wraps a single subtitle utterance into clean lines of at most `maxCharsPerLine` characters,
 * respecting Japanese punctuation / kinsoku rules and English word boundaries.
 */
export function wrapSubtitleText(
  text: string,
  maxCharsPerLine = DEFAULT_MAX_CHARS_PER_LINE,
): string {
  const limit = Math.round(clampNumber(maxCharsPerLine, 6, 80));
  const cleaned = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(cleaned);
  if (chars.length <= limit) {
    return cleaned;
  }

  const lines: string[] = [];
  let cursor = 0;

  while (cursor < chars.length) {
    // Skip leading ASCII spaces on wrapped lines
    while (cursor < chars.length && chars[cursor] === " ") {
      cursor += 1;
    }
    if (cursor >= chars.length) break;

    const remaining = chars.length - cursor;
    if (remaining <= limit) {
      lines.push(chars.slice(cursor).join("").trim());
      break;
    }

    const minSplit = Math.max(2, Math.floor(limit * 0.45));
    let splitAt = cursor + limit;

    // Prefer breaking right after a natural separator (space, 、, ・, etc.)
    let preferredSplit = -1;
    for (let idx = cursor + limit; idx >= cursor + minSplit; idx -= 1) {
      if (PREFERRED_BREAK_AFTER.has(chars[idx - 1])) {
        preferredSplit = idx;
        break;
      }
    }

    if (preferredSplit > cursor) {
      splitAt = preferredSplit;
    } else if (splitAt < chars.length && KINSOKU_NO_LINE_START.has(chars[splitAt])) {
      // Avoid stranding leading punctuation (e.g. "。" or "、") at the start of the next line
      if (splitAt - 1 > cursor) {
        splitAt -= 1;
      }
    }

    const piece = chars.slice(cursor, splitAt).join("").trim();
    if (piece) {
      lines.push(piece);
    }
    cursor = splitAt;
  }

  return lines.join("\n");
}

function allocateCountsHamilton(weights: readonly number[], total: number): number[] {
  const n = weights.length;
  if (n === 0 || total <= 0) return [];

  // Every bucket gets at least 1 item when total >= n
  const counts = new Array<number>(n).fill(1);
  const remaining = total - n;
  if (remaining <= 0) {
    return counts;
  }

  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 1));
  const sumWeight = safeWeights.reduce((acc, w) => acc + w, 0);
  const quotas = safeWeights.map((w) => (w / sumWeight) * remaining);
  const floors = quotas.map((q) => Math.floor(q));

  let assigned = 0;
  for (let i = 0; i < n; i += 1) {
    counts[i] += floors[i];
    assigned += floors[i];
  }

  let leftover = remaining - assigned;
  const remainders = quotas
    .map((q, index) => ({ index, frac: q - floors[index] }))
    .sort((a, b) => (b.frac !== a.frac ? b.frac - a.frac : a.index - b.index));

  for (let i = 0; i < remainders.length && leftover > 0; i += 1) {
    counts[remainders[i].index] += 1;
    leftover -= 1;
  }

  return counts;
}

function measureUtteranceWeight(text: string): number {
  const stripped = text.replace(/[\s。、！？!?.,・「」『』（）()]/g, "");
  return Math.max(1, Array.from(stripped).length);
}

function subdivideSpanByWeights(
  startMs: number,
  endMs: number,
  weights: readonly number[],
): Array<{ startMs: number; endMs: number }> {
  const count = weights.length;
  if (count === 0) return [];
  if (count === 1) {
    return [
      { startMs: Math.round(startMs), endMs: Math.max(Math.round(startMs) + 1, Math.round(endMs)) },
    ];
  }

  const totalSpan = Math.max(count, Math.round(endMs) - Math.round(startMs));
  const totalWeight = weights.reduce((acc, w) => acc + Math.max(1, w), 0);
  const result: Array<{ startMs: number; endMs: number }> = [];

  let cumulativeWeight = 0;
  let prevEnd = Math.round(startMs);
  const finalEnd = Math.round(startMs) + totalSpan;

  for (let i = 0; i < count; i += 1) {
    cumulativeWeight += Math.max(1, weights[i]);
    const isLast = i === count - 1;
    const rawEnd = isLast
      ? finalEnd
      : Math.round(startMs + (totalSpan * cumulativeWeight) / totalWeight);
    const maxAllowedEnd = finalEnd - (count - 1 - i);
    const nextEnd = Math.max(prevEnd + 1, Math.min(maxAllowedEnd, rawEnd));
    result.push({ startMs: prevEnd, endMs: nextEnd });
    prevEnd = nextEnd;
  }

  return result;
}

/**
 * Aligns a Japanese/English script across detected speech regions (or evenly across
 * `defaultDurationMs` when no speech regions are available), wrapping lines cleanly
 * and guaranteeing zero overlapping subtitle cues.
 */
export function alignScriptLinesToSpeechRegions(
  scriptText: string,
  regions: readonly SpeechRegion[],
  options: AlignScriptOptions = {},
): SubtitleCueDto[] {
  const utterances = splitScriptIntoUtterances(scriptText);
  if (utterances.length === 0) {
    return [];
  }

  const maxCharsPerLine = Math.round(
    clampNumber(options.maxCharsPerLine ?? DEFAULT_MAX_CHARS_PER_LINE, 6, 80),
  );
  const minCueDurationMs = Math.round(clampNumber(options.minCueDurationMs ?? 200, 50, 5000));
  const startOffsetMs = Math.max(0, Math.round(options.startOffsetMs ?? 0));
  const fallbackDurationMs = Math.max(
    minCueDurationMs * utterances.length,
    Math.round(options.defaultDurationMs ?? DEFAULT_FALLBACK_DURATION_MS),
  );
  const baseStyle = options.baseStyle ?? DEFAULT_SUBTITLE_STYLE;
  const idPrefix = options.idPrefix ?? "cue_autocap";

  const validRegions = regions
    .filter((r) => Number.isFinite(r.startMs) && Number.isFinite(r.endMs) && r.endMs > r.startMs)
    .map((r) => ({
      startMs: Math.max(0, Math.round(r.startMs)),
      endMs: Math.max(1, Math.round(r.endMs)),
    }))
    .sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.endMs - b.endMs));

  const weights = utterances.map(measureUtteranceWeight);
  const timedSlots: Array<{ startMs: number; endMs: number }> = [];

  if (validRegions.length === 0) {
    // Graceful fallback: distribute proportionally across timeline duration
    timedSlots.push(
      ...subdivideSpanByWeights(startOffsetMs, startOffsetMs + fallbackDurationMs, weights),
    );
  } else if (utterances.length === validRegions.length) {
    // 1-to-1 deterministic alignment to each detected speech region
    for (const region of validRegions) {
      timedSlots.push({ startMs: region.startMs, endMs: region.endMs });
    }
  } else if (utterances.length > validRegions.length) {
    // More lines than speech regions: allocate lines per region by duration, then subdivide each region
    const regionDurations = validRegions.map((r) => Math.max(1, r.endMs - r.startMs));
    const linesPerRegion = allocateCountsHamilton(regionDurations, utterances.length);

    let lineIdx = 0;
    for (let rIdx = 0; rIdx < validRegions.length; rIdx += 1) {
      const count = linesPerRegion[rIdx];
      const region = validRegions[rIdx];
      const sliceWeights = weights.slice(lineIdx, lineIdx + count);
      timedSlots.push(...subdivideSpanByWeights(region.startMs, region.endMs, sliceWeights));
      lineIdx += count;
    }
  } else {
    // Fewer lines than speech regions: group consecutive speech regions per line
    const regionsPerLine = allocateCountsHamilton(weights, validRegions.length);
    let regionIdx = 0;
    for (let uIdx = 0; uIdx < utterances.length; uIdx += 1) {
      const count = regionsPerLine[uIdx];
      const firstRegion = validRegions[regionIdx];
      const lastRegion = validRegions[regionIdx + count - 1];
      timedSlots.push({ startMs: firstRegion.startMs, endMs: lastRegion.endMs });
      regionIdx += count;
    }
  }

  // Enforce strict chronological non-overlap invariant (zero overlaps)
  const cues: SubtitleCueDto[] = [];
  let prevEndMs = 0;
  for (let i = 0; i < utterances.length; i += 1) {
    const slot = timedSlots[i];
    const startMs =
      i === 0
        ? Math.max(0, Math.round(slot.startMs))
        : Math.max(prevEndMs, Math.round(slot.startMs));
    const endMs = Math.max(startMs + 1, Math.round(slot.endMs));
    prevEndMs = endMs;

    cues.push({
      id: `${idPrefix}_${i + 1}`,
      startMs,
      endMs,
      text: wrapSubtitleText(utterances[i], maxCharsPerLine),
      style: cloneSubtitleStyle(baseStyle),
    });
  }

  return cues;
}

/**
 * Computes DaVinci-style dead-air jump-cut trim ranges and total saved duration
 * from detected silence regions.
 */
export function computeJumpCutPlanFromSilence(
  clipDurationMs: number,
  silenceRegions: readonly SilenceRegion[],
  minKeepSilenceMs = DEFAULT_MIN_KEEP_SILENCE_MS,
): JumpCutPlan {
  const safeDurationMs = Math.max(
    0,
    Math.round(Number.isFinite(clipDurationMs) ? clipDurationMs : 0),
  );
  const safeKeepMs = Math.max(
    0,
    Math.round(Number.isFinite(minKeepSilenceMs) ? minKeepSilenceMs : 0),
  );

  const normalizedSilences = silenceRegions
    .map((region) => {
      const startMs = Math.max(0, Math.min(safeDurationMs, Math.round(region.startMs)));
      const endMs = Math.max(startMs, Math.min(safeDurationMs, Math.round(region.endMs)));
      return { startMs, endMs };
    })
    .filter((region) => region.endMs > region.startMs)
    .sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.endMs - b.endMs));

  const mergedSilences = mergeCloseSpans(normalizedSilences, 1);
  const trimRanges: JumpCutTrimRange[] = [];
  let totalSavedMs = 0;

  for (const silence of mergedSilences) {
    const originalSilenceMs = silence.endMs - silence.startMs;
    if (originalSilenceMs <= safeKeepMs) {
      continue;
    }

    const trimDurationMs = originalSilenceMs - safeKeepMs;
    let trimStartMs: number;
    let trimEndMs: number;

    if (silence.startMs === 0) {
      // Leading dead-air: keep margin right before speech begins
      trimStartMs = 0;
      trimEndMs = trimDurationMs;
    } else if (silence.endMs === safeDurationMs) {
      // Trailing dead-air: keep margin right after speech ends
      trimStartMs = silence.startMs + safeKeepMs;
      trimEndMs = safeDurationMs;
    } else {
      // Interior pause: keep balanced breath margin on both sides
      const keepLead = Math.floor(safeKeepMs / 2);
      const keepTail = safeKeepMs - keepLead;
      trimStartMs = silence.startMs + keepLead;
      trimEndMs = silence.endMs - keepTail;
    }

    trimRanges.push({
      startMs: trimStartMs,
      endMs: trimEndMs,
      trimDurationMs,
      originalSilenceMs,
    });
    totalSavedMs += trimDurationMs;
  }

  const trimmedDurationMs = Math.max(0, safeDurationMs - totalSavedMs);
  const savedRatio = safeDurationMs > 0 ? totalSavedMs / safeDurationMs : 0;
  const summaryLabel =
    totalSavedMs > 0
      ? `無音カットで ${(totalSavedMs / 1000).toFixed(1)}秒 短縮`
      : "無音カット対象なし";

  return {
    originalDurationMs: safeDurationMs,
    trimmedDurationMs,
    totalSavedMs,
    savedRatio,
    trimRanges,
    summaryLabel,
  };
}

function createDefaultDecodeAudioContext(): AudioContextDecodeLike | null {
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContextDecodeLike;
    webkitAudioContext?: new () => AudioContextDecodeLike;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

/**
 * Decodes an uploaded audio/video File/Blob into mono Float32Array PCM using
 * Web Audio API `AudioContext.decodeAudioData`. Returns null gracefully when
 * Web Audio API is unavailable or decoding fails.
 */
export async function decodeAudioFileToMonoPcm(
  file: Pick<Blob, "arrayBuffer">,
  options?: { readonly createAudioContext?: () => AudioContextDecodeLike | null },
): Promise<DecodedMonoPcm | null> {
  const ctx = options?.createAudioContext
    ? options.createAudioContext()
    : createDefaultDecodeAudioContext();
  if (!ctx) return null;

  try {
    const rawBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(rawBuffer.slice(0));
    const channels = Math.max(1, decoded.numberOfChannels);
    const firstChannel = decoded.getChannelData(0);
    const length = firstChannel.length;

    let mono: Float32Array;
    if (channels === 1) {
      mono = new Float32Array(firstChannel);
    } else {
      mono = new Float32Array(length);
      for (let ch = 0; ch < channels; ch += 1) {
        const channelData = decoded.getChannelData(ch);
        for (let i = 0; i < length; i += 1) {
          mono[i] += channelData[i] / channels;
        }
      }
    }

    const sampleRate = decoded.sampleRate;
    const durationMs =
      sampleRate > 0
        ? Math.round((length / sampleRate) * 1000)
        : Math.round((decoded.duration ?? 0) * 1000);

    return {
      samples: mono,
      sampleRate,
      durationMs,
    };
  } catch {
    return null;
  } finally {
    try {
      await ctx.close?.();
    } catch {
      // Ignore audio context shutdown errors
    }
  }
}
