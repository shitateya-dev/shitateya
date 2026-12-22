import {
  HISTORY_WORKSPACE_META,
  type HistoryEntry,
  type HistoryWorkspaceKind,
} from "./historyStore";

export const HISTORY_BOOKMARKS_STORAGE_KEY = "shitateya.history.bookmarks.v1";

export interface HistoryStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const memoryBookmarks = new Set<string>();

function resolveStorage(explicit?: HistoryStorageLike | null): HistoryStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to in-memory store
  }
  return null;
}

export function loadHistoryBookmarks(storage?: HistoryStorageLike | null): string[] {
  const target = resolveStorage(storage);
  if (!target) {
    return Array.from(memoryBookmarks);
  }
  try {
    const raw = target.getItem(HISTORY_BOOKMARKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const rawIds = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { ids?: unknown }).ids)
        ? (parsed as { ids: unknown[] }).ids
        : null;
    if (!rawIds) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of rawIds) {
      if (typeof item === "string") {
        const clean = item.trim();
        if (clean.length > 0 && !seen.has(clean)) {
          seen.add(clean);
          result.push(clean);
        }
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function saveHistoryBookmarks(
  ids: readonly string[],
  storage?: HistoryStorageLike | null,
): void {
  const unique = Array.from(new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0)));
  memoryBookmarks.clear();
  for (const id of unique) memoryBookmarks.add(id);
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    target.setItem(HISTORY_BOOKMARKS_STORAGE_KEY, JSON.stringify({ version: 1, ids: unique }));
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function clearHistoryBookmarks(storage?: HistoryStorageLike | null): void {
  memoryBookmarks.clear();
  const target = resolveStorage(storage);
  if (!target?.removeItem) return;
  try {
    target.removeItem(HISTORY_BOOKMARKS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function toggleHistoryBookmark(currentIds: readonly string[], entryId: string): string[] {
  const clean = entryId.trim();
  if (!clean) return [...currentIds];
  if (currentIds.includes(clean)) {
    return currentIds.filter((id) => id !== clean);
  }
  return [...currentIds, clean];
}

export function countActiveHistoryBookmarks<TSnapshot>(
  entries: readonly HistoryEntry<TSnapshot>[],
  bookmarkedIds: ReadonlySet<string>,
): number {
  let count = 0;
  for (const entry of entries) {
    if (bookmarkedIds.has(entry.id)) {
      count += 1;
    }
  }
  return count;
}

export interface FilterHistoryEntriesInput<TSnapshot> {
  readonly entries: readonly HistoryEntry<TSnapshot>[];
  readonly workspaceFilter: HistoryWorkspaceKind | "all";
  readonly query: string;
  readonly bookmarksOnly: boolean;
  readonly bookmarkedIds: ReadonlySet<string>;
}

export interface IndexedHistoryEntry<TSnapshot> {
  readonly entry: HistoryEntry<TSnapshot>;
  readonly index: number;
}

export function filterHistoryEntries<TSnapshot>({
  entries,
  workspaceFilter,
  query,
  bookmarksOnly,
  bookmarkedIds,
}: FilterHistoryEntriesInput<TSnapshot>): IndexedHistoryEntry<TSnapshot>[] {
  const needle = query.trim().toLowerCase();
  const filtered: IndexedHistoryEntry<TSnapshot>[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (workspaceFilter !== "all" && entry.workspace !== workspaceFilter) {
      continue;
    }
    if (bookmarksOnly && !bookmarkedIds.has(entry.id)) {
      continue;
    }
    if (needle.length > 0) {
      const wsMeta = HISTORY_WORKSPACE_META[entry.workspace];
      const haystack =
        `${entry.label} ${entry.summary} ${wsMeta.label} ${wsMeta.shortLabel}`.toLowerCase();
      if (!haystack.includes(needle)) {
        continue;
      }
    }
    filtered.push({ entry, index });
  }
  return filtered;
}
