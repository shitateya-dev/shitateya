/**
 * 切り絵ボーン・重み付きメッシュ変形評価の独立永続化ストア（Issue #501）。
 *
 * - 既存の編集レイヤーストア（photoProStore / onionSkinStore）から完全分離し、
 *   評価中の変形・姿勢保存・場面再利用・衣装違い比較が既存編集を一切書き換えない。
 * - プロジェクト単位で localStorage へ自動永続化し、再読込後も全評価状態を復元する。
 */

import { useSyncExternalStore } from "react";
import {
  adjustCostumeComparisonSlot,
  applySavedPoseToCostume,
  applySavedPoseToScene,
  BONE_MOTION_PRESETS,
  type BoneCompareViewMode,
  type BoneCostumeId,
  type BoneDeformMethod,
  type BoneDeformProjectState,
  type BoneGuardResult,
  type BoneMethodTimingInput,
  type BoneMethodVerdict,
  type BoneMotionPresetId,
  clampJointAngles,
  createDefaultBoneDeformProjectState,
  editSceneIndependently,
  guardOverwriteSavedPose,
  type JointAngles,
  saveAdoptedPose,
} from "./boneDeformEvalEngine";

export const PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY = "shitateya.photo.boneDeformEval.v1";
const DEFAULT_PROJECT_SCOPE = "__default__";

export interface BoneDeformEvalStoreState {
  readonly byProject: Readonly<Record<string, BoneDeformProjectState>>;
  readonly studioModalOpen: boolean;
  readonly playingMotionLoop: boolean;
  readonly lastNotice: {
    readonly tone: "info" | "success" | "warning";
    readonly messageJa: string;
  } | null;
}

export function normalizeBoneDeformProjectScope(projectId?: string | null): string {
  return projectId && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PROJECT_SCOPE;
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isValidBoneProjectState(raw: unknown): raw is BoneDeformProjectState {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  const catalog = obj.costumeCatalog as Record<string, unknown> | undefined;
  const slots = obj.costumeSlots as Record<string, unknown> | undefined;
  return Boolean(
    obj.baseArtwork &&
      catalog?.standard_jacket &&
      catalog.long_coat &&
      catalog.short_sleeve &&
      slots?.standard_jacket &&
      slots.long_coat &&
      slots.short_sleeve &&
      Array.isArray(obj.savedPoses) &&
      Array.isArray(obj.scenes),
  );
}

function readAllFromStorage(): Record<string, BoneDeformProjectState> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, BoneDeformProjectState> = {};
    for (const [scope, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidBoneProjectState(value)) {
        out[scope] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllToStorage(byProject: Readonly<Record<string, BoneDeformProjectState>>): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY, JSON.stringify(byProject));
  } catch {
    // 容量超過時はメモリ状態を維持する
  }
}

const DEFAULT_PROJECT_STATE: BoneDeformProjectState = createDefaultBoneDeformProjectState();

let state: BoneDeformEvalStoreState = {
  byProject: readAllFromStorage(),
  studioModalOpen: false,
  playingMotionLoop: false,
  lastNotice: null,
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getBoneDeformEvalState(): BoneDeformEvalStoreState {
  return state;
}

export function subscribeBoneDeformEvalState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBoneDeformEvalState(): BoneDeformEvalStoreState {
  return useSyncExternalStore(
    subscribeBoneDeformEvalState,
    getBoneDeformEvalState,
    getBoneDeformEvalState,
  );
}

export function resolveProjectBoneDeformEval(
  storeState: BoneDeformEvalStoreState,
  projectId?: string | null,
): BoneDeformProjectState {
  const scope = normalizeBoneDeformProjectScope(projectId);
  return storeState.byProject[scope] ?? DEFAULT_PROJECT_STATE;
}

function updateProject(
  projectId: string | null | undefined,
  updater: (prev: BoneDeformProjectState) => BoneDeformProjectState,
  notice?: BoneDeformEvalStoreState["lastNotice"],
): BoneDeformProjectState {
  const scope = normalizeBoneDeformProjectScope(projectId);
  const existing = state.byProject[scope];
  const prev = existing ?? createDefaultBoneDeformProjectState();
  const next = updater(prev);
  if (next === prev && notice === undefined) {
    return prev;
  }
  const nextByProject = {
    ...state.byProject,
    [scope]: next,
  };
  state = {
    ...state,
    byProject: nextByProject,
    lastNotice: notice !== undefined ? notice : state.lastNotice,
  };
  writeAllToStorage(nextByProject);
  emit();
  return next;
}

export const boneDeformEvalActions = {
  hydrateFromStorage(): void {
    state = {
      byProject: readAllFromStorage(),
      studioModalOpen: false,
      playingMotionLoop: false,
      lastNotice: null,
    };
    emit();
  },

  resetAllForTest(clearStorage = false): void {
    if (clearStorage) {
      getStorage()?.removeItem(PHOTO_BONE_DEFORM_EVAL_STORAGE_KEY);
    }
    state = {
      byProject: {},
      studioModalOpen: false,
      playingMotionLoop: false,
      lastNotice: null,
    };
    emit();
  },

  setStudioModalOpen(open: boolean): void {
    if (state.studioModalOpen === open) return;
    state = {
      ...state,
      studioModalOpen: open,
      playingMotionLoop: open ? state.playingMotionLoop : false,
    };
    emit();
  },

  setPlayingMotionLoop(playing: boolean): void {
    if (state.playingMotionLoop === playing) return;
    state = { ...state, playingMotionLoop: playing };
    emit();
  },

  togglePlayingMotionLoop(): void {
    this.setPlayingMotionLoop(!state.playingMotionLoop);
  },

  setActiveMethod(method: BoneDeformMethod, projectId?: string | null): void {
    updateProject(projectId, (prev) =>
      prev.activeMethod === method ? prev : { ...prev, activeMethod: method },
    );
  },

  setCompareViewMode(mode: BoneCompareViewMode, projectId?: string | null): void {
    updateProject(projectId, (prev) =>
      prev.compareViewMode === mode ? prev : { ...prev, compareViewMode: mode },
    );
  },

  setSplitPercent(splitPercent: number, projectId?: string | null): void {
    const clamped = Math.max(10, Math.min(90, Math.round(splitPercent)));
    updateProject(projectId, (prev) =>
      prev.splitPercent === clamped ? prev : { ...prev, splitPercent: clamped },
    );
  },

  setOverlayOptions(
    patch: Partial<{
      showBoneOverlay: boolean;
      showMeshGrid: boolean;
      showDefectOverlay: boolean;
    }>,
    projectId?: string | null,
  ): void {
    updateProject(projectId, (prev) => {
      const nextBone = patch.showBoneOverlay ?? prev.showBoneOverlay;
      const nextMesh = patch.showMeshGrid ?? prev.showMeshGrid;
      const nextDefect = patch.showDefectOverlay ?? prev.showDefectOverlay;
      if (
        nextBone === prev.showBoneOverlay &&
        nextMesh === prev.showMeshGrid &&
        nextDefect === prev.showDefectOverlay
      ) {
        return prev;
      }
      return {
        ...prev,
        showBoneOverlay: nextBone,
        showMeshGrid: nextMesh,
        showDefectOverlay: nextDefect,
      };
    });
  },

  setLiveAngles(patch: Partial<JointAngles>, projectId?: string | null): void {
    updateProject(projectId, (prev) => {
      const nextAngles = clampJointAngles({
        shoulderDeg: patch.shoulderDeg ?? prev.liveAngles.shoulderDeg,
        elbowDeg: patch.elbowDeg ?? prev.liveAngles.elbowDeg,
        wristDeg: patch.wristDeg ?? prev.liveAngles.wristDeg,
      });
      if (
        nextAngles.shoulderDeg === prev.liveAngles.shoulderDeg &&
        nextAngles.elbowDeg === prev.liveAngles.elbowDeg &&
        nextAngles.wristDeg === prev.liveAngles.wristDeg
      ) {
        return prev;
      }
      return {
        ...prev,
        liveAngles: nextAngles,
        activeMotionPreset: "custom",
      };
    });
  },

  applyMotionPreset(presetId: BoneMotionPresetId, projectId?: string | null): void {
    const preset = BONE_MOTION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    updateProject(
      projectId,
      (prev) => ({
        ...prev,
        liveAngles: { ...preset.angles },
        activeMotionPreset: presetId,
      }),
      {
        tone: "info",
        messageJa: `動作「${preset.labelJa}」を適用しました（${preset.descriptionJa}）。`,
      },
    );
  },

  selectCostume(costumeId: BoneCostumeId, projectId?: string | null): void {
    updateProject(projectId, (prev) => ({ ...prev, activeCostumeId: costumeId }));
  },

  selectSceneIndex(sceneIndex: number, projectId?: string | null): void {
    updateProject(projectId, (prev) => ({
      ...prev,
      activeSceneIndex: Math.max(0, Math.min(prev.scenes.length - 1, Math.floor(sceneIndex))),
    }));
  },

  saveCurrentPose(
    nameJa: string,
    noteJa?: string,
    projectId?: string | null,
    anglesOverride?: JointAngles,
  ): BoneGuardResult {
    const scope = normalizeBoneDeformProjectScope(projectId);
    const prev = state.byProject[scope] ?? createDefaultBoneDeformProjectState();
    const result = saveAdoptedPose(prev, nameJa, noteJa, anglesOverride);
    if (!result.ok) {
      state = {
        ...state,
        lastNotice: { tone: "warning", messageJa: result.messageJa },
      };
      emit();
      return result;
    }
    updateProject(projectId, () => result.state, {
      tone: "success",
      messageJa: result.messageJa,
    });
    return result;
  },

  attemptOverwriteSavedPose(poseId: string, projectId?: string | null): BoneGuardResult {
    const scope = normalizeBoneDeformProjectScope(projectId);
    const prev = state.byProject[scope] ?? createDefaultBoneDeformProjectState();
    const result = guardOverwriteSavedPose(prev, poseId);
    state = {
      ...state,
      lastNotice: { tone: "warning", messageJa: result.messageJa },
    };
    emit();
    return result;
  },

  applyPoseToScene(poseId: string, sceneIndex: number, projectId?: string | null): BoneGuardResult {
    const scope = normalizeBoneDeformProjectScope(projectId);
    const prev = state.byProject[scope] ?? createDefaultBoneDeformProjectState();
    const result = applySavedPoseToScene(prev, poseId, sceneIndex);
    if (!result.ok) {
      state = { ...state, lastNotice: { tone: "warning", messageJa: result.messageJa } };
      emit();
      return result;
    }
    updateProject(projectId, () => result.state, {
      tone: "success",
      messageJa: result.messageJa,
    });
    return result;
  },

  editScenePose(
    sceneIndex: number,
    patch: {
      readonly angles?: Partial<JointAngles>;
      readonly sleeveCorrection?: number;
      readonly localNoteJa?: string;
    },
    projectId?: string | null,
  ): BoneGuardResult {
    const scope = normalizeBoneDeformProjectScope(projectId);
    const prev = state.byProject[scope] ?? createDefaultBoneDeformProjectState();
    const result = editSceneIndependently(prev, sceneIndex, patch);
    if (!result.ok) {
      state = { ...state, lastNotice: { tone: "warning", messageJa: result.messageJa } };
      emit();
      return result;
    }
    if (result.state === prev) {
      return result;
    }
    updateProject(projectId, () => result.state, {
      tone: "success",
      messageJa: result.messageJa,
    });
    return result;
  },

  applyPoseToCostume(
    poseId: string,
    costumeId: BoneCostumeId,
    projectId?: string | null,
  ): BoneGuardResult {
    const scope = normalizeBoneDeformProjectScope(projectId);
    const prev = state.byProject[scope] ?? createDefaultBoneDeformProjectState();
    const result = applySavedPoseToCostume(prev, poseId, costumeId);
    if (!result.ok) {
      state = { ...state, lastNotice: { tone: "warning", messageJa: result.messageJa } };
      emit();
      return result;
    }
    updateProject(projectId, () => result.state, {
      tone: "success",
      messageJa: result.messageJa,
    });
    return result;
  },

  adjustCostumeTrial(
    costumeId: BoneCostumeId,
    patch: {
      readonly trialPivotOffsetX?: number;
      readonly trialPivotOffsetY?: number;
      readonly sleeveCorrection?: number;
      readonly trialNoteJa?: string;
    },
    projectId?: string | null,
  ): BoneGuardResult {
    const scope = normalizeBoneDeformProjectScope(projectId);
    const prev = state.byProject[scope] ?? createDefaultBoneDeformProjectState();
    const result = adjustCostumeComparisonSlot(prev, costumeId, patch);
    if (!result.ok) {
      state = { ...state, lastNotice: { tone: "warning", messageJa: result.messageJa } };
      emit();
      return result;
    }
    if (result.state === prev) {
      return result;
    }
    updateProject(projectId, () => result.state, {
      tone: "success",
      messageJa: result.messageJa,
    });
    return result;
  },

  setSimulationReuseCount(count: number | null, projectId?: string | null): void {
    const normalized = count === null ? null : Math.max(1, Math.min(20, Math.round(count)));
    updateProject(projectId, (prev) =>
      prev.simulationReuseCount === normalized
        ? prev
        : { ...prev, simulationReuseCount: normalized },
    );
  },

  updateManualHandworkMinutes(minutes: number, projectId?: string | null): void {
    if (!Number.isFinite(minutes)) return;
    const normalized = Math.max(1, Math.round(minutes * 10) / 10);
    updateProject(projectId, (prev) =>
      prev.manualHandworkMinutesPerScene === normalized
        ? prev
        : { ...prev, manualHandworkMinutesPerScene: normalized },
    );
  },

  updateMethodTiming(
    method: BoneDeformMethod,
    patch: Partial<BoneMethodTimingInput>,
    projectId?: string | null,
  ): void {
    updateProject(projectId, (prev) => {
      const current = prev.methodTimings[method];
      return {
        ...prev,
        methodTimings: {
          ...prev.methodTimings,
          [method]: {
            initialSetupMinutes:
              typeof patch.initialSetupMinutes === "number" &&
              Number.isFinite(patch.initialSetupMinutes)
                ? Math.max(0, Math.round(patch.initialSetupMinutes * 10) / 10)
                : current.initialSetupMinutes,
            reusePerSceneMinutes:
              typeof patch.reusePerSceneMinutes === "number" &&
              Number.isFinite(patch.reusePerSceneMinutes)
                ? Math.max(0, Math.round(patch.reusePerSceneMinutes * 10) / 10)
                : current.reusePerSceneMinutes,
            repairPerSceneMinutes:
              typeof patch.repairPerSceneMinutes === "number" &&
              Number.isFinite(patch.repairPerSceneMinutes)
                ? Math.max(0, Math.round(patch.repairPerSceneMinutes * 10) / 10)
                : current.repairPerSceneMinutes,
          },
        },
      };
    });
  },

  setMethodDecision(
    method: BoneDeformMethod,
    patch: {
      readonly verdictOverride?: BoneMethodVerdict | null;
      readonly reasonOverrideJa?: string | null;
    },
    projectId?: string | null,
  ): void {
    updateProject(
      projectId,
      (prev) => {
        const curr = prev.methodDecisions[method];
        return {
          ...prev,
          methodDecisions: {
            ...prev.methodDecisions,
            [method]: {
              verdictOverride:
                patch.verdictOverride !== undefined ? patch.verdictOverride : curr.verdictOverride,
              reasonOverrideJa:
                patch.reasonOverrideJa !== undefined
                  ? patch.reasonOverrideJa
                  : curr.reasonOverrideJa,
            },
          },
        };
      },
      { tone: "info", messageJa: "方式の採否と理由を記録しました。" },
    );
  },

  resetProjectEvaluation(projectId?: string | null): void {
    updateProject(projectId, () => createDefaultBoneDeformProjectState(), {
      tone: "info",
      messageJa: "切り絵ボーン変形評価を初期状態へ戻しました。",
    });
  },

  clearNotice(): void {
    if (!state.lastNotice) return;
    state = { ...state, lastNotice: null };
    emit();
  },
};
