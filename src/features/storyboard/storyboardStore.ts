import { useSyncExternalStore } from "react";
import type { WorldBibleEntry } from "../bible/worldBibleEngine";
import {
  adoptCutVersion,
  appendCutReviewReply,
  type CreateCutReviewAnnotationInput,
  type CutReviewAnnotation,
  type CutReviewAnnotationPatch,
  type CutReviewAnnotationStatus,
  type CutReviewJumpTarget,
  type CutReviewReply,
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
  updateCutReviewInstruction,
  updateCutVersionStatus,
} from "./cutReviewEngine";
import {
  type ApplyScriptUpdatesResult,
  applySelectedScriptUpdatesToCuts,
  autoBindScriptToWorldBible,
  bindScriptSceneCharacter,
  bindScriptSceneLocation,
  cloneScriptDocument,
  createCutInputFromScriptBeats,
  createDefaultScriptDocument,
  linkScriptBeatsToCut,
  parseJapaneseScriptText,
  type ResolvedCutScriptSource,
  resolveCutScriptSource,
  reviseScriptDocumentFromText,
  type ScriptCutApplyDecision,
  type ScriptDocument,
  unlinkScriptBeatFromCut,
  updateScriptBeatText,
  updateScriptSceneMeta,
} from "./scriptStoryboardEngine";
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

export interface StoryboardHighlightedScriptTarget {
  readonly sceneId: string;
  readonly beatIds: readonly string[];
  readonly cutId?: string;
}

export interface StoryboardHistoryStep {
  readonly label: string;
  readonly cuts: StoryboardCut[];
  readonly selectedCutId: string | null;
  readonly annotations: CutReviewAnnotation[];
  readonly sharedReferenceMaster: StoryboardSharedReferenceMaster;
  readonly scriptDocument: ScriptDocument | null;
}

export interface StoryboardProjectSession {
  readonly projectId: string;
  readonly cuts: StoryboardCut[];
  readonly selectedCutId: string | null;
  readonly annotations: CutReviewAnnotation[];
  readonly sharedReferenceMaster: StoryboardSharedReferenceMaster;
  readonly scriptDocument: ScriptDocument | null;
  readonly highlightedScriptTarget: StoryboardHighlightedScriptTarget | null;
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
      scriptDocument: session.scriptDocument ? cloneScriptDocument(session.scriptDocument) : null,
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
  const scriptDocument =
    persisted?.scriptDocument !== undefined
      ? persisted.scriptDocument
        ? cloneScriptDocument(persisted.scriptDocument)
        : null
      : createDefaultScriptDocument();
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
    scriptDocument,
    highlightedScriptTarget: null,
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
    scriptDocument?: ScriptDocument | null;
    highlightedScriptTarget?: StoryboardHighlightedScriptTarget | null;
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
  const nextScriptDocument =
    patch.scriptDocument !== undefined
      ? patch.scriptDocument
        ? cloneScriptDocument(patch.scriptDocument)
        : null
      : prev.scriptDocument
        ? cloneScriptDocument(prev.scriptDocument)
        : null;
  const nextHighlightedScriptTarget =
    patch.highlightedScriptTarget !== undefined
      ? patch.highlightedScriptTarget
      : prev.highlightedScriptTarget;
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
          scriptDocument: prev.scriptDocument ? cloneScriptDocument(prev.scriptDocument) : null,
        },
      ]
    : prev.past;

  const nextSession: StoryboardProjectSession = {
    ...prev,
    cuts: nextCuts,
    selectedCutId: nextSelected,
    annotations: nextAnnotations,
    sharedReferenceMaster: nextSharedMaster,
    scriptDocument: nextScriptDocument,
    highlightedScriptTarget: nextHighlightedScriptTarget,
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
    if (!input.instruction.trim()) return null;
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

  editReviewAnnotationInstruction(annotationId: string, nextInstruction: string): boolean {
    let ok = false;
    commitSessionMutation(activeProjectId, "修正指示文面を編集", (prev) => {
      const res = updateCutReviewInstruction(prev.annotations, annotationId, nextInstruction);
      if (!res.updated) return null;
      ok = true;
      return {
        cuts: prev.cuts,
        annotations: res.annotations,
        statusMessage: "修正指示の文面を更新しました",
      };
    });
    return ok;
  },

  addReviewAnnotationReply(
    annotationId: string,
    author: string,
    body: string,
  ): CutReviewReply | null {
    let added: CutReviewReply | null = null;
    commitSessionMutation(activeProjectId, "修正指示へ返信を追記", (prev) => {
      const res = appendCutReviewReply(prev.annotations, annotationId, { author, body });
      if (!res.added) return null;
      added = res.added;
      return {
        cuts: prev.cuts,
        annotations: res.annotations,
        statusMessage: `修正指示へ返信を追記しました（${res.added.author}）`,
      };
    });
    return added;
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

  importScriptFromText(
    rawText: string,
    options?: {
      title?: string;
      bibleEntries?: readonly WorldBibleEntry[];
      replaceExisting?: boolean;
    },
  ): ScriptDocument | null {
    if (!rawText.trim()) return null;
    let nextDoc: ScriptDocument | null = null;
    commitSessionMutation(activeProjectId, "脚本を取り込み", (prev) => {
      const shouldReplace = options?.replaceExisting === true || !prev.scriptDocument;
      const parsed = shouldReplace
        ? parseJapaneseScriptText(rawText, {
            title: options?.title ?? prev.scriptDocument?.title ?? "本編脚本",
            revisionNumber: 1,
            bibleEntries: options?.bibleEntries,
          })
        : reviseScriptDocumentFromText(prev.scriptDocument, rawText, {
            title: options?.title,
            bibleEntries: options?.bibleEntries,
          });
      nextDoc = parsed;
      const beatCount = parsed.scenes.reduce((sum, s) => sum + s.beats.length, 0);
      return {
        cuts: prev.cuts,
        scriptDocument: parsed,
        highlightedScriptTarget: null,
        sharedReferenceMaster: {
          ...prev.sharedReferenceMaster,
          latestScriptVersionLabel: `脚本 rev.${parsed.revisionNumber}`,
          latestScriptSummary: `${parsed.title}（${parsed.scenes.length}場面・${beatCount}ビート）`,
          updatedAt: parsed.updatedAtIso,
        },
        statusMessage: shouldReplace
          ? `脚本「${parsed.title}」を取り込みました（rev.${parsed.revisionNumber} · ${parsed.scenes.length}場面 / ${beatCount}ビート）`
          : `脚本を rev.${parsed.revisionNumber} へ改訂保存しました（${parsed.scenes.length}場面 / ${beatCount}ビート）`,
      };
    });
    return nextDoc;
  },

  reviseScriptFromText(
    rawText: string,
    options?: {
      title?: string;
      bibleEntries?: readonly WorldBibleEntry[];
    },
  ): ScriptDocument | null {
    return storyboardActions.importScriptFromText(rawText, {
      ...options,
      replaceExisting: false,
    });
  },

  editScriptBeatText(
    sceneId: string,
    beatId: string,
    nextText: string,
    options?: { speakerName?: string },
  ): ScriptDocument | null {
    if (!nextText.trim()) return null;
    let updated: ScriptDocument | null = null;
    commitSessionMutation(activeProjectId, "脚本のセリフ・ト書きを改訂", (prev) => {
      if (!prev.scriptDocument) return null;
      const nextDoc = updateScriptBeatText(prev.scriptDocument, sceneId, beatId, nextText, options);
      updated = nextDoc;
      return {
        cuts: prev.cuts,
        scriptDocument: nextDoc,
        sharedReferenceMaster: {
          ...prev.sharedReferenceMaster,
          latestScriptVersionLabel: `脚本 rev.${nextDoc.revisionNumber}`,
          updatedAt: nextDoc.updatedAtIso,
        },
        statusMessage: `脚本を rev.${nextDoc.revisionNumber} へ改訂しました（影響カットを差分確認できます）`,
      };
    });
    return updated;
  },

  editScriptSceneMeta(
    sceneId: string,
    patch: { locationName?: string; timeOfDay?: string; heading?: string },
  ): ScriptDocument | null {
    let updated: ScriptDocument | null = null;
    commitSessionMutation(activeProjectId, "脚本の場面設定（場所・時間帯）を改訂", (prev) => {
      if (!prev.scriptDocument) return null;
      const nextDoc = updateScriptSceneMeta(prev.scriptDocument, sceneId, patch);
      updated = nextDoc;
      return {
        cuts: prev.cuts,
        scriptDocument: nextDoc,
        sharedReferenceMaster: {
          ...prev.sharedReferenceMaster,
          latestScriptVersionLabel: `脚本 rev.${nextDoc.revisionNumber}`,
          updatedAt: nextDoc.updatedAtIso,
        },
        statusMessage: `場面の場所・時間帯を rev.${nextDoc.revisionNumber} へ改訂しました`,
      };
    });
    return updated;
  },

  bindScriptLocation(sceneId: string, bibleEntryId?: string): void {
    commitSessionMutation(activeProjectId, "脚本の場所を設定資料へ紐づけ", (prev) => {
      if (!prev.scriptDocument) return null;
      const nextDoc = bindScriptSceneLocation(prev.scriptDocument, sceneId, bibleEntryId);
      return {
        cuts: prev.cuts,
        scriptDocument: nextDoc,
        statusMessage: bibleEntryId
          ? "場面の場所を既存の設定資料へ結び付けました"
          : "場面の場所と設定資料の紐づけを解除しました",
      };
    });
  },

  bindScriptCharacter(sceneId: string, speakerName: string, bibleEntryId?: string): void {
    commitSessionMutation(activeProjectId, "脚本の登場人物を設定資料へ紐づけ", (prev) => {
      if (!prev.scriptDocument) return null;
      const nextDoc = bindScriptSceneCharacter(
        prev.scriptDocument,
        sceneId,
        speakerName,
        bibleEntryId,
      );
      return {
        cuts: prev.cuts,
        scriptDocument: nextDoc,
        statusMessage: bibleEntryId
          ? `「${speakerName}」を既存の設定資料へ結び付けました`
          : `「${speakerName}」の設定資料紐づけを解除しました`,
      };
    });
  },

  autoBindScriptToBible(bibleEntries: readonly WorldBibleEntry[]): void {
    if (bibleEntries.length === 0) return;
    commitSessionMutation(activeProjectId, "脚本を既存設定資料へ自動紐づけ", (prev) => {
      if (!prev.scriptDocument) return null;
      const nextDoc = autoBindScriptToWorldBible(prev.scriptDocument, bibleEntries);
      return {
        cuts: prev.cuts,
        scriptDocument: nextDoc,
        statusMessage: "脚本の場所・登場人物を既存の設定資料へ自動照合しました",
      };
    });
  },

  assignScriptBeatsToNewCut(
    sceneId: string,
    beatIds: readonly string[],
    options?: {
      bibleEntries?: readonly WorldBibleEntry[];
      cutCode?: string;
      title?: string;
      durationMs?: number;
      directionNotes?: string;
    },
  ): StoryboardCut | null {
    let created: StoryboardCut | null = null;
    commitSessionMutation(activeProjectId, "脚本ビートから新規カットを作成", (prev) => {
      if (!prev.scriptDocument) return null;
      const cutInput = createCutInputFromScriptBeats(
        prev.scriptDocument,
        sceneId,
        beatIds,
        options,
      );
      if (!cutInput) return null;
      const { cuts, addedCut } = addStoryboardCut(prev.cuts, cutInput);
      created = addedCut;
      return {
        cuts,
        selectedCutId: addedCut.cutId,
        statusMessage: `脚本から新規カット ${addedCut.cutCode}「${addedCut.title}」を割り当てました`,
      };
    });
    return created;
  },

  assignScriptBeatsToExistingCut(
    cutId: string,
    sceneId: string,
    beatIds: readonly string[],
    options?: {
      bibleEntries?: readonly WorldBibleEntry[];
      mode?: "replace" | "append";
    },
  ): void {
    commitSessionMutation(activeProjectId, "脚本ビートを既存カットへ割当", (prev) => {
      if (!prev.scriptDocument) return null;
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target) return null;
      const nextCuts = linkScriptBeatsToCut(
        prev.scriptDocument,
        prev.cuts,
        cutId,
        sceneId,
        beatIds,
        options,
      );
      return {
        cuts: nextCuts,
        selectedCutId: cutId,
        statusMessage: `${target.cutCode} へ脚本ビート（${beatIds.length}件）を割り当てました`,
      };
    });
  },

  unassignScriptBeatFromCut(cutId: string, beatId: string): void {
    commitSessionMutation(activeProjectId, "カットの脚本ビート割当を解除", (prev) => {
      const target = prev.cuts.find((c) => c.cutId === cutId);
      if (!target?.scriptLink) return null;
      const nextCuts = unlinkScriptBeatFromCut(prev.cuts, cutId, beatId);
      return {
        cuts: nextCuts,
        statusMessage: `${target.cutCode} の脚本割当を解除しました`,
      };
    });
  },

  setCutDialogueApproved(cutId: string, approved: boolean): void {
    commitSessionMutation(
      activeProjectId,
      approved ? "カットのセリフを承認保護" : "カットのセリフ承認保護を解除",
      (prev) => {
        const target = prev.cuts.find((c) => c.cutId === cutId);
        if (!target?.scriptLink) return null;
        const nextCuts = updateStoryboardCut(prev.cuts, cutId, {
          scriptLink: {
            ...target.scriptLink,
            dialogueApproved: approved,
          },
        });
        return {
          cuts: nextCuts,
          statusMessage: approved
            ? `${target.cutCode} のセリフを承認済み保護に設定しました`
            : `${target.cutCode} のセリフ承認保護を解除しました`,
        };
      },
    );
  },

  applyScriptRevisionDecisions(
    decisions: readonly ScriptCutApplyDecision[],
    bibleEntries: readonly WorldBibleEntry[] = [],
  ): ApplyScriptUpdatesResult {
    let result: ApplyScriptUpdatesResult = {
      cuts: ensureSession(activeProjectId).cuts,
      appliedCutIds: [],
      rejectedCutIds: [],
      skippedProtectedCutIds: [],
    };
    commitSessionMutation(activeProjectId, "脚本改訂の採否をカットへ反映", (prev) => {
      if (!prev.scriptDocument) return null;
      const applied = applySelectedScriptUpdatesToCuts(
        prev.scriptDocument,
        prev.cuts,
        decisions,
        bibleEntries,
      );
      result = applied;
      if (
        applied.appliedCutIds.length === 0 &&
        applied.rejectedCutIds.length === 0 &&
        applied.skippedProtectedCutIds.length === 0
      ) {
        return null;
      }
      const parts: string[] = [];
      if (applied.appliedCutIds.length > 0) {
        parts.push(`${applied.appliedCutIds.length}カットへ反映`);
      }
      if (applied.rejectedCutIds.length > 0) {
        parts.push(`${applied.rejectedCutIds.length}カットを見送り（現状維持）`);
      }
      if (applied.skippedProtectedCutIds.length > 0) {
        parts.push(`${applied.skippedProtectedCutIds.length}カットを承認保護でスキップ`);
      }
      return {
        cuts: applied.cuts,
        statusMessage: `脚本改訂の採否を確定しました（${parts.join("・")}／独自演出指示は保持）`,
      };
    });
    return result;
  },

  jumpToCutScriptSource(cutId: string): ResolvedCutScriptSource | null {
    const prev = ensureSession(activeProjectId);
    const cut = prev.cuts.find((c) => c.cutId === cutId);
    if (!cut) return null;
    const resolved = resolveCutScriptSource(cut, prev.scriptDocument);
    if (!resolved) return null;

    updateEphemeralSession(activeProjectId, (current) => ({
      ...current,
      selectedCutId: cutId,
      highlightedScriptTarget: {
        sceneId: resolved.sceneId,
        beatIds: resolved.beats.map((b) => b.beatId),
        cutId,
      },
      statusMessage: resolved.isAvailable
        ? `${cut.cutCode} の出典（${resolved.scene?.sceneCode ?? resolved.sceneId} / ${resolved.beats.length}ビート）を表示しています`
        : `${cut.cutCode} に紐づく脚本出典が見つかりません`,
    }));

    return resolved;
  },

  clearHighlightedScriptTarget(): void {
    updateEphemeralSession(activeProjectId, (current) => {
      if (!current.highlightedScriptTarget) return current;
      return {
        ...current,
        highlightedScriptTarget: null,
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
        scriptDocument: prev.scriptDocument ? cloneScriptDocument(prev.scriptDocument) : null,
      },
    ];
    const layout = computeStoryboardTimelineLayout(step.cuts);
    const nextSession: StoryboardProjectSession = {
      ...prev,
      cuts: step.cuts.map(cloneStoryboardCut),
      selectedCutId: step.selectedCutId,
      annotations: step.annotations.map(cloneCutReviewAnnotation),
      sharedReferenceMaster: { ...step.sharedReferenceMaster },
      scriptDocument: step.scriptDocument ? cloneScriptDocument(step.scriptDocument) : null,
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
        scriptDocument: prev.scriptDocument ? cloneScriptDocument(prev.scriptDocument) : null,
      },
    ];
    const layout = computeStoryboardTimelineLayout(step.cuts);
    const nextSession: StoryboardProjectSession = {
      ...prev,
      cuts: step.cuts.map(cloneStoryboardCut),
      selectedCutId: step.selectedCutId,
      annotations: step.annotations.map(cloneCutReviewAnnotation),
      sharedReferenceMaster: { ...step.sharedReferenceMaster },
      scriptDocument: step.scriptDocument ? cloneScriptDocument(step.scriptDocument) : null,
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
      scriptDocument: session.scriptDocument ? cloneScriptDocument(session.scriptDocument) : null,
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
      scriptDocument:
        normalized.scriptDocument !== undefined
          ? normalized.scriptDocument
          : createDefaultScriptDocument(),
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
