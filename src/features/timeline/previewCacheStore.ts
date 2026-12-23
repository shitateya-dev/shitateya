import { useSyncExternalStore } from "react";
import { resolveMediaUrl } from "../../app/mediaUrl";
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

export interface SegmentSourceDependency {
  readonly segmentIndex: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly sourcePaths: readonly string[];
  readonly sourceLabels: readonly string[];
  readonly includesCompoundClip: boolean;
}

export interface CacheInvalidationReport {
  readonly totalSegments: number;
  readonly invalidatedIndices: readonly number[];
  readonly reusedIndices: readonly number[];
  readonly staleHashCount: number;
  readonly cacheHitRatio: number;
  readonly impactedBySource: Readonly<Record<string, readonly number[]>>;
}

export interface CacheStalenessCheck {
  readonly checkedSegments: number;
  readonly staleSegmentIndices: readonly number[];
  readonly staleFrameCount: number;
  readonly isClean: boolean;
}

export interface CacheMetricsSample {
  readonly label: string;
  readonly displayWaitMs: number;
  readonly droppedFrames: number;
  readonly peakMemoryMb: number;
  readonly exportDurationMs: number;
  readonly cachedSegmentHits: number;
  readonly renderedSegmentCount: number;
  readonly totalSegmentCount: number;
}

export interface CacheBudgetThresholds {
  readonly maxDisplayWaitMs: number;
  readonly maxDroppedFrames: number;
  readonly maxPeakMemoryMb: number;
  readonly maxExportDurationMs: number;
  readonly minCacheHitRatioAfterEdit: number;
  readonly requireWaitImprovement: boolean;
}

export type CacheBenchmarkProfile = "short_form" | "long_form";

export const DEFAULT_SHORT_FORM_CACHE_BUDGET: CacheBudgetThresholds = {
  maxDisplayWaitMs: 4_000,
  maxDroppedFrames: 0,
  maxPeakMemoryMb: 1_024,
  maxExportDurationMs: 10_000,
  minCacheHitRatioAfterEdit: 0.5,
  requireWaitImprovement: true,
};

export const DEFAULT_LONG_FORM_CACHE_BUDGET: CacheBudgetThresholds = {
  maxDisplayWaitMs: 6_000,
  maxDroppedFrames: 1,
  maxPeakMemoryMb: 1_536,
  maxExportDurationMs: 25_000,
  minCacheHitRatioAfterEdit: 0.75,
  requireWaitImprovement: true,
};

export interface CacheMetricVerdict {
  readonly metricKey:
    | "display_wait_ms"
    | "dropped_frames"
    | "peak_memory_mb"
    | "export_duration_ms"
    | "cache_hit_ratio";
  readonly labelJa: string;
  readonly unit: string;
  readonly beforeValue: number;
  readonly afterValue: number;
  readonly budgetLimit: number;
  readonly deltaValue: number;
  readonly improvementRatio: number;
  readonly withinBudget: boolean;
}

export interface CacheBenchmarkReport {
  readonly profile: CacheBenchmarkProfile;
  readonly timelineDurationMs: number;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly before: CacheMetricsSample;
  readonly after: CacheMetricsSample;
  readonly budgets: CacheBudgetThresholds;
  readonly verdicts: readonly CacheMetricVerdict[];
  readonly staleFrameCount: number;
  readonly passed: boolean;
  readonly summaryJa: string;
}

export interface PreviewCacheProjectDiagnostics {
  readonly lastInvalidation: CacheInvalidationReport | null;
  readonly stalenessCheck: CacheStalenessCheck | null;
  readonly benchmarkReport: CacheBenchmarkReport | null;
  readonly sourceFingerprints: Readonly<Record<string, string>>;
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

function isVisualTrackActive(track: TimelineTrackDto_Serialize): boolean {
  return track.kind === "video" && track.visible && !track.muted;
}

function isSubtitleTrackActive(track: TimelineTrackDto_Serialize): boolean {
  return track.kind === "subtitle" && track.visible && !track.muted;
}

const COMPOUND_PREFIX = "compound://";

function extractCompoundIdFromSource(sourcePath: string): string | null {
  const trimmed = sourcePath.trim();
  if (!trimmed.startsWith(COMPOUND_PREFIX)) return null;
  const id = trimmed.slice(COMPOUND_PREFIX.length).trim();
  return id.length > 0 ? id : null;
}

/**
 * Formats a media source path into a clean human-readable display label (filename only,
 * hiding filesystem paths and internal compound prefixes).
 */
export function formatSourceDisplayLabel(sourcePath: string, fallbackName?: string): string {
  const trimmed = sourcePath.trim();
  if (trimmed.startsWith(COMPOUND_PREFIX)) {
    return fallbackName?.trim() || "複合クリップ";
  }
  const normalized = trimmed.replace(/\\/g, "/");
  const base = normalized.split("/").filter(Boolean).pop();
  return base || fallbackName?.trim() || "素材";
}

interface ExpandedVisualSegmentClip {
  readonly trackId: string;
  readonly clip: TimelineClipDto_Serialize;
  readonly absStartMs: number;
  readonly absEndMs: number;
  readonly fromCompound: boolean;
  readonly compoundRevision?: number;
}

function collectExpandedVisualClips(
  timeline: TimelineSnapshotDto_Serialize,
): ExpandedVisualSegmentClip[] {
  const out: ExpandedVisualSegmentClip[] = [];
  const defs = timeline.compoundDefinitions ?? {};
  for (const track of timeline.tracks) {
    if (!isVisualTrackActive(track)) continue;
    for (const clip of track.clips) {
      const compoundId = extractCompoundIdFromSource(clip.sourcePath);
      if (compoundId && defs[compoundId]) {
        const def = defs[compoundId];
        const clipStart = clip.startMs;
        const clipEnd = clip.startMs + clip.durationMs;
        const sourceIn = clip.sourceInMs ?? 0;
        for (const innerTrack of def.tracks) {
          if (!isVisualTrackActive(innerTrack)) continue;
          for (const leaf of innerTrack.clips) {
            const mappedStart = clipStart + leaf.startMs - sourceIn;
            const mappedEnd = mappedStart + leaf.durationMs;
            const clampedStart = Math.max(clipStart, mappedStart);
            const clampedEnd = Math.min(clipEnd, mappedEnd);
            if (clampedEnd <= clampedStart) continue;
            out.push({
              trackId: `${track.id}/${innerTrack.id}`,
              clip: leaf,
              absStartMs: clampedStart,
              absEndMs: clampedEnd,
              fromCompound: true,
              compoundRevision: def.revision,
            });
          }
        }
      } else {
        out.push({
          trackId: track.id,
          clip,
          absStartMs: clip.startMs,
          absEndMs: clip.startMs + clip.durationMs,
          fromCompound: false,
        });
      }
    }
  }
  return out;
}

/**
 * Deterministic client-side segment content planner used in browser preview mode
 * (and mirrored by Rust `PreviewCachePlanner` in Tauri desktop mode):
 * expands compound clips and hashes ONLY overlapping clips, source content fingerprints,
 * adjustments, and subtitles so editing or overwriting one asset invalidates ONLY affected segments.
 */
export function buildLocalPreviewCachePlan(params: {
  readonly timeline: TimelineSnapshotDto_Serialize;
  readonly scale?: ProxyResolutionMode | string;
  readonly readyHashes?: ReadonlySet<string>;
  readonly renderingHashes?: ReadonlySet<string>;
  readonly segmentDurationMs?: number;
  readonly sourceFingerprints?: Readonly<Record<string, string>>;
}): PreviewCachePlan {
  const { timeline, scale = "full", readyHashes, renderingHashes, sourceFingerprints } = params;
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

  const expandedVisuals = collectExpandedVisualClips(timeline);
  const segments: PreviewCacheSegmentStatus[] = [];
  let readyCount = 0;
  let index = 0;

  for (let startMs = 0; startMs < totalMs; startMs += segDur) {
    const endMs = Math.min(totalMs, startMs + segDur);
    const parts: string[] = [`v1|${width}x${height}@${fps}|${startMs}..${endMs}`];

    for (const entry of expandedVisuals) {
      if (entry.absStartMs >= endMs || entry.absEndMs <= startMs) continue;
      const clip = entry.clip;
      const fp = sourceFingerprints?.[clip.sourcePath];
      parts.push(
        JSON.stringify({
          t: entry.trackId,
          id: clip.id,
          src: clip.sourcePath,
          fp: fp ?? null,
          cmpRev: entry.compoundRevision ?? null,
          s: entry.absStartMs,
          e: entry.absEndMs,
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

    for (const track of timeline.tracks) {
      if (isSubtitleTrackActive(track)) {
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
          ? resolveMediaUrl(
              `shitateya-media://localhost/preview-cache/${timeline.projectId}/${hash}.mp4`,
            )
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
 * Collects per-segment visual source dependencies (including expanded compound clips)
 * for diagnostics UI and selective invalidation verification.
 */
export function collectSegmentSourceDependencies(
  timeline: TimelineSnapshotDto_Serialize,
  segmentDurationMs = DEFAULT_PREVIEW_CACHE_SEGMENT_MS,
): SegmentSourceDependency[] {
  const segDur = Math.max(250, Math.round(segmentDurationMs));
  const totalMs = Math.max(0, Math.round(timeline.totalDurationMs));
  if (totalMs <= 0) return [];

  const expanded = collectExpandedVisualClips(timeline);
  const deps: SegmentSourceDependency[] = [];
  let segmentIndex = 0;

  for (let startMs = 0; startMs < totalMs; startMs += segDur) {
    const endMs = Math.min(totalMs, startMs + segDur);
    const pathSet = new Set<string>();
    const labelSet = new Set<string>();
    let includesCompoundClip = false;

    for (const entry of expanded) {
      if (entry.absStartMs >= endMs || entry.absEndMs <= startMs) continue;
      if (entry.fromCompound) {
        includesCompoundClip = true;
      }
      const src = entry.clip.sourcePath.trim();
      if (src.length > 0) {
        pathSet.add(src);
        labelSet.add(formatSourceDisplayLabel(src, entry.clip.name));
      }
    }

    deps.push({
      segmentIndex,
      startMs,
      endMs,
      sourcePaths: Array.from(pathSet).sort(),
      sourceLabels: Array.from(labelSet).sort(),
      includesCompoundClip,
    });
    segmentIndex += 1;
  }

  return deps;
}

/**
 * Computes selective invalidation diff between `before` and `after` plans.
 */
export function analyzeCacheInvalidation(params: {
  readonly before: PreviewCachePlan;
  readonly after: PreviewCachePlan;
  readonly timelineAfter: TimelineSnapshotDto_Serialize;
  readonly changedSourcePaths: readonly string[];
}): CacheInvalidationReport {
  const { before, after, timelineAfter, changedSourcePaths } = params;
  const beforeMap = new Map<number, string>();
  for (const seg of before.segments) {
    beforeMap.set(seg.index, seg.hash);
  }

  const invalidatedIndices: number[] = [];
  const reusedIndices: number[] = [];
  const reusedSet = new Set<number>();

  for (const seg of after.segments) {
    if (beforeMap.get(seg.index) === seg.hash) {
      reusedIndices.push(seg.index);
      reusedSet.add(seg.index);
    } else {
      invalidatedIndices.push(seg.index);
    }
  }

  const deps = collectSegmentSourceDependencies(timelineAfter, after.segmentDurationMs);
  const changedSet = new Set(changedSourcePaths);
  const impactedBySource: Record<string, number[]> = {};
  let staleHashCount = 0;

  for (const dep of deps) {
    let touchesChanged = false;
    for (const src of dep.sourcePaths) {
      if (changedSet.has(src)) {
        touchesChanged = true;
        if (!impactedBySource[src]) {
          impactedBySource[src] = [];
        }
        impactedBySource[src].push(dep.segmentIndex);
      }
    }
    if (touchesChanged && reusedSet.has(dep.segmentIndex)) {
      staleHashCount += 1;
    }
  }

  const totalSegments = after.segments.length;
  const cacheHitRatio = totalSegments === 0 ? 1 : reusedIndices.length / totalSegments;

  return {
    totalSegments,
    invalidatedIndices,
    reusedIndices,
    staleHashCount,
    cacheHitRatio,
    impactedBySource,
  };
}

/**
 * Verifies that every observed segment hash matches the authoritative expected plan.
 */
export function verifyNoStaleCacheSegments(params: {
  readonly expectedPlan: PreviewCachePlan;
  readonly observedSegmentHashes: Readonly<Record<number, string>>;
  readonly framesPerSegment?: number;
}): CacheStalenessCheck {
  const framesPerSeg = Math.max(1, Math.round(params.framesPerSegment ?? 20));
  const staleSegmentIndices: number[] = [];
  let checkedSegments = 0;

  for (const seg of params.expectedPlan.segments) {
    const observed = params.observedSegmentHashes[seg.index];
    if (observed !== undefined) {
      checkedSegments += 1;
      if (observed !== seg.hash) {
        staleSegmentIndices.push(seg.index);
      }
    }
  }

  const staleFrameCount = staleSegmentIndices.length * framesPerSeg;
  return {
    checkedSegments,
    staleSegmentIndices,
    staleFrameCount,
    isClean: staleSegmentIndices.length === 0 && staleFrameCount === 0,
  };
}

/**
 * Evaluates before/after performance metrics against pre-defined budget thresholds.
 */
export function evaluateCacheBenchmarkReport(params: {
  readonly profile: CacheBenchmarkProfile;
  readonly timelineDurationMs: number;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly before: CacheMetricsSample;
  readonly after: CacheMetricsSample;
  readonly budgets?: CacheBudgetThresholds;
  readonly staleFrameCount: number;
}): CacheBenchmarkReport {
  const { profile, timelineDurationMs, width, height, fps, before, after, staleFrameCount } =
    params;
  const budgets =
    params.budgets ??
    (profile === "long_form" ? DEFAULT_LONG_FORM_CACHE_BUDGET : DEFAULT_SHORT_FORM_CACHE_BUDGET);

  const beforeHitRatio =
    before.totalSegmentCount > 0 ? before.cachedSegmentHits / before.totalSegmentCount : 0;
  const afterHitRatio =
    after.totalSegmentCount > 0 ? after.cachedSegmentHits / after.totalSegmentCount : 0;

  const waitImprovement =
    before.displayWaitMs > 0
      ? (before.displayWaitMs - after.displayWaitMs) / before.displayWaitMs
      : 0;
  const waitWithinBudget =
    after.displayWaitMs <= budgets.maxDisplayWaitMs &&
    (!budgets.requireWaitImprovement ||
      before.displayWaitMs <= 0 ||
      after.displayWaitMs < before.displayWaitMs);

  const dropsWithinBudget = after.droppedFrames <= budgets.maxDroppedFrames;
  const memWithinBudget = after.peakMemoryMb > 0 && after.peakMemoryMb <= budgets.maxPeakMemoryMb;
  const exportWithinBudget =
    after.exportDurationMs > 0 && after.exportDurationMs <= budgets.maxExportDurationMs;
  const hitRatioWithinBudget = afterHitRatio >= budgets.minCacheHitRatioAfterEdit;

  const verdicts: CacheMetricVerdict[] = [
    {
      metricKey: "display_wait_ms",
      labelJa: "表示待ち時間",
      unit: "ms",
      beforeValue: before.displayWaitMs,
      afterValue: after.displayWaitMs,
      budgetLimit: budgets.maxDisplayWaitMs,
      deltaValue: after.displayWaitMs - before.displayWaitMs,
      improvementRatio: waitImprovement,
      withinBudget: waitWithinBudget,
    },
    {
      metricKey: "dropped_frames",
      labelJa: "飛んだコマ数",
      unit: "コマ",
      beforeValue: before.droppedFrames,
      afterValue: after.droppedFrames,
      budgetLimit: budgets.maxDroppedFrames,
      deltaValue: after.droppedFrames - before.droppedFrames,
      improvementRatio:
        before.droppedFrames > 0
          ? (before.droppedFrames - after.droppedFrames) / before.droppedFrames
          : 0,
      withinBudget: dropsWithinBudget,
    },
    {
      metricKey: "peak_memory_mb",
      labelJa: "最大使用メモリ",
      unit: "MB",
      beforeValue: before.peakMemoryMb,
      afterValue: after.peakMemoryMb,
      budgetLimit: budgets.maxPeakMemoryMb,
      deltaValue: after.peakMemoryMb - before.peakMemoryMb,
      improvementRatio:
        before.peakMemoryMb > 0
          ? (before.peakMemoryMb - after.peakMemoryMb) / before.peakMemoryMb
          : 0,
      withinBudget: memWithinBudget,
    },
    {
      metricKey: "export_duration_ms",
      labelJa: "納品映像書き出し時間",
      unit: "ms",
      beforeValue: before.exportDurationMs,
      afterValue: after.exportDurationMs,
      budgetLimit: budgets.maxExportDurationMs,
      deltaValue: after.exportDurationMs - before.exportDurationMs,
      improvementRatio:
        before.exportDurationMs > 0
          ? (before.exportDurationMs - after.exportDurationMs) / before.exportDurationMs
          : 0,
      withinBudget: exportWithinBudget,
    },
    {
      metricKey: "cache_hit_ratio",
      labelJa: "キャッシュ再利用率",
      unit: "%",
      beforeValue: beforeHitRatio * 100,
      afterValue: afterHitRatio * 100,
      budgetLimit: budgets.minCacheHitRatioAfterEdit * 100,
      deltaValue: (afterHitRatio - beforeHitRatio) * 100,
      improvementRatio: afterHitRatio - beforeHitRatio,
      withinBudget: hitRatioWithinBudget,
    },
  ];

  const passed = verdicts.every((v) => v.withinBudget) && staleFrameCount === 0;
  const failedLabels = verdicts.filter((v) => !v.withinBudget).map((v) => v.labelJa);
  const summaryJa = passed
    ? `許容範囲内（古い絵 0 コマ・待ち時間 ${before.displayWaitMs.toFixed(1)}ms → ${after.displayWaitMs.toFixed(1)}ms・ヒット率 ${(afterHitRatio * 100).toFixed(1)}%）`
    : staleFrameCount > 0
      ? `要確認（古い絵 ${staleFrameCount} コマ検出 / 超過項目: ${failedLabels.length > 0 ? failedLabels.join("・") : "なし"}）`
      : `許容範囲超過（対象: ${failedLabels.join("・")}）`;

  return {
    profile,
    timelineDurationMs,
    width,
    height,
    fps,
    before,
    after,
    budgets,
    verdicts,
    staleFrameCount,
    passed,
    summaryJa,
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
  readonly diagnosticsByProject: Readonly<Record<string, PreviewCacheProjectDiagnostics>>;
}

const EMPTY_DIAGNOSTICS: PreviewCacheProjectDiagnostics = {
  lastInvalidation: null,
  stalenessCheck: null,
  benchmarkReport: null,
  sourceFingerprints: {},
};

let storeState: PreviewCacheStoreState = {
  plansByProject: {},
  diagnosticsByProject: {},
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

export function usePreviewCacheDiagnostics(
  projectId: string | null | undefined,
): PreviewCacheProjectDiagnostics {
  const state = useSyncExternalStore(
    subscribePreviewCacheStore,
    getPreviewCacheStoreState,
    getPreviewCacheStoreState,
  );
  if (!projectId) return EMPTY_DIAGNOSTICS;
  return state.diagnosticsByProject[projectId] ?? EMPTY_DIAGNOSTICS;
}

export const previewCacheStoreActions = {
  setPlan(plan: PreviewCachePlan): void {
    const normalizedPlan: PreviewCachePlan = {
      ...plan,
      segments: plan.segments.map((seg) => ({
        ...seg,
        mediaUrl: seg.mediaUrl ? resolveMediaUrl(seg.mediaUrl) : seg.mediaUrl,
      })),
    };
    storeState = {
      ...storeState,
      plansByProject: {
        ...storeState.plansByProject,
        [normalizedPlan.projectId]: normalizedPlan,
      },
    };
    emitChange();
  },

  getPlan(projectId: string): PreviewCachePlan | null {
    return storeState.plansByProject[projectId] ?? null;
  },

  setDiagnostics(projectId: string, patch: Partial<PreviewCacheProjectDiagnostics>): void {
    const prev = storeState.diagnosticsByProject[projectId] ?? EMPTY_DIAGNOSTICS;
    storeState = {
      ...storeState,
      diagnosticsByProject: {
        ...storeState.diagnosticsByProject,
        [projectId]: {
          ...prev,
          ...patch,
        },
      },
    };
    emitChange();
  },

  getDiagnostics(projectId: string): PreviewCacheProjectDiagnostics {
    return storeState.diagnosticsByProject[projectId] ?? EMPTY_DIAGNOSTICS;
  },

  bumpSourceFingerprint(projectId: string, sourcePath: string, contentFingerprint: string): void {
    const prev = storeState.diagnosticsByProject[projectId] ?? EMPTY_DIAGNOSTICS;
    storeState = {
      ...storeState,
      diagnosticsByProject: {
        ...storeState.diagnosticsByProject,
        [projectId]: {
          ...prev,
          sourceFingerprints: {
            ...prev.sourceFingerprints,
            [sourcePath]: contentFingerprint,
          },
        },
      },
    };
    emitChange();
  },

  clearProject(projectId: string): void {
    const nextPlans = { ...storeState.plansByProject };
    delete nextPlans[projectId];
    const nextDiag = { ...storeState.diagnosticsByProject };
    delete nextDiag[projectId];
    storeState = { plansByProject: nextPlans, diagnosticsByProject: nextDiag };
    emitChange();
  },

  reset(): void {
    storeState = { plansByProject: {}, diagnosticsByProject: {} };
    emitChange();
  },
};
