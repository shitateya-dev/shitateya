/**
 * Pure Timeline Markers, Audio BPM Beat-Sync Grid & YouTube Chapters engine.
 *
 * Designed after DaVinci Resolve's 8-color Marker Index, DAW BPM Beat Grid / Tap Tempo,
 * and YouTube's official chapter formatting and validation rules.
 */

export type MarkerColor =
  "blue" | "cyan" | "green" | "yellow" | "red" | "pink" | "purple" | "orange";

export interface MarkerColorMeta {
  readonly id: MarkerColor;
  readonly label: string;
  readonly hex: string;
  readonly softBg: string;
}

/** DaVinci Resolve 8 standard marker colors. */
export const MARKER_COLORS: readonly MarkerColorMeta[] = [
  { id: "blue", label: "青", hex: "#2b7fff", softBg: "rgba(43, 127, 255, 0.16)" },
  { id: "cyan", label: "シアン", hex: "#22c7e0", softBg: "rgba(34, 199, 224, 0.16)" },
  { id: "green", label: "緑", hex: "#2fbf71", softBg: "rgba(47, 191, 113, 0.16)" },
  { id: "yellow", label: "黄", hex: "#e5c138", softBg: "rgba(229, 193, 56, 0.16)" },
  { id: "red", label: "赤", hex: "#e04f5f", softBg: "rgba(224, 79, 95, 0.16)" },
  { id: "pink", label: "ピンク", hex: "#e86ba8", softBg: "rgba(232, 107, 168, 0.16)" },
  { id: "purple", label: "紫", hex: "#9b6ef3", softBg: "rgba(155, 110, 243, 0.16)" },
  { id: "orange", label: "オレンジ", hex: "#e88735", softBg: "rgba(232, 135, 53, 0.16)" },
] as const;

export const MARKER_COLOR_ORDER: readonly MarkerColor[] = MARKER_COLORS.map((item) => item.id);

export const DEFAULT_MARKER_COLOR: MarkerColor = "blue";

export const MIN_BPM = 30;
export const MAX_BPM = 300;
export const DEFAULT_BPM = 120;

export type TimeSignatureNumerator = 2 | 3 | 4 | 6;

export interface TimeSignatureOption {
  readonly numerator: TimeSignatureNumerator;
  readonly label: string;
}

export const TIME_SIGNATURE_OPTIONS: readonly TimeSignatureOption[] = [
  { numerator: 2, label: "2/4" },
  { numerator: 3, label: "3/4" },
  { numerator: 4, label: "4/4" },
  { numerator: 6, label: "6/8" },
] as const;

export const MIN_SNAP_THRESHOLD_MS = 10;
export const MAX_SNAP_THRESHOLD_MS = 1000;
export const DEFAULT_SNAP_THRESHOLD_MS = 120;

export const YOUTUBE_MIN_CHAPTER_COUNT = 3;
export const YOUTUBE_MIN_CHAPTER_INTERVAL_MS = 10_000;
export const ONE_HOUR_MS = 3_600_000;

const TAP_TEMPO_RESET_GAP_MS = 2500;
const TAP_TEMPO_WINDOW_INTERVALS = 8;
const MAX_BEAT_GRID_TICKS = 200_000;
const SNAP_TIE_EPSILON_MS = 0.5;

export interface TimelineMarker {
  readonly id: string;
  readonly timeMs: number;
  readonly durationMs?: number;
  readonly name: string;
  readonly note: string;
  readonly color: MarkerColor;
  readonly isChapter: boolean;
}

export interface TimelineMarkerDraft {
  readonly id?: string;
  readonly timeMs: number;
  readonly durationMs?: number;
  readonly name?: string;
  readonly note?: string;
  readonly color?: MarkerColor;
  readonly isChapter?: boolean;
}

export type TimelineMarkerPatch = Partial<Omit<TimelineMarker, "id">>;

export interface MarkerFilterCriteria {
  readonly colors?: readonly MarkerColor[];
  readonly query?: string;
  readonly chaptersOnly?: boolean;
}

export interface BeatGridConfig {
  readonly enabled: boolean;
  readonly bpm: number;
  readonly offsetMs: number;
  readonly timeSignatureNumerator: TimeSignatureNumerator;
  readonly snapToBeat: boolean;
  readonly snapThresholdMs: number;
  readonly snapToDownbeatsOnly?: boolean;
}

export interface EstimatedBeatGrid {
  readonly estimatedBpm: number;
  readonly beatTimesMs: number[];
  readonly downbeatTimesMs: number[];
  readonly beatPositionsInBar: number[];
  readonly barNumbers: number[];
}

export interface BeatGridTick {
  /** Timeline position in milliseconds. */
  readonly timeMs: number;
  /** 0-based beat index within the bar (0 .. timeSignatureNumerator - 1). */
  readonly beatIndex: number;
  /** 0-based bar (measure) index. */
  readonly barIndex: number;
  /** True when beatIndex === 0 (first beat of a bar). */
  readonly isDownbeat: boolean;
}

export type SnapTargetKind = "marker" | "downbeat" | "beat" | "none";

export interface SnapResult {
  readonly snappedMs: number;
  readonly kind: SnapTargetKind;
  readonly label?: string;
  readonly markerId?: string;
  readonly distanceMs: number;
}

export interface YoutubeChapterEntry {
  readonly timestamp: string;
  readonly title: string;
  readonly timeMs: number;
  readonly markerId: string;
}

export interface YoutubeChaptersResult {
  readonly text: string;
  readonly chapters: readonly YoutubeChapterEntry[];
  readonly warnings: readonly string[];
  readonly isValid: boolean;
}

export function isMarkerColor(value: string): value is MarkerColor {
  return MARKER_COLOR_ORDER.includes(value as MarkerColor);
}

export function getMarkerColorMeta(color: MarkerColor): MarkerColorMeta {
  return MARKER_COLORS.find((item) => item.id === color) ?? MARKER_COLORS[0];
}

export function clampTimeMs(timeMs: number, totalDurationMs?: number): number {
  const finite = Number.isFinite(timeMs) ? timeMs : 0;
  const nonNegative = Math.max(0, Math.round(finite));
  if (totalDurationMs !== undefined && Number.isFinite(totalDurationMs) && totalDurationMs > 0) {
    return Math.min(Math.round(totalDurationMs), nonNegative);
  }
  return nonNegative;
}

export function clampBpm(bpm: number): number {
  if (!Number.isFinite(bpm)) return DEFAULT_BPM;
  const clamped = Math.min(MAX_BPM, Math.max(MIN_BPM, bpm));
  return Math.round(clamped * 10) / 10;
}

export function clampSnapThresholdMs(thresholdMs: number): number {
  if (!Number.isFinite(thresholdMs)) return DEFAULT_SNAP_THRESHOLD_MS;
  return Math.min(MAX_SNAP_THRESHOLD_MS, Math.max(MIN_SNAP_THRESHOLD_MS, Math.round(thresholdMs)));
}

export function normalizeTimeSignatureNumerator(value: number): TimeSignatureNumerator {
  if (value === 2 || value === 3 || value === 4 || value === 6) {
    return value;
  }
  return 4;
}

export function createDefaultBeatGridConfig(): BeatGridConfig {
  return {
    enabled: false,
    bpm: DEFAULT_BPM,
    offsetMs: 0,
    timeSignatureNumerator: 4,
    snapToBeat: true,
    snapThresholdMs: DEFAULT_SNAP_THRESHOLD_MS,
    snapToDownbeatsOnly: false,
  };
}

export function normalizeBeatGridConfig(config: BeatGridConfig): BeatGridConfig {
  return {
    enabled: Boolean(config.enabled),
    bpm: clampBpm(config.bpm),
    offsetMs: Number.isFinite(config.offsetMs) ? Math.round(config.offsetMs) : 0,
    timeSignatureNumerator: normalizeTimeSignatureNumerator(config.timeSignatureNumerator),
    snapToBeat: Boolean(config.snapToBeat),
    snapThresholdMs: clampSnapThresholdMs(config.snapThresholdMs),
    snapToDownbeatsOnly: Boolean(config.snapToDownbeatsOnly),
  };
}

export function getBeatIntervalMs(bpm: number): number {
  return 60_000 / clampBpm(bpm);
}

export function sortMarkers(markers: readonly TimelineMarker[]): TimelineMarker[] {
  return [...markers].sort((a, b) => {
    if (a.timeMs !== b.timeMs) {
      return a.timeMs - b.timeMs;
    }
    return a.id.localeCompare(b.id);
  });
}

function normalizeDurationMs(durationMs: number | undefined): number | undefined {
  if (durationMs === undefined || !Number.isFinite(durationMs)) {
    return undefined;
  }
  const rounded = Math.round(durationMs);
  return rounded > 0 ? rounded : undefined;
}

function generateNextMarkerId(existingMarkers: readonly TimelineMarker[]): string {
  const used = new Set(existingMarkers.map((m) => m.id));
  let seq = existingMarkers.length + 1;
  while (used.has(`marker_${seq}`)) {
    seq += 1;
  }
  return `marker_${seq}`;
}

export function createMarker(
  draft: TimelineMarkerDraft,
  existingMarkers: readonly TimelineMarker[] = [],
  totalDurationMs?: number,
): TimelineMarker {
  const id = draft.id?.trim() ? draft.id.trim() : generateNextMarkerId(existingMarkers);
  const timeMs = clampTimeMs(draft.timeMs, totalDurationMs);
  const durationMs = normalizeDurationMs(draft.durationMs);
  const color = draft.color && isMarkerColor(draft.color) ? draft.color : DEFAULT_MARKER_COLOR;
  const fallbackName = `マーカー ${existingMarkers.length + 1}`;
  const name = draft.name !== undefined ? draft.name : fallbackName;
  const note = draft.note ?? "";
  const isChapter = Boolean(draft.isChapter);

  return durationMs !== undefined
    ? { id, timeMs, durationMs, name, note, color, isChapter }
    : { id, timeMs, name, note, color, isChapter };
}

export function addMarker(
  markers: readonly TimelineMarker[],
  draft: TimelineMarkerDraft,
  totalDurationMs?: number,
): { readonly markers: TimelineMarker[]; readonly added: TimelineMarker } {
  const added = createMarker(draft, markers, totalDurationMs);
  return {
    markers: sortMarkers([...markers, added]),
    added,
  };
}

export function updateMarker(
  markers: readonly TimelineMarker[],
  markerId: string,
  patch: TimelineMarkerPatch,
  totalDurationMs?: number,
): TimelineMarker[] {
  const updated = markers.map((marker) => {
    if (marker.id !== markerId) {
      return marker;
    }

    const nextTimeMs =
      patch.timeMs !== undefined ? clampTimeMs(patch.timeMs, totalDurationMs) : marker.timeMs;
    const nextDurationMs =
      "durationMs" in patch ? normalizeDurationMs(patch.durationMs) : marker.durationMs;
    const nextColor =
      patch.color !== undefined && isMarkerColor(patch.color) ? patch.color : marker.color;
    const nextName = patch.name !== undefined ? patch.name : marker.name;
    const nextNote = patch.note !== undefined ? patch.note : marker.note;
    const nextIsChapter =
      patch.isChapter !== undefined ? Boolean(patch.isChapter) : marker.isChapter;

    return nextDurationMs !== undefined
      ? {
          id: marker.id,
          timeMs: nextTimeMs,
          durationMs: nextDurationMs,
          name: nextName,
          note: nextNote,
          color: nextColor,
          isChapter: nextIsChapter,
        }
      : {
          id: marker.id,
          timeMs: nextTimeMs,
          name: nextName,
          note: nextNote,
          color: nextColor,
          isChapter: nextIsChapter,
        };
  });

  return sortMarkers(updated);
}

export function moveMarker(
  markers: readonly TimelineMarker[],
  markerId: string,
  nextTimeMs: number,
  totalDurationMs?: number,
): TimelineMarker[] {
  return updateMarker(markers, markerId, { timeMs: nextTimeMs }, totalDurationMs);
}

export function removeMarker(
  markers: readonly TimelineMarker[],
  markerId: string,
): TimelineMarker[] {
  return sortMarkers(markers.filter((marker) => marker.id !== markerId));
}

export function filterMarkers(
  markers: readonly TimelineMarker[],
  criteria: MarkerFilterCriteria,
): TimelineMarker[] {
  const colorSet = criteria.colors && criteria.colors.length > 0 ? new Set(criteria.colors) : null;
  const query = criteria.query?.trim().toLowerCase() ?? "";
  const chaptersOnly = Boolean(criteria.chaptersOnly);

  return sortMarkers(markers).filter((marker) => {
    if (colorSet && !colorSet.has(marker.color)) {
      return false;
    }
    if (chaptersOnly && !marker.isChapter) {
      return false;
    }
    if (query.length > 0) {
      const colorMeta = getMarkerColorMeta(marker.color);
      const timecode = formatMarkerTimecode(marker.timeMs);
      const haystack =
        `${marker.name}\n${marker.note}\n${colorMeta.label}\n${marker.color}\n${timecode}`.toLowerCase();
      if (!haystack.includes(query)) {
        return false;
      }
    }
    return true;
  });
}

export function findPrevMarker(
  markers: readonly TimelineMarker[],
  playheadMs: number,
): TimelineMarker | null {
  if (markers.length === 0 || !Number.isFinite(playheadMs)) {
    return null;
  }
  const sorted = sortMarkers(markers);
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    if (sorted[i].timeMs < playheadMs) {
      return sorted[i];
    }
  }
  return null;
}

export function findNextMarker(
  markers: readonly TimelineMarker[],
  playheadMs: number,
): TimelineMarker | null {
  if (markers.length === 0 || !Number.isFinite(playheadMs)) {
    return null;
  }
  const sorted = sortMarkers(markers);
  for (const marker of sorted) {
    if (marker.timeMs > playheadMs) {
      return marker;
    }
  }
  return null;
}

function positiveModulo(dividend: number, divisor: number): number {
  return ((dividend % divisor) + divisor) % divisor;
}

function buildBeatTick(
  globalBeatIndex: number,
  offsetMs: number,
  beatIntervalMs: number,
  numerator: TimeSignatureNumerator,
): BeatGridTick {
  const timeMs = Math.round((offsetMs + globalBeatIndex * beatIntervalMs) * 1000) / 1000;
  const beatIndex = positiveModulo(globalBeatIndex, numerator);
  const barIndex = Math.floor(globalBeatIndex / numerator);
  return {
    timeMs,
    beatIndex,
    barIndex,
    isDownbeat: beatIndex === 0,
  };
}

export function computeBeatGridTicks(
  config: BeatGridConfig,
  totalDurationMs: number,
): BeatGridTick[] {
  const normalized = normalizeBeatGridConfig(config);
  if (!normalized.enabled || !Number.isFinite(totalDurationMs) || totalDurationMs <= 0) {
    return [];
  }

  const beatIntervalMs = getBeatIntervalMs(normalized.bpm);
  const startGlobalIndex =
    normalized.offsetMs >= 0 ? 0 : Math.ceil((0 - normalized.offsetMs) / beatIntervalMs);
  const endGlobalIndex = Math.floor(
    (totalDurationMs - normalized.offsetMs + 1e-6) / beatIntervalMs,
  );

  if (endGlobalIndex < startGlobalIndex) {
    return [];
  }

  const count = Math.min(MAX_BEAT_GRID_TICKS, endGlobalIndex - startGlobalIndex + 1);
  const ticks: BeatGridTick[] = [];
  for (let i = 0; i < count; i += 1) {
    const globalIndex = startGlobalIndex + i;
    const tick = buildBeatTick(
      globalIndex,
      normalized.offsetMs,
      beatIntervalMs,
      normalized.timeSignatureNumerator,
    );
    if (tick.timeMs >= 0 && tick.timeMs <= totalDurationMs + 1e-6) {
      ticks.push(tick);
    }
  }
  return ticks;
}

/**
 * Computes BPM from live tap timestamps (in milliseconds).
 * Automatically resets when a pause exceeds TAP_TEMPO_RESET_GAP_MS so fresh tap bursts stay accurate.
 */
export function computeTapTempoBpm(tapTimestampsMs: readonly number[]): number | null {
  const validTaps = tapTimestampsMs.filter((ts) => Number.isFinite(ts));
  if (validTaps.length < 2) {
    return null;
  }

  const recentIntervals: number[] = [];
  for (let i = validTaps.length - 1; i >= 1; i -= 1) {
    const delta = validTaps[i] - validTaps[i - 1];
    if (delta <= 0) {
      continue;
    }
    if (delta > TAP_TEMPO_RESET_GAP_MS) {
      break;
    }
    recentIntervals.push(delta);
    if (recentIntervals.length >= TAP_TEMPO_WINDOW_INTERVALS) {
      break;
    }
  }

  if (recentIntervals.length === 0) {
    return null;
  }

  const avgIntervalMs =
    recentIntervals.reduce((sum, interval) => sum + interval, 0) / recentIntervals.length;
  if (avgIntervalMs <= 0) {
    return null;
  }

  return clampBpm(60_000 / avgIntervalMs);
}

function snapPriority(kind: SnapTargetKind): number {
  switch (kind) {
    case "marker":
      return 3;
    case "downbeat":
      return 2;
    case "beat":
      return 1;
    case "none":
      return 0;
  }
}

function isBetterSnapCandidate(candidate: SnapResult, current: SnapResult): boolean {
  if (current.kind === "none") {
    return true;
  }
  if (Math.abs(candidate.distanceMs - current.distanceMs) <= SNAP_TIE_EPSILON_MS) {
    return snapPriority(candidate.kind) > snapPriority(current.kind);
  }
  return candidate.distanceMs < current.distanceMs;
}

export function snapTimeToMarkersAndBeats(
  timeMs: number,
  markers: readonly TimelineMarker[],
  beatConfig: BeatGridConfig,
  totalDurationMs: number,
): SnapResult {
  const normalizedBeat = normalizeBeatGridConfig(beatConfig);
  const clampedTime = clampTimeMs(timeMs, totalDurationMs > 0 ? totalDurationMs : undefined);
  const threshold = normalizedBeat.snapThresholdMs;

  let best: SnapResult = {
    snappedMs: clampedTime,
    kind: "none",
    distanceMs: 0,
  };

  for (const marker of markers) {
    const distanceMs = Math.abs(marker.timeMs - clampedTime);
    if (distanceMs <= threshold) {
      const candidate: SnapResult = {
        snappedMs: marker.timeMs,
        kind: "marker",
        label: marker.name.trim() || formatMarkerTimecode(marker.timeMs),
        markerId: marker.id,
        distanceMs,
      };
      if (isBetterSnapCandidate(candidate, best)) {
        best = candidate;
      }
    }
  }

  if (normalizedBeat.enabled && normalizedBeat.snapToBeat && totalDurationMs > 0) {
    const beatIntervalMs = getBeatIntervalMs(normalizedBeat.bpm);
    const exactBeatIndex = (clampedTime - normalizedBeat.offsetMs) / beatIntervalMs;
    const minValidGlobalIndex =
      normalizedBeat.offsetMs >= 0 ? 0 : Math.ceil((0 - normalizedBeat.offsetMs) / beatIntervalMs);
    const maxValidGlobalIndex = Math.floor(
      (totalDurationMs - normalizedBeat.offsetMs + 1e-6) / beatIntervalMs,
    );

    const floorIdx = Math.floor(exactBeatIndex);
    const candidateIndices = [floorIdx - 1, floorIdx, floorIdx + 1, floorIdx + 2];

    for (const globalIndex of candidateIndices) {
      if (globalIndex < minValidGlobalIndex || globalIndex > maxValidGlobalIndex) {
        continue;
      }
      const tick = buildBeatTick(
        globalIndex,
        normalizedBeat.offsetMs,
        beatIntervalMs,
        normalizedBeat.timeSignatureNumerator,
      );
      if (tick.timeMs < 0 || tick.timeMs > totalDurationMs + 1e-6) {
        continue;
      }
      if (normalizedBeat.snapToDownbeatsOnly && !tick.isDownbeat) {
        continue;
      }
      const distanceMs = Math.abs(tick.timeMs - clampedTime);
      if (distanceMs <= threshold) {
        const kind: SnapTargetKind = tick.isDownbeat ? "downbeat" : "beat";
        const label = tick.isDownbeat
          ? `小節 ${tick.barIndex + 1} (${tick.barIndex + 1}.1)`
          : `${tick.barIndex + 1}.${tick.beatIndex + 1}拍`;
        const candidate: SnapResult = {
          snappedMs: tick.timeMs,
          kind,
          label,
          distanceMs,
        };
        if (isBetterSnapCandidate(candidate, best)) {
          best = candidate;
        }
      }
    }
  }

  return best;
}

export function formatYoutubeTimestamp(timeMs: number, forceHours: boolean): string {
  const totalSeconds = Math.max(0, Math.floor((Number.isFinite(timeMs) ? timeMs : 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad2 = (n: number) => String(n).padStart(2, "0");
  if (forceHours || hours > 0) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

export function formatMarkerTimecode(timeMs: number): string {
  const safeMs = Math.max(0, Math.round(Number.isFinite(timeMs) ? timeMs : 0));
  const totalSeconds = Math.floor(safeMs / 1000);
  const ms = safeMs % 1000;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad2 = (n: number) => String(n).padStart(2, "0");
  const pad3 = (n: number) => String(n).padStart(3, "0");

  if (hours > 0) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(ms)}`;
  }
  return `${pad2(minutes)}:${pad2(seconds)}.${pad3(ms)}`;
}

export function generateYoutubeChapters(
  markers: readonly TimelineMarker[],
  totalDurationMs: number,
): YoutubeChaptersResult {
  const chapterMarkers = sortMarkers(markers.filter((marker) => marker.isChapter));
  const safeDurationMs =
    Number.isFinite(totalDurationMs) && totalDurationMs > 0 ? totalDurationMs : 0;
  const useHours =
    safeDurationMs >= ONE_HOUR_MS || chapterMarkers.some((marker) => marker.timeMs >= ONE_HOUR_MS);

  const chapters: YoutubeChapterEntry[] = chapterMarkers.map((marker) => {
    const trimmedTitle = marker.name.trim();
    return {
      timestamp: formatYoutubeTimestamp(marker.timeMs, useHours),
      title: trimmedTitle.length > 0 ? trimmedTitle : "無題チャプター",
      timeMs: marker.timeMs,
      markerId: marker.id,
    };
  });

  const warnings: string[] = [];

  if (chapters.length === 0) {
    warnings.push(
      "チャプター対象のマーカーがありません。マーカーの「チャプター」を有効にしてください。",
    );
  } else {
    const startZeroLabel = useHours ? "00:00:00" : "00:00";
    if (Math.floor(chapters[0].timeMs / 1000) > 0) {
      warnings.push(
        `先頭チャプターは ${startZeroLabel} から開始する必要があります（現在: ${chapters[0].timestamp}）。`,
      );
    }

    if (chapters.length < YOUTUBE_MIN_CHAPTER_COUNT) {
      warnings.push(
        `YouTube チャプターは ${YOUTUBE_MIN_CHAPTER_COUNT} 件以上必要です（現在: ${chapters.length} 件）。`,
      );
    }

    for (let i = 1; i < chapters.length; i += 1) {
      const prev = chapters[i - 1];
      const curr = chapters[i];
      const gapMs = curr.timeMs - prev.timeMs;
      if (gapMs < YOUTUBE_MIN_CHAPTER_INTERVAL_MS) {
        const gapSec = Math.max(0, Math.round(gapMs / 100) / 10);
        warnings.push(
          `チャプター間隔は 10 秒以上必要です（${prev.timestamp}「${prev.title}」→ ${curr.timestamp}「${curr.title}」: ${gapSec}秒）。`,
        );
      }
    }

    for (let i = 0; i < chapterMarkers.length; i += 1) {
      const marker = chapterMarkers[i];
      const chapter = chapters[i];
      if (marker.name.trim().length === 0) {
        warnings.push(
          `タイトルが空のチャプターがあります（${chapter.timestamp}）。分かりやすい見出しを入力してください。`,
        );
      }
      if (safeDurationMs > 0 && marker.timeMs > safeDurationMs) {
        warnings.push(`タイムライン尺を超えるチャプターがあります（${chapter.timestamp}）。`);
      }
    }
  }

  const text = chapters.map((chapter) => `${chapter.timestamp} ${chapter.title}`).join("\n");

  return {
    text,
    chapters,
    warnings,
    isValid: warnings.length === 0 && chapters.length >= YOUTUBE_MIN_CHAPTER_COUNT,
  };
}

const ENVELOPE_MIN_TEMPO_BPM = 60;
const ENVELOPE_MAX_TEMPO_BPM = 190;
const ENVELOPE_PRIOR_CENTER_BPM = 116;
const ENVELOPE_PRIOR_SIGMA_OCTAVES = 0.65;

function tempoPriorForBpm(bpm: number): number {
  const octaves = Math.log2(bpm / ENVELOPE_PRIOR_CENTER_BPM);
  return Math.exp(-0.5 * (octaves / ENVELOPE_PRIOR_SIGMA_OCTAVES) ** 2);
}

function localArrayPeak(arr: readonly number[], center: number, radius: number): [number, number] {
  const lo = Math.max(1, center - radius);
  const hi = Math.min(arr.length - 1, center + radius);
  let bestIdx = Math.min(hi, Math.max(lo, center));
  let bestVal = arr[bestIdx] ?? 0;
  for (let i = lo; i <= hi; i += 1) {
    if (arr[i] > bestVal) {
      bestVal = arr[i];
      bestIdx = i;
    }
  }
  return [bestIdx, bestVal];
}

function parabolicOffset(left: number, center: number, right: number): number {
  const denom = left - 2 * center + right;
  if (Math.abs(denom) < 1e-12 || center < left || center < right) {
    return 0;
  }
  return Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denom));
}

/**
 * Browser-mode MIR beat & downbeat estimator operating on a normalized waveform peak envelope.
 * Mirrors the Rust core's octave-aware autocorrelation + perceptual tempo prior + Ellis DP
 * periodic beat alignment + 4-phase downbeat classification so browser preview and Tauri agree.
 */
export function estimateBeatGridFromEnvelope(
  peaks: readonly number[],
  durationMs: number,
  sensitivity = 1.5,
  offsetMs = 0,
): EstimatedBeatGrid | null {
  if (peaks.length < 8 || !Number.isFinite(durationMs) || durationMs < 1000) {
    return null;
  }
  let maxPeak = 0;
  for (const v of peaks) {
    if (Number.isFinite(v) && v > maxPeak) {
      maxPeak = v;
    }
  }
  if (maxPeak < 0.05) {
    return null;
  }

  // Resample envelope onto a uniform 100 Hz (10 ms) grid for consistent tempo resolution
  const hopMs = 10;
  const fps = 1000 / hopMs;
  const numFrames = Math.max(16, Math.round(durationMs / hopMs));
  const env = new Float64Array(numFrames);
  const srcScale = (peaks.length - 1) / Math.max(1, numFrames - 1);
  for (let i = 0; i < numFrames; i += 1) {
    const pos = i * srcScale;
    const lo = Math.floor(pos);
    const hi = Math.min(peaks.length - 1, lo + 1);
    const frac = pos - lo;
    const vLo = Number.isFinite(peaks[lo]) ? peaks[lo] : 0;
    const vHi = Number.isFinite(peaks[hi]) ? peaks[hi] : 0;
    env[i] = (vLo * (1 - frac) + vHi * frac) / maxPeak;
  }

  // Log-compressed positive onset flux + local adaptive mean subtraction
  const logEnv = new Float64Array(numFrames);
  for (let i = 0; i < numFrames; i += 1) {
    logEnv[i] = Math.log(1 + 25 * Math.max(0, env[i]));
  }
  const rawFlux = new Float64Array(numFrames);
  rawFlux[0] = logEnv[0];
  for (let i = 1; i < numFrames; i += 1) {
    rawFlux[i] = Math.max(0, logEnv[i] - logEnv[i - 1]);
  }

  const meanRadius = 15;
  const prefix = new Float64Array(numFrames + 1);
  for (let i = 0; i < numFrames; i += 1) {
    prefix[i + 1] = prefix[i] + rawFlux[i];
  }
  const rawOsf = new Float64Array(numFrames);
  for (let i = 0; i < numFrames; i += 1) {
    const start = Math.max(0, i - meanRadius);
    const end = Math.min(numFrames, i + meanRadius + 1);
    const localMean = (prefix[end] - prefix[start]) / Math.max(1, end - start);
    rawOsf[i] = Math.max(0, rawFlux[i] - localMean);
  }
  const osf = new Float64Array(numFrames);
  let sumSq = 0;
  for (let i = 0; i < numFrames; i += 1) {
    const val =
      i === 0
        ? 0.75 * rawOsf[0] + 0.25 * rawOsf[1]
        : i === numFrames - 1
          ? 0.25 * rawOsf[numFrames - 2] + 0.75 * rawOsf[numFrames - 1]
          : 0.2 * rawOsf[i - 1] + 0.6 * rawOsf[i] + 0.2 * rawOsf[i + 1];
    osf[i] = val;
    sumSq += val * val;
  }
  const rms = Math.sqrt(sumSq / numFrames);
  if (rms < 1e-6) {
    return null;
  }
  for (let i = 0; i < numFrames; i += 1) {
    osf[i] /= rms;
  }

  // Stage 2: Unbiased autocorrelation + harmonic comb + perceptual prior + octave check
  const lagMin = Math.max(2, Math.floor((60 * fps) / ENVELOPE_MAX_TEMPO_BPM));
  const lagMaxTempo = Math.ceil((60 * fps) / ENVELOPE_MIN_TEMPO_BPM);
  const maxLag = Math.min(Math.floor((numFrames * 3) / 4), Math.ceil(fps * 4.2), numFrames - 2);
  if (maxLag <= lagMin + 2) {
    return null;
  }

  const acf = new Array<number>(maxLag + 1).fill(0);
  let energy0 = 0;
  for (let i = 0; i < numFrames; i += 1) {
    energy0 += osf[i] * osf[i];
  }
  energy0 /= numFrames;
  if (energy0 <= 1e-12) {
    return null;
  }
  acf[0] = 1;
  for (let lag = 1; lag <= maxLag; lag += 1) {
    const count = numFrames - lag;
    if (count < 4) break;
    let dot = 0;
    for (let i = 0; i < count; i += 1) {
      dot += osf[i] * osf[i + lag];
    }
    acf[lag] = dot / count / energy0;
  }

  const searchHi = Math.min(lagMaxTempo, maxLag - 1);
  let bestLag = lagMin;
  let bestScore = -Infinity;
  const combWeights: readonly [number, number][] = [
    [1, 1.0],
    [2, 0.55],
    [3, 0.25],
    [4, 0.2],
  ];

  for (let lag = lagMin; lag <= searchHi; lag += 1) {
    let wSum = 0;
    let wTot = 0;
    for (const [mult, weight] of combWeights) {
      const target = lag * mult;
      if (target < acf.length) {
        const [, val] = localArrayPeak(acf, target, Math.min(2, mult));
        wSum += weight * val;
        wTot += weight;
      }
    }
    const comb = wTot > 0 ? wSum / wTot : 0;
    const bpm = (60 * fps) / lag;
    const score = comb * tempoPriorForBpm(bpm);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (!Number.isFinite(bestScore) || bestScore <= 1e-6) {
    return null;
  }

  const curBpm = (60 * fps) / bestLag;
  if (curBpm * 0.5 >= ENVELOPE_MIN_TEMPO_BPM && bestLag * 2 <= maxLag) {
    const [curIdx, rCur] = localArrayPeak(acf, bestLag, 2);
    const [dblIdx, rDbl] = localArrayPeak(acf, bestLag * 2, 3);
    if ((rDbl > 1e-6 && rCur < 0.72 * rDbl) || (curBpm > 155 && rDbl > 1.12 * rCur)) {
      bestLag = dblIdx;
    } else {
      bestLag = curIdx;
    }
  }
  const updatedBpm = (60 * fps) / bestLag;
  if (
    updatedBpm < 88 &&
    updatedBpm * 2 <= ENVELOPE_MAX_TEMPO_BPM &&
    Math.floor(bestLag / 2) >= lagMin
  ) {
    const [, rCur] = localArrayPeak(acf, bestLag, 2);
    const [halfIdx, rHalf] = localArrayPeak(acf, Math.floor(bestLag / 2), 2);
    if (rCur > 1e-6 && rHalf >= 0.85 * rCur) {
      bestLag = halfIdx;
    }
  }

  const periodFrames =
    bestLag > 1 && bestLag + 1 < acf.length
      ? bestLag + parabolicOffset(acf[bestLag - 1], acf[bestLag], acf[bestLag + 1])
      : bestLag;

  // Stage 3: Ellis DP periodic beat tracking
  let firstAudible = 0;
  let lastAudible = numFrames - 1;
  while (firstAudible < numFrames - 1 && env[firstAudible] < 0.03) firstAudible += 1;
  while (lastAudible > firstAudible && env[lastAudible] < 0.03) lastAudible -= 1;

  const sensFactor = Math.max(0.7, Math.min(1.3, 1.5 / Math.max(0.8, Math.min(3.0, sensitivity))));
  const tightness = 100 * sensFactor;
  const minStep = Math.max(1, Math.round(periodFrames * 0.55));
  const maxStep = Math.max(minStep + 1, Math.round(periodFrames * 1.65));
  const startWindowEnd = Math.min(lastAudible, firstAudible + Math.ceil(periodFrames * 1.25));

  const cumScore = new Float64Array(numFrames).fill(-Infinity);
  const backlink = new Int32Array(numFrames).fill(-1);

  for (let t = firstAudible; t <= lastAudible; t += 1) {
    let best = t <= startWindowEnd ? osf[t] : -Infinity;
    let prevIdx = -1;
    if (t >= firstAudible + minStep) {
      const pLo = Math.max(firstAudible, t - maxStep);
      const pHi = t - minStep;
      for (let p = pLo; p <= pHi; p += 1) {
        if (!Number.isFinite(cumScore[p])) continue;
        const dt = t - p;
        const penalty = -tightness * Math.log(dt / periodFrames) ** 2;
        const cand = cumScore[p] + penalty + osf[t];
        if (cand > best) {
          best = cand;
          prevIdx = p;
        }
      }
    }
    cumScore[t] = best;
    backlink[t] = prevIdx;
  }

  const endStart = Math.max(firstAudible, lastAudible - Math.round(periodFrames));
  let endFrame = lastAudible;
  let bestEnd = -Infinity;
  for (let t = endStart; t <= lastAudible; t += 1) {
    if (cumScore[t] > bestEnd) {
      bestEnd = cumScore[t];
      endFrame = t;
    }
  }
  if (!Number.isFinite(bestEnd)) {
    return null;
  }

  const trackedFrames: number[] = [];
  for (let cur = endFrame; cur >= 0; cur = backlink[cur]) {
    trackedFrames.push(cur);
  }
  trackedFrames.reverse();
  if (trackedFrames.length < 2) {
    return null;
  }

  const beatTimesMs = trackedFrames.map((idx) => {
    const sub =
      idx > 0 && idx + 1 < numFrames ? parabolicOffset(osf[idx - 1], osf[idx], osf[idx + 1]) : 0;
    return Math.max(0, Math.round(offsetMs + (idx + sub) * hopMs));
  });

  // Stage 4: 4-phase downbeat classification from accent strength across bars
  const accents = trackedFrames.map((idx) => {
    const lo = Math.max(0, idx - 2);
    const hi = Math.min(numFrames - 1, idx + 2);
    let peak = 0;
    for (let k = lo; k <= hi; k += 1) {
      peak = Math.max(peak, osf[k] * 0.6 + env[k] * 0.4);
    }
    return peak;
  });

  let bestPhase = 0;
  let bestPhaseScore = -Infinity;
  for (let phase = 0; phase < 4; phase += 1) {
    let sum = 0;
    let count = 0;
    for (let i = phase; i < accents.length; i += 4) {
      sum += accents[i];
      count += 1;
    }
    const score = (count > 0 ? sum / count : 0) + (phase === 0 ? 0.03 : 0);
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhase = phase;
    }
  }

  const beatPositionsInBar: number[] = [];
  const barNumbers: number[] = [];
  const downbeatTimesMs: number[] = [];
  let currentBar = 0;
  for (let i = 0; i < beatTimesMs.length; i += 1) {
    const beatInBar = ((i + 4 - bestPhase) % 4) + 1;
    if (beatInBar === 1) {
      currentBar += 1;
      downbeatTimesMs.push(beatTimesMs[i]);
    }
    beatPositionsInBar.push(beatInBar);
    barNumbers.push(currentBar);
  }

  const estimatedBpm = Number(clampBpm((60 * fps) / periodFrames).toFixed(1));
  return {
    estimatedBpm,
    beatTimesMs,
    downbeatTimesMs,
    beatPositionsInBar,
    barNumbers,
  };
}

// ---------------------------------------------------------------------------
// Batch Import / RFC4180 CSV Export / Shift / Beat-Snap / Delete (#662)
// ---------------------------------------------------------------------------

export interface MarkerBatchImportResult {
  readonly ok: boolean;
  readonly format: "csv" | "youtube" | "empty";
  readonly markers: TimelineMarker[];
  readonly addedCount: number;
  readonly duplicateCount: number;
  readonly invalidCount: number;
  readonly messageJa: string;
}

export type MarkerBatchShiftResult =
  | {
      readonly ok: true;
      readonly markers: TimelineMarker[];
      readonly movedCount: number;
      readonly messageJa: string;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid_delta" | "empty_target";
      readonly messageJa: string;
    };

export type MarkerBatchSnapResult =
  | {
      readonly ok: true;
      readonly markers: TimelineMarker[];
      readonly snappedCount: number;
      readonly messageJa: string;
    }
  | {
      readonly ok: false;
      readonly reason: "invalid_bpm" | "empty_target";
      readonly messageJa: string;
    };

export function parseMarkerTimestampToMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/);
  if (!match) return null;

  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  if (match[3] !== undefined) {
    hours = Number.parseInt(match[1], 10);
    minutes = Number.parseInt(match[2], 10);
    seconds = Number.parseInt(match[3], 10);
    if (minutes >= 60 || seconds >= 60) return null;
  } else {
    minutes = Number.parseInt(match[1], 10);
    seconds = Number.parseInt(match[2], 10);
    if (seconds >= 60) return null;
  }
  const msPart = match[4] ? Number.parseInt(match[4].padEnd(3, "0"), 10) : 0;
  const total = (hours * 3600 + minutes * 60 + seconds) * 1000 + msPart;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

export function escapeCsvField(raw: string): string {
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

/**
 * RFC4180-compliant CSV parser supporting quoted commas, doubled quotes (""),
 * and embedded newlines inside quoted fields.
 */
export function parseCsvRecords(text: string): string[][] {
  const normalized = text.replace(/^\uFEFF/, "");
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && normalized[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      field = "";
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((cell) => cell.length > 0)) {
    records.push(row);
  }
  return records;
}

export const MARKER_CSV_HEADER = "timecode,timeMs,durationMs,name,color,isChapter,note";

export function exportMarkersToCsv(markers: readonly TimelineMarker[]): string {
  const sorted = sortMarkers(markers);
  const lines = [MARKER_CSV_HEADER];
  for (const marker of sorted) {
    lines.push(
      [
        escapeCsvField(formatMarkerTimecode(marker.timeMs)),
        String(marker.timeMs),
        marker.durationMs !== undefined ? String(marker.durationMs) : "",
        escapeCsvField(marker.name),
        escapeCsvField(marker.color),
        marker.isChapter ? "true" : "false",
        escapeCsvField(marker.note),
      ].join(","),
    );
  }
  return lines.join("\n");
}

function markerDedupKey(timeMs: number, name: string): string {
  return `${Math.round(timeMs)}|${name.trim().toLowerCase()}`;
}

function parseBoolFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes" || v === "はい" || v === "on";
}

function parseColorField(raw: string | undefined, fallback: MarkerColor): MarkerColor {
  if (!raw) return fallback;
  const v = raw.trim().toLowerCase();
  if (isMarkerColor(v)) return v;
  const byLabel = MARKER_COLORS.find((c) => c.label === raw.trim());
  return byLabel ? byLabel.id : fallback;
}

function looksLikeCsvHeader(row: readonly string[]): boolean {
  if (row.length < 2) return false;
  const first = row[0].trim().toLowerCase();
  return first === "timecode" || first === "timems" || first === "time" || first === "時刻";
}

export function parseMarkersFromText(
  text: string,
  options?: {
    readonly existingMarkers?: readonly TimelineMarker[];
    readonly totalDurationMs?: number;
    readonly defaultColor?: MarkerColor;
    readonly treatYoutubeAsChapters?: boolean;
  },
): MarkerBatchImportResult {
  const existing = options?.existingMarkers ?? [];
  const totalDurationMs = options?.totalDurationMs;
  const defaultColor = options?.defaultColor ?? DEFAULT_MARKER_COLOR;
  const treatYoutubeAsChapters = options?.treatYoutubeAsChapters ?? true;

  if (text.trim().length === 0) {
    return {
      ok: false,
      format: "empty",
      markers: sortMarkers(existing),
      addedCount: 0,
      duplicateCount: 0,
      invalidCount: 0,
      messageJa: "取り込むテキスト（YouTube チャプターまたは CSV）を入力してください。",
    };
  }

  const seenKeys = new Set(existing.map((m) => markerDedupKey(m.timeMs, m.name)));
  let working = sortMarkers(existing);
  let addedCount = 0;
  let duplicateCount = 0;
  let invalidCount = 0;

  const tryAdd = (draft: TimelineMarkerDraft): void => {
    const clampedMs = clampTimeMs(draft.timeMs, totalDurationMs);
    const name = (draft.name ?? "").trim();
    const key = markerDedupKey(clampedMs, name);
    if (seenKeys.has(key)) {
      duplicateCount += 1;
      return;
    }
    seenKeys.add(key);
    const { markers: next } = addMarker(
      working,
      { ...draft, timeMs: clampedMs, name },
      totalDurationMs,
    );
    working = next;
    addedCount += 1;
  };

  const firstNonEmptyLine =
    text
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .find((l) => l.trim().length > 0) ?? "";
  const isCsv =
    firstNonEmptyLine.includes(",") &&
    (looksLikeCsvHeader(firstNonEmptyLine.split(",")) ||
      !firstNonEmptyLine.trim().match(/^\d{1,3}:\d{2}(?::\d{2})?\s+/));

  if (isCsv) {
    const records = parseCsvRecords(text);
    const startIdx = records.length > 0 && looksLikeCsvHeader(records[0]) ? 1 : 0;
    for (let i = startIdx; i < records.length; i += 1) {
      const row = records[i];
      if (row.length < 2) {
        invalidCount += 1;
        continue;
      }
      // Support full 7-col format (timecode,timeMs,durationMs,name,color,isChapter,note)
      // as well as compact formats (time/timeMs,name[,color[,note[,isChapter]]])
      if (row.length >= 6) {
        const msFromCol1 = Number.parseFloat(row[1].trim());
        const timeMs =
          Number.isFinite(msFromCol1) && msFromCol1 >= 0
            ? Math.round(msFromCol1)
            : parseMarkerTimestampToMs(row[0]);
        if (timeMs === null) {
          invalidCount += 1;
          continue;
        }
        const durParsed = row[2].trim() ? Number.parseFloat(row[2].trim()) : undefined;
        const durationMs =
          durParsed !== undefined && Number.isFinite(durParsed) && durParsed > 0
            ? Math.round(durParsed)
            : undefined;
        tryAdd({
          timeMs,
          durationMs,
          name: row[3] ?? "",
          color: parseColorField(row[4], defaultColor),
          isChapter: parseBoolFlag(row[5]),
          note: row[6] ?? "",
        });
      } else {
        const rawTime = row[0].trim();
        const parsedMs = parseMarkerTimestampToMs(rawTime);
        const numericMs = /^\d+(?:\.\d+)?$/.test(rawTime) ? Math.round(Number(rawTime)) : null;
        const timeMs = parsedMs ?? numericMs;
        if (timeMs === null) {
          invalidCount += 1;
          continue;
        }
        tryAdd({
          timeMs,
          name: row[1] ?? "",
          color: parseColorField(row[2], defaultColor),
          note: row[3] ?? "",
          isChapter: parseBoolFlag(row[4]),
        });
      }
    }
    const parts = [`CSV取込: 追加 ${addedCount} 件`];
    if (duplicateCount > 0) parts.push(`重複スキップ ${duplicateCount} 件`);
    if (invalidCount > 0) parts.push(`不正行スキップ ${invalidCount} 件`);
    return {
      ok: addedCount > 0,
      format: "csv",
      markers: working,
      addedCount,
      duplicateCount,
      invalidCount,
      messageJa: parts.join(" / "),
    };
  }

  // YouTube chapter format: "00:00 Opening" / "01:02:03 - Ending"
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d{1,3}:\d{2}(?::\d{2})?(?:\.\d{1,3})?)\s*(?:[-–—|]\s*|\s+)(.+)$/);
    if (!match) {
      invalidCount += 1;
      continue;
    }
    const timeMs = parseMarkerTimestampToMs(match[1]);
    if (timeMs === null) {
      invalidCount += 1;
      continue;
    }
    tryAdd({
      timeMs,
      name: match[2].trim(),
      color: defaultColor,
      isChapter: treatYoutubeAsChapters,
      note: "",
    });
  }

  const parts = [`チャプター取込: 追加 ${addedCount} 件`];
  if (duplicateCount > 0) parts.push(`重複スキップ ${duplicateCount} 件`);
  if (invalidCount > 0) parts.push(`不正行スキップ ${invalidCount} 件`);
  return {
    ok: addedCount > 0,
    format: "youtube",
    markers: working,
    addedCount,
    duplicateCount,
    invalidCount,
    messageJa: parts.join(" / "),
  };
}

export function shiftMarkersTime(
  markers: readonly TimelineMarker[],
  targetIds: ReadonlySet<string> | null,
  deltaMs: number,
  totalDurationMs?: number,
): MarkerBatchShiftResult {
  if (!Number.isFinite(deltaMs)) {
    return {
      ok: false,
      reason: "invalid_delta",
      messageJa: "シフト量は有効なミリ秒数値で指定してください。",
    };
  }
  const targets =
    targetIds === null ? markers : markers.filter((marker) => targetIds.has(marker.id));
  if (targets.length === 0) {
    return {
      ok: false,
      reason: "empty_target",
      messageJa: "シフト対象のマーカーがありません。",
    };
  }
  const roundedDelta = Math.round(deltaMs);
  let movedCount = 0;
  const next = sortMarkers(
    markers.map((marker) => {
      if (targetIds !== null && !targetIds.has(marker.id)) {
        return marker;
      }
      const nextTimeMs = clampTimeMs(marker.timeMs + roundedDelta, totalDurationMs);
      if (nextTimeMs !== marker.timeMs) {
        movedCount += 1;
      }
      return { ...marker, timeMs: nextTimeMs };
    }),
  );
  const sign = roundedDelta >= 0 ? "+" : "";
  return {
    ok: true,
    markers: next,
    movedCount,
    messageJa: `対象 ${targets.length} 件を ${sign}${roundedDelta}ms シフトしました（移動 ${movedCount} 件）。`,
  };
}

export function snapMarkersToBeatGrid(
  markers: readonly TimelineMarker[],
  targetIds: ReadonlySet<string> | null,
  beatConfig: BeatGridConfig,
  totalDurationMs?: number,
): MarkerBatchSnapResult {
  if (!Number.isFinite(beatConfig.bpm) || beatConfig.bpm <= 0) {
    return {
      ok: false,
      reason: "invalid_bpm",
      messageJa: "有効な BPM（0 より大きい値）を設定してから拍揃えしてください。",
    };
  }
  const targets =
    targetIds === null ? markers : markers.filter((marker) => targetIds.has(marker.id));
  if (targets.length === 0) {
    return {
      ok: false,
      reason: "empty_target",
      messageJa: "拍揃え対象のマーカーがありません。",
    };
  }

  const normalizedBeat = normalizeBeatGridConfig(beatConfig);
  const beatIntervalMs = getBeatIntervalMs(normalizedBeat.bpm);
  const stepMs = normalizedBeat.snapToDownbeatsOnly
    ? beatIntervalMs * normalizedBeat.timeSignatureNumerator
    : beatIntervalMs;

  let snappedCount = 0;
  const next = sortMarkers(
    markers.map((marker) => {
      if (targetIds !== null && !targetIds.has(marker.id)) {
        return marker;
      }
      const gridIndex = Math.round((marker.timeMs - normalizedBeat.offsetMs) / stepMs);
      const rawSnapped = normalizedBeat.offsetMs + gridIndex * stepMs;
      const nextTimeMs = clampTimeMs(rawSnapped, totalDurationMs);
      if (nextTimeMs !== marker.timeMs) {
        snappedCount += 1;
      }
      return { ...marker, timeMs: nextTimeMs };
    }),
  );
  const gridLabel = normalizedBeat.snapToDownbeatsOnly ? "小節の頭" : "最寄り拍";
  return {
    ok: true,
    markers: next,
    snappedCount,
    messageJa: `対象 ${targets.length} 件を${gridLabel}へ揃えました（移動 ${snappedCount} 件）。`,
  };
}

export function removeMarkersByIds(
  markers: readonly TimelineMarker[],
  targetIds: ReadonlySet<string>,
): { readonly markers: TimelineMarker[]; readonly removedCount: number } {
  const next = sortMarkers(markers.filter((marker) => !targetIds.has(marker.id)));
  return {
    markers: next,
    removedCount: markers.length - next.length,
  };
}
