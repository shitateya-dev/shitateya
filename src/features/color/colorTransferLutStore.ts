/**
 * Scoped persistence & 50-step Undo/Redo store for Color Transfer & 3D LUT Studio.
 *
 * Guarantees:
 * - Separate `projectId` + `clipScopeKey` namespace (`encodeURIComponent` collision-safe)
 * - `Map`-based buckets + `Object.create(null)` + `Object.hasOwn` (immune to `toString`, `__proto__`, etc.)
 * - Separate single-pack (1 MiB / 10k nodes / depth 16) vs aggregate storage (4 MiB / 100k nodes / depth 16) caps
 * - Per-scope quarantine retaining unpolluted `__quarantined` marker; blocks normal writes while quarantined
 * - Unhydrated write protection (never overwrites existing storage before hydrate)
 * - 3-point rollback on storage write failure (state + history + internal snapshot)
 */

import { useSyncExternalStore } from "react";
import {
  COLOR_TRANSFER_SCHEMA,
  type ColorTransferConfig,
  createDefaultColorTransferConfig,
  type LabDistributionStats,
  MAX_JSON_DEPTH,
  parseStrictJsonText,
  utf8ByteLength,
  validateColorTransferConfig,
  validateLabDistributionStats,
} from "./colorTransferLutEngine";

export const COLOR_TRANSFER_STORAGE_KEY = "shitateya.color_transfer_lut.v1";
export const STORAGE_MAX_UTF8_BYTES = 4_194_304; // 4 MiB
export const STORAGE_MAX_NODES = 100_000;
export const MAX_UNDO_DEPTH = 50;

export interface ColorTransferSnapshot {
  readonly config: ColorTransferConfig;
  readonly customReferenceStats: LabDistributionStats | null;
}

export interface ColorTransferBucketState {
  readonly config: ColorTransferConfig;
  readonly customReferenceStats: LabDistributionStats | null;
  readonly historyPast: readonly ColorTransferSnapshot[];
  readonly historyFuture: readonly ColorTransferSnapshot[];
  readonly quarantined: boolean;
  readonly storageError: string | null;
}

interface RawBucketEntry {
  readonly config: ColorTransferConfig;
  readonly customReferenceStats: LabDistributionStats | null;
}

interface StoreInternal {
  hydrated: boolean;
  buckets: Map<string, ColorTransferBucketState>;
  rawQuarantinedEntries: Map<string, unknown>;
  storageTopLevelError: string | null;
  cachedTopLevelErrorBucket: ColorTransferBucketState | null;
}

const state: StoreInternal = {
  hydrated: false,
  buckets: new Map(),
  rawQuarantinedEntries: new Map(),
  storageTopLevelError: null,
  cachedTopLevelErrorBucket: null,
};

function setTopLevelError(message: string | null): void {
  state.storageTopLevelError = message;
  state.cachedTopLevelErrorBucket = message
    ? {
        ...DEFAULT_FALLBACK_BUCKET,
        quarantined: true,
        storageError: message,
      }
    : null;
}

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

export function normalizeNamespaceKey(projectId?: string, clipScopeKey?: string): string {
  const proj =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : "default";
  const clip =
    typeof clipScopeKey === "string" && clipScopeKey.trim().length > 0
      ? clipScopeKey.trim()
      : "__default__";
  return `p=${encodeURIComponent(proj)}&c=${encodeURIComponent(clip)}`;
}

function makeDefaultBucket(): ColorTransferBucketState {
  return {
    config: createDefaultColorTransferConfig(),
    customReferenceStats: null,
    historyPast: [],
    historyFuture: [],
    quarantined: false,
    storageError: null,
  };
}

function cloneStats(stats: LabDistributionStats | null): LabDistributionStats | null {
  if (!stats) return null;
  return {
    mean: [stats.mean[0], stats.mean[1], stats.mean[2]],
    covariance: [
      [stats.covariance[0][0], stats.covariance[0][1], stats.covariance[0][2]],
      [stats.covariance[1][0], stats.covariance[1][1], stats.covariance[1][2]],
      [stats.covariance[2][0], stats.covariance[2][1], stats.covariance[2][2]],
    ],
    sampleCount: stats.sampleCount,
  };
}

function cloneSnapshot(s: ColorTransferSnapshot): ColorTransferSnapshot {
  return {
    config: { ...s.config },
    customReferenceStats: cloneStats(s.customReferenceStats),
  };
}

function configsEqual(a: ColorTransferConfig, b: ColorTransferConfig): boolean {
  return (
    a.referenceId === b.referenceId &&
    a.method === b.method &&
    a.intensity === b.intensity &&
    a.preserveLuminance === b.preserveLuminance &&
    a.maxGain === b.maxGain &&
    a.lutSize === b.lutSize &&
    a.wipePosition === b.wipePosition &&
    a.customTitle === b.customTitle
  );
}

function statsEqual(a: LabDistributionStats | null, b: LabDistributionStats | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.sampleCount !== b.sampleCount) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a.mean[i] !== b.mean[i]) return false;
    for (let j = 0; j < 3; j += 1) {
      if (a.covariance[i][j] !== b.covariance[i][j]) return false;
    }
  }
  return true;
}

function getStorage(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function isQuarantinedMarker(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value as Record<string, unknown>).length === 1 &&
      Object.hasOwn(value, "__quarantined") &&
      (value as Record<string, unknown>).__quarantined === true,
  );
}

function hasQuarantinedKeyDeep(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some(hasQuarantinedKeyDeep);
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (key === "__quarantined") return true;
    if (hasQuarantinedKeyDeep(obj[key])) return true;
  }
  return false;
}

function makeQuarantineError(scopeMessage?: string): string {
  return (
    scopeMessage ??
    "このクリップの保存データが破損しているため隔離されています。通常保存は停止中です。「隔離を解除して初期化」で復旧できます。"
  );
}

function parseBucketEntry(
  raw: unknown,
):
  | { readonly ok: true; readonly entry: RawBucketEntry }
  | { readonly ok: false; readonly quarantined: boolean } {
  if (isQuarantinedMarker(raw)) {
    return { ok: false, quarantined: true };
  }
  if (hasQuarantinedKeyDeep(raw)) {
    return { ok: false, quarantined: false };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, quarantined: false };
  }
  const obj = raw as Record<string, unknown>;
  if (!Object.hasOwn(obj, "config")) {
    return { ok: false, quarantined: false };
  }
  const cfgRes = validateColorTransferConfig(obj.config);
  if (!cfgRes.ok) {
    return { ok: false, quarantined: false };
  }
  let customStats: LabDistributionStats | null = null;
  if (Object.hasOwn(obj, "customReferenceStats") && obj.customReferenceStats !== null) {
    customStats = validateLabDistributionStats(obj.customReferenceStats);
    if (!customStats) {
      return { ok: false, quarantined: false };
    }
  }
  return {
    ok: true,
    entry: { config: cfgRes.config, customReferenceStats: customStats },
  };
}

function readAndHydrateInternal(): void {
  state.buckets = new Map();
  state.rawQuarantinedEntries = new Map();
  setTopLevelError(null);
  state.hydrated = true;

  const storage = getStorage();
  if (!storage) return;

  let raw: string | null = null;
  try {
    raw = storage.getItem(COLOR_TRANSFER_STORAGE_KEY);
  } catch {
    setTopLevelError("保存領域の読み取りに失敗しました。");
    return;
  }
  if (raw === null || raw.trim().length === 0) return;

  // Non-destructive read: never call setItem/removeItem on parse failure!
  const parsed = parseStrictJsonText(raw, {
    maxBytes: STORAGE_MAX_UTF8_BYTES,
    maxNodes: STORAGE_MAX_NODES,
    maxDepth: MAX_JSON_DEPTH,
    forbidQuarantinedKey: false,
  });
  if (!parsed.ok) {
    setTopLevelError(`保存データが破損しているか上限を超過しています（${parsed.message}）。`);
    return;
  }

  const root = parsed.value;
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    setTopLevelError("保存データのトップレベル形式が不正です。");
    return;
  }
  const rootObj = root as Record<string, unknown>;
  if (!Object.hasOwn(rootObj, "schema") || rootObj.schema !== COLOR_TRANSFER_SCHEMA) {
    setTopLevelError("保存データのスキーマバージョンが一致しません。");
    return;
  }
  if (
    !Object.hasOwn(rootObj, "scopes") ||
    !rootObj.scopes ||
    typeof rootObj.scopes !== "object" ||
    Array.isArray(rootObj.scopes)
  ) {
    setTopLevelError("保存データのスコープ一覧が不正です。");
    return;
  }

  const scopesObj = rootObj.scopes as Record<string, unknown>;
  for (const key of Object.keys(scopesObj)) {
    const val = scopesObj[key];
    const parsedEntry = parseBucketEntry(val);
    if (!parsedEntry.ok) {
      state.rawQuarantinedEntries.set(
        key,
        parsedEntry.quarantined ? { __quarantined: true } : { __quarantined: true },
      );
      state.buckets.set(key, {
        ...makeDefaultBucket(),
        quarantined: true,
        storageError: makeQuarantinedScopeMessage(),
      });
    } else {
      state.buckets.set(key, {
        config: parsedEntry.entry.config,
        customReferenceStats: parsedEntry.entry.customReferenceStats,
        historyPast: [],
        historyFuture: [],
        quarantined: false,
        storageError: null,
      });
    }
  }
}

function makeQuarantinedScopeMessage(): string {
  return makeQuarantineError();
}

function serializeAllScopes(): string {
  const scopes: Record<string, unknown> = Object.create(null);
  for (const [k, bucket] of state.buckets.entries()) {
    if (bucket.quarantined) {
      scopes[k] = { __quarantined: true };
    } else {
      scopes[k] = {
        config: bucket.config,
        customReferenceStats: bucket.customReferenceStats,
      };
    }
  }
  for (const [k, marker] of state.rawQuarantinedEntries.entries()) {
    if (!Object.hasOwn(scopes, k)) {
      scopes[k] = marker;
    }
  }
  const payload = Object.create(null) as Record<string, unknown>;
  payload.schema = COLOR_TRANSFER_SCHEMA;
  payload.scopes = scopes;
  return JSON.stringify(payload);
}

function persistToStorage():
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string } {
  if (!state.hydrated) {
    return { ok: false, message: "保存データの初期化が完了していないため書き込みを保留しました。" };
  }
  const storage = getStorage();
  if (!storage) {
    return { ok: true };
  }
  try {
    const serialized = serializeAllScopes();
    if (utf8ByteLength(serialized) > STORAGE_MAX_UTF8_BYTES) {
      return { ok: false, message: "合算保存サイズが上限（4 MiB）を超えるため保存できません。" };
    }
    storage.setItem(COLOR_TRANSFER_STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    return { ok: false, message: "保存領域への書き込みに失敗しました。変更を元に戻しました。" };
  }
}

function ensureBucket(nsKey: string): ColorTransferBucketState {
  if (!state.hydrated) {
    readAndHydrateInternal();
  }
  const existing = state.buckets.get(nsKey);
  if (existing) return existing;
  const fresh = makeDefaultBucket();
  if (state.cachedTopLevelErrorBucket) {
    return state.cachedTopLevelErrorBucket;
  }
  state.buckets.set(nsKey, fresh);
  return fresh;
}

const DEFAULT_FALLBACK_BUCKET = makeDefaultBucket();

export function getColorTransferBucket(
  projectId?: string,
  clipScopeKey?: string,
): ColorTransferBucketState {
  if (!state.hydrated) {
    return DEFAULT_FALLBACK_BUCKET;
  }
  const nsKey = normalizeNamespaceKey(projectId, clipScopeKey);
  const existing = state.buckets.get(nsKey);
  if (existing) return existing;
  if (state.cachedTopLevelErrorBucket) {
    return state.cachedTopLevelErrorBucket;
  }
  return DEFAULT_FALLBACK_BUCKET;
}

export function subscribeColorTransfer(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useColorTransferBucket(
  projectId?: string,
  clipScopeKey?: string,
): ColorTransferBucketState {
  return useSyncExternalStore(
    subscribeColorTransfer,
    () => getColorTransferBucket(projectId, clipScopeKey),
    () => DEFAULT_FALLBACK_BUCKET,
  );
}

export interface StoreMutationResult {
  readonly ok: boolean;
  readonly message: string | null;
}

export const colorTransferActions = {
  ensureHydrated(): void {
    if (!state.hydrated) {
      readAndHydrateInternal();
      emit();
    }
  },

  /** Re-reads storage non-destructively (used by tests and explicit recovery checks). */
  rehydrate(): void {
    readAndHydrateInternal();
    emit();
  },

  resetMemoryForTest(): void {
    state.hydrated = false;
    state.buckets = new Map();
    state.rawQuarantinedEntries = new Map();
    setTopLevelError(null);
    emit();
  },

  commitConfig(
    projectId: string | undefined,
    clipScopeKey: string | undefined,
    patch: Partial<ColorTransferConfig>,
    customStatsOverride?: LabDistributionStats | null,
  ): StoreMutationResult {
    const nsKey = normalizeNamespaceKey(projectId, clipScopeKey);
    const prevBucket = ensureBucket(nsKey);
    if (prevBucket.quarantined || state.storageTopLevelError) {
      return {
        ok: false,
        message: prevBucket.storageError ?? state.storageTopLevelError ?? makeQuarantineError(),
      };
    }

    const nextConfig: ColorTransferConfig = {
      ...prevBucket.config,
      ...patch,
    };
    const nextStats =
      customStatsOverride !== undefined
        ? cloneStats(customStatsOverride)
        : prevBucket.customReferenceStats;

    if (
      configsEqual(prevBucket.config, nextConfig) &&
      statsEqual(prevBucket.customReferenceStats, nextStats)
    ) {
      return { ok: true, message: null };
    }

    const prevSnapshot: ColorTransferSnapshot = cloneSnapshot({
      config: prevBucket.config,
      customReferenceStats: prevBucket.customReferenceStats,
    });
    const nextPast = [...prevBucket.historyPast, prevSnapshot];
    if (nextPast.length > MAX_UNDO_DEPTH) {
      nextPast.splice(0, nextPast.length - MAX_UNDO_DEPTH);
    }

    const nextBucket: ColorTransferBucketState = {
      config: nextConfig,
      customReferenceStats: nextStats,
      historyPast: nextPast,
      historyFuture: [],
      quarantined: false,
      storageError: null,
    };

    // Apply optimistically, persist, and perform 3-point rollback on failure
    state.buckets.set(nsKey, nextBucket);
    const persisted = persistToStorage();
    if (!persisted.ok) {
      state.buckets.set(nsKey, {
        ...prevBucket,
        storageError: persisted.message,
      });
      emit();
      return { ok: false, message: persisted.message };
    }
    emit();
    return { ok: true, message: null };
  },

  undo(projectId: string | undefined, clipScopeKey: string | undefined): StoreMutationResult {
    const nsKey = normalizeNamespaceKey(projectId, clipScopeKey);
    const prevBucket = ensureBucket(nsKey);
    if (prevBucket.quarantined || state.storageTopLevelError) {
      return { ok: false, message: prevBucket.storageError ?? makeQuarantineError() };
    }
    if (prevBucket.historyPast.length === 0) return { ok: true, message: null };

    const target = prevBucket.historyPast[prevBucket.historyPast.length - 1];
    const currentSnap: ColorTransferSnapshot = cloneSnapshot({
      config: prevBucket.config,
      customReferenceStats: prevBucket.customReferenceStats,
    });
    const nextBucket: ColorTransferBucketState = {
      config: { ...target.config },
      customReferenceStats: cloneStats(target.customReferenceStats),
      historyPast: prevBucket.historyPast.slice(0, -1),
      historyFuture: [currentSnap, ...prevBucket.historyFuture].slice(0, MAX_UNDO_DEPTH),
      quarantined: false,
      storageError: null,
    };
    state.buckets.set(nsKey, nextBucket);
    const persisted = persistToStorage();
    if (!persisted.ok) {
      state.buckets.set(nsKey, { ...prevBucket, storageError: persisted.message });
      emit();
      return { ok: false, message: persisted.message };
    }
    emit();
    return { ok: true, message: null };
  },

  redo(projectId: string | undefined, clipScopeKey: string | undefined): StoreMutationResult {
    const nsKey = normalizeNamespaceKey(projectId, clipScopeKey);
    const prevBucket = ensureBucket(nsKey);
    if (prevBucket.quarantined || state.storageTopLevelError) {
      return { ok: false, message: prevBucket.storageError ?? makeQuarantineError() };
    }
    if (prevBucket.historyFuture.length === 0) return { ok: true, message: null };

    const target = prevBucket.historyFuture[0];
    const currentSnap: ColorTransferSnapshot = cloneSnapshot({
      config: prevBucket.config,
      customReferenceStats: prevBucket.customReferenceStats,
    });
    const nextPast = [...prevBucket.historyPast, currentSnap];
    if (nextPast.length > MAX_UNDO_DEPTH) {
      nextPast.splice(0, nextPast.length - MAX_UNDO_DEPTH);
    }
    const nextBucket: ColorTransferBucketState = {
      config: { ...target.config },
      customReferenceStats: cloneStats(target.customReferenceStats),
      historyPast: nextPast,
      historyFuture: prevBucket.historyFuture.slice(1),
      quarantined: false,
      storageError: null,
    };
    state.buckets.set(nsKey, nextBucket);
    const persisted = persistToStorage();
    if (!persisted.ok) {
      state.buckets.set(nsKey, { ...prevBucket, storageError: persisted.message });
      emit();
      return { ok: false, message: persisted.message };
    }
    emit();
    return { ok: true, message: null };
  },

  clearQuarantineAndReset(
    projectId: string | undefined,
    clipScopeKey: string | undefined,
  ): StoreMutationResult {
    if (!state.hydrated) readAndHydrateInternal();
    const nsKey = normalizeNamespaceKey(projectId, clipScopeKey);
    const prevBuckets = new Map(state.buckets);
    const prevRawQuarantined = new Map(state.rawQuarantinedEntries);
    const prevTopErr = state.storageTopLevelError;

    // If top-level storage itself was corrupt, explicit reset initializes a clean envelope
    if (state.storageTopLevelError) {
      setTopLevelError(null);
      state.buckets = new Map([[nsKey, makeDefaultBucket()]]);
      state.rawQuarantinedEntries = new Map();
    } else {
      state.rawQuarantinedEntries.delete(nsKey);
      state.buckets.set(nsKey, makeDefaultBucket());
    }

    const persisted = persistToStorage();
    if (!persisted.ok) {
      setTopLevelError(prevTopErr);
      state.buckets = prevBuckets;
      state.rawQuarantinedEntries = prevRawQuarantined;
      emit();
      return { ok: false, message: persisted.message };
    }
    emit();
    return { ok: true, message: "隔離を解除し、既定設定へ初期化しました。" };
  },
};
