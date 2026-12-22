import { useSyncExternalStore } from "react";
import { DEFAULT_CLIP_TRANSFORM } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  ClipMotionTrackingSpecDto_Deserialize,
  ClipMotionTrackingSpecDto_Serialize,
  ClipTransformDto,
  KeyframeSpecDto,
  MotionTrackPinSpecDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import type { MotionTrackingPanelTab } from "./MotionTrackingPanel";
import {
  type BakedTrackingKeyframes,
  buildSampleCameraShakePath,
  type CameraMotionSample,
  computeStabilizationPath,
  createDefaultFollowAttachment,
  createDefaultStabilizationConfig,
  type MotionTrackManualOverride,
  normalizeFollowAttachment,
  normalizeManualOverride,
  normalizeStabilizationConfig,
  type StabilizationConfig,
  type StabilizationResult,
  type TrackingFollowAttachment,
  type TrackingRegion,
  type TrackPoint,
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
  readonly manualOverrides: readonly MotionTrackManualOverride[];
  readonly stabilization: StabilizationConfig;
  readonly cameraSamples: readonly CameraMotionSample[];
  readonly pin: MotionTrackPinSpecDto | null;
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
    manualOverrides: [],
    stabilization: normalizeStabilizationConfig({
      ...baseStab,
      frameWidth: canvas?.width ?? baseStab.frameWidth,
      frameHeight: canvas?.height ?? baseStab.frameHeight,
    }),
    cameraSamples: [],
    pin: null,
    lastTrackResult: null,
    lastBakedKeyframes: null,
    lastStabilizationResult: null,
    bakedKeyframeCount: 0,
    stabilizationApplied: false,
  };
}

export function clipMotionTrackingDtoToState(
  clipId: string,
  dto: ClipMotionTrackingSpecDto_Serialize,
  prev?: ClipMotionTrackingState,
  canvas?: ClipCanvasDimensions,
): ClipMotionTrackingState {
  const base = prev ?? createDefaultClipMotionTrackingState(clipId, canvas);
  let stabilization = base.stabilization;
  let cameraSamples = base.cameraSamples;
  let lastStabilizationResult = base.lastStabilizationResult;
  let stabilizationApplied = base.stabilizationApplied;

  if (dto.stabilization) {
    const s = dto.stabilization;
    stabilization = normalizeStabilizationConfig({
      enabled: s.enabled && !s.bypassed,
      mode: s.mode,
      smoothingKernel: s.smoothingKernel,
      strength: s.strength ?? 65,
      cameraLock: s.cameraLock,
      autoCrop: s.autoCrop,
      maxZoom: s.maxZoom ?? 1.25,
      frameWidth: s.refWidth || canvas?.width || 1920,
      frameHeight: s.refHeight || canvas?.height || 1080,
    });
    cameraSamples = s.samples.map((sample) => ({
      frameIndex: sample.frameIndex,
      timeMs: sample.timeMs ?? 0,
      x: sample.x ?? 0,
      y: sample.y ?? 0,
      rotationDeg: sample.rotationDeg ?? 0,
    }));
    lastStabilizationResult =
      cameraSamples.length > 0 ? computeStabilizationPath(cameraSamples, stabilization) : null;
    stabilizationApplied = Boolean(s.enabled && !s.bypassed && cameraSamples.length > 0);
  }

  let region = base.region;
  let attachment = base.attachment;
  let manualOverrides = base.manualOverrides;
  let lastTrackResult = base.lastTrackResult;

  if (dto.motionTrack) {
    const mt = dto.motionTrack;
    region = normalizeTrackingRegion({
      x: mt.region.x ?? undefined,
      y: mt.region.y ?? undefined,
      width: mt.region.width ?? undefined,
      height: mt.region.height ?? undefined,
    });
    attachment = normalizeFollowAttachment({
      targetKind: mt.attachment.targetKind,
      targetClipId: mt.attachment.targetClipId ?? null,
      offsetX: mt.attachment.offsetX ?? 0,
      offsetY: mt.attachment.offsetY ?? 0,
      scaleMultiplier: mt.attachment.scaleMultiplier ?? 1.15,
      blurRadiusPx: mt.attachment.blurRadiusPx ?? 14,
      mosaicBlockPx: mt.attachment.mosaicBlockPx ?? 12,
      lockX: mt.attachment.lockX,
      lockY: mt.attachment.lockY,
    });
    manualOverrides = (mt.manualOverrides ?? []).map((ov) =>
      normalizeManualOverride({
        id: ov.id,
        startMs: ov.startMs ?? 0,
        endMs: ov.endMs ?? 0,
        offsetX: ov.offsetX ?? 0,
        offsetY: ov.offsetY ?? 0,
        mode: ov.mode === "absolute_offset" ? "absolute_offset" : "relative_offset",
        keyframes: (ov.keyframes ?? []).map((kf) => ({
          timeMs: kf.timeMs ?? 0,
          offsetX: kf.offsetX ?? 0,
          offsetY: kf.offsetY ?? 0,
        })),
        featherMs: ov.featherMs ?? 0,
        enabled: ov.enabled ?? true,
        label: ov.label ?? "",
      }),
    );
    const points: TrackPoint[] = mt.points.map((pt) => {
      const conf = pt.confidence ?? 1;
      return {
        frameIndex: pt.frameIndex,
        timeMs: pt.timeMs ?? 0,
        x: pt.x ?? 0,
        y: pt.y ?? 0,
        centerX: pt.centerX ?? 0,
        centerY: pt.centerY ?? 0,
        dx: pt.dx ?? 0,
        dy: pt.dy ?? 0,
        confidence: conf,
        sad: Math.max(0, 1 - conf),
        ncc: conf,
        lost: Boolean(pt.lost),
      };
    });
    if (points.length > 0) {
      const avgConf = points.reduce((acc, p) => acc + p.confidence, 0) / points.length;
      const minConf = points.reduce((acc, p) => Math.min(acc, p.confidence), 1);
      const lostCount = points.filter((p) => p.lost).length;
      lastTrackResult = {
        points,
        initialRegion: region,
        startFrameIndex: points[0].frameIndex,
        frameWidth: mt.refWidth || canvas?.width || 1920,
        frameHeight: mt.refHeight || canvas?.height || 1080,
        direction: "forward",
        metric: "hybrid",
        averageConfidence: avgConf,
        minConfidence: minConf,
        lostFrameCount: lostCount,
      };
    }
  }

  return {
    ...base,
    clipId,
    region,
    attachment,
    manualOverrides,
    stabilization,
    cameraSamples,
    pin: dto.pin ?? null,
    lastTrackResult,
    lastStabilizationResult,
    stabilizationApplied,
  };
}

export function clipMotionTrackingStateToDto(
  state: ClipMotionTrackingState,
  canvas?: ClipCanvasDimensions,
): ClipMotionTrackingSpecDto_Deserialize | null {
  const refW = Math.max(16, Math.round(canvas?.width ?? state.stabilization.frameWidth ?? 1920));
  const refH = Math.max(16, Math.round(canvas?.height ?? state.stabilization.frameHeight ?? 1080));

  const stabSamples =
    state.cameraSamples.length > 0
      ? state.cameraSamples
      : state.stabilizationApplied
        ? buildSampleCameraShakePath()
        : [];

  const stabilization =
    state.stabilizationApplied && stabSamples.length > 0
      ? {
          enabled: state.stabilization.enabled,
          mode: state.stabilization.mode,
          smoothingKernel: state.stabilization.smoothingKernel,
          strength: state.stabilization.strength,
          cameraLock: state.stabilization.cameraLock,
          autoCrop: state.stabilization.autoCrop,
          maxZoom: state.stabilization.maxZoom,
          refWidth: state.stabilization.frameWidth || refW,
          refHeight: state.stabilization.frameHeight || refH,
          samples: stabSamples.map((s) => ({
            frameIndex: s.frameIndex,
            timeMs: s.timeMs,
            x: s.x,
            y: s.y,
            rotationDeg: s.rotationDeg ?? 0,
          })),
          appliedZoom: state.lastStabilizationResult?.appliedZoom ?? 1,
          requiredZoom: state.lastStabilizationResult?.requiredZoom ?? 1,
          bypassed: !state.stabilization.enabled,
        }
      : null;

  const trackPoints = state.lastTrackResult?.points ?? [];
  const motionTrack =
    trackPoints.length > 0
      ? {
          enabled: true,
          region: {
            x: state.region.x,
            y: state.region.y,
            width: state.region.width,
            height: state.region.height,
          },
          refWidth: state.lastTrackResult?.frameWidth || refW,
          refHeight: state.lastTrackResult?.frameHeight || refH,
          points: trackPoints.map((pt) => ({
            frameIndex: pt.frameIndex,
            timeMs: pt.timeMs,
            x: pt.x,
            y: pt.y,
            centerX: pt.centerX,
            centerY: pt.centerY,
            dx: pt.dx,
            dy: pt.dy,
            confidence: pt.confidence,
            lost: pt.lost,
          })),
          attachment: {
            targetKind: state.attachment.targetKind,
            targetClipId: state.attachment.targetClipId ?? null,
            offsetX: state.attachment.offsetX,
            offsetY: state.attachment.offsetY,
            scaleMultiplier: state.attachment.scaleMultiplier,
            blurRadiusPx: state.attachment.blurRadiusPx,
            mosaicBlockPx: state.attachment.mosaicBlockPx,
            lockX: state.attachment.lockX,
            lockY: state.attachment.lockY,
          },
          bypassed: false,
          manualOverrides: state.manualOverrides.map((ov) => ({
            id: ov.id,
            startMs: ov.startMs,
            endMs: ov.endMs,
            offsetX: ov.offsetX,
            offsetY: ov.offsetY,
            mode: ov.mode,
            keyframes: ov.keyframes.map((kf) => ({
              timeMs: kf.timeMs,
              offsetX: kf.offsetX,
              offsetY: kf.offsetY,
            })),
            featherMs: ov.featherMs,
            enabled: ov.enabled,
            label: ov.label,
          })),
        }
      : null;

  if (!stabilization && !motionTrack && !state.pin) {
    return null;
  }

  return {
    stabilization,
    motionTrack,
    pin: state.pin ?? null,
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
  if (clip.motionTracking) {
    const hydrated = clipMotionTrackingDtoToState(clip.id, clip.motionTracking, undefined, canvas);
    return {
      ...hydrated,
      bakedKeyframeCount: Math.max(hydrated.bakedKeyframeCount, existingTrackedKfCount),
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

  setClipManualOverrides(
    clipId: string,
    overrides: readonly MotionTrackManualOverride[],
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    const normalized = overrides
      .map((ov) => normalizeManualOverride(ov))
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id));
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      manualOverrides: normalized,
    }));
  },

  upsertClipManualOverride(
    clipId: string,
    overrideSpec: Partial<MotionTrackManualOverride> & { readonly id: string },
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    const normalized = normalizeManualOverride(overrideSpec);
    return updateClipEntry(clipId, canvas, (current) => {
      const filtered = current.manualOverrides.filter((ov) => ov.id !== normalized.id);
      const next = [...filtered, normalized].sort(
        (a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id),
      );
      return {
        ...current,
        manualOverrides: next,
      };
    });
  },

  toggleClipManualOverride(
    clipId: string,
    overrideId: string,
    enabled: boolean,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      manualOverrides: current.manualOverrides.map((ov) =>
        ov.id === overrideId ? { ...ov, enabled } : ov,
      ),
    }));
  },

  removeClipManualOverride(
    clipId: string,
    overrideId: string,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      manualOverrides: current.manualOverrides.filter((ov) => ov.id !== overrideId),
    }));
  },

  clearClipManualOverrides(clipId: string, canvas?: ClipCanvasDimensions): ClipMotionTrackingState {
    return updateClipEntry(clipId, canvas, (current) => ({
      ...current,
      manualOverrides: [],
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

  hydrateClipFromDto(
    clipId: string,
    dto: ClipMotionTrackingSpecDto_Serialize,
    canvas?: ClipCanvasDimensions,
  ): ClipMotionTrackingState {
    return updateClipEntry(clipId, canvas, (current) =>
      clipMotionTrackingDtoToState(clipId, dto, current, canvas),
    );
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
