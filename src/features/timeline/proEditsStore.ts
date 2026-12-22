import { useSyncExternalStore } from "react";
import { isTauriRuntime } from "../../app/studioClient";
import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TransitionKindDto,
} from "../../generated/bindings";

import {
  buildHslQualifierPresetConfig,
  cloneHslQualifierConfig,
  createDefaultHslQualifierConfig,
  HSL_QUALIFIER_PRESETS,
  type HslQualifierConfig,
  type HslQualifierPresetId,
  normalizeHslQualifierConfig,
} from "./hslQualifierEngine";
import {
  buildPowerWindowPresetConfig,
  clonePowerWindowConfig,
  createDefaultPowerWindowConfig,
  normalizePowerWindowConfig,
  POWER_WINDOW_PRESETS,
  type PowerWindowConfig,
  type PowerWindowPresetId,
} from "./powerWindowEngine";

export const MIN_SPEED_MULTIPLIER = 0.25;
export const MAX_SPEED_MULTIPLIER = 4.0;
export const MIN_ADJUSTMENT_ZOOM = 0.5;
export const MAX_ADJUSTMENT_ZOOM = 4.0;
export const MAX_TRANSITION_DURATION_MS = 10_000;

export type TransitionStyleId =
  | "cross_dissolve"
  | "dip_black"
  | "white_flash"
  | "whip_zoom_in"
  | "whip_zoom_out"
  | "spin"
  | "blur_dissolve"
  | "light_leak"
  | "glitch_rgb"
  | "film_burn"
  | "angled_wipe";

export interface TransitionStyleMeta {
  id: TransitionStyleId;
  label: string;
  shortLabel: string;
  legacyKind: TransitionKindDto;
  defaultDurationMs: number;
  supportsColor: boolean;
  defaultColorHex?: string;
  supportsAngle: boolean;
  defaultAngleDeg?: number;
}

export const TRANSITION_STYLE_CATALOG: readonly TransitionStyleMeta[] = [
  {
    id: "cross_dissolve",
    label: "クロスディゾルブ",
    shortLabel: "ディゾルブ",
    legacyKind: "cross_dissolve",
    defaultDurationMs: 600,
    supportsColor: false,
    supportsAngle: false,
  },
  {
    id: "dip_black",
    label: "黒ディップ",
    shortLabel: "黒ディップ",
    legacyKind: "dip_to_black",
    defaultDurationMs: 500,
    supportsColor: true,
    defaultColorHex: "#000000",
    supportsAngle: false,
  },
  {
    id: "white_flash",
    label: "白フラッシュ",
    shortLabel: "白フラッシュ",
    legacyKind: "fade",
    defaultDurationMs: 300,
    supportsColor: true,
    defaultColorHex: "#ffffff",
    supportsAngle: false,
  },
  {
    id: "whip_zoom_in",
    label: "ホイップズームイン",
    shortLabel: "ズームイン",
    legacyKind: "slide",
    defaultDurationMs: 350,
    supportsColor: false,
    supportsAngle: false,
  },
  {
    id: "whip_zoom_out",
    label: "ホイップズームアウト",
    shortLabel: "ズームアウト",
    legacyKind: "slide",
    defaultDurationMs: 350,
    supportsColor: false,
    supportsAngle: false,
  },
  {
    id: "spin",
    label: "スピン",
    shortLabel: "スピン",
    legacyKind: "slide",
    defaultDurationMs: 400,
    supportsColor: false,
    supportsAngle: true,
    defaultAngleDeg: 180,
  },
  {
    id: "blur_dissolve",
    label: "ブラーディゾルブ",
    shortLabel: "ブラー",
    legacyKind: "cross_dissolve",
    defaultDurationMs: 500,
    supportsColor: false,
    supportsAngle: false,
  },
  {
    id: "light_leak",
    label: "光漏れ",
    shortLabel: "光漏れ",
    legacyKind: "fade",
    defaultDurationMs: 550,
    supportsColor: true,
    defaultColorHex: "#ff9d3b",
    supportsAngle: false,
  },
  {
    id: "glitch_rgb",
    label: "RGB グリッチ",
    shortLabel: "グリッチ",
    legacyKind: "cross_dissolve",
    defaultDurationMs: 320,
    supportsColor: false,
    supportsAngle: false,
  },
  {
    id: "film_burn",
    label: "フィルムバーン",
    shortLabel: "フィルムバーン",
    legacyKind: "fade",
    defaultDurationMs: 500,
    supportsColor: true,
    defaultColorHex: "#ff5c1a",
    supportsAngle: false,
  },
  {
    id: "angled_wipe",
    label: "角度ワイプ",
    shortLabel: "角度ワイプ",
    legacyKind: "slide",
    defaultDurationMs: 450,
    supportsColor: false,
    supportsAngle: true,
    defaultAngleDeg: 35,
  },
] as const;

export interface StyledTransitionSpec {
  clipId: string;
  style: TransitionStyleId;
  durationMs: number;
  intensity: number;
  colorHex: string | null;
  angleDeg: number | null;
}

export interface AdjustmentClipColorGrade {
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
}

export interface AdjustmentClipSpec {
  id: string;
  name: string;
  startMs: number;
  durationMs: number;
  enabled: boolean;
  colorAdjustment: AdjustmentClipColorGrade;
  zoom: number;
  gaussianBlurSigma: number;
  lightLeakIntensity: number;
  lightLeakColorHex: string | null;
  rgbGlitchPx: number;
  vignetteIntensity: number;
  flashIntensity: number;
  flashColorHex: string | null;
  transitionStyle: TransitionStyleId | null;
  /** Optional targeted video track IDs (empty = all video tracks unless applyBelowTrackId is set). */
  targetTrackIds?: string[];
  /** Optional upper-bound video track ID (applies only to video tracks below this track). */
  applyBelowTrackId?: string | null;
}

export interface AudioSplitEditSpec {
  clipId: string;
  /** J-cut: audio starts this many ms BEFORE video clip startMs. */
  audioLeadInMs: number;
  /** L-cut: audio continues this many ms AFTER video clip endMs. */
  audioTrailOutMs: number;
  /** True when audio link to video clip is detached. */
  detached: boolean;
  detachedStartMs: number | null;
  detachedDurationMs: number | null;
  audioGainDb: number;
  muted: boolean;
}

export interface ResolvedAudioSplitWindow {
  startMs: number;
  durationMs: number;
  endMs: number;
  leadInMs: number;
  trailOutMs: number;
}

export type SpeedRampPresetId = "fast_to_slow" | "slow_to_normal" | "hyperlapse" | "custom";

export interface SpeedRampSegmentSpec {
  id: string;
  startMs: number;
  endMs: number;
  speed: number;
}

export interface SpeedRampSpec {
  clipId: string;
  presetId: SpeedRampPresetId;
  segments: SpeedRampSegmentSpec[];
}

export interface SpeedRampSummary {
  minSpeed: number;
  maxSpeed: number;
  sourceDurationMs: number;
  outputDurationMs: number;
}

export type TimelineMarkerKind = "manual" | "beat" | "section";

export interface TimelineMarkerSpec {
  id: string;
  timeMs: number;
  label: string;
  colorHex: string;
  kind: TimelineMarkerKind;
  isDownbeat?: boolean;
}

export interface BeatDetectionSummary {
  sourceName: string;
  estimatedBpm: number;
  beatCount: number;
  mode: "tauri_ipc" | "waveform_local" | "bpm_grid";
}

export interface DetectBeatsRequest {
  projectId?: string;
  sourcePath?: string;
  sourceName?: string;
  timelineOffsetMs?: number;
  durationMs: number;
  targetBpm?: number;
  sensitivity?: number;
  waveformPeaks?: readonly number[];
  replaceExistingBeats?: boolean;
}

export interface DetectBeatsIpcResponse {
  estimatedBpm: number;
  beatTimesMs: number[];
  sourceName?: string;
}

/**
 * Optional Tauri IPC adapter for synchronizing pro-edit state and beat detection
 * with the Rust `shitateya-core` timeline flows.
 */
export interface ProEditsIpcBridge {
  upsertAdjustmentClip?: (clip: AdjustmentClipSpec) => Promise<void>;
  removeAdjustmentClip?: (adjustmentId: string) => Promise<void>;
  setAudioSplitEdit?: (edit: AudioSplitEditSpec) => Promise<void>;
  removeAudioSplitEdit?: (clipId: string) => Promise<void>;
  setClipSpeedRamp?: (ramp: SpeedRampSpec) => Promise<void>;
  removeClipSpeedRamp?: (clipId: string) => Promise<void>;
  setStyledTransition?: (spec: StyledTransitionSpec | null, clipId: string) => Promise<void>;
  upsertMarker?: (marker: TimelineMarkerSpec) => Promise<void>;
  removeMarker?: (markerId: string) => Promise<void>;
  detectAudioBeatsToMarkers?: (req: DetectBeatsRequest) => Promise<DetectBeatsIpcResponse>;
}

export interface ProEditsState {
  styledTransitions: Record<string, StyledTransitionSpec>;
  adjustmentClips: AdjustmentClipSpec[];
  selectedAdjustmentClipId: string | null;
  audioSplitEdits: Record<string, AudioSplitEditSpec>;
  speedRamps: Record<string, SpeedRampSpec>;
  powerWindows: Record<string, PowerWindowConfig>;
  hslQualifiers: Record<string, HslQualifierConfig>;
  markers: TimelineMarkerSpec[];
  beatTargetBpm: number;
  beatSensitivity: number;
  lastBeatDetection: BeatDetectionSummary | null;
  detectingBeats: boolean;
  lastMessage: string | null;
}

export const MANUAL_MARKER_COLOR = "#4b8df8";
export const BEAT_DOWNBEAT_COLOR = "#f59e0b";
export const BEAT_OFFBEAT_COLOR = "#38bdf8";

export const SPEED_RAMP_PRESETS: readonly {
  id: Exclude<SpeedRampPresetId, "custom">;
  label: string;
  description: string;
}[] = [
  { id: "fast_to_slow", label: "加速→スロー", description: "2.5x 導入から 0.4x スロー着地" },
  { id: "slow_to_normal", label: "スロー→通常", description: "0.5x 溜めから 1.0x 復帰" },
  { id: "hyperlapse", label: "ハイパーラプス", description: "中央を 3.5x 高速展開" },
] as const;

export function findTransitionStyleMeta(style: TransitionStyleId): TransitionStyleMeta {
  return (
    TRANSITION_STYLE_CATALOG.find((entry) => entry.id === style) ?? TRANSITION_STYLE_CATALOG[0]
  );
}

export function mapTransitionStyleToLegacyKind(style: TransitionStyleId): TransitionKindDto {
  return findTransitionStyleMeta(style).legacyKind;
}

export function mapLegacyKindToTransitionStyle(kind: TransitionKindDto): TransitionStyleId {
  switch (kind) {
    case "dip_to_black":
      return "dip_black";
    case "slide":
      return "angled_wipe";
    case "fade":
      return "white_flash";
    default:
      return "cross_dissolve";
  }
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function createDefaultAdjustmentClip(
  id: string,
  name: string,
  startMs: number,
  durationMs = 2000,
): AdjustmentClipSpec {
  return {
    id,
    name,
    startMs: Math.max(0, Math.round(startMs)),
    durationMs: Math.max(100, Math.round(durationMs)),
    enabled: true,
    colorAdjustment: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
    },
    zoom: 1.0,
    gaussianBlurSigma: 0,
    lightLeakIntensity: 0,
    lightLeakColorHex: "#ff9d3b",
    rgbGlitchPx: 0,
    vignetteIntensity: 0,
    flashIntensity: 0,
    flashColorHex: "#ffffff",
    transitionStyle: null,
    targetTrackIds: [],
    applyBelowTrackId: null,
  };
}

export function summarizeAdjustmentEffects(clip: AdjustmentClipSpec): string[] {
  const tags: string[] = [];
  if (clip.applyBelowTrackId) {
    tags.push(`${clip.applyBelowTrackId}より下`);
  } else if (clip.targetTrackIds && clip.targetTrackIds.length > 0) {
    tags.push(`${clip.targetTrackIds.join(",")}のみ`);
  }
  if (clip.vignetteIntensity > 0.01) {
    tags.push(`Vignette ${Math.round(clip.vignetteIntensity * 100)}%`);
  }
  if (clip.flashIntensity > 0.01) tags.push(`Flash ${Math.round(clip.flashIntensity * 100)}%`);
  if (clip.gaussianBlurSigma > 0.1) tags.push(`Blur ${clip.gaussianBlurSigma.toFixed(1)}`);
  if (clip.lightLeakIntensity > 0.01)
    tags.push(`Leak ${Math.round(clip.lightLeakIntensity * 100)}%`);
  if (clip.rgbGlitchPx >= 1) tags.push(`Glitch ${Math.round(clip.rgbGlitchPx)}px`);
  if (Math.abs(clip.zoom - 1.0) > 0.01) tags.push(`Zoom ${clip.zoom.toFixed(2)}x`);
  const c = clip.colorAdjustment;
  if (
    Math.abs(c.exposure) > 0.01 ||
    Math.abs(c.contrast) > 0.01 ||
    Math.abs(c.saturation) > 0.01 ||
    Math.abs(c.temperature) > 0.01
  ) {
    tags.push("Grade");
  }
  return tags;
}

export function resolveAudioSplitWindow(
  edit: AudioSplitEditSpec,
  clip: Pick<TimelineClipDto_Serialize, "startMs" | "durationMs">,
): ResolvedAudioSplitWindow {
  const actualLeadIn = Math.min(Math.max(0, Math.round(edit.audioLeadInMs)), clip.startMs);
  const trailOut = Math.max(0, Math.round(edit.audioTrailOutMs));
  const defaultStart = Math.max(0, clip.startMs - actualLeadIn);
  const defaultDuration = Math.max(1, actualLeadIn + clip.durationMs + trailOut);

  const startMs = edit.detached
    ? Math.max(0, Math.round(edit.detachedStartMs ?? defaultStart))
    : defaultStart;
  const durationMs = edit.detached
    ? Math.max(100, Math.round(edit.detachedDurationMs ?? defaultDuration))
    : defaultDuration;

  return {
    startMs,
    durationMs,
    endMs: startMs + durationMs,
    leadInMs: actualLeadIn,
    trailOutMs: trailOut,
  };
}

export function buildSpeedRampPreset(
  clipId: string,
  clipDurationMs: number,
  presetId: Exclude<SpeedRampPresetId, "custom">,
): SpeedRampSpec {
  const safeDur = Math.max(600, Math.round(clipDurationMs));
  const split = (ratio: number) =>
    Math.max(100, Math.min(safeDur - 100, Math.round(safeDur * ratio)));

  if (presetId === "fast_to_slow") {
    const t1 = split(0.32);
    const t2 = Math.max(t1 + 100, split(0.72));
    return {
      clipId,
      presetId,
      segments: [
        { id: "seg_1", startMs: 0, endMs: t1, speed: 2.5 },
        { id: "seg_2", startMs: t1, endMs: t2, speed: 0.4 },
        { id: "seg_3", startMs: t2, endMs: safeDur, speed: 1.0 },
      ],
    };
  }

  if (presetId === "slow_to_normal") {
    const t1 = split(0.45);
    return {
      clipId,
      presetId,
      segments: [
        { id: "seg_1", startMs: 0, endMs: t1, speed: 0.5 },
        { id: "seg_2", startMs: t1, endMs: safeDur, speed: 1.0 },
      ],
    };
  }

  const t1 = split(0.2);
  const t2 = Math.max(t1 + 100, split(0.8));
  return {
    clipId,
    presetId: "hyperlapse",
    segments: [
      { id: "seg_1", startMs: 0, endMs: t1, speed: 1.5 },
      { id: "seg_2", startMs: t1, endMs: t2, speed: 3.5 },
      { id: "seg_3", startMs: t2, endMs: safeDur, speed: 1.0 },
    ],
  };
}

export function computeSpeedRampSummary(spec: SpeedRampSpec): SpeedRampSummary {
  if (spec.segments.length === 0) {
    return { minSpeed: 1, maxSpeed: 1, sourceDurationMs: 0, outputDurationMs: 0 };
  }
  const sorted = spec.segments.slice().sort((a, b) => a.startMs - b.startMs);
  let minSpeed = Number.POSITIVE_INFINITY;
  let maxSpeed = 0;
  let outputDurationMs = 0;
  let cursor = 0;

  for (const seg of sorted) {
    if (seg.startMs > cursor) {
      outputDurationMs += seg.startMs - cursor;
      minSpeed = Math.min(minSpeed, 1);
      maxSpeed = Math.max(maxSpeed, 1);
    }
    const clampedSpeed = clampNumber(seg.speed, MIN_SPEED_MULTIPLIER, MAX_SPEED_MULTIPLIER);
    const srcDur = Math.max(1, seg.endMs - seg.startMs);
    outputDurationMs += Math.max(1, Math.round(srcDur / clampedSpeed));
    minSpeed = Math.min(minSpeed, clampedSpeed);
    maxSpeed = Math.max(maxSpeed, clampedSpeed);
    cursor = Math.max(cursor, seg.endMs);
  }

  return {
    minSpeed: Number.isFinite(minSpeed) ? minSpeed : 1,
    maxSpeed: maxSpeed > 0 ? maxSpeed : 1,
    sourceDurationMs: cursor,
    outputDurationMs,
  };
}

export function generateBeatGridTimesMs(
  bpm: number,
  durationMs: number,
  offsetMs = 0,
): { estimatedBpm: number; beatTimesMs: number[] } {
  const safeBpm = clampNumber(bpm, 40, 240);
  const intervalMs = 60_000 / safeBpm;
  const maxMs = Math.max(1000, Math.round(durationMs));
  const beatTimesMs: number[] = [];
  for (let i = 0; ; i += 1) {
    const t = Math.round(offsetMs + i * intervalMs);
    if (t > offsetMs + maxMs) break;
    beatTimesMs.push(t);
    if (beatTimesMs.length >= 256) break;
  }
  return { estimatedBpm: Number(safeBpm.toFixed(1)), beatTimesMs };
}

export function detectBeatsFromWaveformPeaks(
  peaks: readonly number[],
  durationMs: number,
  sensitivity: number,
  offsetMs = 0,
): { estimatedBpm: number; beatTimesMs: number[] } | null {
  if (peaks.length < 8 || durationMs < 1000) return null;
  const maxPeak = Math.max(...peaks);
  if (maxPeak < 0.08) return null;

  const avg = peaks.reduce((acc, v) => acc + v, 0) / peaks.length;
  const threshold = Math.min(
    maxPeak * 0.92,
    Math.max(maxPeak * 0.25, avg * clampNumber(sensitivity, 0.8, 3.0)),
  );
  const stepMs = durationMs / peaks.length;
  const minGapMs = 250;

  const beatTimesMs: number[] = [];
  let lastBeat = -minGapMs;

  for (let i = 0; i < peaks.length; i += 1) {
    const cur = peaks[i];
    if (cur < threshold) continue;
    const prev = i > 0 ? peaks[i - 1] : 0;
    const next = i + 1 < peaks.length ? peaks[i + 1] : 0;
    if (cur >= prev && cur >= next) {
      const timeMs = Math.round(offsetMs + i * stepMs);
      if (timeMs - lastBeat >= minGapMs) {
        beatTimesMs.push(timeMs);
        lastBeat = timeMs;
      }
    }
  }

  if (beatTimesMs.length < 2) return null;

  const intervals: number[] = [];
  for (let i = 1; i < beatTimesMs.length; i += 1) {
    const dt = beatTimesMs[i] - beatTimesMs[i - 1];
    if (dt >= 250 && dt <= 2000) intervals.push(dt);
  }
  if (intervals.length === 0) return null;
  intervals.sort((a, b) => a - b);
  const medianInterval = intervals[Math.floor(intervals.length / 2)];
  const estimatedBpm = Number(clampNumber(60_000 / medianInterval, 40, 240).toFixed(1));
  return { estimatedBpm, beatTimesMs };
}

export function materializeBeatMarkers(beatTimesMs: readonly number[]): TimelineMarkerSpec[] {
  return beatTimesMs.map((timeMs, idx) => {
    const bar = Math.floor(idx / 4) + 1;
    const beatInBar = (idx % 4) + 1;
    const isDownbeat = beatInBar === 1;
    return {
      id: `beat_${idx + 1}_${Math.round(timeMs)}`,
      timeMs: Math.max(0, Math.round(timeMs)),
      label: `Beat ${bar}.${beatInBar}`,
      colorHex: isDownbeat ? BEAT_DOWNBEAT_COLOR : BEAT_OFFBEAT_COLOR,
      kind: "beat",
      isDownbeat,
    };
  });
}

export function collectTimelineSnapPoints(
  timeline: TimelineSnapshotDto_Serialize,
  playheadMs: number,
  markers: readonly TimelineMarkerSpec[],
  adjustmentClips: readonly AdjustmentClipSpec[],
  ignoreClipId?: string,
): number[] {
  const points = new Set<number>([0, Math.round(playheadMs)]);

  for (const marker of markers) {
    points.add(marker.timeMs);
  }
  for (const adj of adjustmentClips) {
    points.add(adj.startMs);
    points.add(adj.startMs + adj.durationMs);
  }
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      if (ignoreClipId && clip.id === ignoreClipId) continue;
      points.add(clip.startMs);
      points.add(clip.startMs + clip.durationMs);
    }
    for (const cue of track.subtitleCues) {
      points.add(cue.startMs);
      points.add(cue.endMs);
    }
  }
  return [...points];
}

export function snapPlayheadToMarkersAndPoints(
  rawMs: number,
  snapPoints: readonly number[],
  thresholdMs: number,
  snapEnabled: boolean,
): { snappedMs: number; guideMs: number | null } {
  const clamped = Math.max(0, Math.round(rawMs));
  if (!snapEnabled) {
    return { snappedMs: clamped, guideMs: null };
  }
  let bestDist = thresholdMs + 1;
  let snappedMs = clamped;
  let guideMs: number | null = null;

  for (const pt of snapPoints) {
    const dist = Math.abs(clamped - pt);
    if (dist < bestDist) {
      bestDist = dist;
      snappedMs = pt;
      guideMs = pt;
    }
  }
  return { snappedMs, guideMs };
}

const POWER_WINDOWS_STORAGE_KEY = "shitateya.timeline.powerWindows.v1";
const HSL_QUALIFIERS_STORAGE_KEY = "shitateya.timeline.hslQualifiers.v1";

function resolveProEditsStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to sessionStorage below
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

function readPersistedPowerWindows(): Record<string, PowerWindowConfig> {
  const storage = resolveProEditsStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(POWER_WINDOWS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    const container =
      parsed && typeof parsed === "object" && "powerWindows" in parsed
        ? (parsed as { powerWindows?: unknown }).powerWindows
        : parsed;
    if (!container || typeof container !== "object") return {};
    const result: Record<string, PowerWindowConfig> = {};
    for (const [clipId, entry] of Object.entries(container as Record<string, unknown>)) {
      if (clipId) {
        result[clipId] = normalizePowerWindowConfig(entry);
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writePersistedPowerWindows(powerWindows: Record<string, PowerWindowConfig>): void {
  const storage = resolveProEditsStorage();
  if (!storage) return;
  try {
    storage.setItem(POWER_WINDOWS_STORAGE_KEY, JSON.stringify({ powerWindows }));
  } catch {
    // Ignore quota or restricted storage write errors
  }
}

function clearPersistedPowerWindows(): void {
  const storage = resolveProEditsStorage();
  if (!storage) return;
  try {
    storage.removeItem(POWER_WINDOWS_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

function readPersistedHslQualifiers(): Record<string, HslQualifierConfig> {
  const storage = resolveProEditsStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(HSL_QUALIFIERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    const container =
      parsed && typeof parsed === "object" && "hslQualifiers" in parsed
        ? (parsed as { hslQualifiers?: unknown }).hslQualifiers
        : parsed;
    if (!container || typeof container !== "object") return {};
    const result: Record<string, HslQualifierConfig> = {};
    for (const [clipId, entry] of Object.entries(container as Record<string, unknown>)) {
      if (clipId) {
        result[clipId] = normalizeHslQualifierConfig(entry);
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writePersistedHslQualifiers(hslQualifiers: Record<string, HslQualifierConfig>): void {
  const storage = resolveProEditsStorage();
  if (!storage) return;
  try {
    storage.setItem(HSL_QUALIFIERS_STORAGE_KEY, JSON.stringify({ hslQualifiers }));
  } catch {
    // Ignore quota or restricted storage write errors
  }
}

function clearPersistedHslQualifiers(): void {
  const storage = resolveProEditsStorage();
  if (!storage) return;
  try {
    storage.removeItem(HSL_QUALIFIERS_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

function createInitialState(hydrateStorage = true): ProEditsState {
  return {
    styledTransitions: {},
    adjustmentClips: [],
    selectedAdjustmentClipId: null,
    audioSplitEdits: {},
    speedRamps: {},
    powerWindows: hydrateStorage ? readPersistedPowerWindows() : {},
    hslQualifiers: hydrateStorage ? readPersistedHslQualifiers() : {},
    markers: [],
    beatTargetBpm: 120,
    beatSensitivity: 1.5,
    lastBeatDetection: null,
    detectingBeats: false,
    lastMessage: null,
  };
}

let state: ProEditsState = createInitialState(true);
let ipcBridge: ProEditsIpcBridge | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateState(updater: (prev: ProEditsState) => ProEditsState): void {
  state = updater(state);
  emit();
}

export function getProEditsState(): ProEditsState {
  return state;
}

export function subscribeProEditsState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useProEditsState(): ProEditsState {
  return useSyncExternalStore(subscribeProEditsState, getProEditsState, getProEditsState);
}

export function resolveClipPowerWindow(
  storeState: ProEditsState,
  clipId: string | null | undefined,
): PowerWindowConfig {
  if (clipId && storeState.powerWindows[clipId]) {
    return storeState.powerWindows[clipId];
  }
  return createDefaultPowerWindowConfig();
}

export function resolveClipHslQualifier(
  storeState: ProEditsState,
  clipId: string | null | undefined,
): HslQualifierConfig {
  if (clipId && storeState.hslQualifiers[clipId]) {
    return storeState.hslQualifiers[clipId];
  }
  return createDefaultHslQualifierConfig();
}

export function resetProEditsState(options?: { clearStorage?: boolean }): void {
  if (options?.clearStorage !== false) {
    clearPersistedPowerWindows();
    clearPersistedHslQualifiers();
  }
  state = createInitialState(false);
  ipcBridge = null;
  emit();
}

async function tryDynamicTauriBeatInvoke(
  req: DetectBeatsRequest,
): Promise<DetectBeatsIpcResponse | null> {
  if (!isTauriRuntime() || !req.sourcePath) return null;
  try {
    const coreModule = await import("@tauri-apps/api/core");
    if (typeof coreModule.invoke !== "function") return null;
    const raw = await coreModule.invoke<unknown>("detect_audio_beats_to_markers", {
      input: {
        projectId: req.projectId ?? "active",
        sourcePath: req.sourcePath,
        timelineOffsetMs: Math.max(0, Math.round(req.timelineOffsetMs ?? 0)),
        maxDurationMs: Math.max(1000, Math.round(req.durationMs)),
        sensitivity: clampNumber(req.sensitivity ?? 1.5, 0.5, 10.0),
        replaceExistingBeats: req.replaceExistingBeats ?? true,
      },
    });
    if (raw && typeof raw === "object") {
      const obj = raw as Record<string, unknown>;
      const estimatedBpm =
        typeof obj.estimatedBpm === "number"
          ? obj.estimatedBpm
          : typeof obj.estimated_bpm === "number"
            ? obj.estimated_bpm
            : 0;
      const rawTimes = Array.isArray(obj.beatTimesMs)
        ? obj.beatTimesMs
        : Array.isArray(obj.beat_times_ms)
          ? obj.beat_times_ms
          : null;
      if (rawTimes?.every((v) => typeof v === "number")) {
        return {
          estimatedBpm,
          beatTimesMs: rawTimes as number[],
          sourceName: req.sourceName,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export const proEditsStoreActions = {
  setIpcBridge(bridge: ProEditsIpcBridge | null): void {
    ipcBridge = bridge;
  },

  setStyledTransition(clipId: string, spec: StyledTransitionSpec | null): void {
    updateState((prev) => {
      const next = { ...prev.styledTransitions };
      if (!spec) {
        delete next[clipId];
      } else {
        const meta = findTransitionStyleMeta(spec.style);
        next[clipId] = {
          clipId,
          style: spec.style,
          durationMs: Math.round(clampNumber(spec.durationMs, 50, MAX_TRANSITION_DURATION_MS)),
          intensity: Number(clampNumber(spec.intensity, 0, 1).toFixed(2)),
          colorHex: meta.supportsColor
            ? (spec.colorHex ?? meta.defaultColorHex ?? "#ffffff")
            : null,
          angleDeg: meta.supportsAngle
            ? Math.round(clampNumber(spec.angleDeg ?? meta.defaultAngleDeg ?? 35, -360, 360))
            : null,
        };
      }
      return {
        ...prev,
        styledTransitions: next,
        lastMessage: spec
          ? `トランジション「${findTransitionStyleMeta(spec.style).label}」を設定しました`
          : "トランジションを解除しました",
      };
    });
    void ipcBridge?.setStyledTransition?.(spec, clipId);
  },

  addAdjustmentClip(startMs: number, durationMs = 2000, customName?: string): AdjustmentClipSpec {
    const idx = state.adjustmentClips.length + 1;
    const clip = createDefaultAdjustmentClip(
      `adj_${idx}_${Date.now().toString(36).slice(-4)}`,
      customName ?? `調整クリップ ${idx}`,
      startMs,
      durationMs,
    );
    updateState((prev) => ({
      ...prev,
      adjustmentClips: [...prev.adjustmentClips, clip].sort((a, b) => a.startMs - b.startMs),
      selectedAdjustmentClipId: clip.id,
      lastMessage: `${clip.name} を追加しました`,
    }));
    void ipcBridge?.upsertAdjustmentClip?.(clip);
    return clip;
  },

  upsertAdjustmentClip(clip: AdjustmentClipSpec): void {
    const normalized: AdjustmentClipSpec = {
      ...clip,
      startMs: Math.max(0, Math.round(clip.startMs)),
      durationMs: Math.max(100, Math.round(clip.durationMs)),
      zoom: Number(clampNumber(clip.zoom, MIN_ADJUSTMENT_ZOOM, MAX_ADJUSTMENT_ZOOM).toFixed(2)),
      gaussianBlurSigma: Number(clampNumber(clip.gaussianBlurSigma, 0, 50).toFixed(1)),
      lightLeakIntensity: Number(clampNumber(clip.lightLeakIntensity, 0, 1).toFixed(2)),
      rgbGlitchPx: Number(clampNumber(clip.rgbGlitchPx, 0, 60).toFixed(1)),
      vignetteIntensity: Number(clampNumber(clip.vignetteIntensity, 0, 1).toFixed(2)),
      flashIntensity: Number(clampNumber(clip.flashIntensity, 0, 1).toFixed(2)),
      targetTrackIds: Array.isArray(clip.targetTrackIds)
        ? clip.targetTrackIds.map((id) => id.trim()).filter((id) => id.length > 0)
        : [],
      applyBelowTrackId: clip.applyBelowTrackId?.trim() || null,
    };
    updateState((prev) => {
      const next = prev.adjustmentClips.filter((item) => item.id !== normalized.id);
      next.push(normalized);
      next.sort((a, b) => a.startMs - b.startMs);
      return {
        ...prev,
        adjustmentClips: next,
        selectedAdjustmentClipId: normalized.id,
      };
    });
    void ipcBridge?.upsertAdjustmentClip?.(normalized);
  },

  updateAdjustmentClip(id: string, patch: Partial<AdjustmentClipSpec>): void {
    const existing = state.adjustmentClips.find((item) => item.id === id);
    if (!existing) return;
    proEditsStoreActions.upsertAdjustmentClip({
      ...existing,
      ...patch,
      colorAdjustment: patch.colorAdjustment
        ? { ...existing.colorAdjustment, ...patch.colorAdjustment }
        : existing.colorAdjustment,
    });
  },

  removeAdjustmentClip(id: string): void {
    updateState((prev) => {
      const remaining = prev.adjustmentClips.filter((item) => item.id !== id);
      const nextSel =
        prev.selectedAdjustmentClipId === id
          ? (remaining[0]?.id ?? null)
          : prev.selectedAdjustmentClipId;
      return {
        ...prev,
        adjustmentClips: remaining,
        selectedAdjustmentClipId: nextSel,
        lastMessage: "調整クリップを削除しました",
      };
    });
    void ipcBridge?.removeAdjustmentClip?.(id);
  },

  selectAdjustmentClip(id: string | null): void {
    updateState((prev) => ({ ...prev, selectedAdjustmentClipId: id }));
  },

  setAudioSplitEdit(edit: AudioSplitEditSpec): void {
    const normalized: AudioSplitEditSpec = {
      ...edit,
      audioLeadInMs: Math.max(0, Math.round(clampNumber(edit.audioLeadInMs, 0, 10_000))),
      audioTrailOutMs: Math.max(0, Math.round(clampNumber(edit.audioTrailOutMs, 0, 10_000))),
      detachedStartMs:
        edit.detachedStartMs !== null ? Math.max(0, Math.round(edit.detachedStartMs)) : null,
      detachedDurationMs:
        edit.detachedDurationMs !== null
          ? Math.max(100, Math.round(edit.detachedDurationMs))
          : null,
      audioGainDb: Number(clampNumber(edit.audioGainDb, -60, 12).toFixed(1)),
    };
    updateState((prev) => ({
      ...prev,
      audioSplitEdits: {
        ...prev.audioSplitEdits,
        [normalized.clipId]: normalized,
      },
      lastMessage: normalized.detached
        ? "音声リンクを解除して独立配置に切り替えました"
        : `J/L カット更新 (先行 ${normalized.audioLeadInMs}ms / 残響 ${normalized.audioTrailOutMs}ms)`,
    }));
    void ipcBridge?.setAudioSplitEdit?.(normalized);
  },

  removeAudioSplitEdit(clipId: string): void {
    updateState((prev) => {
      const next = { ...prev.audioSplitEdits };
      delete next[clipId];
      return {
        ...prev,
        audioSplitEdits: next,
        lastMessage: "J/L カットをリセットしました",
      };
    });
    void ipcBridge?.removeAudioSplitEdit?.(clipId);
  },

  setSpeedRamp(spec: SpeedRampSpec): void {
    const normalizedSegments = spec.segments
      .map((seg) => ({
        ...seg,
        startMs: Math.max(0, Math.round(seg.startMs)),
        endMs: Math.max(Math.round(seg.startMs) + 50, Math.round(seg.endMs)),
        speed: Number(
          clampNumber(seg.speed, MIN_SPEED_MULTIPLIER, MAX_SPEED_MULTIPLIER).toFixed(2),
        ),
      }))
      .sort((a, b) => a.startMs - b.startMs);

    const normalized: SpeedRampSpec = {
      clipId: spec.clipId,
      presetId: spec.presetId,
      segments: normalizedSegments,
    };

    updateState((prev) => ({
      ...prev,
      speedRamps: {
        ...prev.speedRamps,
        [normalized.clipId]: normalized,
      },
      lastMessage: "スピードランプを更新しました",
    }));
    void ipcBridge?.setClipSpeedRamp?.(normalized);
  },

  applySpeedRampPreset(
    clipId: string,
    clipDurationMs: number,
    presetId: Exclude<SpeedRampPresetId, "custom">,
  ): SpeedRampSpec {
    const spec = buildSpeedRampPreset(clipId, clipDurationMs, presetId);
    proEditsStoreActions.setSpeedRamp(spec);
    return spec;
  },

  updateSpeedRampSegment(
    clipId: string,
    segmentId: string,
    patch: Partial<Pick<SpeedRampSegmentSpec, "startMs" | "endMs" | "speed">>,
  ): void {
    const existing = state.speedRamps[clipId];
    if (!existing) return;
    const nextSegments = existing.segments.map((seg) =>
      seg.id === segmentId ? { ...seg, ...patch } : seg,
    );
    proEditsStoreActions.setSpeedRamp({
      ...existing,
      presetId: "custom",
      segments: nextSegments,
    });
  },

  addSpeedRampSegment(clipId: string, clipDurationMs: number): void {
    const existing = state.speedRamps[clipId];
    if (!existing || existing.segments.length === 0) {
      proEditsStoreActions.applySpeedRampPreset(clipId, clipDurationMs, "slow_to_normal");
      return;
    }
    const last = existing.segments[existing.segments.length - 1];
    const span = last.endMs - last.startMs;
    if (span < 200) return;
    const mid = Math.round(last.startMs + span / 2);
    const nextSegments: SpeedRampSegmentSpec[] = [
      ...existing.segments.slice(0, -1),
      { ...last, endMs: mid },
      {
        id: `seg_${existing.segments.length + 1}_${Date.now().toString(36).slice(-3)}`,
        startMs: mid,
        endMs: last.endMs,
        speed: 1.0,
      },
    ];
    proEditsStoreActions.setSpeedRamp({
      ...existing,
      presetId: "custom",
      segments: nextSegments,
    });
  },

  removeSpeedRampSegment(clipId: string, segmentId: string): void {
    const existing = state.speedRamps[clipId];
    if (!existing) return;
    const remaining = existing.segments.filter((seg) => seg.id !== segmentId);
    if (remaining.length === 0) {
      proEditsStoreActions.removeSpeedRamp(clipId);
      return;
    }
    proEditsStoreActions.setSpeedRamp({
      ...existing,
      presetId: "custom",
      segments: remaining,
    });
  },

  removeSpeedRamp(clipId: string): void {
    updateState((prev) => {
      const next = { ...prev.speedRamps };
      delete next[clipId];
      return {
        ...prev,
        speedRamps: next,
        lastMessage: "スピードランプを解除しました",
      };
    });
    void ipcBridge?.removeClipSpeedRamp?.(clipId);
  },

  setPowerWindow(clipId: string, config: PowerWindowConfig): PowerWindowConfig {
    const normalized = normalizePowerWindowConfig(config);
    updateState((prev) => {
      const nextPowerWindows = {
        ...prev.powerWindows,
        [clipId]: normalized,
      };
      writePersistedPowerWindows(nextPowerWindows);
      return {
        ...prev,
        powerWindows: nextPowerWindows,
      };
    });
    return clonePowerWindowConfig(normalized);
  },

  applyPowerWindowPreset(clipId: string, presetId: PowerWindowPresetId): PowerWindowConfig {
    const presetConfig = buildPowerWindowPresetConfig(presetId);
    const presetMeta = POWER_WINDOW_PRESETS.find((item) => item.id === presetId);
    updateState((prev) => {
      const nextPowerWindows = {
        ...prev.powerWindows,
        [clipId]: presetConfig,
      };
      writePersistedPowerWindows(nextPowerWindows);
      return {
        ...prev,
        powerWindows: nextPowerWindows,
        lastMessage: presetMeta
          ? `部分色補正ウィンドウ「${presetMeta.label}」を適用しました`
          : "部分色補正ウィンドウのプリセットを適用しました",
      };
    });
    return clonePowerWindowConfig(presetConfig);
  },

  resetPowerWindow(clipId: string): PowerWindowConfig {
    const defaults = createDefaultPowerWindowConfig();
    updateState((prev) => {
      const nextPowerWindows = { ...prev.powerWindows };
      delete nextPowerWindows[clipId];
      writePersistedPowerWindows(nextPowerWindows);
      return {
        ...prev,
        powerWindows: nextPowerWindows,
        lastMessage: "部分色補正ウィンドウをリセットしました",
      };
    });
    return defaults;
  },

  hydratePowerWindowsFromStorage(): Record<string, PowerWindowConfig> {
    const restored = readPersistedPowerWindows();
    updateState((prev) => ({
      ...prev,
      powerWindows: restored,
    }));
    return restored;
  },

  setHslQualifier(clipId: string, config: HslQualifierConfig): HslQualifierConfig {
    const normalized = normalizeHslQualifierConfig(config);
    updateState((prev) => {
      const nextHslQualifiers = {
        ...prev.hslQualifiers,
        [clipId]: normalized,
      };
      writePersistedHslQualifiers(nextHslQualifiers);
      return {
        ...prev,
        hslQualifiers: nextHslQualifiers,
      };
    });
    return cloneHslQualifierConfig(normalized);
  },

  applyHslQualifierPreset(clipId: string, presetId: HslQualifierPresetId): HslQualifierConfig {
    const presetConfig = buildHslQualifierPresetConfig(presetId);
    const presetMeta = HSL_QUALIFIER_PRESETS.find((item) => item.id === presetId);
    updateState((prev) => {
      const nextHslQualifiers = {
        ...prev.hslQualifiers,
        [clipId]: presetConfig,
      };
      writePersistedHslQualifiers(nextHslQualifiers);
      return {
        ...prev,
        hslQualifiers: nextHslQualifiers,
        lastMessage: presetMeta
          ? `特定色キー色補正「${presetMeta.label}」を適用しました`
          : "特定色キー色補正のプリセットを適用しました",
      };
    });
    return cloneHslQualifierConfig(presetConfig);
  },

  resetHslQualifier(clipId: string): HslQualifierConfig {
    const defaults = createDefaultHslQualifierConfig();
    updateState((prev) => {
      const nextHslQualifiers = { ...prev.hslQualifiers };
      delete nextHslQualifiers[clipId];
      writePersistedHslQualifiers(nextHslQualifiers);
      return {
        ...prev,
        hslQualifiers: nextHslQualifiers,
        lastMessage: "特定色キー色補正をリセットしました",
      };
    });
    return defaults;
  },

  hydrateHslQualifiersFromStorage(): Record<string, HslQualifierConfig> {
    const restored = readPersistedHslQualifiers();
    updateState((prev) => ({
      ...prev,
      hslQualifiers: restored,
    }));
    return restored;
  },

  addManualMarker(
    timeMs: number,
    label?: string,
    colorHex = MANUAL_MARKER_COLOR,
  ): TimelineMarkerSpec {
    const manualCount = state.markers.filter((m) => m.kind === "manual").length + 1;
    const marker: TimelineMarkerSpec = {
      id: `m_${manualCount}_${Date.now().toString(36).slice(-4)}`,
      timeMs: Math.max(0, Math.round(timeMs)),
      label: label?.trim() || `M${manualCount}`,
      colorHex,
      kind: "manual",
    };
    updateState((prev) => ({
      ...prev,
      markers: [...prev.markers, marker].sort((a, b) => a.timeMs - b.timeMs),
      lastMessage: `マーカー ${marker.label} を追加しました`,
    }));
    void ipcBridge?.upsertMarker?.(marker);
    return marker;
  },

  removeMarker(id: string): void {
    updateState((prev) => ({
      ...prev,
      markers: prev.markers.filter((m) => m.id !== id),
      lastMessage: "マーカーを削除しました",
    }));
    void ipcBridge?.removeMarker?.(id);
  },

  clearBeatMarkers(): void {
    updateState((prev) => ({
      ...prev,
      markers: prev.markers.filter((m) => m.kind !== "beat"),
      lastBeatDetection: null,
      lastMessage: "ビートマーカーを消去しました",
    }));
  },

  setBeatTargetBpm(bpm: number): void {
    updateState((prev) => ({
      ...prev,
      beatTargetBpm: Math.round(clampNumber(bpm, 40, 240)),
    }));
  },

  setBeatSensitivity(sensitivity: number): void {
    updateState((prev) => ({
      ...prev,
      beatSensitivity: Number(clampNumber(sensitivity, 0.8, 3.0).toFixed(2)),
    }));
  },

  async detectBeatsToMarkers(req: DetectBeatsRequest): Promise<BeatDetectionSummary> {
    updateState((prev) => ({ ...prev, detectingBeats: true }));

    const offsetMs = Math.max(0, Math.round(req.timelineOffsetMs ?? 0));
    const durationMs = Math.max(2000, Math.round(req.durationMs));
    const targetBpm = req.targetBpm ?? state.beatTargetBpm;
    const sensitivity = req.sensitivity ?? state.beatSensitivity;
    const replaceExisting = req.replaceExistingBeats ?? true;
    const sourceName = req.sourceName?.trim() || "BGM トラック";

    let beatTimesMs: number[] = [];
    let estimatedBpm = targetBpm;
    let mode: BeatDetectionSummary["mode"] = "bpm_grid";

    // 1. Registered IPC bridge
    if (ipcBridge?.detectAudioBeatsToMarkers) {
      try {
        const res = await ipcBridge.detectAudioBeatsToMarkers(req);
        if (res.beatTimesMs.length > 0) {
          beatTimesMs = res.beatTimesMs;
          estimatedBpm = res.estimatedBpm || targetBpm;
          mode = "tauri_ipc";
        }
      } catch {
        // Fall through to dynamic Tauri invoke or local detection
      }
    }

    // 2. Dynamic Tauri invoke fallback
    if (beatTimesMs.length === 0) {
      const invoked = await tryDynamicTauriBeatInvoke(req);
      if (invoked && invoked.beatTimesMs.length > 0) {
        beatTimesMs = invoked.beatTimesMs;
        estimatedBpm = invoked.estimatedBpm || targetBpm;
        mode = "tauri_ipc";
      }
    }

    // 3. Local waveform onset analysis (if audio peaks exist)
    if (beatTimesMs.length === 0 && req.waveformPeaks && req.waveformPeaks.length >= 8) {
      const local = detectBeatsFromWaveformPeaks(
        req.waveformPeaks,
        durationMs,
        sensitivity,
        offsetMs,
      );
      if (local && local.beatTimesMs.length >= 2) {
        beatTimesMs = local.beatTimesMs;
        estimatedBpm = local.estimatedBpm;
        mode = "waveform_local";
      }
    }

    // 4. Deterministic BPM grid fallback
    if (beatTimesMs.length === 0) {
      const grid = generateBeatGridTimesMs(targetBpm, durationMs, offsetMs);
      beatTimesMs = grid.beatTimesMs;
      estimatedBpm = grid.estimatedBpm;
      mode = "bpm_grid";
    }

    const generatedMarkers = materializeBeatMarkers(beatTimesMs);
    const summary: BeatDetectionSummary = {
      sourceName,
      estimatedBpm,
      beatCount: generatedMarkers.length,
      mode,
    };

    updateState((prev) => {
      const preserved = replaceExisting
        ? prev.markers.filter((m) => m.kind !== "beat")
        : prev.markers;
      const merged = [...preserved, ...generatedMarkers].sort((a, b) => a.timeMs - b.timeMs);
      return {
        ...prev,
        markers: merged,
        lastBeatDetection: summary,
        beatTargetBpm: Math.round(clampNumber(estimatedBpm, 40, 240)),
        detectingBeats: false,
        lastMessage: `ビート ${summary.beatCount} 点を検出しました (${summary.estimatedBpm.toFixed(1)} BPM)`,
      };
    });

    return summary;
  },
};
