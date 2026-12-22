import { useSyncExternalStore } from "react";
import type {
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import type { ProxyResolutionMode } from "./proxyPlaybackEngine";

export type PreviewCacheSegmentState = "pending" | "rendering" | "ready" | "error";

export interface PreviewCacheSegmentStatus {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly hash: string;
  readonly state: PreviewCacheSegmentState;
  readonly mediaUrl?: string | null;
}

export interface PreviewCachePlan {
  readonly projectId: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly segmentDurationMs: number;
  readonly totalDurationMs: number;
  readonly readyCount: number;
  readonly totalCount: number;
  readonly segments: readonly PreviewCacheSegmentStatus[];
}

export const DEFAULT_PREVIEW_CACHE_SEGMENT_MS = 2_000;
export const PREVIEW_CACHE_AV_DRIFT_THRESHOLD_SEC = 0.06;

export type DualBufferSlot = "a" | "b";

export interface DualBufferSegmentPlaybackPlan {
  readonly activeSlot: DualBufferSlot;
  readonly preloadSlot: DualBufferSlot;
  readonly activeSegment: PreviewCacheSegmentStatus | null;
  readonly nextSegment: PreviewCacheSegmentStatus | null;
  readonly localOffsetSec: number;
  readonly shouldUseVideoPlayback: boolean;
}

export interface VideoSyncCorrection {
  readonly needsSeek: boolean;
  readonly targetSec: number;
  readonly driftSec: number;
}

export function resolvePreviewCacheDimensions(
  projectWidth: number,
  projectHeight: number,
  scale: ProxyResolutionMode | string = "full",
): { width: number; height: number } {
  const srcW = Math.max(64, Math.round(projectWidth || 1080));
  const srcH = Math.max(64, Math.round(projectHeight || 1920));
  const maxLongEdge = scale === "quarter" ? 480 : scale === "half" ? 640 : 960;
  const longEdge = Math.max(srcW, srcH);
  let rawW = srcW;
  let rawH = srcH;
  if (longEdge > maxLongEdge) {
    const ratio = maxLongEdge / longEdge;
    rawW = Math.round(srcW * ratio);
    rawH = Math.round(srcH * ratio);
  }
  const even = (n: number) => {
    const c = Math.max(64, n);
    return c % 2 === 0 ? c : c + 1;
  };
  return { width: even(rawW), height: even(rawH) };
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + ((i * 31) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

function clipOverlapsSegment(
  clip: TimelineClipDto_Serialize,
  segStartMs: number,
  segEndMs: number,
): boolean {
  return clip.startMs < segEndMs && clip.startMs + clip.durationMs > segStartMs;
}

function isVisualTrackActive(track: TimelineTrackDto_Serialize): boolean {
  return track.kind === "video" && track.visible && !track.muted;
}

function isSubtitleTrackActive(track: TimelineTrackDto_Serialize): boolean {
  return track.kind === "subtitle" && track.visible && !track.muted;
}

/**
 * Deterministic client-side segment content planner used in browser preview mode
 * (and mirrored by Rust `PreviewCachePlanner` in Tauri desktop mode):
 * hashes ONLY clips, adjustments, and subtitles overlapping each 2-second segment
 * so editing one clip invalidates only the overlapping 1–2 segments.
 */
export function buildLocalPreviewCachePlan(params: {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly scale?: ProxyResolutionMode | string;
  readonly readyHashes?: ReadonlySet<string>;
  readonly renderingHashes?: ReadonlySet<string>;
  readonly segmentDurationMs?: number;
}): PreviewCachePlan {
  const { timeline, scale = "full", readyHashes, renderingHashes } = params;
  const segDur = Math.max(
    250,
    Math.round(params.segmentDurationMs ?? DEFAULT_PREVIEW_CACHE_SEGMENT_MS),
  );
  const totalMs = Math.max(0, Math.round(timeline.totalDurationMs));
  const fps = Math.max(1, Math.round(timeline.fps || 30));
  const { width, height } = resolvePreviewCacheDimensions(timeline.width, timeline.height, scale);

  if (totalMs <= 0) {
    return {
      projectId: timeline.projectId,
      width,
      height,
      fps,
      segmentDurationMs: segDur,
      totalDurationMs: 0,
      readyCount: 0,
      totalCount: 0,
      segments: [],
    };
  }

  const segments: PreviewCacheSegmentStatus[] = [];
  let readyCount = 0;
  let index = 0;

  for (let startMs = 0; startMs < totalMs; startMs += segDur) {
    const endMs = Math.min(totalMs, startMs + segDur);
    const parts: string[] = [`v1|${width}x${height}@${fps}|${startMs}..${endMs}`];

    for (const track of timeline.tracks) {
      if (isVisualTrackActive(track)) {
        for (const clip of track.clips) {
          if (!clipOverlapsSegment(clip, startMs, endMs)) continue;
          parts.push(
            JSON.stringify({
              t: track.id,
              id: clip.id,
              src: clip.sourcePath,
              s: clip.startMs,
              d: clip.durationMs,
              in: clip.sourceInMs,
              tr: clip.transform,
              adj: clip.adjustment,
              tri: clip.transitionIn,
              kf: clip.keyframes,
              ef: clip.effects,
              bm: clip.blendMode,
              m3d: clip.model3d,
            }),
          );
        }
      } else if (isSubtitleTrackActive(track)) {
        for (const cue of track.subtitleCues) {
          if (cue.startMs < endMs && cue.endMs > startMs) {
            parts.push(JSON.stringify(cue));
          }
        }
      }
    }

    for (const adj of timeline.adjustmentClips ?? []) {
      if (adj.enabled !== false && adj.startMs < endMs && adj.startMs + adj.durationMs > startMs) {
        parts.push(JSON.stringify(adj));
      }
    }

    const hash = fnv1aHex(parts.join("\n"));
    let state: PreviewCacheSegmentState = "pending";
    if (readyHashes?.has(hash)) {
      state = "ready";
      readyCount += 1;
    } else if (renderingHashes?.has(hash)) {
      state = "rendering";
    }

    segments.push({
      index,
      startMs,
      endMs,
      hash,
      state,
      mediaUrl:
        state === "ready"
          ? `shitateya-media://localhost/preview-cache/${timeline.projectId}/${hash}.mp4`
          : null,
    });
    index += 1;
  }

  return {
    projectId: timeline.projectId,
    width,
    height,
    fps,
    segmentDurationMs: segDur,
    totalDurationMs: totalMs,
    readyCount,
    totalCount: segments.length,
    segments,
  };
}

/**
 * Formats the user-facing Japanese Smart Render Cache status pill label shown on
 * ProgramMonitor & Timeline Ruler.
 */
export function formatPreviewCacheStatusLabel(plan: PreviewCachePlan | null): string {
  if (!plan || plan.totalCount === 0) return "";
  const remaining = Math.max(0, plan.totalCount - plan.readyCount);
  if (remaining === 0) {
    return `再生準備完了 (${plan.fps}fps)`;
  }
  return `再生キャッシュ準備中 ${plan.readyCount}/${plan.totalCount} (残り${remaining}区間)`;
}

/**
 * Finds the segment covering `playheadMs` (`[startMs, endMs)`, clamping exact end to last segment).
 */
export function findPreviewCacheSegmentAtMs(
  plan: PreviewCachePlan | null,
  playheadMs: number,
): PreviewCacheSegmentStatus | null {
  if (!plan || plan.segments.length === 0) return null;
  const clamped = Math.max(0, Math.min(plan.totalDurationMs, playheadMs));
  for (let i = 0; i < plan.segments.length; i += 1) {
    const seg = plan.segments[i];
    if (clamped >= seg.startMs && clamped < seg.endMs) {
      return seg;
    }
  }
  return plan.segments[plan.segments.length - 1] ?? null;
}

/**
 * Computes which A/B `<video>` element should display the current segment and which
 * should preload `k+1` so crossing every 2.0s segment boundary swaps with zero black flash.
 */
export function planDualBufferSegmentPlayback(params: {
  readonly plan: PreviewCachePlan | null;
  readonly playheadMs: number;
  readonly isPlaying: boolean;
  readonly rate: number;
  readonly currentActiveSlot: DualBufferSlot;
  readonly currentSlotHash: string | null;
  readonly preloadSlotHash: string | null;
}): DualBufferSegmentPlaybackPlan {
  const { plan, playheadMs, isPlaying, rate, currentActiveSlot, currentSlotHash, preloadSlotHash } =
    params;
  const activeSegment = findPreviewCacheSegmentAtMs(plan, playheadMs);
  if (!plan || !activeSegment) {
    return {
      activeSlot: currentActiveSlot,
      preloadSlot: currentActiveSlot === "a" ? "b" : "a",
      activeSegment: null,
      nextSegment: null,
      localOffsetSec: 0,
      shouldUseVideoPlayback: false,
    };
  }

  const nextIndex = rate < 0 ? activeSegment.index - 1 : activeSegment.index + 1;
  const nextSegment =
    nextIndex >= 0 && nextIndex < plan.segments.length ? (plan.segments[nextIndex] ?? null) : null;

  let activeSlot: DualBufferSlot = currentActiveSlot;
  if (currentSlotHash !== activeSegment.hash && preloadSlotHash === activeSegment.hash) {
    activeSlot = currentActiveSlot === "a" ? "b" : "a";
  }
  const preloadSlot: DualBufferSlot = activeSlot === "a" ? "b" : "a";
  const localOffsetSec = Math.max(
    0,
    Math.min(
      Math.max(0, (activeSegment.endMs - activeSegment.startMs) / 1_000),
      (playheadMs - activeSegment.startMs) / 1_000,
    ),
  );
  const shouldUseVideoPlayback =
    isPlaying && rate > 0 && activeSegment.state === "ready" && Boolean(activeSegment.mediaUrl);

  return {
    activeSlot,
    preloadSlot,
    activeSegment,
    nextSegment,
    localOffsetSec,
    shouldUseVideoPlayback,
  };
}

/**
 * Evaluates A-V drift between the `<video>` element and the master audio/wall clock.
 * Nudges `<video>.currentTime` ONLY when drift exceeds `0.06s` (strictly `< 0.1s` close condition).
 */
export function computeVideoSyncCorrection(params: {
  readonly videoCurrentTimeSec: number;
  readonly targetLocalSec: number;
  readonly driftThresholdSec?: number;
}): VideoSyncCorrection {
  const threshold = params.driftThresholdSec ?? PREVIEW_CACHE_AV_DRIFT_THRESHOLD_SEC;
  const targetSec = Math.max(0, params.targetLocalSec);
  const currentSec = Number.isFinite(params.videoCurrentTimeSec) ? params.videoCurrentTimeSec : 0;
  const driftSec = Math.abs(currentSec - targetSec);
  return {
    needsSeek: driftSec > threshold,
    targetSec,
    driftSec,
  };
}

// ---------------------------------------------------------------------------
// External Store for Live Smart Render Cache Plan per Project
// ---------------------------------------------------------------------------

interface PreviewCacheStoreState {
  readonly plansByProject: Readonly<Record<string, PreviewCachePlan>>;
}

let storeState: PreviewCacheStoreState = {
  plansByProject: {},
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getPreviewCacheStoreState(): PreviewCacheStoreState {
  return storeState;
}

export function subscribePreviewCacheStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePreviewCachePlan(projectId: string | null | undefined): PreviewCachePlan | null {
  const state = useSyncExternalStore(
    subscribePreviewCacheStore,
    getPreviewCacheStoreState,
    getPreviewCacheStoreState,
  );
  if (!projectId) return null;
  return state.plansByProject[projectId] ?? null;
}

export const previewCacheStoreActions = {
  setPlan(plan: PreviewCachePlan): void {
    storeState = {
      plansByProject: {
        ...storeState.plansByProject,
        [plan.projectId]: plan,
      },
    };
    emitChange();
  },

  getPlan(projectId: string): PreviewCachePlan | null {
    return storeState.plansByProject[projectId] ?? null;
  },

  clearProject(projectId: string): void {
    if (!(projectId in storeState.plansByProject)) return;
    const next = { ...storeState.plansByProject };
    delete next[projectId];
    storeState = { plansByProject: next };
    emitChange();
  },

  reset(): void {
    storeState = { plansByProject: {} };
    emitChange();
  },
};
