import { useSyncExternalStore } from "react";
import {
  adoptCutVersion,
  type CreateCutReviewAnnotationInput,
  type CutReviewAnnotation,
  type CutReviewAnnotationPatch,
  type CutReviewAnnotationStatus,
  type CutReviewJumpTarget,
  type CutVersionStatus,
  type CutVersionTake,
  cloneCutReviewAnnotation,
  createCutReviewAnnotation,
  createDefaultReviewAnnotations,
  createDefaultSharedReferenceMaster,
  type RegisterCutVersionInput,
  registerCutVersionTake,
  removeCutReviewAnnotation,
  resolveAnnotationJumpTarget,
  rollbackCutToVersion,
  type StoryboardSharedReferenceMaster,
  updateCutReviewAnnotation,
  updateCutVersionStatus,
} from "./cutReviewEngine";
import {
  addStoryboardCut,
  type CreateStoryboardCutInput,
  clearCutFinalMedia,
  cloneStoryboardCut,
  computeStoryboardTimelineLayout,
  createDefaultStoryboardCuts,
  createNextCutCode,
  moveStoryboardCutByDelta,
  normalizeStoryboardDocument,
  nudgeStoryboardCutDuration,
  type ReplaceCutFinalMediaInput,
  removeStoryboardCut,
  reorderStoryboardCuts,
  replaceCutWithFinalMedia,
  type StoryboardCut,
  type StoryboardCutPatch,
  type StoryboardDocumentSnapshot,
  type StoryboardStoryContext,
  toggleCutMediaSource,
  updateStoryboardCut,
  updateStoryboardCutDuration,
} from "./storyboardEngine";

export interface StoryboardHistoryStep {
  readonly label: string;
  readonly cuts: StoryboardCut[];
  readonly selectedCutId: string | null;
  readonly annotations: CutReviewAnnotation[];
  readonly sharedReferenceMaster: StoryboardSharedReferenceMaster;
}

export interface StoryboardProjectSession {
  readonly projectId: string;
  readonly cuts: StoryboardCut[];
  readonly selectedCutId: string | null;
  readonly annotations: CutReviewAnnotation[];
  readonly sharedReferenceMaster: StoryboardSharedReferenceMaster;
  readonly playheadMs: number;
  readonly isPlaying: boolean;
  readonly loopPlayback: boolean;
  readonly lastSyncedAtIso: string | null;
  readonly statusMessage: string;
  readonly past: StoryboardHistoryStep[];
  readonly future: StoryboardHistoryStep[];
  readonly revision: number;
}

export interface StoryboardStoreState {
  readonly activeProjectId: string;
  readonly session: StoryboardProjectSession;
}

const DEFAULT_PROJECT_KEY = "__default__";
const STORAGE_KEY_PREFIX = "shitateya.storyboard.v1.";
const MAX_HISTORY_DEPTH = 80;

type Listener = () => void;

const listeners = new Set<Listener>();
const sessionsByProject = new Map<string, StoryboardProjectSession>();
let activeProjectId = DEFAULT_PROJECT_KEY;
let cachedState: StoryboardStoreState | null = null;

function normalizeProjectKey(projectId?: string | null): string {
  const trimmed = projectId?.trim();
  return trimmed ? trimmed : DEFAULT_PROJECT_KEY;
}

function getStorageKey(projectKey: string): string {
  return `${STORAGE_KEY_PREFIX}${projectKey}`;
}

function readPersistedDocument(projectKey: string): StoryboardDocumentSnapshot | null {
  if (typeof globalThis === "undefined") return null;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return null;
  try {
    const raw = storage.getItem(getStorageKey(projectKey));
    if (!raw) return null;
    return normalizeStoryboardDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedDocument(session: StoryboardProjectSession): void {
  if (typeof globalThis === "undefined") return;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return;
  try {
    const payload: StoryboardDocumentSnapshot = {
      version: 1,
      cuts: session.cuts.map(cloneStoryboardCut),
      selectedCutId: session.selectedCutId,
      lastSyncedAtIso: session.lastSyncedAtIso,
      annotations: session.annotations.map(cloneCutReviewAnnotation),
      sharedReferenceMaster: { ...session.sharedReferenceMaster },
    };
    storage.setItem(getStorageKey(session.projectId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private-mode errors safely.
  }
}

function removePersistedDocument(projectKey: string): void {
  if (typeof globalThis === "undefined") return;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return;
  try {
    storage.removeItem(getStorageKey(projectKey));
  } catch {
    // Ignore storage errors safely.
  }
}

function createSessionForProject(projectKey: string, fromStorage = true): StoryboardProjectSession {
  const persisted = fromStorage ? readPersistedDocument(projectKey) : null;
  const cuts = persisted ? persisted.cuts : createDefaultStoryboardCuts();
  const annotations = persisted
    ? (persisted.annotations ?? []).map(cloneCutReviewAnnotation)
    : createDefaultReviewAnnotations(cuts);
  const sharedReferenceMaster = persisted?.sharedReferenceMaster
    ? { ...persisted.sharedReferenceMaster }
    : createDefaultSharedReferenceMaster();
  const selectedCutId =
    persisted?.selectedCutId && cuts.some((c) => c.cutId === persisted.selectedCutId)
      ? persisted.selectedCutId
      : (cuts[0]?.cutId ?? null);

  return {
    projectId: projectKey,
    cuts,
    selectedCutId,
    annotations,
    sharedReferenceMaster,
    playheadMs: 0,
    isPlaying: false,
    loopPlayback: true,
    lastSyncedAtIso: persisted?.lastSyncedAtIso ?? null,
    statusMessage: persisted
      ? `絵コンテを復元しました（${cuts.length} カット）`
      : `絵コンテ準備完了（${cuts.length} カット）`,
    past: [],
    future: [],
    revision: 0,
  };
}

function ensureSession(projectId?: string | null): StoryboardProjectSession {
  const key = normalizeProjectKey(projectId ?? activeProjectId);
  let session = sessionsByProject.get(key);
  if (!session) {
    session = createSessionForProject(key, true);
    sessionsByProject.set(key, session);
  }
  return session;
}

function emit(): void {
  cachedState = {
    activeProjectId,
    session: ensureSession(activeProjectId),
  };
  for (const listener of listeners) {
    listener();
  }
}

function commitSessionMutation(
  projectId: string | null | undefined,
  label: string,
  updater: (prev: StoryboardProjectSession) => {
    cuts: StoryboardCut[];
    selectedCutId?: string | null;
    annotations?: CutReviewAnnotation[];
    sharedReferenceMaster?: StoryboardSharedReferenceMaster;
    statusMessage?: string;
    recordHistory?: boolean;
    lastSyncedAtIso?: string | null;
  } | null,
): StoryboardProjectSession {
  const key = normalizeProjectKey(projectId ?? activeProjectId);
  const prev = ensureSession(key);
  const patch = updater(prev);
  if (!patch) return prev;

  const nextCuts = patch.cuts.map(cloneStoryboardCut);
  const nextAnnotations = (patch.annotations ?? prev.annotations).map(cloneCutReviewAnnotation);
  const nextSharedMaster = patch.sharedReferenceMaster
    ? { ...patch.sharedReferenceMaster }
    : { ...prev.sharedReferenceMaster };
  const nextSelected =
    patch.selectedCutId !== undefined
      ? patch.selectedCutId
      : prev.selectedCutId && nextCuts.some((c) => c.cutId === prev.selectedCutId)
        ? prev.selectedCutId
        : (nextCuts[0]?.cutId ?? null);

  const layout = computeStoryboardTimelineLayout(nextCuts);
  const clampedPlayheadMs = Math.max(0, Math.min(layout.totalDurationMs, prev.playheadMs));
  const shouldRecordHistory = patch.recordHistory !== false;

  const nextPast = shouldRecordHistory
    ? [
        ...prev.past.slice(-(MAX_HISTORY_DEPTH - 1)),
        {
          label,
          cuts: prev.cuts.map(cloneStoryboardCut),
          selectedCutId: prev.selectedCutId,
          annotations: prev.annotations.map(cloneCutReviewAnnotation),
          sharedReferenceMaster: { ...prev.sharedReferenceMaster },
        },
      ]
    : prev.past;

  const nextSession: StoryboardProjectSession = {
    ...prev,
    cuts: nextCuts,
    selectedCutId: nextSelected,
    annotations: nextAnnotations,
    sharedReferenceMaster: nextSharedMaster,
    playheadMs: clampedPlayheadMs,
    lastSyncedAtIso:
      patch.lastSyncedAtIso !== undefined ? patch.lastSyncedAtIso : prev.lastSyncedAtIso,
    statusMessage: patch.statusMessage ?? label,
    past: nextPast,
    future: shouldRecordHistory ? [] : prev.future,
    revision: prev.revision + 1,
  };

  sessionsByProject.set(key, nextSession);
  writePersistedDocument(nextSession);
  emit();
  return nextSession;
}

function updateEphemeralSession(
  projectId: string | null | undefined,
  updater: (prev: StoryboardProjectSession) => StoryboardProjectSession,
): StoryboardProjectSession {
  const key = normalizeProjectKey(projectId ?? activeProjectId);
  const prev = ensureSession(key);
  const next = updater(prev);
  if (next === prev) return prev;
  sessionsByProject.set(key, next);
  emit();
  return next;
}

export function subscribeStoryboard(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStoryboardState(): StoryboardStoreState {
  if (!cachedState || cachedState.activeProjectId !== activeProjectId) {
    cachedState = {
      activeProjectId,
      session: ensureSession(activeProjectId),
    };
  }
  return cachedState;
}

export function getStoryboardSession(projectId?: string | null): StoryboardProjectSession {
  return ensureSession(projectId);
}

export function useStoryboardState(): StoryboardStoreState {
  return useSyncExternalStore(subscribeStoryboard, getStoryboardState, getStoryboardState);
}

export const storyboardActions = {
  setActiveProject(projectId?: string | null): StoryboardProjectSession {
    const nextKey = normalizeProjectKey(projectId);
    const changed = nextKey !== activeProjectId;
    activeProjectId = nextKey;
    const session = ensureSession(nextKey);
    if (changed) {
      emit();
    }
    return session;
  },

  selectCut(cutId: string | null, options?: { seekToCutStart?: boolean }): void {
    updateEphemeralSession(activeProjectId, (prev) => {
      if (cutId && !prev.cuts.some((c) => c.cutId === cutId)) return prev;
      let nextPlayheadMs = prev.playheadMs;
      if (cutId && options?.seekToCutStart) {
        const layout = computeStoryboardTimelineLayout(prev.cuts);
        const entry = layout.entries.find((e) => e.cut.cutId === cutId);
        if (entry) nextPlayheadMs = entry.startMs;
      }
      return {
        ...prev,
        selectedCutId: cutId,
        playheadMs: nextPlayheadMs,
      };
    });
  },

  addCut(input: CreateStoryboardCutInput = {}, insertIndex?: number): StoryboardCut {
    let created: StoryboardCut | null = null;
    commitSessionMutation(activeProjectId, "絵コンテカットを追加", (prev) => {
      const { cuts, addedCut } = addStoryboardCut(prev.cuts, input, insertIndex);
      created = addedCut;
      return {
        cuts,
        selectedCutId: addedCut.cutId,
        statusMessage: `カット ${addedCut.cutCode}「${addedCut.title}」を追加しました`,
      };
    });
    return created ?? ensureSession(activeProjectId).cuts[0];
  },

  /**
   * Picture-first cut creation: lets directors start directly from an image/sketch
   * without any script or worldbuilding entry (`storyContext: null`).
   */
  addPictureFirstCut(params?: {
    title?: string;
    roughBoardUrl?: string;
    roughBoardName?: string;
    durationMs?: number;
  }): StoryboardCut {
    const prev = ensureSession(activeProjectId);
    const nextCode = createNextCutCode(prev.cuts);
    return storyboardActions.addCut({
      cutCode: nextCode,
      title: params?.title?.trim() || `新規カット ${nextCode}`,
      roughBoardUrl: params?.roughBoardUrl,
      roughBoardName: params?.roughBoardName,
      durationMs: params?.durationMs ?? 4_000,
      storyContext: null,
    });
  },

  duplicateCut(cutId: string): StoryboardCut | null {
    let duplicated: StoryboardCut | null = null;
    commitSessionMutation(activeProjectId, "カットを複製", (prev) => {
      const idx = prev.cuts.findIndex((c) => c.cutId === cutId);
      if (idx < 0) return null;
      const source = prev.cuts[idx];
      const nextCode = createNextCutCode(prev.cuts);
      const { cuts, addedCut } = addStoryboardCut(
        prev.cuts,
        {
          cutCode: nextCode,
          title: `${source.title} (複製)`,
          durationMs: source.durationMs,
          roughBoardUrl: source.roughBoardUrl,
          roughBoardName: source.roughBoardName,
          finalMediaPath: source.finalMediaPath,
          finalMediaName: source.finalMediaName,
          finalMediaAssetId: source.finalMediaAssetId,
          useFinalMedia: source.useFinalMedia,
          dialogue: source.dialogue,
          directionNotes: source.directionNotes,
          audioAttachment: source.audioAttachment ? { ...source.audioAttachment } : null,
          storyContext: source.storyContext
            ? {
                ...source.storyContext,
                characters: source.storyContext.characters.map((ch) => ({ ...ch })),
              }
            : null,
        },
        idx + 1,
      );
      duplicated = addedCut;
      return {
        cuts,
        selectedCutId: addedCut.cutId,
        statusMessage: `カット ${source.cutCode} を ${addedCut.cutCode} として複製しました`,
      };
    });
    return duplicated;
  },

  removeCut(cutId: string): void {
    commitSessionMutation(activeProjectId, "カットを削除", (prev) => {
      const idx = prev.cuts.findIndex((c) => c.cutId === cutId);
      if (idx < 0) return null;
      const target = prev.cuts[idx];
      const nextCuts = removeStoryboardCut(prev.cuts, cutId);
      const nextSelected =
        nextCuts[Math.min(idx, nextCuts.length - 1)]?.cutId ?? nextCuts[0]?.cutId ?? null;
      return {
        cuts: nextCuts,
        selectedCutId: nextSelected,
        statusMessage: `カット ${target.cutCode} を削除しました`,
      };
    });
  },

  reorderCut(fromIndex: number, toIndex: number): void {
    commitSessionMutation(activeProjectId, "カット順を並べ替え", (prev) => {
      if (fromIndex === toIndex) return null;
      const moved = prev.cuts[fromIndex];
      if (!moved) return null;
      const nextCuts = reorderStoryboardCuts(prev.cuts, fromIndex, toIndex);
      return {
        cuts: nextCuts,
        selectedCutId: moved.cutId,
        statusMessage: `${moved.cutCode} を #${toIndex + 1} 番目へ移動しました（指示・音声・物語時点を保持）`,
      };
    });
  },

  moveCut(cutId: string, delta: number): void {
    commitSessionMutation(activeProjectId, "カット順を移動", (prev) => {
      const fromIndex = prev.cuts.findIndex((c) => c.cutId === cutId);
      if (fromIndex < 0) return null;
      const targetIndex = Math.max(0, Math.min(prev.cuts.length - 1, fromIndex + delta));
      if (targetIndex === fromIndex) return null;
      const moved = prev.cuts[fromIndex];
      const nextCuts = moveStoryboardCutByDelta(prev.cuts, cutId, delta);
      return {
        cuts: nextCuts,
        selectedCutId: cutId,
        statusMessage: `${moved.cutCode} を #${targetIndex + 1} 番目へ移動しました`,
      };
    });
  },

  updateCut(cutId: string, patch: StoryboardCutPatch, label = "カット内容を編集"): void {
    commitSessionMutation(activeProjectId, label, (prev) => {
      if (!prev.cuts.some((c) => c.cutId === cutId)) return null;
      const nextCuts = updateStoryboardCut(prev.cuts, cutId, patch);
      return {
        cuts: nextCuts,
        statusMessage: label,
      };
    });
  },

  setCutDuration(cutId: string, durationMs: number): void {
    commitSessionMutation(activeProjectId, "カット尺を変更", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = updateStoryboardCutDuration(prev.cuts, cutId, durationMs);
      const updated = nextCuts.find((c) => c.cutId === cutId);
      const layout = computeStoryboardTimelineLayout(nextCuts);
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} の尺を ${((updated?.durationMs ?? durationMs) / 1000).toFixed(1)}秒へ変更（合計 ${(layout.totalDurationMs / 1000).toFixed(1)}秒）`,
      };
    });
  },

  nudgeCutDuration(cutId: string, deltaMs: number): void {
    commitSessionMutation(activeProjectId, "カット尺を微調整", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = nudgeStoryboardCutDuration(prev.cuts, cutId, deltaMs);
      const updated = nextCuts.find((c) => c.cutId === cutId);
      const layout = computeStoryboardTimelineLayout(nextCuts);
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} の尺を ${((updated?.durationMs ?? target.durationMs) / 1000).toFixed(1)}秒へ更新（合計 ${(layout.totalDurationMs / 1000).toFixed(1)}秒）`,
      };
    });
  },

  setCutRoughBoard(cutId: string, roughBoardUrl: string, roughBoardName: string): void {
    commitSessionMutation(activeProjectId, "仮絵コンテ画像を更新", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = updateStoryboardCut(prev.cuts, cutId, {
        roughBoardUrl,
        roughBoardName,
        versions: target.versions.map((v) =>
          v.versionId === target.activeVersionId && !v.isFinalMedia
            ? { ...v, mediaUrl: roughBoardUrl, mediaName: roughBoardName }
            : v,
        ),
      });
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} の仮絵を「${roughBoardName}」へ更新しました`,
      };
    });
  },

  registerCutVersion(cutId: string, input: RegisterCutVersionInput): CutVersionTake | null {
    let created: CutVersionTake | null = null;
    commitSessionMutation(activeProjectId, "カットの新版を登録", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const { cuts, addedVersion } = registerCutVersionTake(prev.cuts, cutId, input);
      if (!addedVersion) return null;
      created = addedVersion;
      return {
        cuts,
        selectedCutId: cutId,
        statusMessage: `${target.cutCode} に新版 ${addedVersion.versionLabel}「${addedVersion.title}」を登録しました`,
      };
    });
    return created;
  },

  adoptCutVersion(
    cutId: string,
    versionId: string,
    options?: { markApproved?: boolean; restoreReferenceContext?: boolean },
  ): void {
    commitSessionMutation(activeProjectId, "カットの採用版を切替", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      const take = target?.versions.find((v) => v.versionId === versionId);
      if (!target || !take) return null;
      const nextCuts = adoptCutVersion(prev.cuts, cutId, versionId, options);
      return {
        cuts: nextCuts,
        selectedCutId: cutId,
        statusMessage: `${target.cutCode} の採用版を ${take.versionLabel}（${take.referenceSnapshot.settingVersionLabel}）へ切り替えました（他カット・共通最新版は変更なし）`,
      };
    });
  },

  rollbackCutVersion(cutId: string, targetVersionId: string, rollbackNote?: string): void {
    commitSessionMutation(activeProjectId, "選択カットのみ前版へ差し戻し", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      const take = target?.versions.find((v) => v.versionId === targetVersionId);
      if (!target || !take) return null;
      const nextCuts = rollbackCutToVersion(prev.cuts, cutId, targetVersionId, rollbackNote);
      return {
        cuts: nextCuts,
        selectedCutId: cutId,
        statusMessage: `${target.cutCode} のみ ${take.versionLabel}（当時の絵・${take.referenceSnapshot.settingVersionLabel}・${take.referenceSnapshot.scriptVersionLabel}）へ差し戻しました（他カット・共通最新版は保持）`,
      };
    });
  },

  setCutVersionStatus(cutId: string, versionId: string, status: CutVersionStatus): void {
    commitSessionMutation(activeProjectId, "カット版の確認状況を更新", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = updateCutVersionStatus(prev.cuts, cutId, versionId, status);
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} の版ステータスを更新しました`,
      };
    });
  },

  updateSharedReferenceMaster(patch: Partial<StoryboardSharedReferenceMaster>): void {
    commitSessionMutation(activeProjectId, "作品共通の最新設定・脚本版を更新", (prev) => ({
      cuts: prev.cuts,
      sharedReferenceMaster: {
        ...prev.sharedReferenceMaster,
        ...patch,
        updatedAt: patch.updatedAt ?? new Date().toISOString(),
      },
      statusMessage: "作品共通の最新設定・脚本マスターを更新しました",
    }));
  },

  addReviewAnnotation(input: CreateCutReviewAnnotationInput): CutReviewAnnotation | null {
    let created: CutReviewAnnotation | null = null;
    commitSessionMutation(activeProjectId, "修正指示を登録", (prev) => {
      const targetCut = prev.cuts.find((c) => c.cutId === input.cutId);
      if (!targetCut) return null;
      const ann = createCutReviewAnnotation(input);
      created = ann;
      return {
        cuts: prev.cuts,
        annotations: [...prev.annotations, ann],
        selectedCutId: targetCut.cutId,
        statusMessage: `${targetCut.cutCode}（${ann.localFrameIndex}f）へ修正指示を登録しました（担当: ${ann.assignee}）`,
      };
    });
    return created;
  },

  updateReviewAnnotation(annotationId: string, patch: CutReviewAnnotationPatch): void {
    commitSessionMutation(activeProjectId, "修正指示を更新", (prev) => {
      if (!prev.annotations.some((a) => a.annotationId === annotationId)) return null;
      return {
        cuts: prev.cuts,
        annotations: updateCutReviewAnnotation(prev.annotations, annotationId, patch),
        statusMessage: "修正指示を更新しました",
      };
    });
  },

  setReviewAnnotationStatus(annotationId: string, status: CutReviewAnnotationStatus): void {
    storyboardActions.updateReviewAnnotation(annotationId, { status });
  },

  removeReviewAnnotation(annotationId: string): void {
    commitSessionMutation(activeProjectId, "修正指示を削除", (prev) => {
      if (!prev.annotations.some((a) => a.annotationId === annotationId)) return null;
      return {
        cuts: prev.cuts,
        annotations: removeCutReviewAnnotation(prev.annotations, annotationId),
        statusMessage: "修正指示を削除しました",
      };
    });
  },

  jumpToReviewAnnotation(annotationId: string, fps = 30): CutReviewJumpTarget | null {
    const prev = ensureSession(activeProjectId);
    const ann = prev.annotations.find((a) => a.annotationId === annotationId);
    if (!ann) return null;
    const target = resolveAnnotationJumpTarget(ann, prev.cuts, fps);
    if (!target) return null;

    updateEphemeralSession(activeProjectId, (current) => ({
      ...current,
      selectedCutId: target.cutId,
      playheadMs: target.globalTimeMs,
      statusMessage:
        target.visibility.state === "out_of_range"
          ? `${target.cutCode}（上映 #${target.screeningOrder}）へ移動しましたが、対象コマ ${target.localFrameIndex}f は短縮により範囲外です`
          : `${target.cutCode}（上映 #${target.screeningOrder}）の ${target.localFrameIndex}f へ移動しました`,
    }));

    return target;
  },

  replaceWithFinalMedia(cutId: string, media: ReplaceCutFinalMediaInput): void {
    commitSessionMutation(activeProjectId, "仮絵を完成素材へ差し替え", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = replaceCutWithFinalMedia(prev.cuts, cutId, media);
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} を完成素材「${media.name}」へ差し替えました（順序・尺・指示を保持）`,
      };
    });
  },

  toggleCutFinalMedia(cutId: string, useFinal?: boolean): void {
    commitSessionMutation(activeProjectId, "仮絵/本番素材表示を切替", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target?.finalMediaPath) return null;
      const nextCuts = toggleCutMediaSource(prev.cuts, cutId, useFinal);
      const updated = nextCuts.find((c) => c.cutId === cutId);
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} を「${updated?.useFinalMedia ? "本番素材" : "仮絵（ラフ）"}」表示へ切り替えました`,
      };
    });
  },

  clearFinalMedia(cutId: string): void {
    commitSessionMutation(activeProjectId, "完成素材割り当てを解除", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = clearCutFinalMedia(prev.cuts, cutId);
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} を仮絵表示へ戻しました`,
      };
    });
  },

  updateCutStoryContext(cutId: string, storyContext: StoryboardStoryContext | null): void {
    commitSessionMutation(activeProjectId, "脚本・設定参照を更新", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = updateStoryboardCut(prev.cuts, cutId, { storyContext });
      return {
        cuts: nextCuts,
        statusMessage: storyContext
          ? `${target.cutCode} の脚本・設定参照を更新しました`
          : `${target.cutCode} の脚本参照を解除しました（絵のみモード）`,
      };
    });
  },

  markTimelineSynced(
    linksByCutId: Record<
      string,
      {
        linkedTimelineClipId?: string;
        linkedSubtitleCueId?: string;
        linkedAudioClipId?: string;
      }
    >,
    syncedAtIso: string,
    summaryMessage?: string,
  ): void {
    commitSessionMutation(activeProjectId, "本編タイムラインへ反映", (prev) => {
      const nextCuts = prev.cuts.map((cut) => {
        const link = linksByCutId[cut.cutId];
        if (!link) return cloneStoryboardCut(cut);
        return {
          ...cloneStoryboardCut(cut),
          linkedTimelineClipId: link.linkedTimelineClipId,
          linkedSubtitleCueId: link.linkedSubtitleCueId,
          linkedAudioClipId: link.linkedAudioClipId,
        };
      });
      return {
        cuts: nextCuts,
        lastSyncedAtIso: syncedAtIso,
        recordHistory: false,
        statusMessage:
          summaryMessage ?? `本編タイムラインへ ${nextCuts.length} カットを反映しました`,
      };
    });
  },

  setPlayheadMs(timeMs: number): void {
    updateEphemeralSession(activeProjectId, (prev) => {
      const layout = computeStoryboardTimelineLayout(prev.cuts);
      const clamped = Math.max(
        0,
        Math.min(layout.totalDurationMs, Number.isFinite(timeMs) ? Math.round(timeMs) : 0),
      );
      if (clamped === prev.playheadMs) return prev;
      return {
        ...prev,
        playheadMs: clamped,
      };
    });
  },

  stepCut(delta: -1 | 1): void {
    updateEphemeralSession(activeProjectId, (prev) => {
      const layout = computeStoryboardTimelineLayout(prev.cuts);
      if (layout.entries.length === 0) return prev;
      let currentIdx = layout.entries.findIndex(
        (entry) => prev.playheadMs >= entry.startMs && prev.playheadMs < entry.endMs,
      );
      if (currentIdx < 0) currentIdx = layout.entries.length - 1;
      const nextIdx = Math.max(0, Math.min(layout.entries.length - 1, currentIdx + delta));
      const target = layout.entries[nextIdx];
      return {
        ...prev,
        playheadMs: target.startMs,
        selectedCutId: target.cut.cutId,
      };
    });
  },

  setIsPlaying(isPlaying: boolean): void {
    updateEphemeralSession(activeProjectId, (prev) => {
      if (prev.isPlaying === isPlaying) return prev;
      const layout = computeStoryboardTimelineLayout(prev.cuts);
      const restartFromZero =
        isPlaying && layout.totalDurationMs > 0 && prev.playheadMs >= layout.totalDurationMs;
      return {
        ...prev,
        isPlaying,
        playheadMs: restartFromZero ? 0 : prev.playheadMs,
      };
    });
  },

  togglePlayback(): void {
    const prev = ensureSession(activeProjectId);
    storyboardActions.setIsPlaying(!prev.isPlaying);
  },

  setLoopPlayback(loopPlayback: boolean): void {
    updateEphemeralSession(activeProjectId, (prev) => ({
      ...prev,
      loopPlayback,
    }));
  },

  undo(): boolean {
    const key = normalizeProjectKey(activeProjectId);
    const prev = ensureSession(key);
    if (prev.past.length === 0) return false;
    const step = prev.past[prev.past.length - 1];
    const nextPast = prev.past.slice(0, -1);
    const nextFuture: StoryboardHistoryStep[] = [
      ...prev.future.slice(-(MAX_HISTORY_DEPTH - 1)),
      {
        label: step.label,
        cuts: prev.cuts.map(cloneStoryboardCut),
        selectedCutId: prev.selectedCutId,
        annotations: prev.annotations.map(cloneCutReviewAnnotation),
        sharedReferenceMaster: { ...prev.sharedReferenceMaster },
      },
    ];
    const layout = computeStoryboardTimelineLayout(step.cuts);
    const nextSession: StoryboardProjectSession = {
      ...prev,
      cuts: step.cuts.map(cloneStoryboardCut),
      selectedCutId: step.selectedCutId,
      annotations: step.annotations.map(cloneCutReviewAnnotation),
      sharedReferenceMaster: { ...step.sharedReferenceMaster },
      playheadMs: Math.min(prev.playheadMs, layout.totalDurationMs),
      past: nextPast,
      future: nextFuture,
      statusMessage: `元に戻しました: ${step.label}`,
      revision: prev.revision + 1,
    };
    sessionsByProject.set(key, nextSession);
    writePersistedDocument(nextSession);
    emit();
    return true;
  },

  redo(): boolean {
    const key = normalizeProjectKey(activeProjectId);
    const prev = ensureSession(key);
    if (prev.future.length === 0) return false;
    const step = prev.future[prev.future.length - 1];
    const nextFuture = prev.future.slice(0, -1);
    const nextPast: StoryboardHistoryStep[] = [
      ...prev.past.slice(-(MAX_HISTORY_DEPTH - 1)),
      {
        label: step.label,
        cuts: prev.cuts.map(cloneStoryboardCut),
        selectedCutId: prev.selectedCutId,
        annotations: prev.annotations.map(cloneCutReviewAnnotation),
        sharedReferenceMaster: { ...prev.sharedReferenceMaster },
      },
    ];
    const layout = computeStoryboardTimelineLayout(step.cuts);
    const nextSession: StoryboardProjectSession = {
      ...prev,
      cuts: step.cuts.map(cloneStoryboardCut),
      selectedCutId: step.selectedCutId,
      annotations: step.annotations.map(cloneCutReviewAnnotation),
      sharedReferenceMaster: { ...step.sharedReferenceMaster },
      playheadMs: Math.min(prev.playheadMs, layout.totalDurationMs),
      past: nextPast,
      future: nextFuture,
      statusMessage: `やり直しました: ${step.label}`,
      revision: prev.revision + 1,
    };
    sessionsByProject.set(key, nextSession);
    writePersistedDocument(nextSession);
    emit();
    return true;
  },

  exportDocument(projectId?: string | null): StoryboardDocumentSnapshot {
    const session = ensureSession(projectId);
    return {
      version: 1,
      cuts: session.cuts.map(cloneStoryboardCut),
      selectedCutId: session.selectedCutId,
      lastSyncedAtIso: session.lastSyncedAtIso,
      annotations: session.annotations.map(cloneCutReviewAnnotation),
      sharedReferenceMaster: { ...session.sharedReferenceMaster },
    };
  },

  importDocument(
    raw: unknown,
    projectId?: string | null,
    options?: { recordHistory?: boolean },
  ): boolean {
    const normalized = normalizeStoryboardDocument(raw);
    if (!normalized) return false;
    commitSessionMutation(projectId, "絵コンテ状態を読み込み", () => ({
      cuts: normalized.cuts,
      selectedCutId: normalized.selectedCutId,
      annotations: normalized.annotations ?? [],
      sharedReferenceMaster:
        normalized.sharedReferenceMaster ?? createDefaultSharedReferenceMaster(),
      lastSyncedAtIso: normalized.lastSyncedAtIso,
      recordHistory: options?.recordHistory ?? false,
      statusMessage: `絵コンテを読み込みました（${normalized.cuts.length} カット）`,
    }));
    return true;
  },

  /**
   * Simulates page/project reload by clearing in-memory cache for this project
   * and re-hydrating from persisted localStorage.
   */
  reloadFromStorage(projectId?: string | null): StoryboardProjectSession {
    const key = normalizeProjectKey(projectId ?? activeProjectId);
    sessionsByProject.delete(key);
    const restored = createSessionForProject(key, true);
    sessionsByProject.set(key, restored);
    if (key === activeProjectId) {
      emit();
    }
    return restored;
  },

  resetProject(projectId?: string | null): StoryboardProjectSession {
    const key = normalizeProjectKey(projectId ?? activeProjectId);
    removePersistedDocument(key);
    const fresh = createSessionForProject(key, false);
    sessionsByProject.set(key, fresh);
    writePersistedDocument(fresh);
    if (key === activeProjectId) {
      emit();
    }
    return fresh;
  },

  resetAllForTests(): void {
    for (const key of sessionsByProject.keys()) {
      removePersistedDocument(key);
    }
    sessionsByProject.clear();
    removePersistedDocument(DEFAULT_PROJECT_KEY);
    activeProjectId = DEFAULT_PROJECT_KEY;
    cachedState = null;
    emit();
  },
};
