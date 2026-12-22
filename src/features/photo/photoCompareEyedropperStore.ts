import { useSyncExternalStore } from "react";
import type { ColorAdjustmentDto } from "../../generated/bindings";
import { type LevelsState, normalizeLevelsChannel } from "../inspector/PhotoLevelsHslPanel";
import {
  clampSplitPosition,
  computeBlackPointAdjustment,
  computeNeutralGrayBalance,
  computeWhitePointAdjustment,
  cycleSplitCompareMode,
  DEFAULT_SPLIT_POSITION,
  type RgbTriplet,
  type SplitCompareMode,
  type ToneEyedropperMode,
} from "./toneBalanceEyedropper";

export interface ToneEyedropperAppliedRecord {
  readonly mode: ToneEyedropperMode;
  readonly rgb: [number, number, number];
  readonly message: string;
  readonly timestamp: number;
  readonly projectId: string | null;
  readonly previousLevels: LevelsState | null;
  readonly previousAdjustment: ColorAdjustmentDto | null;
}

export interface PhotoCompareEyedropperState {
  readonly splitMode: SplitCompareMode;
  readonly splitPosition: number;
  readonly activeEyedropper: ToneEyedropperMode | null;
  readonly lastSample: ToneEyedropperAppliedRecord | null;
  readonly statusToast: string | null;
}

export function createDefaultPhotoCompareEyedropperState(): PhotoCompareEyedropperState {
  return {
    splitMode: "off",
    splitPosition: DEFAULT_SPLIT_POSITION,
    activeEyedropper: null,
    lastSample: null,
    statusToast: null,
  };
}

let currentState: PhotoCompareEyedropperState = createDefaultPhotoCompareEyedropperState();
const listeners = new Set<() => void>();

function emit(next: PhotoCompareEyedropperState): PhotoCompareEyedropperState {
  currentState = next;
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getPhotoCompareEyedropperState(): PhotoCompareEyedropperState {
  return currentState;
}

export function subscribePhotoCompareEyedropperState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePhotoCompareEyedropperState(): PhotoCompareEyedropperState {
  return useSyncExternalStore(
    subscribePhotoCompareEyedropperState,
    getPhotoCompareEyedropperState,
    getPhotoCompareEyedropperState,
  );
}

export const photoCompareEyedropperActions = {
  setSplitMode(mode: SplitCompareMode): PhotoCompareEyedropperState {
    if (currentState.splitMode === mode) return currentState;
    return emit({
      ...currentState,
      splitMode: mode,
    });
  },

  cycleSplitMode(currentEffectiveMode?: SplitCompareMode): PhotoCompareEyedropperState {
    const base = currentEffectiveMode ?? currentState.splitMode;
    const nextMode = cycleSplitCompareMode(base);
    return emit({
      ...currentState,
      splitMode: nextMode,
    });
  },

  setSplitPosition(position: number): PhotoCompareEyedropperState {
    const nextPos = clampSplitPosition(position);
    if (currentState.splitPosition === nextPos) return currentState;
    return emit({
      ...currentState,
      splitPosition: nextPos,
    });
  },

  resetSplitPosition(): PhotoCompareEyedropperState {
    if (currentState.splitPosition === DEFAULT_SPLIT_POSITION) return currentState;
    return emit({
      ...currentState,
      splitPosition: DEFAULT_SPLIT_POSITION,
    });
  },

  armEyedropper(mode: ToneEyedropperMode): PhotoCompareEyedropperState {
    const nextMode = currentState.activeEyedropper === mode ? null : mode;
    return emit({
      ...currentState,
      activeEyedropper: nextMode,
    });
  },

  disarmEyedropper(): PhotoCompareEyedropperState {
    if (currentState.activeEyedropper === null) return currentState;
    return emit({
      ...currentState,
      activeEyedropper: null,
    });
  },

  recordSampleApplied(params: {
    readonly mode: ToneEyedropperMode;
    readonly rgb: RgbTriplet;
    readonly message: string;
    readonly projectId?: string | null;
    readonly previousLevels?: LevelsState | null;
    readonly previousAdjustment?: ColorAdjustmentDto | null;
  }): PhotoCompareEyedropperState {
    const rgbCopy: [number, number, number] = [
      Math.round(params.rgb[0]),
      Math.round(params.rgb[1]),
      Math.round(params.rgb[2]),
    ];
    return emit({
      ...currentState,
      activeEyedropper: null,
      statusToast: params.message,
      lastSample: {
        mode: params.mode,
        rgb: rgbCopy,
        message: params.message,
        timestamp: Date.now(),
        projectId: params.projectId ?? null,
        previousLevels: params.previousLevels ?? null,
        previousAdjustment: params.previousAdjustment ?? null,
      },
    });
  },

  clearLastSample(toastMessage?: string | null): PhotoCompareEyedropperState {
    return emit({
      ...currentState,
      lastSample: null,
      statusToast: toastMessage ?? null,
    });
  },

  clearStatusToast(): PhotoCompareEyedropperState {
    if (currentState.statusToast === null) return currentState;
    return emit({
      ...currentState,
      statusToast: null,
    });
  },

  reset(): PhotoCompareEyedropperState {
    return emit(createDefaultPhotoCompareEyedropperState());
  },
};

export interface ApplyToneEyedropperParams {
  readonly mode: ToneEyedropperMode;
  readonly rgb: RgbTriplet;
  readonly projectId: string | null;
  readonly currentLevels: LevelsState;
  readonly currentAdjustment: ColorAdjustmentDto;
  readonly setLevels: (next: LevelsState, projectId?: string | null) => void;
  readonly applyMasterAdjustment: (next: ColorAdjustmentDto) => unknown;
}

export interface ApplyToneEyedropperOutcome {
  readonly mode: ToneEyedropperMode;
  readonly message: string;
  readonly nextLevels?: LevelsState;
  readonly nextAdjustment?: ColorAdjustmentDto;
}

/**
 * Applies a sampled RGB triplet non-destructively via Levels (black/white point)
 * or master ColorAdjustment (neutral-gray white balance), stores an undo snapshot,
 * records the Japanese status toast, and disarms the eyedropper automatically.
 */
export function applyToneEyedropperSample(
  params: ApplyToneEyedropperParams,
): ApplyToneEyedropperOutcome {
  const {
    mode,
    rgb,
    projectId,
    currentLevels,
    currentAdjustment,
    setLevels,
    applyMasterAdjustment,
  } = params;

  if (mode === "black") {
    const result = computeBlackPointAdjustment(rgb, currentLevels.rgb.inputWhite);
    const nextLevels: LevelsState = {
      ...currentLevels,
      rgb: normalizeLevelsChannel({
        ...currentLevels.rgb,
        inputBlack: result.inputBlack,
      }),
    };
    setLevels(nextLevels, projectId);
    photoCompareEyedropperActions.recordSampleApplied({
      mode,
      rgb,
      message: result.summary,
      projectId,
      previousLevels: currentLevels,
      previousAdjustment: null,
    });
    return { mode, message: result.summary, nextLevels };
  }

  if (mode === "white") {
    const result = computeWhitePointAdjustment(rgb, currentLevels.rgb.inputBlack);
    const nextLevels: LevelsState = {
      ...currentLevels,
      rgb: normalizeLevelsChannel({
        ...currentLevels.rgb,
        inputWhite: result.inputWhite,
      }),
    };
    setLevels(nextLevels, projectId);
    photoCompareEyedropperActions.recordSampleApplied({
      mode,
      rgb,
      message: result.summary,
      projectId,
      previousLevels: currentLevels,
      previousAdjustment: null,
    });
    return { mode, message: result.summary, nextLevels };
  }

  const result = computeNeutralGrayBalance(rgb, {
    temperature: currentAdjustment.temperature ?? 0,
    tint: currentAdjustment.tint ?? 0,
  });
  const nextAdjustment: ColorAdjustmentDto = {
    ...currentAdjustment,
    temperature: result.targetTemperature,
    tint: result.targetTint,
  };
  void applyMasterAdjustment(nextAdjustment);
  photoCompareEyedropperActions.recordSampleApplied({
    mode,
    rgb,
    message: result.summary,
    projectId,
    previousLevels: null,
    previousAdjustment: currentAdjustment,
  });
  return { mode, message: result.summary, nextAdjustment };
}

export function undoLastToneEyedropperSample(params: {
  readonly setLevels: (next: LevelsState, projectId?: string | null) => void;
  readonly applyMasterAdjustment: (next: ColorAdjustmentDto) => unknown;
}): boolean {
  const last = getPhotoCompareEyedropperState().lastSample;
  if (!last) return false;
  if (last.previousLevels) {
    params.setLevels(last.previousLevels, last.projectId);
  }
  if (last.previousAdjustment) {
    void params.applyMasterAdjustment(last.previousAdjustment);
  }
  photoCompareEyedropperActions.clearLastSample("スポイト補正を元に戻しました");
  return true;
}
