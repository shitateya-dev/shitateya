import { useSyncExternalStore } from "react";
import type { PathSelectionMaskState } from "./photoProStore";
import {
  buildChannelFromAlphaMask,
  clampSavedSelectionFeatherPx,
  clampSavedSelectionMorphPx,
  computeEffectiveChannelAlpha,
  createSavedSelectionFromActive,
  decodeChannelRawAlpha,
  featherAlphaMask,
  generateUniqueSavedSelectionName,
  importSavedSelectionsPackJson,
  morphAlphaMask,
  SAVED_SELECTION_MAX_CHANNELS,
  type SavedSelectionChannel,
  type SavedSelectionDuplicateMode,
  type SavedSelectionPackImportResult,
  sortSavedSelectionsWithFavoritesFirst,
  validateSavedSelectionChannelRecord,
  validateSavedSelectionName,
} from "./savedSelectionEngine";
import type { SelectionRegion } from "./selectionGeometry";

export const PHOTO_SAVED_SELECTIONS_STORAGE_KEY = "shitateya.photo.savedSelections.v1";
export const MAX_SAVED_SELECTION_HISTORY = 30;

export interface ProjectSavedSelectionBucket {
  readonly channels: readonly SavedSelectionChannel[];
  readonly past: readonly (readonly SavedSelectionChannel[])[];
  readonly future: readonly (readonly SavedSelectionChannel[])[];
}

export interface SavedSelectionMutationResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly channel?: SavedSelectionChannel;
  readonly channels: readonly SavedSelectionChannel[];
  readonly notice?: string;
}

export type SavedSelectionTransformKind = "invert" | "feather" | "expand_contract";

const EMPTY_BUCKET: ProjectSavedSelectionBucket = Object.freeze({
  channels: [],
  past: [],
  future: [],
});

const DANGEROUS_PROJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

let bucketsByProject: Record<string, ProjectSavedSelectionBucket> = Object.create(null);
let initializedFromStorage = false;
const listeners = new Set<() => void>();
let lastKnownStorageOverride: Storage | null | undefined;
let lastResolvedStorage: Storage | null | undefined;
let activeRollbackSnap: StoreSnapshot | null = null;

interface StoreSnapshot {
  readonly buckets: Record<string, ProjectSavedSelectionBucket>;
  readonly initialized: boolean;
  readonly storageOverride: Storage | null | undefined;
  readonly resolvedStorage: Storage | null | undefined;
}

function captureSnapshot(): StoreSnapshot {
  return {
    buckets: bucketsByProject,
    initialized: initializedFromStorage,
    storageOverride: lastKnownStorageOverride,
    resolvedStorage: lastResolvedStorage,
  };
}

function restoreSnapshot(snap: StoreSnapshot): void {
  bucketsByProject = snap.buckets;
  initializedFromStorage = snap.initialized;
  lastKnownStorageOverride = snap.storageOverride;
  lastResolvedStorage = snap.resolvedStorage;
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function resolveStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  if (lastKnownStorageOverride !== undefined) return lastKnownStorageOverride;
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function cloneChannels(channels: readonly SavedSelectionChannel[]): SavedSelectionChannel[] {
  return channels.map((c) => ({ ...c, bounds: { ...c.bounds } }));
}

function loadAllProjectsFromStorage(
  storage: Storage | null,
): Record<string, ProjectSavedSelectionBucket> {
  const result: Record<string, ProjectSavedSelectionBucket> = Object.create(null);
  if (!storage) return result;
  let raw: string | null = null;
  try {
    raw = storage.getItem(PHOTO_SAVED_SELECTIONS_STORAGE_KEY);
  } catch {
    return result;
  }
  if (!raw) return result;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return result;
  }
  const byProject = (parsed as Record<string, unknown>).byProject;
  if (!byProject || typeof byProject !== "object" || Array.isArray(byProject)) {
    return result;
  }

  // Isolate corruption per projectId and reject prototype-pollution keys.
  for (const [projectId, rawList] of Object.entries(byProject as Record<string, unknown>)) {
    if (!projectId || DANGEROUS_PROJECT_KEYS.has(projectId) || !Array.isArray(rawList)) continue;
    const valid: SavedSelectionChannel[] = [];
    let projectCorrupted = false;
    for (const item of rawList) {
      const ch = validateSavedSelectionChannelRecord(item);
      if (!ch) {
        projectCorrupted = true;
        break;
      }
      valid.push(ch);
      if (valid.length >= SAVED_SELECTION_MAX_CHANNELS) break;
    }
    if (!projectCorrupted) {
      result[projectId] = {
        channels: sortSavedSelectionsWithFavoritesFirst(valid),
        past: [],
        future: [],
      };
    }
  }

  return result;
}

function ensureInitialized(storageOverride?: Storage | null): void {
  const resolved = resolveStorage(storageOverride);
  // Skip reload when the underlying Storage instance is unchanged so Undo/Redo history stays intact.
  if (initializedFromStorage && resolved === lastResolvedStorage) {
    activeRollbackSnap = captureSnapshot();
    return;
  }
  activeRollbackSnap = captureSnapshot();
  if (storageOverride !== undefined) {
    lastKnownStorageOverride = storageOverride;
  }
  lastResolvedStorage = resolved;
  bucketsByProject = loadAllProjectsFromStorage(resolved);
  initializedFromStorage = true;
}

function serializePersistedBuckets(map: Record<string, ProjectSavedSelectionBucket>): string {
  const byProject: Record<string, readonly SavedSelectionChannel[]> = Object.create(null);
  for (const [projectId, bucket] of Object.entries(map)) {
    if (!DANGEROUS_PROJECT_KEYS.has(projectId)) {
      byProject[projectId] = bucket.channels;
    }
  }
  return JSON.stringify({ version: 1, byProject });
}

/**
 * 永続化書き込み後に読み戻し完全一致を検証し、失敗時はメモリ上の履歴込み状態を
 * 直前スナップショット（storageOverride 切替前含む）へ完全ロールバックして `ok: false` を返す。
 */
function commitBucketWithVerification(
  projectId: string,
  nextBucket: ProjectSavedSelectionBucket,
  storageOverride?: Storage | null,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const rollbackSnap = activeRollbackSnap ?? captureSnapshot();
  activeRollbackSnap = null;
  const prevMap = bucketsByProject;
  const nextMap: Record<string, ProjectSavedSelectionBucket> = Object.assign(
    Object.create(null),
    bucketsByProject,
    { [projectId]: nextBucket },
  );
  const storage = resolveStorage(storageOverride);

  if (storage) {
    const serialized = serializePersistedBuckets(nextMap);
    try {
      storage.setItem(PHOTO_SAVED_SELECTIONS_STORAGE_KEY, serialized);
    } catch {
      restoreSnapshot(rollbackSnap);
      return {
        ok: false,
        error: "保存領域への書き込みに失敗しました。変更は元に戻されました。",
      };
    }
    let readBack: string | null = null;
    try {
      readBack = storage.getItem(PHOTO_SAVED_SELECTIONS_STORAGE_KEY);
    } catch {
      readBack = null;
    }
    if (readBack !== serialized) {
      try {
        storage.setItem(PHOTO_SAVED_SELECTIONS_STORAGE_KEY, serializePersistedBuckets(prevMap));
      } catch {
        // Ignore rollback write failure
      }
      restoreSnapshot(rollbackSnap);
      return {
        ok: false,
        error: "保存結果の読み戻し検証に失敗しました。変更は元に戻されました。",
      };
    }
  }

  bucketsByProject = nextMap;
  emit();
  return { ok: true };
}

function getBucket(projectId: string | null | undefined): ProjectSavedSelectionBucket {
  if (!projectId) return EMPTY_BUCKET;
  ensureInitialized();
  return bucketsByProject[projectId] ?? EMPTY_BUCKET;
}

function pushUndoBucket(
  prev: ProjectSavedSelectionBucket,
  nextChannels: SavedSelectionChannel[],
): ProjectSavedSelectionBucket {
  const nextPast = [
    ...prev.past.slice(-(MAX_SAVED_SELECTION_HISTORY - 1)),
    cloneChannels(prev.channels),
  ];
  return {
    channels: nextChannels,
    past: nextPast,
    future: [],
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSavedSelectionProjectState(
  projectId: string | null | undefined,
): ProjectSavedSelectionBucket {
  return useSyncExternalStore(
    subscribe,
    () => getBucket(projectId),
    () => getBucket(projectId),
  );
}

export function getSavedSelectionBucket(
  projectId: string | null | undefined,
): ProjectSavedSelectionBucket {
  return getBucket(projectId);
}

export const savedSelectionActions = {
  /** テスト用: メモリ状態とキャッシュを完全破棄し、次回読み込みで `localStorage` のみから復元させる。 */
  resetInMemoryStateForTest(): void {
    bucketsByProject = Object.create(null);
    initializedFromStorage = false;
    lastKnownStorageOverride = undefined;
    lastResolvedStorage = undefined;
    activeRollbackSnap = null;
    emit();
  },
  reloadFromStorage(storageOverride?: Storage | null): void {
    if (storageOverride !== undefined) {
      lastKnownStorageOverride = storageOverride;
    }
    const storage = resolveStorage(storageOverride);
    lastResolvedStorage = storage;
    bucketsByProject = loadAllProjectsFromStorage(storage);
    initializedFromStorage = true;
    activeRollbackSnap = null;
    emit();
  },
  syncStorageIfChanged(storageOverride?: Storage | null): void {
    const resolved = resolveStorage(storageOverride);
    if (initializedFromStorage && resolved === lastResolvedStorage) {
      return;
    }
    this.reloadFromStorage(storageOverride);
  },
  saveActiveSelection(input: {
    projectId: string;
    name: string;
    selection: SelectionRegion | null;
    pathSelectionMask: PathSelectionMaskState | null;
    inverted: boolean;
    canvasWidth: number;
    canvasHeight: number;
    storage?: Storage | null;
  }): SavedSelectionMutationResult {
    ensureInitialized(input.storage);
    const prev = bucketsByProject[input.projectId] ?? EMPTY_BUCKET;
    if (prev.channels.length >= SAVED_SELECTION_MAX_CHANNELS) {
      return {
        ok: false,
        error: `保存上限（${SAVED_SELECTION_MAX_CHANNELS} 件）に達しています。`,
        channels: prev.channels,
      };
    }
    const created = createSavedSelectionFromActive({
      name: input.name,
      existingNames: prev.channels.map((c) => c.name),
      selection: input.selection,
      pathSelectionMask: input.pathSelectionMask,
      inverted: input.inverted,
      canvasWidth: input.canvasWidth,
      canvasHeight: input.canvasHeight,
    });
    if (!created.ok) {
      return { ok: false, error: created.error, channels: prev.channels };
    }
    const nextChannels = sortSavedSelectionsWithFavoritesFirst([...prev.channels, created.channel]);
    const commit = commitBucketWithVerification(
      input.projectId,
      pushUndoBucket(prev, nextChannels),
      input.storage,
    );
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return {
      ok: true,
      channel: created.channel,
      channels: nextChannels,
      notice: `「${created.channel.name}」を保存しました。`,
    };
  },
  renameChannel(
    projectId: string,
    channelId: string,
    rawName: string,
    storage?: Storage | null,
  ): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    const idx = prev.channels.findIndex((c) => c.id === channelId);
    if (idx === -1) {
      return { ok: false, error: "対象のチャンネルが見つかりません。", channels: prev.channels };
    }
    const current = prev.channels[idx];
    const check = validateSavedSelectionName(
      rawName,
      prev.channels.map((c) => c.name),
      current.name,
    );
    if (!check.ok) {
      return { ok: false, error: check.error, channels: prev.channels };
    }
    if (check.normalizedName === current.name) {
      return {
        ok: true,
        channel: current,
        channels: prev.channels,
        notice: "名前の変更はありません。",
      };
    }
    const updated: SavedSelectionChannel = {
      ...current,
      name: check.normalizedName,
      updatedAt: new Date().toISOString(),
    };
    const nextChannels = cloneChannels(prev.channels);
    nextChannels[idx] = updated;
    const commit = commitBucketWithVerification(
      projectId,
      pushUndoBucket(prev, nextChannels),
      storage,
    );
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return {
      ok: true,
      channel: updated,
      channels: nextChannels,
      notice: `「${updated.name}」へ変更しました。`,
    };
  },
  duplicateChannel(
    projectId: string,
    channelId: string,
    storage?: Storage | null,
  ): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    if (prev.channels.length >= SAVED_SELECTION_MAX_CHANNELS) {
      return {
        ok: false,
        error: `保存上限（${SAVED_SELECTION_MAX_CHANNELS} 件）に達しています。`,
        channels: prev.channels,
      };
    }
    const source = prev.channels.find((c) => c.id === channelId);
    if (!source) {
      return { ok: false, error: "複製元のチャンネルが見つかりません。", channels: prev.channels };
    }
    const uniqueName = generateUniqueSavedSelectionName(
      source.name,
      prev.channels.map((c) => c.name),
    );
    const now = new Date().toISOString();
    const copy: SavedSelectionChannel = {
      ...source,
      id: `ssel_${Date.now().toString(36)}_dup_${prev.channels.length + 1}_${Math.floor(Math.random() * 10000)}`,
      name: uniqueName,
      favorite: false,
      bounds: { ...source.bounds },
      createdAt: now,
      updatedAt: now,
    };
    const nextChannels = sortSavedSelectionsWithFavoritesFirst([...prev.channels, copy]);
    const commit = commitBucketWithVerification(
      projectId,
      pushUndoBucket(prev, nextChannels),
      storage,
    );
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return {
      ok: true,
      channel: copy,
      channels: nextChannels,
      notice: `「${copy.name}」を複製しました。`,
    };
  },
  deleteChannel(
    projectId: string,
    channelId: string,
    storage?: Storage | null,
  ): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    const target = prev.channels.find((c) => c.id === channelId);
    if (!target) {
      return {
        ok: false,
        error: "削除対象のチャンネルが見つかりません。",
        channels: prev.channels,
      };
    }
    const nextChannels = prev.channels.filter((c) => c.id !== channelId);
    const commit = commitBucketWithVerification(
      projectId,
      pushUndoBucket(prev, nextChannels),
      storage,
    );
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return {
      ok: true,
      channels: nextChannels,
      notice: `「${target.name}」を削除しました。`,
    };
  },
  toggleFavorite(
    projectId: string,
    channelId: string,
    storage?: Storage | null,
  ): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    const idx = prev.channels.findIndex((c) => c.id === channelId);
    if (idx === -1) {
      return { ok: false, error: "対象のチャンネルが見つかりません。", channels: prev.channels };
    }
    const nextRaw = cloneChannels(prev.channels);
    const updated: SavedSelectionChannel = {
      ...nextRaw[idx],
      favorite: !nextRaw[idx].favorite,
      updatedAt: new Date().toISOString(),
    };
    nextRaw[idx] = updated;
    const nextChannels = sortSavedSelectionsWithFavoritesFirst(nextRaw);
    const commit = commitBucketWithVerification(
      projectId,
      pushUndoBucket(prev, nextChannels),
      storage,
    );
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return { ok: true, channel: updated, channels: nextChannels };
  },
  moveChannel(
    projectId: string,
    channelId: string,
    direction: "up" | "down",
    storage?: Storage | null,
  ): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    const idx = prev.channels.findIndex((c) => c.id === channelId);
    if (idx === -1) {
      return { ok: false, error: "対象のチャンネルが見つかりません。", channels: prev.channels };
    }
    const swapIdx = direction === "up" ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= prev.channels.length) {
      return { ok: true, channel: prev.channels[idx], channels: prev.channels };
    }
    // Keep favorite group separated from non-favorite group.
    if (prev.channels[idx].favorite !== prev.channels[swapIdx].favorite) {
      return { ok: true, channel: prev.channels[idx], channels: prev.channels };
    }
    const nextChannels = cloneChannels(prev.channels);
    const tmp = nextChannels[idx];
    nextChannels[idx] = nextChannels[swapIdx];
    nextChannels[swapIdx] = tmp;
    const commit = commitBucketWithVerification(
      projectId,
      pushUndoBucket(prev, nextChannels),
      storage,
    );
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return { ok: true, channel: nextChannels[swapIdx], channels: nextChannels };
  },
  transformChannel(
    projectId: string,
    channelId: string,
    kind: SavedSelectionTransformKind,
    value = 0,
    storage?: Storage | null,
  ): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    const idx = prev.channels.findIndex((c) => c.id === channelId);
    if (idx === -1) {
      return { ok: false, error: "対象のチャンネルが見つかりません。", channels: prev.channels };
    }
    const target = prev.channels[idx];
    let updated: SavedSelectionChannel | null = null;
    let notice = "";

    if (kind === "invert") {
      const raw = decodeChannelRawAlpha(target);
      if (!raw) {
        return {
          ok: false,
          error: "チャンネルのマスクを読み取れません。",
          channels: prev.channels,
        };
      }
      updated = buildChannelFromAlphaMask({
        baseChannel: target,
        alphaMask: raw,
        width: target.width,
        height: target.height,
        featherPx: target.featherPx,
        inverted: !target.inverted,
      });
      notice = `「${target.name}」を反転しました。`;
    } else if (kind === "feather") {
      if (!Number.isFinite(value)) {
        return {
          ok: false,
          error: "ぼかし半径には有限の数値を指定してください。",
          channels: prev.channels,
        };
      }
      const nextFeather = clampSavedSelectionFeatherPx(value);
      const effective = computeEffectiveChannelAlpha(target);
      if (!effective) {
        return {
          ok: false,
          error: "チャンネルのマスクを読み取れません。",
          channels: prev.channels,
        };
      }
      const feathered = featherAlphaMask(effective, target.width, target.height, nextFeather);
      updated = buildChannelFromAlphaMask({
        baseChannel: target,
        alphaMask: feathered,
        width: target.width,
        height: target.height,
        featherPx: 0,
        inverted: false,
      });
      notice = `「${target.name}」にぼかし ${nextFeather}px を適用しました。`;
    } else {
      if (!Number.isFinite(value)) {
        return {
          ok: false,
          error: "拡張／縮小量には有限の数値を指定してください。",
          channels: prev.channels,
        };
      }
      const delta = clampSavedSelectionMorphPx(value);
      const effective = computeEffectiveChannelAlpha(target);
      if (!effective) {
        return {
          ok: false,
          error: "チャンネルのマスクを読み取れません。",
          channels: prev.channels,
        };
      }
      const morphed = morphAlphaMask(effective, target.width, target.height, delta);
      updated = buildChannelFromAlphaMask({
        baseChannel: target,
        alphaMask: morphed,
        width: target.width,
        height: target.height,
        featherPx: 0,
        inverted: false,
      });
      notice =
        delta === 0
          ? "拡張／縮小量は 0px です。"
          : updated && updated.coveragePct === 0
            ? `「${target.name}」を ${delta > 0 ? `+${delta}` : delta}px 適用した結果、選択範囲が空になりました。`
            : `「${target.name}」を ${delta > 0 ? `+${delta}` : delta}px 適用しました。`;
    }

    if (!updated) {
      return { ok: false, error: "選択範囲の加工に失敗しました。", channels: prev.channels };
    }
    const nextChannels = cloneChannels(prev.channels);
    nextChannels[idx] = updated;
    const commit = commitBucketWithVerification(
      projectId,
      pushUndoBucket(prev, nextChannels),
      storage,
    );
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return { ok: true, channel: updated, channels: nextChannels, notice };
  },
  importPack(
    projectId: string,
    rawJson: string,
    duplicateMode: SavedSelectionDuplicateMode,
    storage?: Storage | null,
  ): SavedSelectionPackImportResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    const res = importSavedSelectionsPackJson(rawJson, prev.channels, duplicateMode);
    if (!res.ok) return res;
    if (res.added > 0 || res.overwritten > 0 || res.renamed > 0) {
      const commit = commitBucketWithVerification(
        projectId,
        pushUndoBucket(prev, cloneChannels(res.channels)),
        storage,
      );
      if (!commit.ok) {
        return {
          ...res,
          ok: false,
          error: commit.error,
          channels: prev.channels,
          added: 0,
          overwritten: 0,
          renamed: 0,
        };
      }
    }
    return res;
  },
  undo(projectId: string, storage?: Storage | null): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    if (prev.past.length === 0) {
      return { ok: true, channels: prev.channels };
    }
    const restored = cloneChannels(prev.past[prev.past.length - 1]);
    const nextBucket: ProjectSavedSelectionBucket = {
      channels: restored,
      past: prev.past.slice(0, -1),
      future: [
        cloneChannels(prev.channels),
        ...prev.future.slice(0, MAX_SAVED_SELECTION_HISTORY - 1),
      ],
    };
    const commit = commitBucketWithVerification(projectId, nextBucket, storage);
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return { ok: true, channels: restored, notice: "保存済み選択範囲の操作を元に戻しました。" };
  },
  redo(projectId: string, storage?: Storage | null): SavedSelectionMutationResult {
    ensureInitialized(storage);
    const prev = bucketsByProject[projectId] ?? EMPTY_BUCKET;
    if (prev.future.length === 0) {
      return { ok: true, channels: prev.channels };
    }
    const reapplied = cloneChannels(prev.future[0]);
    const nextBucket: ProjectSavedSelectionBucket = {
      channels: reapplied,
      past: [...prev.past.slice(-(MAX_SAVED_SELECTION_HISTORY - 1)), cloneChannels(prev.channels)],
      future: prev.future.slice(1),
    };
    const commit = commitBucketWithVerification(projectId, nextBucket, storage);
    if (!commit.ok) {
      return { ok: false, error: commit.error, channels: prev.channels };
    }
    return { ok: true, channels: reapplied, notice: "保存済み選択範囲の操作をやり直しました。" };
  },
};
