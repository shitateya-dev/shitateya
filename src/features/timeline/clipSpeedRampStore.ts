import { useSyncExternalStore } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  EffectSpecDto_Deserialize,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import {
  applySpeedRampPreset,
  clampSourceTimeMs,
  clampSpeed,
  computeRetimedDurationMs,
  createDefaultSpeedRampConfig,
  type FrameInterpolationMode,
  insertFreezeFrame,
  mapOutputTimeToSourceTime,
  mapSourceTimeToOutputTime,
  normalizeSpeedRampConfig,
  type SpeedRampConfig,
  type SpeedRampPresetId,
} from "./speedRampCurve";

export const SPEED_RAMP_EFFECT_ID_PREFIX = "eff_speed_ramp_";
export const MIN_CLIP_SPEED_EFFECT_INTENSITY = 0.1;
export const MAX_CLIP_SPEED_EFFECT_INTENSITY = 8.0;

export interface ClipSpeedRampState {
  readonly clipId: string;
  readonly config: SpeedRampConfig;
  readonly baseSourceDurationMs: number;
  readonly applied: boolean;
  readonly lastAppliedRetimedDurationMs: number | null;
  readonly lastEffectiveSpeed: number;
}

export interface ClipSpeedRampStoreSnapshot {
  readonly byClipId: Readonly<Record<string, ClipSpeedRampState>>;
}

function clampFinite(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function sanitizeSourceDurationMs(durationMs?: number): number {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs)) {
    return 1000;
  }
  return Math.max(100, Math.round(durationMs));
}

export function isSpeedRampConfigActive(config: SpeedRampConfig): boolean {
  if (config.reverse) return true;
  if (!config.preservePitch) return true;
  if (config.interpolation !== "nearest") return true;
  if (config.freezes.length > 0) return true;
  return config.points.some((point) => Math.abs(point.speed - 1.0) > 1e-3);
}

export function createDefaultClipSpeedRampState(
  clipId: string,
  sourceDurationMs = 1000,
): ClipSpeedRampState {
  return {
    clipId,
    config: createDefaultSpeedRampConfig(),
    baseSourceDurationMs: sanitizeSourceDurationMs(sourceDurationMs),
    applied: false,
    lastAppliedRetimedDurationMs: null,
    lastEffectiveSpeed: 1.0,
  };
}

export function deriveClipSpeedRampState(
  clip: TimelineClipDto_Serialize,
  cached?: ClipSpeedRampState,
): ClipSpeedRampState {
  const clipDurationMs = sanitizeSourceDurationMs(clip.durationMs);

  if (cached) {
    const matchesPreviouslyAppliedDuration =
      cached.lastAppliedRetimedDurationMs !== null &&
      Math.abs(clipDurationMs - Math.round(cached.lastAppliedRetimedDurationMs)) <= 1;

    const baseSourceDurationMs = matchesPreviouslyAppliedDuration
      ? sanitizeSourceDurationMs(cached.baseSourceDurationMs)
      : clipDurationMs;

    return {
      ...cached,
      clipId: clip.id,
      baseSourceDurationMs,
      config: normalizeSpeedRampConfig(cached.config, baseSourceDurationMs),
    };
  }

  const existingRampEffect = clip.effects.find(
    (effect) =>
      effect.kind === "speed" &&
      effect.enabled &&
      effect.id === `${SPEED_RAMP_EFFECT_ID_PREFIX}${clip.id}`,
  );
  if (existingRampEffect) {
    const speed = clampSpeed(existingRampEffect.intensity ?? 1.0);
    const inferredSourceDurationMs = sanitizeSourceDurationMs(clipDurationMs * speed);
    const reversed = existingRampEffect.secondary === -1;
    const config = normalizeSpeedRampConfig(
      {
        ...createDefaultSpeedRampConfig(),
        points:
          Math.abs(speed - 1.0) > 1e-3
            ? [
                { id: "sp_loaded_0", sourceTimeMs: 0, speed, ease: "linear" },
                {
                  id: "sp_loaded_1",
                  sourceTimeMs: inferredSourceDurationMs,
                  speed,
                  ease: "linear",
                },
              ]
            : [],
        reverse: reversed,
      },
      inferredSourceDurationMs,
    );
    return {
      clipId: clip.id,
      config,
      baseSourceDurationMs: inferredSourceDurationMs,
      applied: true,
      lastAppliedRetimedDurationMs: clipDurationMs,
      lastEffectiveSpeed: Number(speed.toFixed(3)),
    };
  }

  return createDefaultClipSpeedRampState(clip.id, clipDurationMs);
}

/**
 * Computes the current playhead offset inside the selected clip's source timeline (ms).
 * When a speed ramp has been applied to the clip, maps the output offset back to source time.
 */
export function computeClipPlayheadOffsetMs(
  clip: TimelineClipDto_Serialize,
  playheadMs: number,
  state: ClipSpeedRampState,
): number {
  const safePlayheadMs = Number.isFinite(playheadMs) ? playheadMs : 0;
  const localOutputMs = Math.max(
    0,
    Math.min(sanitizeSourceDurationMs(clip.durationMs), safePlayheadMs - clip.startMs),
  );

  if (state.applied) {
    const sample = mapOutputTimeToSourceTime(
      state.config,
      localOutputMs,
      state.baseSourceDurationMs,
    );
    return Math.round(clampSourceTimeMs(sample.sourceTimeMs, state.baseSourceDurationMs));
  }

  return Math.round(clampSourceTimeMs(safePlayheadMs - clip.startMs, state.baseSourceDurationMs));
}

/**
 * Maps a source offset inside a clip back to the absolute timeline playhead position (ms).
 */
export function computeTimelinePlayheadForSourceOffset(
  clip: TimelineClipDto_Serialize,
  state: ClipSpeedRampState,
  sourceTimeMs: number,
): number {
  const clampedSourceMs = clampSourceTimeMs(sourceTimeMs, state.baseSourceDurationMs);
  if (state.applied) {
    const outOffsetMs = mapSourceTimeToOutputTime(
      state.config,
      clampedSourceMs,
      state.baseSourceDurationMs,
    );
    return Math.max(0, Math.round(clip.startMs + outOffsetMs));
  }
  return Math.max(0, Math.round(clip.startMs + clampedSourceMs));
}

export function buildClipSpeedRampEffectSpec(
  clip: TimelineClipDto_Serialize,
  config: SpeedRampConfig,
  sourceDurationMs: number,
  retimedDurationMs: number,
): EffectSpecDto_Deserialize {
  const existingSpeed = clip.effects.find(
    (effect) =>
      effect.kind === "speed" &&
      (effect.id === `${SPEED_RAMP_EFFECT_ID_PREFIX}${clip.id}` || effect.kind === "speed"),
  );
  const safeSourceMs = sanitizeSourceDurationMs(sourceDurationMs);
  const safeRetimedMs = sanitizeSourceDurationMs(retimedDurationMs);
  const rawEffectiveSpeed = safeSourceMs / safeRetimedMs;
  const clampedIntensity = Number(
    clampFinite(
      rawEffectiveSpeed,
      MIN_CLIP_SPEED_EFFECT_INTENSITY,
      MAX_CLIP_SPEED_EFFECT_INTENSITY,
    ).toFixed(3),
  );

  return {
    id: existingSpeed?.id ?? `${SPEED_RAMP_EFFECT_ID_PREFIX}${clip.id}`,
    kind: "speed",
    enabled: true,
    intensity: clampedIntensity,
    colorHex: null,
    secondary: config.reverse ? -1 : null,
  };
}

let storeSnapshot: ClipSpeedRampStoreSnapshot = {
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
  sourceDurationMs: number | undefined,
  updater: (current: ClipSpeedRampState) => ClipSpeedRampState,
): ClipSpeedRampState {
  const current =
    storeSnapshot.byClipId[clipId] ??
    createDefaultClipSpeedRampState(clipId, sanitizeSourceDurationMs(sourceDurationMs));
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

export function getClipSpeedRampStoreSnapshot(): ClipSpeedRampStoreSnapshot {
  return storeSnapshot;
}

export function subscribeClipSpeedRampStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useClipSpeedRampStore(): ClipSpeedRampStoreSnapshot {
  return useSyncExternalStore(
    subscribeClipSpeedRampStore,
    getClipSpeedRampStoreSnapshot,
    getClipSpeedRampStoreSnapshot,
  );
}

export function useClipSpeedRampState(
  clip: TimelineClipDto_Serialize | null,
): ClipSpeedRampState | null {
  const snapshot = useClipSpeedRampStore();
  if (!clip) return null;
  return deriveClipSpeedRampState(clip, snapshot.byClipId[clip.id]);
}

export const clipSpeedRampActions = {
  hasClipState(clipId: string): boolean {
    return Object.hasOwn(storeSnapshot.byClipId, clipId);
  },

  getClipState(clipId: string, sourceDurationMs?: number): ClipSpeedRampState {
    return (
      storeSnapshot.byClipId[clipId] ??
      createDefaultClipSpeedRampState(clipId, sanitizeSourceDurationMs(sourceDurationMs))
    );
  },

  setClipConfig(
    clipId: string,
    config: SpeedRampConfig,
    sourceDurationMs?: number,
  ): ClipSpeedRampState {
    return updateClipEntry(clipId, sourceDurationMs, (current) => {
      const resolvedSourceMs =
        sourceDurationMs !== undefined
          ? sanitizeSourceDurationMs(sourceDurationMs)
          : current.baseSourceDurationMs;
      const normalized = normalizeSpeedRampConfig(config, resolvedSourceMs);
      return {
        ...current,
        baseSourceDurationMs: resolvedSourceMs,
        config: normalized,
        applied: false,
      };
    });
  },

  applyPreset(
    clipId: string,
    presetId: SpeedRampPresetId,
    sourceDurationMs: number,
  ): ClipSpeedRampState {
    const resolvedSourceMs = sanitizeSourceDurationMs(sourceDurationMs);
    const presetConfig = applySpeedRampPreset(presetId, resolvedSourceMs);
    return clipSpeedRampActions.setClipConfig(clipId, presetConfig, resolvedSourceMs);
  },

  insertFreezeFrame(
    clipId: string,
    sourceTimeMs: number,
    holdDurationMs: number,
    sourceDurationMs?: number,
  ): ClipSpeedRampState {
    return updateClipEntry(clipId, sourceDurationMs, (current) => {
      const resolvedSourceMs =
        sourceDurationMs !== undefined
          ? sanitizeSourceDurationMs(sourceDurationMs)
          : current.baseSourceDurationMs;
      const { config } = insertFreezeFrame(
        current.config,
        sourceTimeMs,
        holdDurationMs,
        resolvedSourceMs,
      );
      return {
        ...current,
        baseSourceDurationMs: resolvedSourceMs,
        config,
        applied: false,
      };
    });
  },

  toggleReverse(clipId: string, sourceDurationMs?: number): ClipSpeedRampState {
    return updateClipEntry(clipId, sourceDurationMs, (current) => ({
      ...current,
      config: {
        ...current.config,
        reverse: !current.config.reverse,
      },
      applied: false,
    }));
  },

  togglePreservePitch(clipId: string, sourceDurationMs?: number): ClipSpeedRampState {
    return updateClipEntry(clipId, sourceDurationMs, (current) => ({
      ...current,
      config: {
        ...current.config,
        preservePitch: !current.config.preservePitch,
      },
      applied: false,
    }));
  },

  setInterpolation(
    clipId: string,
    interpolation: FrameInterpolationMode,
    sourceDurationMs?: number,
  ): ClipSpeedRampState {
    return updateClipEntry(clipId, sourceDurationMs, (current) => ({
      ...current,
      config: {
        ...current.config,
        interpolation,
      },
      applied: false,
    }));
  },

  recordApplied(
    clipId: string,
    config: SpeedRampConfig,
    baseSourceDurationMs: number,
    retimedDurationMs: number,
    applied: boolean,
  ): ClipSpeedRampState {
    const resolvedSourceMs = sanitizeSourceDurationMs(baseSourceDurationMs);
    const resolvedRetimedMs = sanitizeSourceDurationMs(retimedDurationMs);
    const normalized = normalizeSpeedRampConfig(config, resolvedSourceMs);
    const effectiveSpeed = Number(clampSpeed(resolvedSourceMs / resolvedRetimedMs).toFixed(3));
    return updateClipEntry(clipId, resolvedSourceMs, () => ({
      clipId,
      config: normalized,
      baseSourceDurationMs: resolvedSourceMs,
      applied,
      lastAppliedRetimedDurationMs: applied ? resolvedRetimedMs : null,
      lastEffectiveSpeed: applied ? effectiveSpeed : 1.0,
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

export async function applyClipSpeedRampToTimeline(
  studio: Pick<StudioStateController, "trimTimelineClip" | "addClipEffect" | "removeClipEffect">,
  trackId: string,
  clip: TimelineClipDto_Serialize,
  config: SpeedRampConfig,
  sourceDurationMs?: number,
): Promise<{
  readonly config: SpeedRampConfig;
  readonly sourceDurationMs: number;
  readonly retimedDurationMs: number;
  readonly effectiveSpeed: number;
  readonly effectSpec: EffectSpecDto_Deserialize | null;
}> {
  const derived = deriveClipSpeedRampState(clip, storeSnapshot.byClipId[clip.id]);
  const resolvedSourceMs =
    sourceDurationMs !== undefined
      ? sanitizeSourceDurationMs(sourceDurationMs)
      : derived.baseSourceDurationMs;
  const normalized = normalizeSpeedRampConfig(config, resolvedSourceMs);
  const retimedDurationMs = sanitizeSourceDurationMs(
    computeRetimedDurationMs(normalized, resolvedSourceMs),
  );
  const effectiveSpeed = Number(clampSpeed(resolvedSourceMs / retimedDurationMs).toFixed(3));
  const active =
    isSpeedRampConfigActive(normalized) || Math.abs(retimedDurationMs - resolvedSourceMs) >= 1;

  await studio.trimTimelineClip(trackId, clip.id, { durationMs: retimedDurationMs });

  let effectSpec: EffectSpecDto_Deserialize | null = null;
  if (active) {
    effectSpec = buildClipSpeedRampEffectSpec(
      clip,
      normalized,
      resolvedSourceMs,
      retimedDurationMs,
    );
    await studio.addClipEffect(effectSpec);
  } else {
    const existingSpeedEffect = clip.effects.find((effect) => effect.kind === "speed");
    if (existingSpeedEffect) {
      await studio.removeClipEffect(existingSpeedEffect.id);
    }
  }

  clipSpeedRampActions.recordApplied(
    clip.id,
    normalized,
    resolvedSourceMs,
    retimedDurationMs,
    active,
  );

  return {
    config: normalized,
    sourceDurationMs: resolvedSourceMs,
    retimedDurationMs,
    effectiveSpeed: active ? effectiveSpeed : 1.0,
    effectSpec,
  };
}
