import { useSyncExternalStore } from "react";
import {
  type ApplyRevisionOptions,
  type ApplyRevisionResult,
  applyRevisionToSelectedScopes,
  type BibleEntryRevision,
  type BibleVersionDocument,
  type BibleVersionPresetKind,
  buildBibleVersionPreset,
  type CreateEntryRevisionInput,
  cloneBibleVersionDocument,
  createEmptyBibleVersionDocument,
  createEntryRevision,
  type DeleteRevisionResult,
  deleteRevisionGuarded,
  type EpisodeAdoptionRecord,
  ensureBaselineRevision,
  normalizeBibleVersionDocument,
  type RegisterAdoptionInput,
  type RollbackScopeOptions,
  type RollbackScopeResult,
  registerEpisodeAdoption,
  rollbackScopeToVersion,
  setAdoptionPinned,
} from "./bibleVersionEngine";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

/**
 * 作品単位の Undo/Redo 履歴とは完全に分離された「設定版・採用記録」専用ストレージ。
 * 編集履歴を消去しても各話の採用版・変更理由・旧版スナップショットは永続保持される。
 */
export const BIBLE_VERSIONS_STORAGE_KEY = "shitateya.bible_versions.v1";

export interface BibleVersionStoreState {
  readonly context: WorldBibleContext;
  readonly document: BibleVersionDocument;
  readonly statusMessage: string;
  readonly lastAlert: {
    readonly tone: "info" | "success" | "warning" | "danger";
    readonly message: string;
  } | null;
  readonly initialized: boolean;
  readonly revision: number;
}

type Listener = () => void;

const listeners = new Set<Listener>();

function createEmptyContext(): WorldBibleContext {
  return {
    projectId: null,
    projectTitle: null,
    seriesId: null,
    seriesTitle: null,
    sharedScopeId: undefined,
    episodeId: null,
    episodeTitle: null,
    episodeNumber: null,
  };
}

function createInitialState(): BibleVersionStoreState {
  return {
    context: createEmptyContext(),
    document: createEmptyBibleVersionDocument(),
    statusMessage: "設定の版履歴と各話の採用記録を管理できます",
    lastAlert: null,
    initialized: false,
    revision: 0,
  };
}

let state: BibleVersionStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): BibleVersionDocument | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(BIBLE_VERSIONS_STORAGE_KEY);
    if (!raw) return null;
    return normalizeBibleVersionDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedDocument(doc: BibleVersionDocument): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(BIBLE_VERSIONS_STORAGE_KEY, JSON.stringify(cloneBibleVersionDocument(doc)));
  } catch {
    // Ignore storage quota or private browsing errors safely.
  }
}

function removePersistedDocument(): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(BIBLE_VERSIONS_STORAGE_KEY);
  } catch {
    // Ignore storage errors safely.
  }
}

function commitDocument(
  nextDoc: BibleVersionDocument,
  statusMessage: string,
  lastAlert: BibleVersionStoreState["lastAlert"] = null,
): BibleVersionStoreState {
  state = {
    ...state,
    document: nextDoc,
    statusMessage,
    lastAlert,
    initialized: true,
    revision: state.revision + 1,
  };
  writePersistedDocument(state.document);
  emit();
  return state;
}

function sameContext(a: WorldBibleContext, b: WorldBibleContext): boolean {
  return (
    a.projectId === b.projectId &&
    a.projectTitle === b.projectTitle &&
    a.seriesId === b.seriesId &&
    a.seriesTitle === b.seriesTitle &&
    a.sharedScopeId === b.sharedScopeId &&
    a.episodeId === b.episodeId &&
    a.episodeTitle === b.episodeTitle &&
    a.episodeNumber === b.episodeNumber
  );
}

export function subscribeBibleVersions(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getBibleVersionState(): BibleVersionStoreState {
  return state;
}

export function useBibleVersionState(): BibleVersionStoreState {
  return useSyncExternalStore(subscribeBibleVersions, getBibleVersionState, getBibleVersionState);
}

export const bibleVersionActions = {
  syncContext(context: WorldBibleContext): BibleVersionStoreState {
    const normalized: WorldBibleContext = {
      projectId: context.projectId?.trim() || null,
      projectTitle: context.projectTitle?.trim() || null,
      seriesId: context.seriesId?.trim() || null,
      seriesTitle: context.seriesTitle?.trim() || null,
      sharedScopeId: context.sharedScopeId,
      episodeId: context.episodeId?.trim() || null,
      episodeTitle: context.episodeTitle?.trim() || null,
      episodeNumber: context.episodeNumber ?? null,
    };

    if (!state.initialized) {
      const persisted = readPersistedDocument();
      const document = persisted ?? createEmptyBibleVersionDocument();
      const revisionCount = Object.values(document.revisionsByEntry).reduce(
        (sum, list) => sum + list.length,
        0,
      );
      state = {
        ...state,
        context: normalized,
        document,
        initialized: true,
        statusMessage:
          revisionCount > 0
            ? `設定版 ${revisionCount} 版・採用記録 ${document.adoptions.length} 件を読み込みました`
            : "設定の版履歴と各話の採用記録を管理できます",
      };
      emit();
      return state;
    }

    if (sameContext(state.context, normalized)) {
      return state;
    }

    state = {
      ...state,
      context: normalized,
    };
    emit();
    return state;
  },

  ensureBaselineForEntry(
    entry: WorldBibleEntry,
    options?: {
      readonly versionId?: string;
      readonly changeReason?: string;
      readonly authorLabel?: string;
      readonly nowIso?: string;
    },
  ): BibleEntryRevision {
    const ensured = ensureBaselineRevision(state.document, entry, options);
    if (ensured.document !== state.document) {
      commitDocument(
        ensured.document,
        `「${entry.title}」の初版（${ensured.revision.label}）を記録しました`,
      );
    }
    return ensured.revision;
  },

  createRevision(entry: WorldBibleEntry, input: CreateEntryRevisionInput): BibleEntryRevision {
    const created = createEntryRevision(state.document, entry, input);
    commitDocument(
      created.document,
      `「${entry.title}」の新版 ${created.revision.label} を作成しました（採用済みの話・場面は未変更）`,
      {
        tone: "info",
        message: `新版 ${created.revision.label} を保存しました。変更点と影響先を確認してから反映する範囲を選んでください。`,
      },
    );
    return created.revision;
  },

  registerAdoption(input: RegisterAdoptionInput): EpisodeAdoptionRecord | null {
    const result = registerEpisodeAdoption(state.document, input);
    if (!result.record) {
      state = {
        ...state,
        lastAlert: {
          tone: "warning",
          message: "指定された版が見つからないため採用登録できませんでした。",
        },
      };
      emit();
      return null;
    }
    commitDocument(
      result.document,
      `「${result.record.scopeTitle}」を v${result.record.adoptedVersionNumber} で登録しました`,
    );
    return result.record;
  },

  setScopePinned(recordId: string, pinned: boolean, reason?: string): void {
    const target = state.document.adoptions.find((a) => a.recordId === recordId);
    if (!target) return;
    const nextDoc = setAdoptionPinned(state.document, recordId, pinned, reason);
    commitDocument(
      nextDoc,
      pinned
        ? `「${target.scopeTitle}」を承認済み固定（v${target.adoptedVersionNumber} 保護）にしました`
        : `「${target.scopeTitle}」の承認済み固定を解除しました`,
      {
        tone: pinned ? "info" : "warning",
        message: pinned
          ? `「${target.scopeTitle}」は v${target.adoptedVersionNumber} に固定保護されました。`
          : `「${target.scopeTitle}」の固定を解除しました。必要に応じて改訂対象に選べます。`,
      },
    );
  },

  applyRevisionToSelected(options: ApplyRevisionOptions): ApplyRevisionResult {
    const result = applyRevisionToSelectedScopes(state.document, options);
    const label = result.targetRevision?.label ?? "新版";
    if (result.appliedRecordIds.length > 0) {
      const skippedNotice =
        result.skippedPinnedRecordIds.length > 0
          ? `（承認済み固定 ${result.skippedPinnedRecordIds.length} 件は保護のため未変更）`
          : "";
      commitDocument(
        result.document,
        `選択した ${result.appliedRecordIds.length} 件へ ${label} を反映しました${skippedNotice}`,
        {
          tone: "success",
          message: `選択した ${result.appliedRecordIds.length} 件へ ${label} を反映しました。カット固有の例外はすべて保持されています${skippedNotice}。`,
        },
      );
    } else if (result.skippedPinnedRecordIds.length > 0) {
      state = {
        ...state,
        statusMessage: "承認済み固定の対象は保護されているため更新しませんでした",
        lastAlert: {
          tone: "warning",
          message:
            "選択対象は承認済み固定（保護ロック）のため更新を拒否しました。反映する場合は先に固定を解除してください。",
        },
      };
      emit();
    } else {
      state = {
        ...state,
        statusMessage: "反映対象が選択されていません",
        lastAlert: {
          tone: "warning",
          message: "反映したい話・場面にチェックを入れてから実行してください。",
        },
      };
      emit();
    }
    return result;
  },

  rollbackScope(options: RollbackScopeOptions): RollbackScopeResult {
    const result = rollbackScopeToVersion(state.document, options);
    if (result.ok) {
      commitDocument(result.document, result.messageJa, {
        tone: "success",
        message: result.messageJa,
      });
    } else {
      state = {
        ...state,
        statusMessage: result.messageJa,
        lastAlert: {
          tone: "warning",
          message: result.messageJa,
        },
      };
      emit();
    }
    return result;
  },

  deleteRevision(entryId: string, versionId: string): DeleteRevisionResult {
    const result = deleteRevisionGuarded(state.document, entryId, versionId);
    if (result.ok) {
      commitDocument(result.document, "参照されていない版を削除しました", {
        tone: "info",
        message: "どの話・場面からも参照されていない版を安全に削除しました。",
      });
    } else {
      state = {
        ...state,
        statusMessage: result.check.messageJa,
        lastAlert: {
          tone: "danger",
          message: result.check.messageJa,
        },
      };
      emit();
    }
    return result;
  },

  loadScenarioPreset(
    entry: WorldBibleEntry,
    preset: BibleVersionPresetKind,
    context?: WorldBibleContext,
  ): {
    readonly v1: BibleEntryRevision;
    readonly v2: BibleEntryRevision;
    readonly ep1RecordId: string;
    readonly ep2RecordId: string;
  } {
    const built = buildBibleVersionPreset(state.document, entry, preset, context ?? state.context);
    commitDocument(
      built.document,
      `「${entry.title}」へ改訂検証プリセット（第1話承認済 v1・第2話作業中・新版 v2）を読み込みました`,
      {
        tone: "info",
        message:
          "第1話（承認済み固定・v1）と第2話（作業中・v1）および改訂版 v2 を用意しました。変更比較と影響先を確認して第2話だけへ反映できます。",
      },
    );
    return {
      v1: built.v1,
      v2: built.v2,
      ep1RecordId: built.ep1RecordId,
      ep2RecordId: built.ep2RecordId,
    };
  },

  clearAlert(): void {
    if (!state.lastAlert) return;
    state = { ...state, lastAlert: null };
    emit();
  },

  reloadFromStorage(): void {
    const persisted = readPersistedDocument();
    state = {
      ...state,
      document: persisted ?? createEmptyBibleVersionDocument(),
      initialized: true,
      revision: state.revision + 1,
    };
    emit();
  },

  resetAllForTests(options?: { readonly clearStorage?: boolean }): void {
    if (options?.clearStorage ?? true) {
      removePersistedDocument();
    }
    state = createInitialState();
    emit();
  },
};
