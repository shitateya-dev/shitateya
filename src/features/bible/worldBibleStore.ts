import { useSyncExternalStore } from "react";
import type { AssetLibraryEntryDto_Serialize } from "../../generated/bindings";
import {
  type CreateWorldBibleEntryInput,
  canUseSeriesScope,
  cloneWorldBibleEntry,
  createStarterWorldBibleEntries,
  createWorldBibleEntry,
  isEntryVisibleInContext,
  type LinkSampleInput,
  linkSampleToEntry,
  normalizeWorldBibleDocument,
  rebindLinkedSample,
  removeWorldBibleEntry,
  type UpdateWorldBibleEntryPatch,
  unlinkSampleFromEntry,
  updateLinkedSampleMeta,
  updateWorldBibleEntry,
  type WorldBibleContext,
  type WorldBibleDocumentSnapshot,
  type WorldBibleEntry,
  type WorldBibleKindFilter,
  type WorldBibleScope,
  type WorldBibleScopeFilter,
} from "./worldBibleEngine";
import {
  type BibleImportConflictPolicy,
  type BibleImportResult,
  bulkDuplicateWorldBibleEntries,
  bulkRemoveWorldBibleEntries,
  bulkSetScopeWorldBibleEntries,
  bulkUpdateTagsWorldBibleEntries,
  importWorldBibleFromJson,
} from "./worldBibleExchangeEngine";

export const WORLD_BIBLE_STORAGE_KEY = "shitateya.world_bible.v1";

const MAX_HISTORY_DEPTH = 60;

export interface WorldBibleHistoryStep {
  readonly label: string;
  readonly entries: WorldBibleEntry[];
  readonly selectedEntryId: string | null;
}

export interface WorldBibleStoreState {
  readonly context: WorldBibleContext;
  readonly entries: WorldBibleEntry[];
  readonly selectedEntryId: string | null;
  readonly selectedEntryIds: readonly string[];
  readonly scopeFilter: WorldBibleScopeFilter;
  readonly kindFilter: WorldBibleKindFilter;
  readonly tagFilter: string | null;
  readonly searchText: string;
  readonly onlyWithMissingSamples: boolean;
  readonly statusMessage: string;
  readonly past: WorldBibleHistoryStep[];
  readonly future: WorldBibleHistoryStep[];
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
  };
}

function createInitialState(): WorldBibleStoreState {
  return {
    context: createEmptyContext(),
    entries: [],
    selectedEntryId: null,
    selectedEntryIds: [],
    scopeFilter: "all",
    kindFilter: "all",
    tagFilter: null,
    searchText: "",
    onlyWithMissingSamples: false,
    statusMessage: "設定資料の準備ができました",
    past: [],
    future: [],
    initialized: false,
    revision: 0,
  };
}

let state: WorldBibleStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): WorldBibleDocumentSnapshot | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(WORLD_BIBLE_STORAGE_KEY);
    if (!raw) return null;
    return normalizeWorldBibleDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedDocument(
  entries: readonly WorldBibleEntry[],
  selectedEntryId: string | null,
): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    const payload: WorldBibleDocumentSnapshot = {
      version: 1,
      entries: entries.map(cloneWorldBibleEntry),
      selectedEntryId,
    };
    storage.setItem(WORLD_BIBLE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private browsing errors safely.
  }
}

function removePersistedDocument(): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(WORLD_BIBLE_STORAGE_KEY);
  } catch {
    // Ignore storage errors safely.
  }
}

function resolveSelectedVisibleEntryId(
  entries: readonly WorldBibleEntry[],
  preferredId: string | null,
  context: WorldBibleContext,
): string | null {
  const visible = entries.filter((entry) => isEntryVisibleInContext(entry, context));
  if (preferredId && visible.some((entry) => entry.entryId === preferredId)) {
    return preferredId;
  }
  return visible[0]?.entryId ?? null;
}

function commitMutation(
  label: string,
  nextEntries: WorldBibleEntry[],
  nextSelectedEntryId: string | null,
  statusMessage: string,
): WorldBibleStoreState {
  const historyStep: WorldBibleHistoryStep = {
    label,
    entries: state.entries.map(cloneWorldBibleEntry),
    selectedEntryId: state.selectedEntryId,
  };
  const past = [...state.past, historyStep].slice(-MAX_HISTORY_DEPTH);
  const resolvedSelected = resolveSelectedVisibleEntryId(
    nextEntries,
    nextSelectedEntryId,
    state.context,
  );
  state = {
    ...state,
    entries: nextEntries,
    selectedEntryId: resolvedSelected,
    statusMessage,
    past,
    future: [],
    initialized: true,
    revision: state.revision + 1,
  };
  writePersistedDocument(state.entries, state.selectedEntryId);
  emit();
  return state;
}

function sameContext(a: WorldBibleContext, b: WorldBibleContext): boolean {
  return (
    a.projectId === b.projectId &&
    a.projectTitle === b.projectTitle &&
    a.seriesId === b.seriesId &&
    a.seriesTitle === b.seriesTitle &&
    a.sharedScopeId === b.sharedScopeId
  );
}

export function subscribeWorldBible(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWorldBibleState(): WorldBibleStoreState {
  return state;
}

export function useWorldBibleState(): WorldBibleStoreState {
  return useSyncExternalStore(subscribeWorldBible, getWorldBibleState, getWorldBibleState);
}

export const worldBibleActions = {
  /**
   * 現在開いている作品・シリーズの文脈を反映し、未初期化なら永続データ（なければスターター設定）を読み込む。
   */
  syncContext(
    context: WorldBibleContext,
    options?: { seedIfEmpty?: boolean },
  ): WorldBibleStoreState {
    const normalized: WorldBibleContext = {
      projectId: context.projectId?.trim() || null,
      projectTitle: context.projectTitle?.trim() || null,
      seriesId: context.seriesId?.trim() || null,
      seriesTitle: context.seriesTitle?.trim() || null,
      sharedScopeId: context.sharedScopeId,
    };

    if (!state.initialized) {
      const persisted = readPersistedDocument();
      const shouldSeed = options?.seedIfEmpty ?? true;
      const entries = persisted
        ? persisted.entries
        : shouldSeed && normalized.projectId
          ? createStarterWorldBibleEntries(normalized)
          : [];
      const selectedEntryId = resolveSelectedVisibleEntryId(
        entries,
        persisted?.selectedEntryId ?? null,
        normalized,
      );
      state = {
        ...state,
        context: normalized,
        entries,
        selectedEntryId,
        initialized: true,
        statusMessage:
          entries.length > 0
            ? `設定資料 ${entries.filter((e) => isEntryVisibleInContext(e, normalized)).length} 件を読み込みました`
            : "必要な種類から設定資料を追加できます",
      };
      if (!persisted && entries.length > 0) {
        writePersistedDocument(state.entries, state.selectedEntryId);
      }
      emit();
      return state;
    }

    if (sameContext(state.context, normalized)) {
      return state;
    }

    const nextSelected = resolveSelectedVisibleEntryId(
      state.entries,
      state.selectedEntryId,
      normalized,
    );
    const visibleCount = state.entries.filter((e) => isEntryVisibleInContext(e, normalized)).length;
    state = {
      ...state,
      context: normalized,
      selectedEntryId: nextSelected,
      statusMessage: `現在の作品・シリーズの設定（${visibleCount} 件）へ切り替えました`,
    };
    emit();
    return state;
  },

  loadStarterEntriesForCurrentContext(): WorldBibleEntry[] {
    const starter = createStarterWorldBibleEntries(state.context);
    const existingIds = new Set(state.entries.map((entry) => entry.entryId));
    const additions = starter.filter((entry) => !existingIds.has(entry.entryId));
    if (additions.length === 0) return [];
    const nextEntries = [...additions, ...state.entries];
    commitMutation(
      "スターター設定資料を読み込み",
      nextEntries,
      additions[0]?.entryId ?? state.selectedEntryId,
      `サンプル設定 ${additions.length} 件を読み込みました`,
    );
    return additions;
  },

  selectEntry(entryId: string | null): void {
    if (state.selectedEntryId === entryId) return;
    state = {
      ...state,
      selectedEntryId: entryId,
    };
    writePersistedDocument(state.entries, state.selectedEntryId);
    emit();
  },

  setScopeFilter(scopeFilter: WorldBibleScopeFilter): void {
    if (state.scopeFilter === scopeFilter) return;
    state = { ...state, scopeFilter };
    emit();
  },

  setKindFilter(kindFilter: WorldBibleKindFilter): void {
    if (state.kindFilter === kindFilter) return;
    state = { ...state, kindFilter };
    emit();
  },

  setTagFilter(tagFilter: string | null): void {
    const normalized = tagFilter?.trim() || null;
    if (state.tagFilter === normalized) return;
    state = { ...state, tagFilter: normalized };
    emit();
  },

  setSearchText(searchText: string): void {
    if (state.searchText === searchText) return;
    state = { ...state, searchText };
    emit();
  },

  setOnlyWithMissingSamples(onlyWithMissingSamples: boolean): void {
    if (state.onlyWithMissingSamples === onlyWithMissingSamples) return;
    state = { ...state, onlyWithMissingSamples };
    emit();
  },

  clearFilters(): void {
    state = {
      ...state,
      scopeFilter: "all",
      kindFilter: "all",
      tagFilter: null,
      searchText: "",
      onlyWithMissingSamples: false,
    };
    emit();
  },

  toggleEntrySelection(entryId: string): void {
    if (!entryId) return;
    const exists = state.selectedEntryIds.includes(entryId);
    const nextIds = exists
      ? state.selectedEntryIds.filter((id) => id !== entryId)
      : [...state.selectedEntryIds, entryId];
    state = { ...state, selectedEntryIds: nextIds };
    emit();
  },

  selectAllEntries(entryIds: readonly string[]): void {
    const unique = [...new Set(entryIds.filter((id) => id.trim().length > 0))];
    state = { ...state, selectedEntryIds: unique };
    emit();
  },

  clearEntrySelection(): void {
    if (state.selectedEntryIds.length === 0) return;
    state = { ...state, selectedEntryIds: [] };
    emit();
  },

  bulkSetScope(entryIds: readonly string[], scope: WorldBibleScope): number {
    const targetIds = new Set(entryIds);
    if (targetIds.size === 0) return 0;
    const { entries: nextEntries, changedCount } = bulkSetScopeWorldBibleEntries(
      state.entries,
      targetIds,
      scope,
      state.context,
    );
    if (changedCount === 0) return 0;
    const scopeLabel = scope === "series" ? "シリーズ共通" : "この作品のみ";
    commitMutation(
      `${changedCount} 件の適用範囲を「${scopeLabel}」へ変更`,
      nextEntries,
      state.selectedEntryId,
      `${changedCount} 件の適用範囲を「${scopeLabel}」へ変更しました`,
    );
    return changedCount;
  },

  bulkAddTag(entryIds: readonly string[], rawTag: string): number {
    const tag = rawTag.trim().slice(0, 24);
    const targetIds = new Set(entryIds);
    if (!tag || targetIds.size === 0) return 0;
    const { entries: nextEntries, changedCount } = bulkUpdateTagsWorldBibleEntries(
      state.entries,
      targetIds,
      tag,
      "add",
    );
    if (changedCount === 0) return 0;
    commitMutation(
      `${changedCount} 件へタグ「${tag}」を付与`,
      nextEntries,
      state.selectedEntryId,
      `${changedCount} 件へタグ「${tag}」を付与しました`,
    );
    return changedCount;
  },

  bulkRemoveTag(entryIds: readonly string[], rawTag: string): number {
    const tag = rawTag.trim().slice(0, 24);
    const targetIds = new Set(entryIds);
    if (!tag || targetIds.size === 0) return 0;
    const { entries: nextEntries, changedCount } = bulkUpdateTagsWorldBibleEntries(
      state.entries,
      targetIds,
      tag,
      "remove",
    );
    if (changedCount === 0) return 0;
    commitMutation(
      `${changedCount} 件からタグ「${tag}」を削除`,
      nextEntries,
      state.selectedEntryId,
      `${changedCount} 件からタグ「${tag}」を削除しました`,
    );
    return changedCount;
  },

  bulkDuplicateEntries(entryIds: readonly string[]): WorldBibleEntry[] {
    const targetIds = new Set(entryIds);
    if (targetIds.size === 0) return [];
    const { entries: nextEntries, created } = bulkDuplicateWorldBibleEntries(
      state.entries,
      targetIds,
    );
    if (created.length === 0) return [];
    commitMutation(
      `${created.length} 件の設定を複製`,
      nextEntries,
      created[0]?.entryId ?? state.selectedEntryId,
      `${created.length} 件の設定を複製しました`,
    );
    return created;
  },

  bulkRemoveEntries(entryIds: readonly string[]): number {
    const targetIds = new Set(entryIds);
    if (targetIds.size === 0) return 0;
    const { entries: nextEntries, removedCount } = bulkRemoveWorldBibleEntries(
      state.entries,
      targetIds,
    );
    if (removedCount === 0) return 0;
    state = { ...state, selectedEntryIds: [] };
    commitMutation(
      `${removedCount} 件の設定を削除`,
      nextEntries,
      state.selectedEntryId && targetIds.has(state.selectedEntryId) ? null : state.selectedEntryId,
      `${removedCount} 件の設定を削除しました`,
    );
    return removedCount;
  },

  importEntriesFromJson(rawJson: string, policy: BibleImportConflictPolicy): BibleImportResult {
    const result = importWorldBibleFromJson(rawJson, state.entries, state.context, policy);
    if (!result.ok) {
      return result;
    }
    if (result.addedCount > 0 || result.updatedCount > 0) {
      commitMutation(
        `設定資料を取込（追加 ${result.addedCount} / 更新 ${result.updatedCount}）`,
        result.entries,
        state.selectedEntryId ?? result.entries[0]?.entryId ?? null,
        `追加 ${result.addedCount} 件 / 更新 ${result.updatedCount} 件 / スキップ ${result.skippedCount} 件 / 無効 ${result.invalidCount} 件`,
      );
    }
    return result;
  },

  addEntry(
    input: Omit<
      CreateWorldBibleEntryInput,
      "scope" | "seriesId" | "sharedScopeId" | "projectId"
    > & {
      scope?: "series" | "project";
      seriesId?: string | null;
      sharedScopeId?: string | null;
      projectId?: string | null;
    },
  ): WorldBibleEntry {
    const canSeries = canUseSeriesScope(state.context);
    const requestedScope = input.scope ?? (canSeries ? "series" : "project");
    const effectiveScope =
      requestedScope === "series" && (input.seriesId?.trim() || canSeries) ? "series" : "project";

    const created = createWorldBibleEntry({
      ...input,
      scope: effectiveScope,
      seriesId:
        effectiveScope === "series" ? (input.seriesId ?? state.context.seriesId ?? null) : null,
      sharedScopeId:
        effectiveScope === "series"
          ? (input.sharedScopeId ?? state.context.sharedScopeId ?? null)
          : null,
      projectId:
        effectiveScope === "project" ? (input.projectId ?? state.context.projectId ?? null) : null,
    });

    const nextEntries = [created, ...state.entries];
    commitMutation(
      `設定「${created.title}」を追加`,
      nextEntries,
      created.entryId,
      `設定「${created.title}」を追加しました`,
    );
    return created;
  },

  updateEntry(entryId: string, patch: UpdateWorldBibleEntryPatch, label?: string): void {
    const target = state.entries.find((entry) => entry.entryId === entryId);
    if (!target) return;

    let resolvedPatch: UpdateWorldBibleEntryPatch = { ...patch };
    if (patch.scope === "series") {
      if (!canUseSeriesScope(state.context) && !patch.seriesId) {
        return;
      }
      resolvedPatch = {
        ...patch,
        seriesId: patch.seriesId ?? state.context.seriesId,
        sharedScopeId:
          patch.sharedScopeId !== undefined
            ? patch.sharedScopeId
            : (state.context.sharedScopeId ?? null),
        projectId: null,
      };
    } else if (patch.scope === "project") {
      resolvedPatch = {
        ...patch,
        projectId: patch.projectId ?? state.context.projectId,
        seriesId: null,
        sharedScopeId: null,
      };
    }

    const nextEntries = updateWorldBibleEntry(state.entries, entryId, resolvedPatch);
    const updated = nextEntries.find((entry) => entry.entryId === entryId);
    commitMutation(
      label ?? `設定「${updated?.title ?? target.title}」を更新`,
      nextEntries,
      entryId,
      label ?? `「${updated?.title ?? target.title}」を更新しました`,
    );
  },

  removeEntry(entryId: string): void {
    const target = state.entries.find((entry) => entry.entryId === entryId);
    if (!target) return;
    const nextEntries = removeWorldBibleEntry(state.entries, entryId);
    const nextSelected = state.selectedEntryId === entryId ? null : state.selectedEntryId;
    commitMutation(
      `設定「${target.title}」を削除`,
      nextEntries,
      nextSelected,
      `設定「${target.title}」を削除しました`,
    );
  },

  linkSample(entryId: string, input: LinkSampleInput): void {
    const target = state.entries.find((entry) => entry.entryId === entryId);
    if (!target) return;
    const nextEntries = linkSampleToEntry(state.entries, entryId, input);
    commitMutation(
      `見本「${input.asset.title}」を紐づけ`,
      nextEntries,
      entryId,
      `「${target.title}」へ見本「${input.asset.title}」を紐づけました`,
    );
  },

  updateSampleMeta(
    entryId: string,
    assetId: string,
    patch: { roleLabel?: string; note?: string },
  ): void {
    const target = state.entries.find((entry) => entry.entryId === entryId);
    if (!target) return;
    const nextEntries = updateLinkedSampleMeta(state.entries, entryId, assetId, patch);
    commitMutation(
      `見本メモを更新`,
      nextEntries,
      entryId,
      `「${target.title}」の見本メモを更新しました`,
    );
  },

  unlinkSample(entryId: string, assetId: string): void {
    const target = state.entries.find((entry) => entry.entryId === entryId);
    if (!target) return;
    const nextEntries = unlinkSampleFromEntry(state.entries, entryId, assetId);
    commitMutation(
      `見本の紐づけを解除`,
      nextEntries,
      entryId,
      `「${target.title}」から見本の紐づけを解除しました`,
    );
  },

  rebindSample(
    entryId: string,
    oldAssetId: string,
    newAsset: Pick<AssetLibraryEntryDto_Serialize, "id" | "title" | "kind">,
    options?: { roleLabel?: string; note?: string },
  ): void {
    const target = state.entries.find((entry) => entry.entryId === entryId);
    if (!target) return;
    const nextEntries = rebindLinkedSample(state.entries, entryId, oldAssetId, newAsset, options);
    commitMutation(
      `見本を「${newAsset.title}」へ付け替え`,
      nextEntries,
      entryId,
      `「${target.title}」の見本を「${newAsset.title}」へ明示的に付け替えました`,
    );
  },

  undo(): boolean {
    const previous = state.past[state.past.length - 1];
    if (!previous) return false;
    const currentStep: WorldBibleHistoryStep = {
      label: previous.label,
      entries: state.entries.map(cloneWorldBibleEntry),
      selectedEntryId: state.selectedEntryId,
    };
    const restoredIds = new Set(previous.entries.map((e) => e.entryId));
    state = {
      ...state,
      entries: previous.entries.map(cloneWorldBibleEntry),
      selectedEntryId: resolveSelectedVisibleEntryId(
        previous.entries,
        previous.selectedEntryId,
        state.context,
      ),
      selectedEntryIds: state.selectedEntryIds.filter((id) => restoredIds.has(id)),
      past: state.past.slice(0, -1),
      future: [currentStep, ...state.future].slice(0, MAX_HISTORY_DEPTH),
      statusMessage: `元に戻しました: ${previous.label}`,
      revision: state.revision + 1,
    };
    writePersistedDocument(state.entries, state.selectedEntryId);
    emit();
    return true;
  },

  redo(): boolean {
    const next = state.future[0];
    if (!next) return false;
    const currentStep: WorldBibleHistoryStep = {
      label: next.label,
      entries: state.entries.map(cloneWorldBibleEntry),
      selectedEntryId: state.selectedEntryId,
    };
    const restoredIds = new Set(next.entries.map((e) => e.entryId));
    state = {
      ...state,
      entries: next.entries.map(cloneWorldBibleEntry),
      selectedEntryId: resolveSelectedVisibleEntryId(
        next.entries,
        next.selectedEntryId,
        state.context,
      ),
      selectedEntryIds: state.selectedEntryIds.filter((id) => restoredIds.has(id)),
      past: [...state.past, currentStep].slice(-MAX_HISTORY_DEPTH),
      future: state.future.slice(1),
      statusMessage: `やり直しました: ${next.label}`,
      revision: state.revision + 1,
    };
    writePersistedDocument(state.entries, state.selectedEntryId);
    emit();
    return true;
  },

  clearHistory(): void {
    if (state.past.length === 0 && state.future.length === 0) return;
    state = {
      ...state,
      past: [],
      future: [],
      statusMessage: "設定記事の編集履歴（Undo/Redo）を消去しました",
    };
    emit();
  },

  reloadFromStorage(): void {
    const persisted = readPersistedDocument();
    const entries = persisted ? persisted.entries : [];
    state = {
      ...state,
      entries,
      selectedEntryId: resolveSelectedVisibleEntryId(
        entries,
        persisted?.selectedEntryId ?? null,
        state.context,
      ),
      past: [],
      future: [],
      initialized: true,
      revision: state.revision + 1,
    };
    emit();
  },

  resetAllForTests(options?: { clearStorage?: boolean }): void {
    if (options?.clearStorage ?? true) {
      removePersistedDocument();
    }
    state = createInitialState();
    emit();
  },
};
