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
