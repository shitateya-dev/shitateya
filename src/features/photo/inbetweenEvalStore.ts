/**
 * 前後原画参照の中割り補間・評価ワークスペース用の独立ストア（Issue #502）。
 *
 * - 既存の決定済み原画ストア（onionSkinStore）から候補層を完全分離し、
 *   候補の生成・手直し・採否操作が決定済み原画や止め区間を書き換えない構造を保つ。
 * - 設定版（#509）は bibleVersionStore を読み取り専用で参照する。
 */

import { useSyncExternalStore } from "react";
import { getBibleVersionState } from "../bible/bibleVersionStore";
import {
  applyCandidateFrameEdit,
  type BibleVersionBindingOverride,
  createDefaultInbetweenProjectState,
  createLicensedInbetweenScene,
  type InbetweenCompareMode,
  type InbetweenCostumeVariant,
  type InbetweenDecisionStatus,
  type InbetweenGuardResult,
  type InbetweenManualAdjustment,
  type InbetweenMotionKind,
  type InbetweenPlaybackFps,
  type InbetweenProjectState,
  resetCandidateFrameEdit,
  setCandidateFrameDecision,
} from "./inbetweenEvalEngine";

export const PHOTO_INBETWEEN_EVAL_STORAGE_KEY = "shitateya.photo.inbetweenEval.v1";
const DEFAULT_PROJECT_SCOPE = "__default__";

export interface InbetweenEvalStoreState {
  readonly byProject: Readonly<Record<string, InbetweenProjectState>>;
  readonly playing: boolean;
  readonly studioModalOpen: boolean;
  readonly lastNotice: {
    readonly tone: "info" | "success" | "warning";
    readonly messageJa: string;
  } | null;
}

export function normalizeInbetweenProjectScope(projectId?: string | null): string {
  return projectId && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PROJECT_SCOPE;
}

/**
 * 既存の設定版ストア（#509）から読み取り専用で採用版ラベル・承認固定状態を取得する。
 * bibleVersionStore への書き込みは一切行わない。
 */
export function readAdoptedBibleVersionBinding(
  costume: InbetweenCostumeVariant,
): BibleVersionBindingOverride | undefined {
  try {
    const bibleState = getBibleVersionState();
    const adoptions = bibleState.document.adoptions;
    if (!adoptions || adoptions.length === 0) return undefined;
    const preferred =
      costume === "flashback"
        ? (adoptions.find((a) => a.pinned || a.approved) ?? adoptions[0])
        : (adoptions.find((a) => !a.pinned) ?? adoptions[adoptions.length - 1]);
    if (!preferred) return undefined;
    const revisions = bibleState.document.revisionsByEntry[preferred.entryId] ?? [];
    const rev = revisions.find((r) => r.versionId === preferred.adoptedVersionId);
    const versionTag = rev?.label ?? `v${preferred.adoptedVersionNumber}`;
    const pinSuffix = preferred.pinned ? "（承認済み固定）" : "（選択採用）";
    return {
      bibleEntryTitleJa: rev?.snapshot.title ?? preferred.scopeTitle,
      adoptedBibleVersionLabel: `${versionTag}${pinSuffix}`,
      bibleVersionPinned: preferred.pinned,
    };
  } catch {
    return undefined;
  }
}

function createInitialProjectState(): InbetweenProjectState {
  return createDefaultInbetweenProjectState({
    flashback: readAdoptedBibleVersionBinding("flashback"),
    present: readAdoptedBibleVersionBinding("present"),
  });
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

function isValidProjectState(raw: unknown): raw is InbetweenProjectState {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  const scenes = obj.scenes as Record<string, unknown> | undefined;
  if (!scenes || typeof scenes !== "object") return false;
  return Boolean(scenes.turnaround && scenes.occlusion && scenes.hold_acting);
}

function readAllFromStorage(): Record<string, InbetweenProjectState> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(PHOTO_INBETWEEN_EVAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, InbetweenProjectState> = {};
    for (const [scope, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (isValidProjectState(val)) {
        out[scope] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllToStorage(byProject: Readonly<Record<string, InbetweenProjectState>>): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(PHOTO_INBETWEEN_EVAL_STORAGE_KEY, JSON.stringify(byProject));
  } catch {
    // 容量超過時はメモリ状態を維持する
  }
}

const DEFAULT_PROJECT_STATE: InbetweenProjectState = createInitialProjectState();

let state: InbetweenEvalStoreState = {
  byProject: readAllFromStorage(),
  playing: false,
  studioModalOpen: false,
  lastNotice: null,
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getInbetweenEvalState(): InbetweenEvalStoreState {
  return state;
}

export function subscribeInbetweenEvalState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useInbetweenEvalState(): InbetweenEvalStoreState {
  return useSyncExternalStore(
    subscribeInbetweenEvalState,
    getInbetweenEvalState,
    getInbetweenEvalState,
  );
}

export function resolveProjectInbetweenEval(
  storeState: InbetweenEvalStoreState,
  projectId?: string | null,
): InbetweenProjectState {
  const scope = normalizeInbetweenProjectScope(projectId);
  return storeState.byProject[scope] ?? DEFAULT_PROJECT_STATE;
}

function updateProject(
  projectId: string | null | undefined,
  updater: (prev: InbetweenProjectState) => InbetweenProjectState,
  notice?: InbetweenEvalStoreState["lastNotice"],
): InbetweenProjectState {
  const scope = normalizeInbetweenProjectScope(projectId);
  const prev = state.byProject[scope] ?? createInitialProjectState();
  const next = updater(prev);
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

export const inbetweenEvalActions = {
  hydrateFromStorage(): void {
    state = {
      byProject: readAllFromStorage(),
      playing: false,
      studioModalOpen: false,
      lastNotice: null,
    };
    emit();
  },

  resetAllForTest(clearStorage = false): void {
    if (clearStorage) {
      getStorage()?.removeItem(PHOTO_INBETWEEN_EVAL_STORAGE_KEY);
    }
    state = {
      byProject: {},
      playing: false,
      studioModalOpen: false,
      lastNotice: null,
    };
    emit();
  },

  setStudioModalOpen(open: boolean): void {
    if (state.studioModalOpen === open) return;
    state = { ...state, studioModalOpen: open };
    emit();
  },

  setPlaying(playing: boolean): void {
    if (state.playing === playing) return;
    state = { ...state, playing };
    emit();
  },

  togglePlaying(): void {
    this.setPlaying(!state.playing);
  },

  selectMotionKind(motionKind: InbetweenMotionKind, projectId?: string | null): void {
    updateProject(projectId, (prev) => {
      const targetScene = prev.scenes[motionKind];
      const firstIssueIdx = targetScene.frames.findIndex(
        (f) => f.role === "inbetween" && (f.candidate?.currentAnomalies.length ?? 0) > 0,
      );
      const firstInbetweenIdx = targetScene.frames.findIndex((f) => f.role === "inbetween");
      return {
        ...prev,
        activeMotionKind: motionKind,
        currentFrameIndex: firstIssueIdx >= 0 ? firstIssueIdx : Math.max(0, firstInbetweenIdx),
      };
    });
  },

  setCurrentFrameIndex(frameIndex: number, projectId?: string | null): void {
    updateProject(projectId, (prev) => {
      const activeScene = prev.scenes[prev.activeMotionKind];
      const clamped = Math.max(0, Math.min(activeScene.frames.length - 1, Math.floor(frameIndex)));
      return {
        ...prev,
        currentFrameIndex: clamped,
      };
    });
  },

  stepFrame(delta: number, projectId?: string | null): void {
    updateProject(projectId, (prev) => {
      const activeScene = prev.scenes[prev.activeMotionKind];
      const len = activeScene.frames.length;
      const nextIdx = (((prev.currentFrameIndex + delta) % len) + len) % len;
      return {
        ...prev,
        currentFrameIndex: nextIdx,
      };
    });
  },

  jumpToNextAnomalyFrame(projectId?: string | null): number | null {
    const prev = resolveProjectInbetweenEval(state, projectId);
    const activeScene = prev.scenes[prev.activeMotionKind];
    const len = activeScene.frames.length;
    for (let offset = 1; offset <= len; offset += 1) {
      const idx = (prev.currentFrameIndex + offset) % len;
      const frame = activeScene.frames[idx];
      if (frame?.candidate?.currentAnomalies.some((a) => !a.resolved)) {
        this.setCurrentFrameIndex(idx, projectId);
        return idx;
      }
    }
    return null;
  },

  setFps(fps: InbetweenPlaybackFps, projectId?: string | null): void {
    updateProject(projectId, (prev) => ({ ...prev, fps }));
  },

  setCompareMode(compareMode: InbetweenCompareMode, projectId?: string | null): void {
    updateProject(projectId, (prev) => ({ ...prev, compareMode }));
  },

  setSplitPercent(splitPercent: number, projectId?: string | null): void {
    const clamped = Math.max(5, Math.min(95, Math.round(splitPercent)));
    updateProject(projectId, (prev) => ({ ...prev, splitPercent: clamped }));
  },

  setShowAnomalyOverlay(show: boolean, projectId?: string | null): void {
    updateProject(projectId, (prev) => ({ ...prev, showAnomalyOverlay: show }));
  },

  editCandidateFrame(
    frameIndex: number,
    patch: Partial<InbetweenManualAdjustment>,
    projectId?: string | null,
    options?: { readonly motionKind?: InbetweenMotionKind; readonly addedRepairMinutes?: number },
  ): InbetweenGuardResult {
    const scope = normalizeInbetweenProjectScope(projectId);
    const prev = state.byProject[scope] ?? createInitialProjectState();
    const targetMotion = options?.motionKind ?? prev.activeMotionKind;
    const targetScene = prev.scenes[targetMotion];
    const result = applyCandidateFrameEdit(targetScene, frameIndex, patch, {
      addedRepairMinutes: options?.addedRepairMinutes,
    });

    if (!result.ok) {
      state = {
        ...state,
        lastNotice: { tone: "warning", messageJa: result.messageJa },
      };
      emit();
      return result;
    }

    updateProject(
      projectId,
      (curr) => ({
        ...curr,
        scenes: {
          ...curr.scenes,
          [targetMotion]: result.scene,
        },
      }),
      { tone: "success", messageJa: result.messageJa },
    );
    return result;
  },

  resetCandidateEdit(
    frameIndex: number,
    projectId?: string | null,
    motionKind?: InbetweenMotionKind,
  ): InbetweenGuardResult {
    const scope = normalizeInbetweenProjectScope(projectId);
    const prev = state.byProject[scope] ?? createInitialProjectState();
    const targetMotion = motionKind ?? prev.activeMotionKind;
    const result = resetCandidateFrameEdit(prev.scenes[targetMotion], frameIndex);
    if (!result.ok) {
      state = { ...state, lastNotice: { tone: "warning", messageJa: result.messageJa } };
      emit();
      return result;
    }
    updateProject(
      projectId,
      (curr) => ({
        ...curr,
        scenes: {
          ...curr.scenes,
          [targetMotion]: result.scene,
        },
      }),
      { tone: "info", messageJa: result.messageJa },
    );
    return result;
  },

  setFrameDecision(
    frameIndex: number,
    decision: InbetweenDecisionStatus,
    projectId?: string | null,
    motionKind?: InbetweenMotionKind,
  ): InbetweenGuardResult {
    const scope = normalizeInbetweenProjectScope(projectId);
    const prev = state.byProject[scope] ?? createInitialProjectState();
    const targetMotion = motionKind ?? prev.activeMotionKind;
    const result = setCandidateFrameDecision(prev.scenes[targetMotion], frameIndex, decision);
    if (!result.ok) {
      state = { ...state, lastNotice: { tone: "warning", messageJa: result.messageJa } };
      emit();
      return result;
    }
    updateProject(
      projectId,
      (curr) => ({
        ...curr,
        scenes: {
          ...curr.scenes,
          [targetMotion]: result.scene,
        },
      }),
      { tone: "success", messageJa: result.messageJa },
    );
    return result;
  },

  updateTimingRecord(
    patch: Partial<{ handDrawnMinutes: number; reviewMinutes: number; repairMinutes: number }>,
    projectId?: string | null,
    motionKind?: InbetweenMotionKind,
  ): void {
    updateProject(projectId, (prev) => {
      const targetMotion = motionKind ?? prev.activeMotionKind;
      const sc = prev.scenes[targetMotion];
      return {
        ...prev,
        scenes: {
          ...prev.scenes,
          [targetMotion]: {
            ...sc,
            timing: {
              handDrawnMinutes:
                typeof patch.handDrawnMinutes === "number" &&
                Number.isFinite(patch.handDrawnMinutes)
                  ? Math.max(1, Math.round(patch.handDrawnMinutes * 10) / 10)
                  : sc.timing.handDrawnMinutes,
              reviewMinutes:
                typeof patch.reviewMinutes === "number" && Number.isFinite(patch.reviewMinutes)
                  ? Math.max(0, Math.round(patch.reviewMinutes * 10) / 10)
                  : sc.timing.reviewMinutes,
              repairMinutes:
                typeof patch.repairMinutes === "number" && Number.isFinite(patch.repairMinutes)
                  ? Math.max(0, Math.round(patch.repairMinutes * 10) / 10)
                  : sc.timing.repairMinutes,
            },
          },
        },
      };
    });
  },

  switchSceneCostume(
    costume: InbetweenCostumeVariant,
    projectId?: string | null,
    motionKind?: InbetweenMotionKind,
    bibleOverride?: BibleVersionBindingOverride,
  ): void {
    const resolvedBible = bibleOverride ?? readAdoptedBibleVersionBinding(costume);
    updateProject(
      projectId,
      (prev) => {
        const targetMotion = motionKind ?? prev.activeMotionKind;
        const rebuilt = createLicensedInbetweenScene(targetMotion, costume, resolvedBible);
        return {
          ...prev,
          scenes: {
            ...prev.scenes,
            [targetMotion]: rebuilt,
          },
        };
      },
      {
        tone: "info",
        messageJa:
          costume === "flashback"
            ? "回想衣装と承認済み設定版へ固定切替し、中割り候補を再評価しました（衣装取り違え 0 件）。"
            : "現在衣装と現在パート設定版へ固定切替し、中割り候補を再評価しました（衣装取り違え 0 件）。",
      },
    );
  },

  resetActiveScene(projectId?: string | null): void {
    updateProject(
      projectId,
      (prev) => {
        const target = prev.activeMotionKind;
        const costume = prev.scenes[target].costumeBinding.adoptedCostume;
        return {
          ...prev,
          scenes: {
            ...prev.scenes,
            [target]: createLicensedInbetweenScene(
              target,
              costume,
              readAdoptedBibleVersionBinding(costume),
            ),
          },
        };
      },
      { tone: "info", messageJa: "現在の評価シーンを初期状態へ戻しました。" },
    );
  },

  clearNotice(): void {
    if (!state.lastNotice) return;
    state = { ...state, lastNotice: null };
    emit();
  },
};
