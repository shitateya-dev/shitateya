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
export const MAX_SPEED_RAMP_HISTORY = 50;

export interface SpeedRampHistoryEntry {
  readonly past: readonly SpeedRampConfig[];
  readonly future: readonly SpeedRampConfig[];
}

export interface SpeedRampHistoryStatus {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
}

export interface SpeedRampClipboard {
  readonly sourceClipId: string;
  readonly sourceDurationMs: number;
  readonly config: SpeedRampConfig;
}

export type SpeedRampPasteResult =
  | { readonly ok: true; readonly config: SpeedRampConfig; readonly message: string }
  | {
      readonly ok: false;
      readonly reason: "empty_clipboard" | "same_target";
      readonly message: string;
    };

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
  readonly historyByClipId: Readonly<Record<string, SpeedRampHistoryEntry>>;
  readonly clipboard: SpeedRampClipboard | null;
}

const EMPTY_HISTORY_STATUS: SpeedRampHistoryStatus = Object.freeze({
  canUndo: false,
  canRedo: false,
  undoCount: 0,
  redoCount: 0,
});

function cloneSpeedRampConfig(config: SpeedRampConfig): SpeedRampConfig {
  return {
    points: config.points.map((pt) => ({
      id: pt.id,
      sourceTimeMs: pt.sourceTimeMs,
      speed: pt.speed,
      ease: pt.ease,
    })),
    freezes: config.freezes.map((fz) => ({
      id: fz.id,
      sourceTimeMs: fz.sourceTimeMs,
      holdDurationMs: fz.holdDurationMs,
    })),
    reverse: Boolean(config.reverse),
    preservePitch: Boolean(config.preservePitch),
    interpolation: config.interpolation,
  };
}

function areSpeedRampConfigsEqual(a: SpeedRampConfig, b: SpeedRampConfig): boolean {
  if (
    a.reverse !== b.reverse ||
    a.preservePitch !== b.preservePitch ||
    a.interpolation !== b.interpolation ||
    a.points.length !== b.points.length ||
    a.freezes.length !== b.freezes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.points.length; i += 1) {
    const pa = a.points[i];
    const pb = b.points[i];
    if (
      pa.sourceTimeMs !== pb.sourceTimeMs ||
      Math.abs(pa.speed - pb.speed) > 1e-6 ||
      pa.ease !== pb.ease
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.freezes.length; i += 1) {
    const fa = a.freezes[i];
    const fb = b.freezes[i];
    if (fa.sourceTimeMs !== fb.sourceTimeMs || fa.holdDurationMs !== fb.holdDurationMs) {
      return false;
    }
  }
  return true;
}

function scaleSpeedRampConfigForDuration(
  sourceConfig: SpeedRampConfig,
  sourceDurationMs: number,
  targetDurationMs: number,
): SpeedRampConfig {
  const safeSrc = sanitizeSourceDurationMs(sourceDurationMs);
  const safeDst = sanitizeSourceDurationMs(targetDurationMs);
  const ratio = safeDst / safeSrc;
  const scaled: SpeedRampConfig = {
    points: sourceConfig.points.map((pt, idx) => ({
      id: `sp_p_${idx}_${Math.round(clampSourceTimeMs(pt.sourceTimeMs * ratio, safeDst))}`,
      sourceTimeMs: Math.round(clampSourceTimeMs(pt.sourceTimeMs * ratio, safeDst)),
      speed: clampSpeed(pt.speed),
      ease: pt.ease,
    })),
    freezes: sourceConfig.freezes.map((fz, idx) => ({
      id: `fz_p_${idx}_${Math.round(clampSourceTimeMs(fz.sourceTimeMs * ratio, safeDst))}`,
      sourceTimeMs: Math.round(clampSourceTimeMs(fz.sourceTimeMs * ratio, safeDst)),
      holdDurationMs: fz.holdDurationMs,
    })),
    reverse: Boolean(sourceConfig.reverse),
    preservePitch: Boolean(sourceConfig.preservePitch),
    interpolation: sourceConfig.interpolation,
  };
  return normalizeSpeedRampConfig(scaled, safeDst);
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
  historyByClipId: {},
  clipboard: null,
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
  options?: { recordHistory?: boolean },
): ClipSpeedRampState {
  const current =
    storeSnapshot.byClipId[clipId] ??
    createDefaultClipSpeedRampState(clipId, sanitizeSourceDurationMs(sourceDurationMs));
  const next = updater(current);
  let nextHistoryByClipId = storeSnapshot.historyByClipId;
  if (options?.recordHistory && !areSpeedRampConfigsEqual(current.config, next.config)) {
    const prevEntry = storeSnapshot.historyByClipId[clipId] ?? { past: [], future: [] };
    const nextPast = [...prevEntry.past, cloneSpeedRampConfig(current.config)];
    if (nextPast.length > MAX_SPEED_RAMP_HISTORY) {
      nextPast.splice(0, nextPast.length - MAX_SPEED_RAMP_HISTORY);
    }
    nextHistoryByClipId = {
      ...storeSnapshot.historyByClipId,
      [clipId]: {
        past: nextPast,
        future: [],
      },
    };
  }
  storeSnapshot = {
    ...storeSnapshot,
    byClipId: {
      ...storeSnapshot.byClipId,
      [clipId]: next,
    },
    historyByClipId: nextHistoryByClipId,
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

export function useClipSpeedRampHistoryStatus(clipId: string | null): SpeedRampHistoryStatus {
  const snapshot = useClipSpeedRampStore();
  if (!clipId) return EMPTY_HISTORY_STATUS;
  const entry = snapshot.historyByClipId[clipId];
  if (!entry) return EMPTY_HISTORY_STATUS;
  return {
    canUndo: entry.past.length > 0,
    canRedo: entry.future.length > 0,
    undoCount: entry.past.length,
    redoCount: entry.future.length,
  };
}

export function useSpeedRampClipboard(): SpeedRampClipboard | null {
  const snapshot = useClipSpeedRampStore();
  return snapshot.clipboard;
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

  getHistoryStatus(clipId: string): SpeedRampHistoryStatus {
    const entry = storeSnapshot.historyByClipId[clipId];
    if (!entry) return EMPTY_HISTORY_STATUS;
    return {
      canUndo: entry.past.length > 0,
      canRedo: entry.future.length > 0,
      undoCount: entry.past.length,
      redoCount: entry.future.length,
    };
  },

  getClipboard(): SpeedRampClipboard | null {
    return storeSnapshot.clipboard;
  },

  setClipConfig(
    clipId: string,
    config: SpeedRampConfig,
    sourceDurationMs?: number,
  ): ClipSpeedRampState {
    const existing = storeSnapshot.byClipId[clipId];
    const resolvedSourceMs =
      sourceDurationMs !== undefined
        ? sanitizeSourceDurationMs(sourceDurationMs)
        : (existing?.baseSourceDurationMs ?? 1000);
    const normalized = normalizeSpeedRampConfig(config, resolvedSourceMs);
    if (!existing) {
      const defaultCfg = createDefaultSpeedRampConfig();
      if (areSpeedRampConfigsEqual(defaultCfg, normalized)) {
        return createDefaultClipSpeedRampState(clipId, resolvedSourceMs);
      }
    } else if (
      existing.baseSourceDurationMs === resolvedSourceMs &&
      areSpeedRampConfigsEqual(existing.config, normalized)
    ) {
      return existing;
    }
    return updateClipEntry(
      clipId,
      sourceDurationMs,
      (current) => ({
        ...current,
        baseSourceDurationMs: resolvedSourceMs,
        config: normalized,
        applied: false,
      }),
      { recordHistory: true },
    );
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
    return updateClipEntry(
      clipId,
      sourceDurationMs,
      (current) => {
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
      },
      { recordHistory: true },
    );
  },

  toggleReverse(clipId: string, sourceDurationMs?: number): ClipSpeedRampState {
    return updateClipEntry(
      clipId,
      sourceDurationMs,
      (current) => ({
        ...current,
        config: {
          ...current.config,
          reverse: !current.config.reverse,
        },
        applied: false,
      }),
      { recordHistory: true },
    );
  },

  togglePreservePitch(clipId: string, sourceDurationMs?: number): ClipSpeedRampState {
    return updateClipEntry(
      clipId,
      sourceDurationMs,
      (current) => ({
        ...current,
        config: {
          ...current.config,
          preservePitch: !current.config.preservePitch,
        },
        applied: false,
      }),
      { recordHistory: true },
    );
  },

  setInterpolation(
    clipId: string,
    interpolation: FrameInterpolationMode,
    sourceDurationMs?: number,
  ): ClipSpeedRampState {
    const existing = storeSnapshot.byClipId[clipId];
    if (existing && existing.config.interpolation === interpolation) {
      const sameDuration =
        sourceDurationMs === undefined ||
        sanitizeSourceDurationMs(sourceDurationMs) === existing.baseSourceDurationMs;
      if (sameDuration) return existing;
    }
    return updateClipEntry(
      clipId,
      sourceDurationMs,
      (current) => ({
        ...current,
        config: {
          ...current.config,
          interpolation,
        },
        applied: false,
      }),
      { recordHistory: true },
    );
  },

  undo(clipId: string): boolean {
    const entry = storeSnapshot.historyByClipId[clipId];
    if (!entry || entry.past.length === 0) return false;
    const current = storeSnapshot.byClipId[clipId];
    if (!current) return false;
    const previous = entry.past[entry.past.length - 1];
    const nextPast = entry.past.slice(0, -1);
    const nextFuture = [cloneSpeedRampConfig(current.config), ...entry.future].slice(
      0,
      MAX_SPEED_RAMP_HISTORY,
    );
    storeSnapshot = {
      ...storeSnapshot,
      byClipId: {
        ...storeSnapshot.byClipId,
        [clipId]: {
          ...current,
          config: normalizeSpeedRampConfig(
            cloneSpeedRampConfig(previous),
            current.baseSourceDurationMs,
          ),
          applied: false,
        },
      },
      historyByClipId: {
        ...storeSnapshot.historyByClipId,
        [clipId]: { past: nextPast, future: nextFuture },
      },
    };
    emitChange();
    return true;
  },

  redo(clipId: string): boolean {
    const entry = storeSnapshot.historyByClipId[clipId];
    if (!entry || entry.future.length === 0) return false;
    const current = storeSnapshot.byClipId[clipId];
    if (!current) return false;
    const nextConfig = entry.future[0];
    const nextFuture = entry.future.slice(1);
    const nextPast = [...entry.past, cloneSpeedRampConfig(current.config)];
    if (nextPast.length > MAX_SPEED_RAMP_HISTORY) {
      nextPast.splice(0, nextPast.length - MAX_SPEED_RAMP_HISTORY);
    }
    storeSnapshot = {
      ...storeSnapshot,
      byClipId: {
        ...storeSnapshot.byClipId,
        [clipId]: {
          ...current,
          config: normalizeSpeedRampConfig(
            cloneSpeedRampConfig(nextConfig),
            current.baseSourceDurationMs,
          ),
          applied: false,
        },
      },
      historyByClipId: {
        ...storeSnapshot.historyByClipId,
        [clipId]: { past: nextPast, future: nextFuture },
      },
    };
    emitChange();
    return true;
  },

  copyClipConfig(clipId: string, sourceDurationMs?: number): SpeedRampClipboard {
    const current = clipSpeedRampActions.getClipState(clipId, sourceDurationMs);
    const resolvedSourceMs =
      sourceDurationMs !== undefined
        ? sanitizeSourceDurationMs(sourceDurationMs)
        : current.baseSourceDurationMs;
    const clipboard: SpeedRampClipboard = {
      sourceClipId: clipId,
      sourceDurationMs: resolvedSourceMs,
      config: cloneSpeedRampConfig(current.config),
    };
    storeSnapshot = {
      ...storeSnapshot,
      clipboard,
    };
    emitChange();
    return clipboard;
  },

  pasteClipConfig(targetClipId: string, targetDurationMs: number): SpeedRampPasteResult {
    const clipboard = storeSnapshot.clipboard;
    if (!clipboard) {
      return {
        ok: false,
        reason: "empty_clipboard",
        message: "先に別クリップの速度カーブをコピーしてください。",
      };
    }
    if (clipboard.sourceClipId === targetClipId) {
      return {
        ok: false,
        reason: "same_target",
        message: "コピー元と同じクリップには貼り付けできません。別クリップを選択してください。",
      };
    }
    const scaled = scaleSpeedRampConfigForDuration(
      clipboard.config,
      clipboard.sourceDurationMs,
      targetDurationMs,
    );
    clipSpeedRampActions.setClipConfig(targetClipId, scaled, targetDurationMs);
    return {
      ok: true,
      config: scaled,
      message: `速度カーブ（点 ${scaled.points.length} / フリーズ ${scaled.freezes.length}）を貼り付けました。`,
    };
  },

  clearClipboard(): void {
    if (!storeSnapshot.clipboard) return;
    storeSnapshot = {
      ...storeSnapshot,
      clipboard: null,
    };
    emitChange();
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
    const nextRetimed = applied ? resolvedRetimedMs : null;
    const nextEffective = applied ? effectiveSpeed : 1.0;
    const existing = storeSnapshot.byClipId[clipId];
    if (
      existing &&
      existing.baseSourceDurationMs === resolvedSourceMs &&
      existing.applied === applied &&
      existing.lastAppliedRetimedDurationMs === nextRetimed &&
      Math.abs(existing.lastEffectiveSpeed - nextEffective) < 1e-6 &&
      areSpeedRampConfigsEqual(existing.config, normalized)
    ) {
      return existing;
    }
    return updateClipEntry(
      clipId,
      resolvedSourceMs,
      () => ({
        clipId,
        config: normalized,
        baseSourceDurationMs: resolvedSourceMs,
        applied,
        lastAppliedRetimedDurationMs: nextRetimed,
        lastEffectiveSpeed: nextEffective,
      }),
      { recordHistory: false },
    );
  },

  resetClipState(clipId: string): void {
    const hasState = Object.hasOwn(storeSnapshot.byClipId, clipId);
    const hasHistory = Object.hasOwn(storeSnapshot.historyByClipId, clipId);
    if (!hasState && !hasHistory) return;
    const nextByClipId = { ...storeSnapshot.byClipId };
    delete nextByClipId[clipId];
    const nextHistoryByClipId = { ...storeSnapshot.historyByClipId };
    delete nextHistoryByClipId[clipId];
    storeSnapshot = {
      ...storeSnapshot,
      byClipId: nextByClipId,
      historyByClipId: nextHistoryByClipId,
    };
    emitChange();
  },

  resetAll(): void {
    storeSnapshot = { byClipId: {}, historyByClipId: {}, clipboard: null };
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
