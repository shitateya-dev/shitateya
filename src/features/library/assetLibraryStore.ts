import { useSyncExternalStore } from "react";
import type {
  AssetLibraryEntryDto_Serialize,
  AssetLibraryKindDto,
  SaveAssetToLibraryRequestDto_Deserialize,
  UpdateAssetLibraryEntryRequestDto_Deserialize,
} from "../../generated/bindings";
import {
  type AssetLibraryClient,
  type AssetLibraryKindFilter,
  type AssetLibrarySortBy,
  createDefaultAssetLibraryClient,
  type ImportLibraryAssetActionResult,
} from "./assetLibraryClient";
import {
  type AssetBibleLinkFilter,
  type CatalogDuplicateMode,
  type CatalogImportSummary,
  clampCatalogRating,
  computeBatchTagAddition,
  computeBatchTagRemoval,
  normalizeFavoriteIds,
  parseAndPlanCatalogImport,
  parseTagInput,
  pruneFavoriteIds,
} from "./assetLibraryExchangeEngine";
import type { StyleBibleFormat } from "./assetLibraryStyleBible";

export type AssetLibraryInspectorMode =
  "detail" | "compare" | "style_bible" | "style_consistency" | "replace";

export const MAX_STYLE_BIBLE_REFERENCES = 5;
export const ASSET_LIBRARY_FAVORITES_STORAGE_KEY = "shitateya.shared_asset_library.favorites.v1";
const MAX_LIBRARY_HISTORY_DEPTH = 30;

export interface AssetLibraryHistoryStep {
  readonly label: string;
  readonly beforeEntries: AssetLibraryEntryDto_Serialize[];
  readonly afterEntries: AssetLibraryEntryDto_Serialize[];
  readonly beforeFavoriteIds: string[];
  readonly afterFavoriteIds: string[];
}

export interface BatchMutationResult {
  readonly updatedCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
}

export interface CatalogPackImportActionResult {
  readonly ok: boolean;
  readonly errorMessage: string | null;
  readonly summary: CatalogImportSummary;
}

export interface AssetLibraryStatusBanner {
  tone: "success" | "info" | "error";
  message: string;
}

export interface BatchImportLibraryAssetsResult {
  readonly totalRequested: number;
  readonly succeeded: ImportLibraryAssetActionResult[];
  readonly failed: { readonly entryId: string; readonly message: string }[];
}

export interface AssetLibraryRegisterPrefill {
  sourcePath: string;
  title: string;
  kind: AssetLibraryKindDto;
  rating?: number;
  tagsText?: string;
  styleSummary?: string;
  qualityNotes?: string;
  language?: string;
  prompt?: string;
  script?: string;
}

export interface AssetLibraryStoreState {
  clientMode: "tauri" | "browser";
  entries: AssetLibraryEntryDto_Serialize[];
  selectedEntryId: string | null;
  searchText: string;
  kindFilter: AssetLibraryKindFilter;
  selectedTag: string | null;
  selectedTags: string[];
  minRating: number;
  onlyWithScript: boolean;
  onlyFavorites: boolean;
  bibleLinkFilter: AssetBibleLinkFilter;
  favoriteEntryIds: string[];
  historyPast: AssetLibraryHistoryStep[];
  historyFuture: AssetLibraryHistoryStep[];
  sortBy: AssetLibrarySortBy;
  pickedEntryIds: string[];
  inspectorMode: AssetLibraryInspectorMode;
  styleBibleTargetTheme: string;
  styleBibleFormat: StyleBibleFormat;
  loading: boolean;
  mutating: boolean;
  error: string | null;
  statusBanner: AssetLibraryStatusBanner | null;
  registerFormOpen: boolean;
  pendingRegisterPrefill: AssetLibraryRegisterPrefill | null;
  initialized: boolean;
}

type Listener = () => void;

let activeClient: AssetLibraryClient | null = null;
const listeners = new Set<Listener>();

function ensureClient(): AssetLibraryClient {
  if (!activeClient) {
    activeClient = createDefaultAssetLibraryClient();
  }
  return activeClient;
}

function readPersistedFavoriteIds(): string[] {
  if (typeof globalThis === "undefined") return [];
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return [];
  try {
    const raw = storage.getItem(ASSET_LIBRARY_FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    return normalizeFavoriteIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writePersistedFavoriteIds(ids: readonly string[]): void {
  if (typeof globalThis === "undefined") return;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return;
  try {
    storage.setItem(ASSET_LIBRARY_FAVORITES_STORAGE_KEY, JSON.stringify(normalizeFavoriteIds(ids)));
  } catch {
    // Ignore storage quota / private-mode errors safely.
  }
}

function cloneEntries(
  entries: readonly AssetLibraryEntryDto_Serialize[],
): AssetLibraryEntryDto_Serialize[] {
  return entries.map((item) => structuredClone(item));
}

function pushHistoryStep(
  past: readonly AssetLibraryHistoryStep[],
  step: AssetLibraryHistoryStep,
): AssetLibraryHistoryStep[] {
  const next = [...past, step];
  return next.length > MAX_LIBRARY_HISTORY_DEPTH
    ? next.slice(next.length - MAX_LIBRARY_HISTORY_DEPTH)
    : next;
}

async function applyEntrySnapshotToClient(
  client: AssetLibraryClient,
  currentEntries: readonly AssetLibraryEntryDto_Serialize[],
  targetEntries: readonly AssetLibraryEntryDto_Serialize[],
): Promise<AssetLibraryEntryDto_Serialize[]> {
  const currentById = new Map(currentEntries.map((e) => [e.id, e]));
  const targetIds = new Set(targetEntries.map((e) => e.id));

  for (const current of currentEntries) {
    if (!targetIds.has(current.id)) {
      await client.deleteEntry(current.id);
    }
  }

  for (const target of targetEntries) {
    const existing = currentById.get(target.id);
    if (!existing) {
      if (client.restoreEntry) {
        await client.restoreEntry(target);
      } else {
        await client.saveAsset({
          sourcePath: target.storedRelPath || target.originalFilename,
          title: target.title,
          kind: target.kind,
          rating: target.recipe.rating,
          tags: [...target.recipe.tags],
          styleSummary: target.recipe.styleSummary,
          qualityNotes: target.recipe.qualityNotes,
          language: target.recipe.language ?? null,
          prompt: target.recipe.prompt ?? null,
          script: target.recipe.script ?? null,
        });
      }
      continue;
    }

    if (JSON.stringify(existing) !== JSON.stringify(target)) {
      if (client.restoreEntry) {
        await client.restoreEntry(target);
      } else {
        await client.updateEntry({
          entryId: target.id,
          title: target.title,
          rating: target.recipe.rating,
          tags: [...target.recipe.tags],
          styleSummary: target.recipe.styleSummary,
          qualityNotes: target.recipe.qualityNotes,
          language: target.recipe.language ?? null,
          prompt: target.recipe.prompt ?? null,
          script: target.recipe.script ?? null,
        });
      }
    }
  }

  return cloneEntries(targetEntries);
}

function createInitialState(mode: "tauri" | "browser"): AssetLibraryStoreState {
  return {
    clientMode: mode,
    entries: [],
    selectedEntryId: null,
    searchText: "",
    kindFilter: "all",
    selectedTag: null,
    selectedTags: [],
    minRating: 0,
    onlyWithScript: false,
    onlyFavorites: false,
    bibleLinkFilter: "all",
    favoriteEntryIds: [],
    historyPast: [],
    historyFuture: [],
    sortBy: "updated_desc",
    pickedEntryIds: [],
    inspectorMode: "detail",
    styleBibleTargetTheme: "",
    styleBibleFormat: "standard",
    loading: false,
    mutating: false,
    error: null,
    statusBanner: null,
    registerFormOpen: false,
    pendingRegisterPrefill: null,
    initialized: false,
  };
}

let state: AssetLibraryStoreState = createInitialState("browser");

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: AssetLibraryStoreState) => AssetLibraryStoreState): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  emit();
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  return fallback;
}

export function subscribeAssetLibrary(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAssetLibraryState(): AssetLibraryStoreState {
  return state;
}

export function useAssetLibraryState(): AssetLibraryStoreState {
  return useSyncExternalStore(subscribeAssetLibrary, getAssetLibraryState, getAssetLibraryState);
}

export const assetLibraryActions = {
  setClient(client: AssetLibraryClient): void {
    activeClient = client;
    setState((prev) => ({
      ...prev,
      clientMode: client.mode,
    }));
  },

  getClient(): AssetLibraryClient {
    return ensureClient();
  },

  resetStore(client?: AssetLibraryClient): void {
    activeClient = client ?? null;
    const resolvedMode = client ? client.mode : "browser";
    state = createInitialState(resolvedMode);
    emit();
  },

  async loadEntries(): Promise<AssetLibraryEntryDto_Serialize[]> {
    const client = ensureClient();
    setState((prev) => ({
      ...prev,
      clientMode: client.mode,
      loading: true,
      error: null,
    }));
    try {
      const entries = await client.listEntries(null);
      setState((prev) => {
        const stillSelected =
          prev.selectedEntryId && entries.some((item) => item.id === prev.selectedEntryId)
            ? prev.selectedEntryId
            : (entries[0]?.id ?? null);
        const validIds = new Set(entries.map((item) => item.id));
        const nextPicked = prev.pickedEntryIds.filter((id) => validIds.has(id));
        const storedFavs = readPersistedFavoriteIds();
        const prunedFavs = pruneFavoriteIds(
          prev.favoriteEntryIds.length > 0 ? prev.favoriteEntryIds : storedFavs,
          entries,
        );
        if (storedFavs.length !== prunedFavs.length) {
          writePersistedFavoriteIds(prunedFavs);
        }
        const nextMode =
          nextPicked.length === 0 &&
          (prev.inspectorMode === "compare" || prev.inspectorMode === "style_bible")
            ? "detail"
            : prev.inspectorMode;
        return {
          ...prev,
          clientMode: client.mode,
          entries,
          selectedEntryId: stillSelected,
          pickedEntryIds: nextPicked,
          favoriteEntryIds: prunedFavs,
          inspectorMode: nextMode,
          loading: false,
          initialized: true,
          error: null,
        };
      });
      return entries;
    } catch (err) {
      const message = formatErrorMessage(err, "共有素材ライブラリーの読み込みに失敗しました");
      setState((prev) => ({
        ...prev,
        loading: false,
        initialized: true,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return [];
    }
  },

  selectEntry(entryId: string | null): void {
    setState((prev) => ({
      ...prev,
      selectedEntryId: entryId,
      registerFormOpen: false,
      inspectorMode: "detail",
    }));
  },

  setSearchText(text: string): void {
    setState((prev) => ({ ...prev, searchText: text }));
  },

  setKindFilter(kindFilter: AssetLibraryKindFilter): void {
    setState((prev) => ({ ...prev, kindFilter }));
  },

  setSelectedTag(selectedTag: string | null): void {
    setState((prev) => {
      if (!selectedTag) {
        return { ...prev, selectedTag: null, selectedTags: [] };
      }
      const key = selectedTag.trim().toLowerCase();
      const exists = prev.selectedTags.some((t) => t.trim().toLowerCase() === key);
      const nextTags = exists
        ? prev.selectedTags.filter((t) => t.trim().toLowerCase() !== key)
        : [...prev.selectedTags, selectedTag.trim()];
      return {
        ...prev,
        selectedTag: nextTags[0] ?? null,
        selectedTags: nextTags,
      };
    });
  },

  toggleTagFilter(tag: string): void {
    assetLibraryActions.setSelectedTag(tag);
  },

  setMinRating(minRating: number): void {
    setState((prev) => ({ ...prev, minRating }));
  },

  setOnlyWithScript(onlyWithScript: boolean): void {
    setState((prev) => ({ ...prev, onlyWithScript }));
  },

  setOnlyFavorites(onlyFavorites: boolean): void {
    setState((prev) => ({ ...prev, onlyFavorites }));
  },

  setBibleLinkFilter(bibleLinkFilter: AssetBibleLinkFilter): void {
    setState((prev) => ({ ...prev, bibleLinkFilter }));
  },

  toggleFavoriteEntry(entryId: string): void {
    setState((prev) => {
      if (!prev.entries.some((item) => item.id === entryId)) return prev;
      const exists = prev.favoriteEntryIds.includes(entryId);
      const nextFavs = exists
        ? prev.favoriteEntryIds.filter((id) => id !== entryId)
        : [...prev.favoriteEntryIds, entryId];
      writePersistedFavoriteIds(nextFavs);
      return {
        ...prev,
        favoriteEntryIds: nextFavs,
      };
    });
  },

  setFavoriteEntryIdsForTest(ids: readonly string[]): void {
    setState((prev) => {
      const pruned = pruneFavoriteIds(ids, prev.entries);
      writePersistedFavoriteIds(pruned);
      return { ...prev, favoriteEntryIds: pruned };
    });
  },

  setSortBy(sortBy: AssetLibrarySortBy): void {
    setState((prev) => ({ ...prev, sortBy }));
  },

  clearFilters(): void {
    setState((prev) => ({
      ...prev,
      searchText: "",
      kindFilter: "all",
      selectedTag: null,
      selectedTags: [],
      minRating: 0,
      onlyWithScript: false,
      onlyFavorites: false,
      bibleLinkFilter: "all",
    }));
  },

  togglePickedEntry(entryId: string): void {
    setState((prev) => {
      const exists = prev.pickedEntryIds.includes(entryId);
      if (exists) {
        const nextPicked = prev.pickedEntryIds.filter((id) => id !== entryId);
        return {
          ...prev,
          pickedEntryIds: nextPicked,
          inspectorMode:
            nextPicked.length === 0 && prev.inspectorMode !== "style_consistency"
              ? "detail"
              : prev.inspectorMode,
        };
      }
      return {
        ...prev,
        pickedEntryIds: [...prev.pickedEntryIds, entryId],
      };
    });
  },

  selectAllVisibleEntries(entryIds: readonly string[]): void {
    setState((prev) => {
      const validIds = new Set(prev.entries.map((item) => item.id));
      const deduped: string[] = [];
      const seen = new Set<string>();
      for (const id of entryIds) {
        if (validIds.has(id) && !seen.has(id)) {
          seen.add(id);
          deduped.push(id);
        }
      }
      return {
        ...prev,
        pickedEntryIds: deduped,
      };
    });
  },

  setPickedEntries(entryIds: readonly string[]): void {
    setState((prev) => {
      const validIds = new Set(prev.entries.map((e) => e.id));
      const deduped: string[] = [];
      for (const id of entryIds) {
        if (validIds.has(id) && !deduped.includes(id)) {
          deduped.push(id);
          if (deduped.length >= MAX_STYLE_BIBLE_REFERENCES) break;
        }
      }
      return {
        ...prev,
        pickedEntryIds: deduped,
        inspectorMode:
          deduped.length === 0 && prev.inspectorMode !== "style_consistency"
            ? "detail"
            : prev.inspectorMode,
      };
    });
  },

  swapComparePair(leftId: string, rightId: string): void {
    setState((prev) => {
      const rest = prev.pickedEntryIds.filter((id) => id !== leftId && id !== rightId);
      return {
        ...prev,
        pickedEntryIds: [rightId, leftId, ...rest],
      };
    });
  },

  clearPickedEntries(): void {
    setState((prev) => ({
      ...prev,
      pickedEntryIds: [],
      inspectorMode: "detail",
    }));
  },

  setInspectorMode(inspectorMode: AssetLibraryInspectorMode): void {
    setState((prev) => ({
      ...prev,
      inspectorMode,
      registerFormOpen: false,
    }));
  },

  openCompareMode(): void {
    setState((prev) => ({
      ...prev,
      inspectorMode: "compare",
      registerFormOpen: false,
    }));
  },

  openStyleBibleMode(): void {
    setState((prev) => ({
      ...prev,
      inspectorMode: "style_bible",
      registerFormOpen: false,
    }));
  },

  openStyleConsistencyMode(): void {
    setState((prev) => ({
      ...prev,
      inspectorMode: "style_consistency",
      registerFormOpen: false,
    }));
  },

  setStyleBibleTargetTheme(styleBibleTargetTheme: string): void {
    setState((prev) => ({ ...prev, styleBibleTargetTheme }));
  },

  setStyleBibleFormat(styleBibleFormat: StyleBibleFormat): void {
    setState((prev) => ({ ...prev, styleBibleFormat }));
  },

  setRegisterFormOpen(open: boolean): void {
    setState((prev) => ({
      ...prev,
      registerFormOpen: open,
      pendingRegisterPrefill: open ? prev.pendingRegisterPrefill : null,
      error: null,
    }));
  },

  openRegisterFormWithPrefill(prefill: AssetLibraryRegisterPrefill): void {
    setState((prev) => ({
      ...prev,
      registerFormOpen: true,
      pendingRegisterPrefill: { ...prefill },
      error: null,
    }));
  },

  clearPendingRegisterPrefill(): void {
    setState((prev) =>
      prev.pendingRegisterPrefill === null ? prev : { ...prev, pendingRegisterPrefill: null },
    );
  },

  setStatusBanner(statusBanner: AssetLibraryStatusBanner | null): void {
    setState((prev) => ({ ...prev, statusBanner }));
  },

  clearStatusBanner(): void {
    setState((prev) => ({ ...prev, statusBanner: null }));
  },

  async saveEntry(
    request: SaveAssetToLibraryRequestDto_Deserialize,
  ): Promise<AssetLibraryEntryDto_Serialize | null> {
    const client = ensureClient();
    setState((prev) => ({ ...prev, mutating: true, error: null }));
    try {
      const saved = await client.saveAsset(request);
      setState((prev) => ({
        ...prev,
        entries: [saved, ...prev.entries.filter((item) => item.id !== saved.id)],
        selectedEntryId: saved.id,
        registerFormOpen: false,
        mutating: false,
        initialized: true,
        error: null,
        statusBanner: {
          tone: "success",
          message: `「${saved.title}」を共有素材ライブラリーへ登録しました`,
        },
      }));
      return saved;
    } catch (err) {
      const message = formatErrorMessage(err, "共有素材ライブラリーへの登録に失敗しました");
      setState((prev) => ({
        ...prev,
        mutating: false,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return null;
    }
  },

  async updateEntry(
    request: UpdateAssetLibraryEntryRequestDto_Deserialize,
  ): Promise<AssetLibraryEntryDto_Serialize | null> {
    const client = ensureClient();
    setState((prev) => ({ ...prev, mutating: true, error: null }));
    try {
      const updated = await client.updateEntry(request);
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((item) => (item.id === updated.id ? updated : item)),
        selectedEntryId: updated.id,
        mutating: false,
        error: null,
        statusBanner: {
          tone: "success",
          message: `「${updated.title}」の品質メモ・レシピを更新しました`,
        },
      }));
      return updated;
    } catch (err) {
      const message = formatErrorMessage(err, "ライブラリー項目の更新に失敗しました");
      setState((prev) => ({
        ...prev,
        mutating: false,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return null;
    }
  },

  async deleteEntry(entryId: string): Promise<boolean> {
    const client = ensureClient();
    const target = state.entries.find((item) => item.id === entryId);
    setState((prev) => ({ ...prev, mutating: true, error: null }));
    try {
      await client.deleteEntry(entryId);
      setState((prev) => {
        const remaining = prev.entries.filter((item) => item.id !== entryId);
        const nextSelected =
          prev.selectedEntryId === entryId ? (remaining[0]?.id ?? null) : prev.selectedEntryId;
        const nextPicked = prev.pickedEntryIds.filter((id) => id !== entryId);
        const nextFavs = prev.favoriteEntryIds.filter((id) => id !== entryId);
        if (nextFavs.length !== prev.favoriteEntryIds.length) {
          writePersistedFavoriteIds(nextFavs);
        }
        return {
          ...prev,
          entries: remaining,
          selectedEntryId: nextSelected,
          pickedEntryIds: nextPicked,
          favoriteEntryIds: nextFavs,
          inspectorMode:
            nextPicked.length === 0 && prev.inspectorMode !== "style_consistency"
              ? "detail"
              : prev.inspectorMode,
          mutating: false,
          error: null,
          statusBanner: {
            tone: "info",
            message: `「${target?.title ?? entryId}」を共有素材ライブラリーから削除しました`,
          },
        };
      });
      return true;
    } catch (err) {
      const message = formatErrorMessage(err, "ライブラリー項目の削除に失敗しました");
      setState((prev) => ({
        ...prev,
        mutating: false,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return false;
    }
  },

  async importEntryToProject(params: {
    projectId: string;
    projectName?: string | null;
    entryId: string;
  }): Promise<ImportLibraryAssetActionResult | null> {
    const client = ensureClient();
    setState((prev) => ({ ...prev, mutating: true, error: null }));
    try {
      const result = await client.importToProject(params);
      setState((prev) => ({
        ...prev,
        entries: prev.entries.map((item) => (item.id === result.entry.id ? result.entry : item)),
        selectedEntryId: result.entry.id,
        mutating: false,
        error: null,
        statusBanner: {
          tone: "success",
          message: `「${result.entry.title}」を現在の作品へ取り込みました`,
        },
      }));
      return result;
    } catch (err) {
      const message = formatErrorMessage(err, "現在の作品への素材取り込みに失敗しました");
      setState((prev) => ({
        ...prev,
        mutating: false,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return null;
    }
  },

  async importEntriesToProject(params: {
    projectId: string;
    projectName?: string | null;
    entryIds: readonly string[];
  }): Promise<BatchImportLibraryAssetsResult> {
    const uniqueIds: string[] = [];
    const seen = new Set<string>();
    for (const rawId of params.entryIds) {
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      uniqueIds.push(id);
    }

    if (uniqueIds.length === 0) {
      return { totalRequested: 0, succeeded: [], failed: [] };
    }

    const client = ensureClient();
    setState((prev) => ({ ...prev, mutating: true, error: null }));

    const succeeded: ImportLibraryAssetActionResult[] = [];
    const failed: { entryId: string; message: string }[] = [];

    for (const entryId of uniqueIds) {
      try {
        const result = await client.importToProject({
          projectId: params.projectId,
          projectName: params.projectName,
          entryId,
        });
        succeeded.push(result);
        setState((prev) => ({
          ...prev,
          entries: prev.entries.map((item) => (item.id === result.entry.id ? result.entry : item)),
        }));
      } catch (err) {
        failed.push({
          entryId,
          message: formatErrorMessage(err, "素材の取り込みに失敗しました"),
        });
      }
    }

    const summaryBanner: AssetLibraryStatusBanner =
      failed.length === 0
        ? {
            tone: "success",
            message: `選択した ${succeeded.length} 件を現在の作品へまとめて取り込みました`,
          }
        : succeeded.length === 0
          ? {
              tone: "error",
              message: `${failed.length} 件の取り込みに失敗しました`,
            }
          : {
              tone: "info",
              message: `${succeeded.length} 件を取り込み、${failed.length} 件で失敗しました`,
            };

    setState((prev) => ({
      ...prev,
      mutating: false,
      error: failed.length > 0 && succeeded.length === 0 ? summaryBanner.message : null,
      statusBanner: summaryBanner,
    }));

    return {
      totalRequested: uniqueIds.length,
      succeeded,
      failed,
    };
  },

  async batchAddTags(
    entryIds: readonly string[],
    rawTagText: string,
  ): Promise<BatchMutationResult> {
    const tagsToAdd = parseTagInput(rawTagText);
    if (tagsToAdd.length === 0) {
      setState((prev) => ({
        ...prev,
        statusBanner: { tone: "info", message: "追加するタグを入力してください" },
      }));
      return { updatedCount: 0, skippedCount: entryIds.length, failedCount: 0 };
    }

    const client = ensureClient();
    const targetSet = new Set(entryIds);
    const beforeEntries = cloneEntries(state.entries);
    const beforeFavoriteIds = [...state.favoriteEntryIds];
    setState((prev) => ({ ...prev, mutating: true, error: null }));

    let updatedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const updatedMap = new Map<string, AssetLibraryEntryDto_Serialize>();

    for (const entry of beforeEntries) {
      if (!targetSet.has(entry.id)) continue;
      const { nextTags, changed } = computeBatchTagAddition(entry.recipe.tags, tagsToAdd);
      if (!changed) {
        skippedCount += 1;
        continue;
      }
      try {
        const saved = await client.updateEntry({ entryId: entry.id, tags: nextTags });
        updatedMap.set(saved.id, saved);
        updatedCount += 1;
      } catch {
        failedCount += 1;
      }
    }

    setState((prev) => {
      const nextEntries = prev.entries.map((item) => updatedMap.get(item.id) ?? item);
      const nextPast =
        updatedCount > 0
          ? pushHistoryStep(prev.historyPast, {
              label: `一括タグ追加（${updatedCount}件）`,
              beforeEntries,
              afterEntries: cloneEntries(nextEntries),
              beforeFavoriteIds,
              afterFavoriteIds: [...prev.favoriteEntryIds],
            })
          : prev.historyPast;
      return {
        ...prev,
        entries: nextEntries,
        historyPast: nextPast,
        historyFuture: updatedCount > 0 ? [] : prev.historyFuture,
        mutating: false,
        statusBanner: {
          tone:
            failedCount > 0 && updatedCount === 0 ? "error" : updatedCount > 0 ? "success" : "info",
          message: `タグ「${tagsToAdd.join("・")}」を一括追加: 更新 ${updatedCount} 件 / 変更なし ${skippedCount} 件${failedCount > 0 ? ` / 失敗 ${failedCount} 件` : ""}`,
        },
      };
    });

    return { updatedCount, skippedCount, failedCount };
  },

  async batchRemoveTags(
    entryIds: readonly string[],
    rawTagText: string,
  ): Promise<BatchMutationResult> {
    const tagsToRemove = parseTagInput(rawTagText);
    if (tagsToRemove.length === 0) {
      setState((prev) => ({
        ...prev,
        statusBanner: { tone: "info", message: "削除するタグを入力してください" },
      }));
      return { updatedCount: 0, skippedCount: entryIds.length, failedCount: 0 };
    }

    const client = ensureClient();
    const targetSet = new Set(entryIds);
    const beforeEntries = cloneEntries(state.entries);
    const beforeFavoriteIds = [...state.favoriteEntryIds];
    setState((prev) => ({ ...prev, mutating: true, error: null }));

    let updatedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const updatedMap = new Map<string, AssetLibraryEntryDto_Serialize>();

    for (const entry of beforeEntries) {
      if (!targetSet.has(entry.id)) continue;
      const { nextTags, changed } = computeBatchTagRemoval(entry.recipe.tags, tagsToRemove);
      if (!changed) {
        skippedCount += 1;
        continue;
      }
      try {
        const saved = await client.updateEntry({ entryId: entry.id, tags: nextTags });
        updatedMap.set(saved.id, saved);
        updatedCount += 1;
      } catch {
        failedCount += 1;
      }
    }

    setState((prev) => {
      const nextEntries = prev.entries.map((item) => updatedMap.get(item.id) ?? item);
      const nextPast =
        updatedCount > 0
          ? pushHistoryStep(prev.historyPast, {
              label: `一括タグ削除（${updatedCount}件）`,
              beforeEntries,
              afterEntries: cloneEntries(nextEntries),
              beforeFavoriteIds,
              afterFavoriteIds: [...prev.favoriteEntryIds],
            })
          : prev.historyPast;
      return {
        ...prev,
        entries: nextEntries,
        historyPast: nextPast,
        historyFuture: updatedCount > 0 ? [] : prev.historyFuture,
        mutating: false,
        statusBanner: {
          tone:
            failedCount > 0 && updatedCount === 0 ? "error" : updatedCount > 0 ? "success" : "info",
          message: `タグ「${tagsToRemove.join("・")}」を一括削除: 更新 ${updatedCount} 件 / 該当なし ${skippedCount} 件${failedCount > 0 ? ` / 失敗 ${failedCount} 件` : ""}`,
        },
      };
    });

    return { updatedCount, skippedCount, failedCount };
  },

  async batchSetRating(entryIds: readonly string[], rating: number): Promise<BatchMutationResult> {
    const safeRating = clampCatalogRating(rating);
    const client = ensureClient();
    const targetSet = new Set(entryIds);
    const beforeEntries = cloneEntries(state.entries);
    const beforeFavoriteIds = [...state.favoriteEntryIds];
    setState((prev) => ({ ...prev, mutating: true, error: null }));

    let updatedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    const updatedMap = new Map<string, AssetLibraryEntryDto_Serialize>();

    for (const entry of beforeEntries) {
      if (!targetSet.has(entry.id)) continue;
      if (entry.recipe.rating === safeRating) {
        skippedCount += 1;
        continue;
      }
      try {
        const saved = await client.updateEntry({ entryId: entry.id, rating: safeRating });
        updatedMap.set(saved.id, saved);
        updatedCount += 1;
      } catch {
        failedCount += 1;
      }
    }

    setState((prev) => {
      const nextEntries = prev.entries.map((item) => updatedMap.get(item.id) ?? item);
      const nextPast =
        updatedCount > 0
          ? pushHistoryStep(prev.historyPast, {
              label: `一括評価変更 ★${safeRating}（${updatedCount}件）`,
              beforeEntries,
              afterEntries: cloneEntries(nextEntries),
              beforeFavoriteIds,
              afterFavoriteIds: [...prev.favoriteEntryIds],
            })
          : prev.historyPast;
      return {
        ...prev,
        entries: nextEntries,
        historyPast: nextPast,
        historyFuture: updatedCount > 0 ? [] : prev.historyFuture,
        mutating: false,
        statusBanner: {
          tone:
            failedCount > 0 && updatedCount === 0 ? "error" : updatedCount > 0 ? "success" : "info",
          message: `星評価を ★${safeRating} へ一括更新: 更新 ${updatedCount} 件 / 変更なし ${skippedCount} 件${failedCount > 0 ? ` / 失敗 ${failedCount} 件` : ""}`,
        },
      };
    });

    return { updatedCount, skippedCount, failedCount };
  },

  async batchDeleteEntries(entryIds: readonly string[]): Promise<BatchMutationResult> {
    const uniqueIds = Array.from(new Set(entryIds));
    if (uniqueIds.length === 0) {
      return { updatedCount: 0, skippedCount: 0, failedCount: 0 };
    }

    const client = ensureClient();
    const beforeEntries = cloneEntries(state.entries);
    const beforeFavoriteIds = [...state.favoriteEntryIds];
    const existingSet = new Set(beforeEntries.map((item) => item.id));
    setState((prev) => ({ ...prev, mutating: true, error: null }));

    const deletedIds = new Set<string>();
    let failedCount = 0;
    let skippedCount = 0;

    for (const id of uniqueIds) {
      if (!existingSet.has(id)) {
        skippedCount += 1;
        continue;
      }
      try {
        await client.deleteEntry(id);
        deletedIds.add(id);
      } catch {
        failedCount += 1;
      }
    }

    const updatedCount = deletedIds.size;

    setState((prev) => {
      const nextEntries = prev.entries.filter((item) => !deletedIds.has(item.id));
      const nextPicked = prev.pickedEntryIds.filter((id) => !deletedIds.has(id));
      const nextFavs = prev.favoriteEntryIds.filter((id) => !deletedIds.has(id));
      if (nextFavs.length !== prev.favoriteEntryIds.length) {
        writePersistedFavoriteIds(nextFavs);
      }
      const nextSelected =
        prev.selectedEntryId && deletedIds.has(prev.selectedEntryId)
          ? (nextEntries[0]?.id ?? null)
          : prev.selectedEntryId;
      const nextPast =
        updatedCount > 0
          ? pushHistoryStep(prev.historyPast, {
              label: `一括削除（${updatedCount}件）`,
              beforeEntries,
              afterEntries: cloneEntries(nextEntries),
              beforeFavoriteIds,
              afterFavoriteIds: nextFavs,
            })
          : prev.historyPast;
      return {
        ...prev,
        entries: nextEntries,
        selectedEntryId: nextSelected,
        pickedEntryIds: nextPicked,
        favoriteEntryIds: nextFavs,
        inspectorMode:
          nextPicked.length === 0 && prev.inspectorMode !== "style_consistency"
            ? "detail"
            : prev.inspectorMode,
        historyPast: nextPast,
        historyFuture: updatedCount > 0 ? [] : prev.historyFuture,
        mutating: false,
        statusBanner: {
          tone: failedCount > 0 && updatedCount === 0 ? "error" : "info",
          message: `選択素材を一括削除: 削除 ${updatedCount} 件${failedCount > 0 ? ` / 失敗 ${failedCount} 件` : ""}（「元に戻す」で復帰可能）`,
        },
      };
    });

    return { updatedCount, skippedCount, failedCount };
  },

  async importCatalogPack(
    rawJson: string,
    duplicateMode: CatalogDuplicateMode,
  ): Promise<CatalogPackImportActionResult> {
    const beforeEntries = cloneEntries(state.entries);
    const beforeFavoriteIds = [...state.favoriteEntryIds];
    const plan = parseAndPlanCatalogImport(rawJson, beforeEntries, duplicateMode);

    if (!plan.ok) {
      setState((prev) => ({
        ...prev,
        statusBanner: {
          tone: "error",
          message: plan.errorMessage ?? "カタログの取り込みに失敗しました",
        },
      }));
      return {
        ok: false,
        errorMessage: plan.errorMessage,
        summary: plan.summary,
      };
    }

    const client = ensureClient();
    setState((prev) => ({ ...prev, mutating: true, error: null }));

    const nextEntries = cloneEntries(beforeEntries);
    const nextFavSet = new Set(beforeFavoriteIds);
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const invalid = plan.summary.invalid;

    try {
      for (const op of plan.operations) {
        if (op.action === "skip") {
          skipped += 1;
          continue;
        }
        if (op.action === "overwrite") {
          // Preserve existing ID, usedInProjects, bible links, and favorite pin state!
          const saved = await client.updateEntry({
            entryId: op.targetEntry.id,
            title: op.record.title,
            rating: op.record.rating,
            tags: [...op.record.tags],
            styleSummary: op.record.styleSummary,
            qualityNotes: op.record.qualityNotes,
            language: op.record.language ?? null,
            prompt: op.record.prompt ?? null,
            script: op.record.script ?? null,
          });
          const idx = nextEntries.findIndex((item) => item.id === saved.id);
          if (idx >= 0) nextEntries[idx] = saved;
          if (op.record.favorite) nextFavSet.add(saved.id);
          updated += 1;
          continue;
        }
        const created = await client.saveAsset({
          sourcePath: op.record.originalFilename,
          title: op.finalTitle,
          kind: op.record.kind,
          rating: op.record.rating,
          tags: [...op.record.tags],
          styleSummary: op.record.styleSummary,
          qualityNotes: op.record.qualityNotes,
          language: op.record.language ?? null,
          prompt: op.record.prompt ?? null,
          script: op.record.script ?? null,
        });
        nextEntries.unshift(created);
        if (op.record.favorite) nextFavSet.add(created.id);
        added += 1;
      }

      const afterFavoriteIds = pruneFavoriteIds(Array.from(nextFavSet), nextEntries);
      writePersistedFavoriteIds(afterFavoriteIds);
      const changed = added > 0 || updated > 0;

      setState((prev) => ({
        ...prev,
        entries: nextEntries,
        selectedEntryId: prev.selectedEntryId ?? nextEntries[0]?.id ?? null,
        favoriteEntryIds: afterFavoriteIds,
        historyPast: changed
          ? pushHistoryStep(prev.historyPast, {
              label: `JSON カタログ取り込み（追加${added}/更新${updated}）`,
              beforeEntries,
              afterEntries: cloneEntries(nextEntries),
              beforeFavoriteIds,
              afterFavoriteIds: [...afterFavoriteIds],
            })
          : prev.historyPast,
        historyFuture: changed ? [] : prev.historyFuture,
        mutating: false,
        statusBanner: {
          tone: changed ? "success" : "info",
          message: `カタログ取込完了: 追加 ${added} 件 / 更新 ${updated} 件 / スキップ ${skipped} 件 / 無効 ${invalid} 件`,
        },
      }));

      return {
        ok: true,
        errorMessage: null,
        summary: { added, updated, skipped, invalid },
      };
    } catch (err) {
      const message = formatErrorMessage(err, "カタログ取り込み中にエラーが発生しました");
      setState((prev) => ({
        ...prev,
        mutating: false,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return {
        ok: false,
        errorMessage: message,
        summary: { added, updated, skipped, invalid },
      };
    }
  },

  async undoLibraryHistory(): Promise<boolean> {
    if (state.historyPast.length === 0 || state.mutating) return false;
    const step = state.historyPast[state.historyPast.length - 1];
    const remainingPast = state.historyPast.slice(0, -1);
    const client = ensureClient();
    setState((prev) => ({ ...prev, mutating: true, error: null }));
    try {
      const restored = await applyEntrySnapshotToClient(client, state.entries, step.beforeEntries);
      const restoredFavs = pruneFavoriteIds(step.beforeFavoriteIds, restored);
      writePersistedFavoriteIds(restoredFavs);
      setState((prev) => ({
        ...prev,
        entries: restored,
        selectedEntryId:
          prev.selectedEntryId && restored.some((e) => e.id === prev.selectedEntryId)
            ? prev.selectedEntryId
            : (restored[0]?.id ?? null),
        pickedEntryIds: prev.pickedEntryIds.filter((id) => restored.some((e) => e.id === id)),
        favoriteEntryIds: restoredFavs,
        historyPast: remainingPast,
        historyFuture: [step, ...prev.historyFuture],
        mutating: false,
        statusBanner: {
          tone: "info",
          message: `元に戻しました: ${step.label}`,
        },
      }));
      return true;
    } catch (err) {
      const message = formatErrorMessage(err, "操作を元に戻せませんでした");
      setState((prev) => ({
        ...prev,
        mutating: false,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return false;
    }
  },

  async redoLibraryHistory(): Promise<boolean> {
    if (state.historyFuture.length === 0 || state.mutating) return false;
    const step = state.historyFuture[0];
    const remainingFuture = state.historyFuture.slice(1);
    const client = ensureClient();
    setState((prev) => ({ ...prev, mutating: true, error: null }));
    try {
      const restored = await applyEntrySnapshotToClient(client, state.entries, step.afterEntries);
      const restoredFavs = pruneFavoriteIds(step.afterFavoriteIds, restored);
      writePersistedFavoriteIds(restoredFavs);
      setState((prev) => ({
        ...prev,
        entries: restored,
        selectedEntryId:
          prev.selectedEntryId && restored.some((e) => e.id === prev.selectedEntryId)
            ? prev.selectedEntryId
            : (restored[0]?.id ?? null),
        pickedEntryIds: prev.pickedEntryIds.filter((id) => restored.some((e) => e.id === id)),
        favoriteEntryIds: restoredFavs,
        historyPast: [...prev.historyPast, step],
        historyFuture: remainingFuture,
        mutating: false,
        statusBanner: {
          tone: "info",
          message: `やり直しました: ${step.label}`,
        },
      }));
      return true;
    } catch (err) {
      const message = formatErrorMessage(err, "操作をやり直せませんでした");
      setState((prev) => ({
        ...prev,
        mutating: false,
        error: message,
        statusBanner: { tone: "error", message },
      }));
      return false;
    }
  },
};
