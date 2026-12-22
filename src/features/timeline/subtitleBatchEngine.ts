import type { SubtitleCueDto } from "../../generated/bindings";

export interface SubtitleSearchOptions {
  readonly caseSensitive?: boolean;
}

export interface SubtitleSearchSummary {
  readonly query: string;
  readonly matchedCueIds: readonly string[];
  readonly matchCountByCueId: Readonly<Record<string, number>>;
  readonly matchedCueCount: number;
  readonly totalMatches: number;
}

export interface SubtitleReplaceTextResult {
  readonly text: string;
  readonly replacedCount: number;
}

export type SubtitleReplaceRejectReason =
  "empty_query" | "no_match" | "no_change" | "would_become_empty";

export interface SubtitleReplaceSingleResult {
  readonly cues: SubtitleCueDto[];
  readonly updatedCue: SubtitleCueDto | null;
  readonly replacedCount: number;
  readonly rejectedReason: SubtitleReplaceRejectReason | null;
}

export interface SubtitleReplaceAllResult {
  readonly cues: SubtitleCueDto[];
  readonly updatedCues: SubtitleCueDto[];
  readonly updatedCueCount: number;
  readonly totalReplacedCount: number;
  readonly skippedEmptyCount: number;
  readonly rejectedReason: SubtitleReplaceRejectReason | null;
}

export interface SplitSubtitleOptions {
  readonly playheadMs?: number | null;
  readonly textCursorIndex?: number | null;
  readonly minDurationMs?: number;
}

export type SplitSubtitleRejectReason = "too_short" | "text_too_short";

export interface SplitSubtitleResult {
  readonly first: SubtitleCueDto | null;
  readonly second: SubtitleCueDto | null;
  readonly splitMs: number | null;
  readonly rejectedReason: SplitSubtitleRejectReason | null;
}

export interface MergeSubtitleResult {
  readonly cues: SubtitleCueDto[];
  readonly merged: SubtitleCueDto | null;
  readonly removedCueId: string | null;
  readonly rejectedReason: "no_next_cue" | null;
}

export type SubtitleQcIssueCode = "cps_exceeded" | "line_too_long" | "too_short" | "overlap";

export interface SubtitleQcThresholds {
  readonly maxCps: number;
  readonly maxCharsPerLine: number;
  readonly minDurationMs: number;
}

export interface SubtitleQcIssue {
  readonly code: SubtitleQcIssueCode;
  readonly labelJa: string;
  readonly detailJa: string;
}

export interface SubtitleQcReport {
  readonly thresholds: SubtitleQcThresholds;
  readonly issuesByCueId: Readonly<Record<string, readonly SubtitleQcIssue[]>>;
  readonly issueCueIds: readonly string[];
  readonly counts: {
    readonly totalIssueCues: number;
    readonly cpsExceeded: number;
    readonly lineTooLong: number;
    readonly tooShort: number;
    readonly overlap: number;
  };
}

export const DEFAULT_MIN_SPLIT_DURATION_MS = 200;

export const DEFAULT_QC_THRESHOLDS: SubtitleQcThresholds = {
  maxCps: 12,
  maxCharsPerLine: 20,
  minDurationMs: 600,
};

function compareCuesChronologically(a: SubtitleCueDto, b: SubtitleCueDto): number {
  if (a.startMs !== b.startMs) return a.startMs - b.startMs;
  if (a.endMs !== b.endMs) return a.endMs - b.endMs;
  return a.id.localeCompare(b.id);
}

function buildUniqueSplitCueId(baseId: string, existingCues: readonly SubtitleCueDto[]): string {
  const existingIds = new Set(existingCues.map((cue) => cue.id));
  let suffix = 2;
  let candidate = `${baseId}_p${suffix}`;
  while (existingIds.has(candidate)) {
    suffix += 1;
    candidate = `${baseId}_p${suffix}`;
  }
  return candidate;
}

/**
 * Counts literal (non-regex) occurrences of `query` inside `text`.
 */
export function countLiteralMatches(
  text: string,
  query: string,
  options?: SubtitleSearchOptions,
): number {
  if (!query) return 0;
  const caseSensitive = options?.caseSensitive ?? false;
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return 0;

  let count = 0;
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found === -1) break;
    count += 1;
    cursor = found + needle.length;
  }
  return count;
}

/**
 * Replaces literal (non-regex) occurrences safely without interpreting `$&`/`$1` tokens.
 */
export function replaceInSubtitleText(
  text: string,
  query: string,
  replacement: string,
  options?: SubtitleSearchOptions & { readonly all?: boolean },
): SubtitleReplaceTextResult {
  if (!query) return { text, replacedCount: 0 };
  const caseSensitive = options?.caseSensitive ?? false;
  const replaceAll = options?.all ?? true;
  const haystack = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return { text, replacedCount: 0 };

  let cursor = 0;
  let replacedCount = 0;
  let out = "";

  while (cursor <= haystack.length) {
    const found = haystack.indexOf(needle, cursor);
    if (found === -1) {
      out += text.slice(cursor);
      break;
    }
    const matchedSlice = text.slice(found, found + needle.length);
    out += text.slice(cursor, found);
    if (matchedSlice !== replacement) {
      out += replacement;
      replacedCount += 1;
    } else {
      out += matchedSlice;
    }
    cursor = found + needle.length;
    if (!replaceAll && replacedCount > 0) {
      out += text.slice(cursor);
      break;
    }
  }

  return { text: out, replacedCount };
}

/**
 * Searches all subtitle cues chronologically with literal matching and aggregates counts.
 */
export function searchSubtitleCues(
  cues: readonly SubtitleCueDto[],
  rawQuery: string,
  options?: SubtitleSearchOptions,
): SubtitleSearchSummary {
  const query = rawQuery.trim();
  if (!query) {
    return {
      query: "",
      matchedCueIds: [],
      matchCountByCueId: {},
      matchedCueCount: 0,
      totalMatches: 0,
    };
  }

  const ordered = [...cues].sort(compareCuesChronologically);
  const matchedCueIds: string[] = [];
  const matchCountByCueId: Record<string, number> = {};
  let totalMatches = 0;

  for (const cue of ordered) {
    const hits = countLiteralMatches(cue.text, query, options);
    if (hits > 0) {
      matchedCueIds.push(cue.id);
      matchCountByCueId[cue.id] = hits;
      totalMatches += hits;
    }
  }

  return {
    query,
    matchedCueIds,
    matchCountByCueId,
    matchedCueCount: matchedCueIds.length,
    totalMatches,
  };
}

/**
 * Replaces matching text inside a single selected subtitle cue with empty/no-change guards.
 */
export function replaceSubtitleCueText(
  cues: readonly SubtitleCueDto[],
  cueId: string,
  rawQuery: string,
  replacement: string,
  options?: SubtitleSearchOptions,
): SubtitleReplaceSingleResult {
  const query = rawQuery.trim();
  if (!query) {
    return { cues: [...cues], updatedCue: null, replacedCount: 0, rejectedReason: "empty_query" };
  }

  const target = cues.find((cue) => cue.id === cueId);
  if (!target) {
    return { cues: [...cues], updatedCue: null, replacedCount: 0, rejectedReason: "no_match" };
  }

  const caseSensitive = options?.caseSensitive ?? false;
  if (countLiteralMatches(target.text, query, { caseSensitive }) === 0) {
    return { cues: [...cues], updatedCue: null, replacedCount: 0, rejectedReason: "no_match" };
  }

  const result = replaceInSubtitleText(target.text, query, replacement, {
    caseSensitive,
    all: true,
  });
  if (result.replacedCount === 0) {
    return { cues: [...cues], updatedCue: null, replacedCount: 0, rejectedReason: "no_change" };
  }
  if (!result.text.trim()) {
    return {
      cues: [...cues],
      updatedCue: null,
      replacedCount: 0,
      rejectedReason: "would_become_empty",
    };
  }

  const updatedCue: SubtitleCueDto = {
    ...target,
    text: result.text,
  };
  return {
    cues: cues.map((cue) => (cue.id === cueId ? updatedCue : cue)),
    updatedCue,
    replacedCount: result.replacedCount,
    rejectedReason: null,
  };
}

/**
 * Replaces matching text across all subtitle cues. Cues that would become completely empty
 * after replacing with an empty string are safely skipped and counted.
 */
export function replaceAllSubtitleCuesText(
  cues: readonly SubtitleCueDto[],
  rawQuery: string,
  replacement: string,
  options?: SubtitleSearchOptions,
): SubtitleReplaceAllResult {
  const query = rawQuery.trim();
  if (!query) {
    return {
      cues: [...cues],
      updatedCues: [],
      updatedCueCount: 0,
      totalReplacedCount: 0,
      skippedEmptyCount: 0,
      rejectedReason: "empty_query",
    };
  }

  const caseSensitive = options?.caseSensitive ?? false;
  const search = searchSubtitleCues(cues, query, { caseSensitive });
  if (search.totalMatches === 0) {
    return {
      cues: [...cues],
      updatedCues: [],
      updatedCueCount: 0,
      totalReplacedCount: 0,
      skippedEmptyCount: 0,
      rejectedReason: "no_match",
    };
  }

  const updatedCues: SubtitleCueDto[] = [];
  let totalReplacedCount = 0;
  let skippedEmptyCount = 0;

  const nextCues = cues.map((cue) => {
    const result = replaceInSubtitleText(cue.text, query, replacement, {
      caseSensitive,
      all: true,
    });
    if (result.replacedCount === 0) {
      return cue;
    }
    if (!result.text.trim()) {
      skippedEmptyCount += 1;
      return cue;
    }
    const updated: SubtitleCueDto = {
      ...cue,
      text: result.text,
    };
    updatedCues.push(updated);
    totalReplacedCount += result.replacedCount;
    return updated;
  });

  if (updatedCues.length === 0) {
    return {
      cues: nextCues,
      updatedCues: [],
      updatedCueCount: 0,
      totalReplacedCount: 0,
      skippedEmptyCount,
      rejectedReason: skippedEmptyCount > 0 ? "would_become_empty" : "no_change",
    };
  }

  return {
    cues: nextCues,
    updatedCues,
    updatedCueCount: updatedCues.length,
    totalReplacedCount,
    skippedEmptyCount,
    rejectedReason: null,
  };
}

function chooseTextSplitIndex(text: string, cursorIndex?: number | null): number {
  const len = text.length;
  if (typeof cursorIndex === "number" && cursorIndex >= 1 && cursorIndex < len) {
    const left = text.slice(0, cursorIndex).trim();
    const right = text.slice(cursorIndex).trim();
    if (left.length > 0 && right.length > 0) {
      return cursorIndex;
    }
  }

  const midpoint = Math.floor(len / 2);

  // Prefer newline closest to the midpoint.
  const newlineIndices: number[] = [];
  for (let i = 1; i < len - 1; i += 1) {
    if (text[i] === "\n") newlineIndices.push(i);
  }
  if (newlineIndices.length > 0) {
    newlineIndices.sort((a, b) => Math.abs(a - midpoint) - Math.abs(b - midpoint));
    const best = newlineIndices[0];
    if (text.slice(0, best).trim() && text.slice(best + 1).trim()) {
      return best;
    }
  }

  // Prefer Japanese/ASCII punctuation or space near midpoint.
  const breakChars = new Set(["。", "、", "！", "？", "，", "．", ".", ",", "!", "?", " ", "　"]);
  let bestPunct = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 1; i < len - 1; i += 1) {
    if (breakChars.has(text[i])) {
      const splitAfter = i + 1;
      if (text.slice(0, splitAfter).trim() && text.slice(splitAfter).trim()) {
        const dist = Math.abs(splitAfter - midpoint);
        if (dist < bestDist && dist <= Math.max(4, Math.floor(len * 0.35))) {
          bestDist = dist;
          bestPunct = splitAfter;
        }
      }
    }
  }
  if (bestPunct !== -1) {
    return bestPunct;
  }

  return Math.max(1, Math.min(len - 1, midpoint));
}

/**
 * Splits a subtitle cue into two chronological cues using playhead position (if inside the
 * cue's valid split window) or proportional midpoint, while enforcing minimum duration and text.
 */
export function splitSubtitleCue(
  cue: SubtitleCueDto,
  existingCues: readonly SubtitleCueDto[],
  options?: SplitSubtitleOptions,
): SplitSubtitleResult {
  const minDurationMs = Math.max(
    100,
    Math.round(options?.minDurationMs ?? DEFAULT_MIN_SPLIT_DURATION_MS),
  );
  const durationMs = cue.endMs - cue.startMs;
  if (durationMs < minDurationMs * 2) {
    return { first: null, second: null, splitMs: null, rejectedReason: "too_short" };
  }

  const normalized = cue.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (normalized.length < 2) {
    return { first: null, second: null, splitMs: null, rejectedReason: "text_too_short" };
  }

  const splitIdx = chooseTextSplitIndex(normalized, options?.textCursorIndex);
  const leftText = normalized.slice(0, splitIdx).trim();
  const rightText = normalized.slice(splitIdx).trim();
  if (!leftText || !rightText) {
    return { first: null, second: null, splitMs: null, rejectedReason: "text_too_short" };
  }

  const minSplitMs = cue.startMs + minDurationMs;
  const maxSplitMs = cue.endMs - minDurationMs;
  const playhead = options?.playheadMs;
  let splitMs: number;
  if (
    typeof playhead === "number" &&
    Number.isFinite(playhead) &&
    playhead >= minSplitMs &&
    playhead <= maxSplitMs
  ) {
    splitMs = Math.round(playhead);
  } else {
    const ratio = leftText.length / Math.max(1, leftText.length + rightText.length);
    splitMs = Math.round(cue.startMs + durationMs * ratio);
    splitMs = Math.max(minSplitMs, Math.min(maxSplitMs, splitMs));
  }

  const first: SubtitleCueDto = {
    ...cue,
    endMs: splitMs,
    text: leftText,
    style: { ...cue.style },
  };
  const second: SubtitleCueDto = {
    ...cue,
    id: buildUniqueSplitCueId(cue.id, existingCues),
    startMs: splitMs,
    text: rightText,
    style: { ...cue.style },
  };

  return { first, second, splitMs, rejectedReason: null };
}

/**
 * Finds the immediately following subtitle cue in chronological order.
 */
export function findNextAdjacentSubtitleCue(
  cues: readonly SubtitleCueDto[],
  cueId: string,
): SubtitleCueDto | null {
  const ordered = [...cues].sort(compareCuesChronologically);
  const idx = ordered.findIndex((cue) => cue.id === cueId);
  if (idx === -1 || idx + 1 >= ordered.length) return null;
  return ordered[idx + 1];
}

/**
 * Merges the selected subtitle cue with its chronologically next adjacent cue.
 */
export function mergeSubtitleCueWithNext(
  cues: readonly SubtitleCueDto[],
  cueId: string,
  options?: { readonly separator?: string },
): MergeSubtitleResult {
  if (cues.length < 2) {
    return { cues: [...cues], merged: null, removedCueId: null, rejectedReason: "no_next_cue" };
  }
  const ordered = [...cues].sort(compareCuesChronologically);
  const idx = ordered.findIndex((cue) => cue.id === cueId);
  if (idx === -1 || idx + 1 >= ordered.length) {
    return { cues: [...cues], merged: null, removedCueId: null, rejectedReason: "no_next_cue" };
  }

  const current = ordered[idx];
  const next = ordered[idx + 1];
  const separator = options?.separator ?? "\n";
  const mergedText = [current.text.trim(), next.text.trim()].filter(Boolean).join(separator);

  const merged: SubtitleCueDto = {
    ...current,
    startMs: Math.min(current.startMs, next.startMs),
    endMs: Math.max(current.endMs, next.endMs),
    text: mergedText,
    style: { ...current.style },
  };

  const nextCues = cues
    .filter((cue) => cue.id !== next.id)
    .map((cue) => (cue.id === current.id ? merged : cue));

  return {
    cues: nextCues,
    merged,
    removedCueId: next.id,
    rejectedReason: null,
  };
}

/**
 * Audits all subtitle cues for readability issues: CPS exceeded, single-line overflow,
 * too-short duration, and timing overlaps.
 */
export function analyzeSubtitleReadability(
  cues: readonly SubtitleCueDto[],
  customThresholds?: Partial<SubtitleQcThresholds>,
): SubtitleQcReport {
  const thresholds: SubtitleQcThresholds = {
    maxCps: Math.max(1, customThresholds?.maxCps ?? DEFAULT_QC_THRESHOLDS.maxCps),
    maxCharsPerLine: Math.max(
      4,
      Math.round(customThresholds?.maxCharsPerLine ?? DEFAULT_QC_THRESHOLDS.maxCharsPerLine),
    ),
    minDurationMs: Math.max(
      100,
      Math.round(customThresholds?.minDurationMs ?? DEFAULT_QC_THRESHOLDS.minDurationMs),
    ),
  };

  const ordered = [...cues].sort(compareCuesChronologically);
  const issuesMap = new Map<string, SubtitleQcIssue[]>();
  const ensureList = (id: string): SubtitleQcIssue[] => {
    const existing = issuesMap.get(id);
    if (existing) return existing;
    const created: SubtitleQcIssue[] = [];
    issuesMap.set(id, created);
    return created;
  };

  let cpsExceeded = 0;
  let lineTooLong = 0;
  let tooShort = 0;
  let overlap = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const cue = ordered[i];
    const durationMs = Math.max(1, cue.endMs - cue.startMs);
    const visibleCharCount = cue.text.replace(/\s+/g, "").length;
    const cps = visibleCharCount / (durationMs / 1000);

    if (cps > thresholds.maxCps) {
      cpsExceeded += 1;
      ensureList(cue.id).push({
        code: "cps_exceeded",
        labelJa: "速すぎ",
        detailJa: `${cps.toFixed(1)} 文字/秒（基準 ${thresholds.maxCps} 以下）`,
      });
    }

    const lines = cue.text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const maxLineLen = lines.reduce((max, line) => Math.max(max, line.trim().length), 0);
    if (maxLineLen > thresholds.maxCharsPerLine) {
      lineTooLong += 1;
      ensureList(cue.id).push({
        code: "line_too_long",
        labelJa: "行長すぎ",
        detailJa: `1行 ${maxLineLen} 文字（基準 ${thresholds.maxCharsPerLine} 以下）`,
      });
    }

    if (durationMs < thresholds.minDurationMs) {
      tooShort += 1;
      ensureList(cue.id).push({
        code: "too_short",
        labelJa: "短すぎ",
        detailJa: `表示 ${(durationMs / 1000).toFixed(2)} 秒（基準 ${(thresholds.minDurationMs / 1000).toFixed(2)} 秒以上）`,
      });
    }

    if (i + 1 < ordered.length) {
      const next = ordered[i + 1];
      if (next.startMs < cue.endMs) {
        overlap += 1;
        const overlapMs = cue.endMs - next.startMs;
        const curList = ensureList(cue.id);
        const curExisting = curList.find((item) => item.code === "overlap");
        if (curExisting) {
          curList[curList.indexOf(curExisting)] = {
            code: "overlap",
            labelJa: "重なり",
            detailJa: "前後の字幕と重複",
          };
        } else {
          curList.push({
            code: "overlap",
            labelJa: "重なり",
            detailJa: `次の字幕と ${overlapMs}ms 重複`,
          });
        }
        const nextList = ensureList(next.id);
        const nextExisting = nextList.find((item) => item.code === "overlap");
        if (!nextExisting) {
          nextList.push({
            code: "overlap",
            labelJa: "重なり",
            detailJa: `前の字幕と ${overlapMs}ms 重複`,
          });
        }
      }
    }
  }

  const issueCueIds = ordered
    .filter((cue) => (issuesMap.get(cue.id)?.length ?? 0) > 0)
    .map((cue) => cue.id);
  const issuesByCueId: Record<string, SubtitleQcIssue[]> = {};
  for (const [id, list] of issuesMap.entries()) {
    issuesByCueId[id] = list;
  }

  return {
    thresholds,
    issuesByCueId,
    issueCueIds,
    counts: {
      totalIssueCues: issueCueIds.length,
      cpsExceeded,
      lineTooLong,
      tooShort,
      overlap,
    },
  };
}

/**
 * Returns the next cue ID in a cyclic ordered list after `currentCueId`.
 */
export function findNextCyclicCueId(
  orderedCueIds: readonly string[],
  currentCueId: string | null,
): string | null {
  if (orderedCueIds.length === 0) return null;
  if (!currentCueId) return orderedCueIds[0];
  const idx = orderedCueIds.indexOf(currentCueId);
  if (idx === -1) return orderedCueIds[0];
  return orderedCueIds[(idx + 1) % orderedCueIds.length];
}
