import { useSyncExternalStore } from "react";
import { DEFAULT_CLIP_TRANSFORM } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  ClipTransformDto,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import type { MotionTrackingPanelTab } from "./MotionTrackingPanel";
import {
  type BakedTrackingKeyframes,
  buildSampleCameraShakePath,
  computeStabilizationPath,
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  normalizeFollowAttachment,
  normalizeStabilizationConfig,
  type StabilizationConfig,
  type StabilizationResult,
  type TrackingFollowAttachment,
  type TrackingRegion,
  type TrackRegionResult,
} from "./motionTrackingMath";

export interface ClipCanvasDimensions {
  readonly width: number;
  readonly height: number;
}

export interface ClipMotionTrackingState {
  readonly clipId: string;
  readonly activeTab: MotionTrackingPanelTab;
  readonly region: TrackingRegion;
  readonly attachment: TrackingFollowAttachment;
  readonly stabilization: StabilizationConfig;
  readonly lastTrackResult: TrackRegionResult | null;
  readonly lastBakedKeyframes: BakedTrackingKeyframes | null;
  readonly lastStabilizationResult: StabilizationResult | null;
  readonly bakedKeyframeCount: number;
  readonly stabilizationApplied: boolean;
}

export interface ClipMotionTrackingStoreSnapshot {
  readonly byClipId: Readonly<Record<string, ClipMotionTrackingState>>;
}

export const DEFAULT_CLIP_TRACKING_REGION: TrackingRegion = {
  x: 12,
  y: 10,
  width: 14,
  height: 14,
};

function clampFinite(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function normalizeTrackingRegion(region?: Partial<TrackingRegion>): TrackingRegion {
  return {
    x: Math.max(0, Math.round(clampFinite(region?.x ?? DEFAULT_CLIP_TRACKING_REGION.x, 0, 8192))),
    y: Math.max(0, Math.round(clampFinite(region?.y ?? DEFAULT_CLIP_TRACKING_REGION.y, 0, 8192))),
    width: Math.max(
      4,
      Math.round(clampFinite(region?.width ?? DEFAULT_CLIP_TRACKING_REGION.width, 4, 8192)),
    ),
    height: Math.max(
      4,
      Math.round(clampFinite(region?.height ?? DEFAULT_CLIP_TRACKING_REGION.height, 4, 8192)),
    ),
  };
}

function countClipTrackedKeyframes(clip: TimelineClipDto_Serialize): number {
  return clip.keyframes.filter((kf) => kf.id.startsWith("track_kf_")).length;
}

export function createDefaultClipMotionTrackingState(
  clipId: string,
  canvas?: ClipCanvasDimensions,
): ClipMotionTrackingState {
  const baseStab = createDefaultStabilizationConfig();
  return {
    clipId,
    activeTab: "tracking",
    region: { ...DEFAULT_CLIP_TRACKING_REGION },
    attachment: createDefaultFollowAttachment("mosaic_blur"),
    stabilization: normalizeStabilizationConfig({
      ...baseStab,
      frameWidth: canvas?.width ?? baseStab.frameWidth,
      frameHeight: canvas?.height ?? baseStab.frameHeight,
    }),
    lastTrackResult: null,
    lastBakedKeyframes: null,
    lastStabilizationResult: null,
    bakedKeyframeCount: 0,
    stabilizationApplied: false,
  };
}

export function deriveClipMotionTrackingState(
  clip: TimelineClipDto_Serialize,
  cached?: ClipMotionTrackingState,
  canvas?: ClipCanvasDimensions,
): ClipMotionTrackingState {
  const existingTrackedKfCount = countClipTrackedKeyframes(clip);
  if (cached) {
    return {
      ...cached,
      clipId: clip.id,
      region: normalizeTrackingRegion(cached.region),
      attachment: normalizeFollowAttachment(cached.attachment),
      stabilization: normalizeStabilizationConfig(cached.stabilization),
      bakedKeyframeCount: Math.max(cached.bakedKeyframeCount, existingTrackedKfCount),
    };
  }
  const initial = createDefaultClipMotionTrackingState(clip.id, canvas);
  return {
    ...initial,
    bakedKeyframeCount: existingTrackedKfCount,
  };
}

export function normalizeBakedKeyframesForClip(
  clip: TimelineClipDto_Serialize,
  baked: BakedTrackingKeyframes,
): KeyframeSpecDto[] {
  const maxTimeMs = Math.max(0, Math.round(clip.durationMs));
  return baked.keyframes.map((kf) => ({
    id: kf.id,
    property: kf.property,
    timeMs: Math.round(clampFinite(kf.timeMs, 0, maxTimeMs)),
    value: kf.value === null ? null : Number(clampFinite(kf.value, -2, 2).toFixed(4)),
    easing: kf.easing,
  }));
}

export function buildStabilizedClipTransform(
  clip: TimelineClipDto_Serialize,
  config: StabilizationConfig,
  result: StabilizationResult,
): ClipTransformDto {
  const normalized = normalizeStabilizationConfig(config);
  const baseTransform: ClipTransformDto = {
    ...DEFAULT_CLIP_TRANSFORM,
    ...clip.transform,
  };
  const nextZoom =
    normalized.enabled && normalized.autoCrop
      ? Number(clampFinite(result.appliedZoom, 1, 3).toFixed(3))
      : 1;
  return {
    ...baseTransform,
    zoom: nextZoom,
  };
}

let storeSnapshot: ClipMotionTrackingStoreSnapshot = {
  byClipId: {},
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateClipEntry(
  clipId: string,
  canvas: ClipCanvasDimensions | undefined,
  updater: (current: ClipMotionTrackingState) => ClipMotionTrackingState,
): ClipMotionTrackingState {
  const current =
    storeSnapshot.byClipId[clipId] ?? createDefaultClipMotionTrackingState(clipId, canvas);
  const next = updater(current);
  storeSnapshot = {
    byClipId: {
      ...storeSnapshot.byClipId,
      [clipId]: next,
    },
  };
  emitChange();
  return next;
}

export function getClipMotionTrackingStoreSnapshot(): ClipMotionTrackingStoreSnapshot {
  return storeSnapshot;
}

export function subscribeClipMotionTrackingStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useClipMotionTrackingStore(): ClipMotionTrackingStoreSnapshot {
  return useSyncExternalStore(
    subscribeClipMotionTrackingStore,
    getClipMotionTrackingStoreSnapshot,
    getClipMotionTrackingStoreSnapshot,
  );
}

export function useClipMotionTrackingState(
  clip: TimelineClipDto_Serialize | null,
  canvas?: ClipCanvasDimensions,
): ClipMotionTrackingState | null {
  const snapshot = useClipMotionTrackingStore();
  if (!clip) return null;
  return deriveClipMotionTrackingState(clip, snapshot.byClipId[clip.id], canvas);
}

export const clipMotionTrackingActions = {
  hasClipState(clipId: string): boolean {
    return Object.hasOwn(storeSnapshot.byClipId, clipId);
  },

  getClipState(clipId: string, canvas?: ClipCanvasDimensions): ClipMotionTrackingState {
    return storeSnapshot.byClipId[clipId] ?? createDefaultClipMotionTrackingState(clipId, canvas);
  },

  setClipTab(
    clipId: string,
    activeTab: MotionTrackingPanelTab,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      activeTab,
    }));
  },

  setClipRegion(
    clipId: string,
    region: TrackingRegion,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    const normalized = normalizeTrackingRegion(region);
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      region: normalized,
    }));
  },

  setClipAttachment(
    clipId: string,
    attachment: TrackingFollowAttachment,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    const normalized = normalizeFollowAttachment(attachment);
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      attachment: normalized,
    }));
  },

  recordClipTrackingResult(
    clipId: string,
    result: TrackRegionResult,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      lastTrackResult: result,
    }));
  },

  recordClipBakedKeyframes(
    clipId: string,
    baked: BakedTrackingKeyframes,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      lastBakedKeyframes: baked,
      bakedKeyframeCount: baked.keyframes.length,
    }));
  },

  setClipStabilization(
    clipId: string,
    config: StabilizationConfig,
    result?: StabilizationResult,
    applied?: boolean,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    const normalized = normalizeStabilizationConfig(config);
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      stabilization: normalized,
      lastStabilizationResult: result ?? current.lastStabilizationResult,
      stabilizationApplied: applied ?? current.stabilizationApplied,
    }));
  },

  resetClipState(clipId: string): void {
    if (!Object.hasOwn(storeSnapshot.byClipId, clipId)) return;
    const nextByClipId = { ...storeSnapshot.byClipId };
    delete nextByClipId[clipId];
    storeSnapshot = { byClipId: nextByClipId };
    emitChange();
  },

  resetAll(): void {
    storeSnapshot = { byClipId: {} };
    emitChange();
  },
};

export async function applyBakedTrackingKeyframesToClip(
  studio: Pick<StudioStateController, "upsertClipKeyframe">,
  clip: TimelineClipDto_Serialize,
  baked: BakedTrackingKeyframes,
  canvas?: ClipCanvasDimensions,
): Promise<KeyframeSpecDto[]> {
  const normalizedKeyframes = normalizeBakedKeyframesForClip(clip, baked);
  for (const keyframe of normalizedKeyframes) {
    await studio.upsertClipKeyframe(keyframe);
  }
  clipMotionTrackingActions.recordClipBakedKeyframes(clip.id, baked, canvas);
  return normalizedKeyframes;
}

export async function applyClipStabilizationToTimeline(
  studio: Pick<StudioStateController, "updateSelectedClipTransform">,
  clip: TimelineClipDto_Serialize,
  config: StabilizationConfig,
  result?: StabilizationResult,
  canvas?: ClipCanvasDimensions,
): Promise<{
  readonly config: StabilizationConfig;
  readonly result: StabilizationResult;
  readonly transform: ClipTransformDto;
}> {
  const normalizedConfig = normalizeStabilizationConfig({
    ...config,
    frameWidth: canvas?.width ?? config.frameWidth,
    frameHeight: canvas?.height ?? config.frameHeight,
  });
  const effectiveResult =
    result ?? computeStabilizationPath(buildSampleCameraShakePath(), normalizedConfig);
  const nextTransform = buildStabilizedClipTransform(clip, normalizedConfig, effectiveResult);
  clipMotionTrackingActions.setClipStabilization(
    clip.id,
    normalizedConfig,
    effectiveResult,
    normalizedConfig.enabled,
    canvas,
  );
  await studio.updateSelectedClipTransform(nextTransform);
  return {
    config: normalizedConfig,
    result: effectiveResult,
    transform: nextTransform,
  };
}
