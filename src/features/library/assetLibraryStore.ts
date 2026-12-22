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
import type { StyleBibleFormat } from "./assetLibraryStyleBible";

export type AssetLibraryInspectorMode =
  "detail" | "compare" | "style_bible" | "style_consistency" | "replace";

export const MAX_STYLE_BIBLE_REFERENCES = 5;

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
      if (prev.pickedEntryIds.length >= MAX_STYLE_BIBLE_REFERENCES) {
        return {
          ...prev,
          statusBanner: {
            tone: "info",
            message: `お手本・比較に選択できる素材は最大 ${MAX_STYLE_BIBLE_REFERENCES} 件です`,
          },
        };
      }
      return {
        ...prev,
        pickedEntryIds: [...prev.pickedEntryIds, entryId],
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
        return {
          ...prev,
          entries: remaining,
          selectedEntryId: nextSelected,
          pickedEntryIds: nextPicked,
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
};
