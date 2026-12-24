import { useSyncExternalStore } from "react";
import {
  applyPresetToState,
  buildScopeKey,
  type CornerPinQuad,
  clonePlanarState,
  cloneQuad,
  cloneSettings,
  createDefaultPlanarState,
  MAX_DURATION_MS,
  MAX_PLANAR_HISTORY_STEPS,
  MAX_PLANAR_KEYFRAMES,
  MIN_DURATION_MS,
  normalizeZero,
  PLANAR_STORAGE_KEY,
  PLANAR_VERSION,
  type PlanarCompositeSettings,
  type PlanarCornerPinState,
  type PlanarEasing,
  type PlanarKeyframe,
  type PlanarPresetId,
  planarStatesEqual,
  STORAGE_JSON_LIMITS,
  scanRawJsonSafety,
  scanStorageEnvelopeSafety,
  sortKeyframesStable,
  validatePlanarStateObject,
  validateQuadGeometry,
  validateSurfaceLabel,
} from "./planarCornerPinEngine";

const QUARANTINED_MARKER = { __quarantined: true as const };

export interface PlanarScopeSnapshot {
  readonly state: PlanarCornerPinState;
  readonly undoStack: readonly PlanarCornerPinState[];
  readonly redoStack: readonly PlanarCornerPinState[];
  readonly loadCorrupted: boolean;
  readonly globalCorrupted: boolean;
}

export interface PlanarMutationResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly keyframeId?: string;
}

interface InternalScopeBucket {
  state: PlanarCornerPinState;
  undoStack: PlanarCornerPinState[];
  redoStack: PlanarCornerPinState[];
  loadCorrupted: boolean;
  quarantined: boolean;
  snapshot: PlanarScopeSnapshot;
}

const listeners = new Set<() => void>();
let buckets = new Map<string, InternalScopeBucket>();
let activeStorageRef: Storage | null = null;
let hydrated = false;
let lastKnownGoodRaw: string | null = null;
let globalCorrupted = false;

// Read-only cache (reads never mutate `buckets` or `localStorage`)
let readOnlyCacheRaw: string | null | undefined;
let readOnlyCacheStorage: Storage | null = null;
let readOnlyCacheCorrupted = false;
let readOnlyCacheMap = new Map<string, PlanarScopeSnapshot>();

const DEFAULT_SNAPSHOT_NORMAL: PlanarScopeSnapshot = {
  state: createDefaultPlanarState(),
  undoStack: [],
  redoStack: [],
  loadCorrupted: false,
  globalCorrupted: false,
};

const DEFAULT_SNAPSHOT_CORRUPTED: PlanarScopeSnapshot = {
  state: createDefaultPlanarState(),
  undoStack: [],
  redoStack: [],
  loadCorrupted: true,
  globalCorrupted: true,
};

function getDefaultStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveStorage(storageOverride?: Storage | null): Storage | null {
  return storageOverride !== undefined ? storageOverride : getDefaultStorage();
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function clearReadOnlyCache(): void {
  readOnlyCacheRaw = undefined;
  readOnlyCacheStorage = null;
  readOnlyCacheCorrupted = false;
  readOnlyCacheMap = new Map();
}

function makeSnapshot(
  bucket: {
    state: PlanarCornerPinState;
    undoStack: PlanarCornerPinState[];
    redoStack: PlanarCornerPinState[];
    loadCorrupted: boolean;
  },
  isGlobalCorrupted: boolean,
): PlanarScopeSnapshot {
  return {
    state: clonePlanarState(bucket.state),
    undoStack: bucket.undoStack.map(clonePlanarState),
    redoStack: bucket.redoStack.map(clonePlanarState),
    loadCorrupted: bucket.loadCorrupted || isGlobalCorrupted,
    globalCorrupted: isGlobalCorrupted,
  };
}

function cloneBucketsMap(src: Map<string, InternalScopeBucket>): Map<string, InternalScopeBucket> {
  const copy = new Map<string, InternalScopeBucket>();
  for (const [k, b] of src.entries()) {
    const state = clonePlanarState(b.state);
    const undoStack = b.undoStack.map(clonePlanarState);
    const redoStack = b.redoStack.map(clonePlanarState);
    copy.set(k, {
      state,
      undoStack,
      redoStack,
      loadCorrupted: b.loadCorrupted,
      quarantined: b.quarantined,
      snapshot: makeSnapshot(
        { state, undoStack, redoStack, loadCorrupted: b.loadCorrupted },
        globalCorrupted,
      ),
    });
  }
  return copy;
}

function parseEnvelopeFromRaw(raw: string | null): {
  readonly parsedBuckets: Map<string, InternalScopeBucket>;
  readonly knownGoodRaw: string | null;
  readonly envelopeCorrupted: boolean;
} {
  const out = new Map<string, InternalScopeBucket>();
  if (raw === null) {
    return { parsedBuckets: out, knownGoodRaw: null, envelopeCorrupted: false };
  }

  const scanRes = scanStorageEnvelopeSafety(raw, STORAGE_JSON_LIMITS);
  if (!scanRes.ok) {
    return { parsedBuckets: out, knownGoodRaw: raw, envelopeCorrupted: true };
  }

  for (const qKey of scanRes.quarantinedScopeKeys) {
    const fallback = createDefaultPlanarState();
    out.set(qKey, {
      state: fallback,
      undoStack: [],
      redoStack: [],
      loadCorrupted: true,
      quarantined: true,
      snapshot: makeSnapshot(
        { state: fallback, undoStack: [], redoStack: [], loadCorrupted: true },
        false,
      ),
    });
  }

  for (const [scopeKey, entryRaw] of scanRes.cleanScopeEntries.entries()) {
    let parsedEntry: unknown;
    try {
      parsedEntry = JSON.parse(entryRaw);
    } catch {
      const fallback = createDefaultPlanarState();
      out.set(scopeKey, {
        state: fallback,
        undoStack: [],
        redoStack: [],
        loadCorrupted: true,
        quarantined: true,
        snapshot: makeSnapshot(
          { state: fallback, undoStack: [], redoStack: [], loadCorrupted: true },
          false,
        ),
      });
      continue;
    }

    const res = validatePlanarStateObject(parsedEntry);
    if (res.ok && res.value) {
      out.set(scopeKey, {
        state: clonePlanarState(res.value),
        undoStack: [],
        redoStack: [],
        loadCorrupted: false,
        quarantined: false,
        snapshot: makeSnapshot(
          { state: res.value, undoStack: [], redoStack: [], loadCorrupted: false },
          false,
        ),
      });
    } else {
      const fallback = createDefaultPlanarState();
      out.set(scopeKey, {
        state: fallback,
        undoStack: [],
        redoStack: [],
        loadCorrupted: true,
        quarantined: true,
        snapshot: makeSnapshot(
          { state: fallback, undoStack: [], redoStack: [], loadCorrupted: true },
          false,
        ),
      });
    }
  }

  return {
    parsedBuckets: out,
    knownGoodRaw: raw,
    envelopeCorrupted: false,
  };
}

function hydrateFromStorage(storageOverride?: Storage | null): Storage | null {
  const storage = resolveStorage(storageOverride);
  if (storage !== activeStorageRef) {
    activeStorageRef = storage;
    hydrated = false;
    buckets = new Map();
    lastKnownGoodRaw = null;
    globalCorrupted = false;
    clearReadOnlyCache();
  }
  if (hydrated) return storage;
  if (!storage) {
    hydrated = true;
    return null;
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(PLANAR_STORAGE_KEY);
  } catch {
    hydrated = true;
    lastKnownGoodRaw = null;
    globalCorrupted = true;
    clearReadOnlyCache();
    return storage;
  }

  const parsed = parseEnvelopeFromRaw(raw);
  buckets = parsed.parsedBuckets;
  lastKnownGoodRaw = parsed.knownGoodRaw;
  globalCorrupted = parsed.envelopeCorrupted;
  hydrated = true;
  clearReadOnlyCache();
  return storage;
}

function serializeEnvelope(map: Map<string, InternalScopeBucket>): string {
  const scopes: Record<string, PlanarCornerPinState | { readonly __quarantined: true }> = {};
  for (const [k, b] of map.entries()) {
    if (b.quarantined) {
      scopes[k] = QUARANTINED_MARKER;
    } else {
      scopes[k] = clonePlanarState(b.state);
    }
  }
  return JSON.stringify({
    version: PLANAR_VERSION,
    scopes,
  });
}

function restoreStorageSafely(storage: Storage, knownGood: string | null): void {
  try {
    if (knownGood === null) {
      storage.removeItem(PLANAR_STORAGE_KEY);
    } else {
      storage.setItem(PLANAR_STORAGE_KEY, knownGood);
    }
  } catch {
    // Absorb secondary rollback failure so in-memory rollback completes cleanly.
  }
}

function getOrCreateWorkingBucket(scopeKey: string): InternalScopeBucket {
  let b = buckets.get(scopeKey);
  if (!b) {
    const d = createDefaultPlanarState();
    b = {
      state: d,
      undoStack: [],
      redoStack: [],
      loadCorrupted: false,
      quarantined: false,
      snapshot: makeSnapshot(
        { state: d, undoStack: [], redoStack: [], loadCorrupted: false },
        globalCorrupted,
      ),
    };
    buckets.set(scopeKey, b);
  }
  return b;
}

function commitWithRollback(
  scopeKey: string,
  prevBuckets: Map<string, InternalScopeBucket>,
  prevKnownGoodRaw: string | null,
  prevGlobalCorrupted: boolean,
  nextState: PlanarCornerPinState,
  nextUndo: PlanarCornerPinState[],
  nextRedo: PlanarCornerPinState[],
  storage: Storage | null,
): PlanarMutationResult {
  const working = getOrCreateWorkingBucket(scopeKey);
  working.state = clonePlanarState(nextState);
  working.undoStack = nextUndo.map(clonePlanarState);
  working.redoStack = nextRedo.map(clonePlanarState);
  working.loadCorrupted = false;
  working.quarantined = false;
  working.snapshot = makeSnapshot(working, false);

  const serialized = serializeEnvelope(buckets);
  const safety = scanRawJsonSafety(serialized, STORAGE_JSON_LIMITS, false);
  if (!safety.ok) {
    buckets = prevBuckets;
    lastKnownGoodRaw = prevKnownGoodRaw;
    globalCorrupted = prevGlobalCorrupted;
    clearReadOnlyCache();
    notifyListeners();
    return {
      ok: false,
      error: "保存容量上限を超えたため直前の状態へ戻しました。",
    };
  }

  if (storage) {
    try {
      storage.setItem(PLANAR_STORAGE_KEY, serialized);
      const readBack = storage.getItem(PLANAR_STORAGE_KEY);
      if (readBack !== serialized) {
        restoreStorageSafely(storage, prevKnownGoodRaw);
        buckets = prevBuckets;
        lastKnownGoodRaw = prevKnownGoodRaw;
        globalCorrupted = prevGlobalCorrupted;
        clearReadOnlyCache();
        notifyListeners();
        return {
          ok: false,
          error: "保存結果の読み戻し検証に失敗したため直前の状態へ戻しました。",
        };
      }
    } catch {
      restoreStorageSafely(storage, prevKnownGoodRaw);
      buckets = prevBuckets;
      lastKnownGoodRaw = prevKnownGoodRaw;
      globalCorrupted = prevGlobalCorrupted;
      clearReadOnlyCache();
      notifyListeners();
      return {
        ok: false,
        error: "ストレージ書き込みに失敗したため直前の状態へ戻しました。",
      };
    }
  }

  lastKnownGoodRaw = serialized;
  globalCorrupted = false;
  clearReadOnlyCache();
  notifyListeners();
  return { ok: true };
}

function commitMutation(
  scopeKey: string,
  nextState: PlanarCornerPinState,
  recordHistory: boolean,
  storageOverride?: Storage | null,
): PlanarMutationResult {
  // Always hydrate BEFORE capturing rollback state so unhydrated writes never drop other scopes.
  const storage = hydrateFromStorage(storageOverride);
  if (globalCorrupted) {
    return {
      ok: false,
      error:
        "保存データのトップレベルが破損しているため上書きを拒否しました。データ保護のため明示的な初期化を行ってください。",
    };
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const prevKnownGoodRaw = lastKnownGoodRaw;
  const prevGlobalCorrupted = globalCorrupted;

  const current = prevBuckets.get(scopeKey);
  const curState = current ? current.state : createDefaultPlanarState();
  const curUndo = current ? current.undoStack : [];
  const curRedo = current ? current.redoStack : [];

  if (
    recordHistory &&
    !current?.quarantined &&
    !current?.loadCorrupted &&
    planarStatesEqual(curState, nextState)
  ) {
    return { ok: true };
  }

  const nextUndo = recordHistory
    ? [...curUndo, clonePlanarState(curState)].slice(-MAX_PLANAR_HISTORY_STEPS)
    : curUndo;
  const nextRedo = recordHistory ? [] : curRedo;

  return commitWithRollback(
    scopeKey,
    prevBuckets,
    prevKnownGoodRaw,
    prevGlobalCorrupted,
    nextState,
    nextUndo,
    nextRedo,
    storage,
  );
}

// ---------- Public subscription & non-destructive reads ----------

export function subscribePlanarCornerPin(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Non-destructive read: never mutates `buckets` or `localStorage`, and preserves
 * `readOnlyCacheCorrupted` across repeated reads.
 */
export function getPlanarCornerPinSnapshot(
  scopeKey: string,
  storageOverride?: Storage | null,
): PlanarScopeSnapshot {
  const storage = resolveStorage(storageOverride);

  // If already hydrated for this exact storage instance, return stable snapshot directly.
  if (hydrated && storage === activeStorageRef) {
    if (globalCorrupted) {
      return DEFAULT_SNAPSHOT_CORRUPTED;
    }
    const existing = buckets.get(scopeKey);
    if (existing) {
      return existing.snapshot;
    }
    return DEFAULT_SNAPSHOT_NORMAL;
  }

  // Unhydrated read-only path (e.g., SSR or before first mutation): parse into readOnlyCache only!
  if (!storage) {
    return DEFAULT_SNAPSHOT_NORMAL;
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(PLANAR_STORAGE_KEY);
  } catch {
    readOnlyCacheStorage = storage;
    readOnlyCacheRaw = undefined;
    readOnlyCacheCorrupted = true;
    readOnlyCacheMap = new Map();
    return DEFAULT_SNAPSHOT_CORRUPTED;
  }

  if (
    readOnlyCacheStorage === storage &&
    readOnlyCacheRaw === raw &&
    (readOnlyCacheCorrupted || readOnlyCacheMap.size >= 0)
  ) {
    if (readOnlyCacheCorrupted) return DEFAULT_SNAPSHOT_CORRUPTED;
    return readOnlyCacheMap.get(scopeKey) ?? DEFAULT_SNAPSHOT_NORMAL;
  }

  const parsed = parseEnvelopeFromRaw(raw);
  readOnlyCacheStorage = storage;
  readOnlyCacheRaw = raw;
  readOnlyCacheCorrupted = parsed.envelopeCorrupted;
  readOnlyCacheMap = new Map();
  for (const [k, b] of parsed.parsedBuckets.entries()) {
    readOnlyCacheMap.set(k, b.snapshot);
  }

  if (readOnlyCacheCorrupted) {
    return DEFAULT_SNAPSHOT_CORRUPTED;
  }
  return readOnlyCacheMap.get(scopeKey) ?? DEFAULT_SNAPSHOT_NORMAL;
}

export function usePlanarCornerPin(
  scopeKey: string,
  storageOverride?: Storage | null,
): PlanarScopeSnapshot {
  return useSyncExternalStore(
    subscribePlanarCornerPin,
    () => getPlanarCornerPinSnapshot(scopeKey, storageOverride),
    () => DEFAULT_SNAPSHOT_NORMAL,
  );
}

// ---------- Actions ----------

function nextSeqForState(state: PlanarCornerPinState): number {
  let maxSeq = -1;
  for (const kf of state.keyframes) {
    if (kf.seq > maxSeq) maxSeq = kf.seq;
  }
  return maxSeq + 1;
}

function makeKeyframeId(state: PlanarCornerPinState): string {
  const used = new Set(state.keyframes.map((k) => k.id));
  let idx = state.keyframes.length;
  while (used.has(`kf-${idx}`)) {
    idx += 1;
  }
  return `kf-${idx}`;
}

function getCurrentStateAfterHydrate(
  scopeKey: string,
  storageOverride?: Storage | null,
): PlanarCornerPinState {
  hydrateFromStorage(storageOverride);
  const b = buckets.get(scopeKey);
  return b ? clonePlanarState(b.state) : createDefaultPlanarState();
}

export function planarCornerPinActions(storageOverride?: Storage | null) {
  return {
    applyPreset(scopeKey: string, presetId: PlanarPresetId): PlanarMutationResult {
      const current = getCurrentStateAfterHydrate(scopeKey, storageOverride);
      const res = applyPresetToState(current, presetId);
      if (!res.ok || !res.value) return { ok: false, error: res.error };
      return commitMutation(scopeKey, res.value, true, storageOverride);
    },

    updateSettings(
      scopeKey: string,
      patch: Partial<PlanarCompositeSettings>,
      recordHistory = true,
    ): PlanarMutationResult {
      const current = getCurrentStateAfterHydrate(scopeKey, storageOverride);
      if (patch.surfaceLabel !== undefined) {
        const labelRes = validateSurfaceLabel(patch.surfaceLabel);
        if (!labelRes.ok || labelRes.value === undefined) {
          return { ok: false, error: labelRes.error };
        }
        patch = { ...patch, surfaceLabel: labelRes.value };
      }
      const next: PlanarCornerPinState = {
        ...current,
        settings: {
          ...cloneSettings(current.settings),
          ...patch,
        },
      };
      const check = validatePlanarStateObject(next);
      if (!check.ok || !check.value) {
        return { ok: false, error: check.error };
      }
      return commitMutation(scopeKey, check.value, recordHistory, storageOverride);
    },

    setDurationMs(scopeKey: string, nextDurationMs: number): PlanarMutationResult {
      const current = getCurrentStateAfterHydrate(scopeKey, storageOverride);
      if (!Number.isFinite(nextDurationMs) || !Number.isInteger(nextDurationMs)) {
        return { ok: false, error: "尺は整数（ms）で入力してください。" };
      }
      if (nextDurationMs < MIN_DURATION_MS || nextDurationMs > MAX_DURATION_MS) {
        return {
          ok: false,
          error: `尺は ${MIN_DURATION_MS}〜${MAX_DURATION_MS} ms の範囲で入力してください。`,
        };
      }
      const maxKfTime = current.keyframes.reduce((m, kf) => Math.max(m, kf.timeMs), 0);
      if (nextDurationMs < maxKfTime) {
        return {
          ok: false,
          error: `既存キーフレームの最大時刻（${maxKfTime}ms）未満へ尺を短縮できません。`,
        };
      }
      return commitMutation(
        scopeKey,
        { ...current, durationMs: nextDurationMs },
        true,
        storageOverride,
      );
    },

    addKeyframe(
      scopeKey: string,
      input: {
        readonly id?: string;
        readonly timeMs: number;
        readonly quad: CornerPinQuad;
        readonly easing?: PlanarEasing;
      },
    ): PlanarMutationResult {
      const current = getCurrentStateAfterHydrate(scopeKey, storageOverride);
      if (current.keyframes.length >= MAX_PLANAR_KEYFRAMES) {
        return {
          ok: false,
          error: `キーフレームは最大 ${MAX_PLANAR_KEYFRAMES} 点までです。`,
        };
      }
      if (!Number.isFinite(input.timeMs)) {
        return { ok: false, error: "キーフレーム時刻は有限数で入力してください。" };
      }
      const roundedTime = normalizeZero(Math.round(input.timeMs));
      if (roundedTime < 0 || roundedTime > current.durationMs) {
        return {
          ok: false,
          error: `キーフレーム時刻は 0〜${current.durationMs} ms の範囲で入力してください。`,
        };
      }
      const geo = validateQuadGeometry(input.quad);
      if (!geo.valid) {
        return { ok: false, error: geo.message ?? "四隅の形状が無効です。" };
      }
      const kfId = input.id?.trim() || makeKeyframeId(current);
      if (current.keyframes.some((k) => k.id === kfId)) {
        return { ok: false, error: `同じID（${kfId}）のキーフレームが既に存在します。` };
      }
      const newKf: PlanarKeyframe = {
        id: kfId,
        timeMs: roundedTime,
        seq: nextSeqForState(current),
        quad: cloneQuad(input.quad),
        easing: input.easing ?? "linear",
      };
      const nextState: PlanarCornerPinState = {
        ...current,
        activePresetId: null,
        keyframes: sortKeyframesStable([...current.keyframes, newKf]),
      };
      const res = commitMutation(scopeKey, nextState, true, storageOverride);
      return res.ok ? { ...res, keyframeId: kfId } : res;
    },

    updateKeyframe(
      scopeKey: string,
      keyframeId: string,
      patch: {
        readonly timeMs?: number;
        readonly quad?: CornerPinQuad;
        readonly easing?: PlanarEasing;
      },
      recordHistory = true,
    ): PlanarMutationResult {
      const current = getCurrentStateAfterHydrate(scopeKey, storageOverride);
      const targetIdx = current.keyframes.findIndex((k) => k.id === keyframeId);
      if (targetIdx < 0) {
        return { ok: false, error: "対象キーフレームが見つかりません。" };
      }
      const existing = current.keyframes[targetIdx];
      let nextTimeMs = existing.timeMs;
      if (patch.timeMs !== undefined) {
        if (!Number.isFinite(patch.timeMs)) {
          return { ok: false, error: "キーフレーム時刻は有限数で入力してください。" };
        }
        nextTimeMs = normalizeZero(Math.round(patch.timeMs));
        if (nextTimeMs < 0 || nextTimeMs > current.durationMs) {
          return {
            ok: false,
            error: `キーフレーム時刻は 0〜${current.durationMs} ms の範囲で入力してください。`,
          };
        }
      }
      let nextQuad = existing.quad;
      if (patch.quad !== undefined) {
        const geo = validateQuadGeometry(patch.quad);
        if (!geo.valid) {
          return { ok: false, error: geo.message ?? "四隅の形状が無効です。" };
        }
        nextQuad = cloneQuad(patch.quad);
      }
      // Preserve `seq` on in-place update so Hold/non-Hold tie-breaking never flips!
      const updatedKf: PlanarKeyframe = {
        id: existing.id,
        timeMs: nextTimeMs,
        seq: existing.seq,
        quad: nextQuad,
        easing: patch.easing ?? existing.easing,
      };
      const nextKeyframes = current.keyframes.map((k, idx) => (idx === targetIdx ? updatedKf : k));
      const nextState: PlanarCornerPinState = {
        ...current,
        activePresetId: patch.quad !== undefined ? null : current.activePresetId,
        keyframes: sortKeyframesStable(nextKeyframes),
      };
      return commitMutation(scopeKey, nextState, recordHistory, storageOverride);
    },

    deleteKeyframe(scopeKey: string, keyframeId: string): PlanarMutationResult {
      const current = getCurrentStateAfterHydrate(scopeKey, storageOverride);
      if (current.keyframes.length <= 1) {
        return {
          ok: false,
          error: "キーフレームは最低 1 点必要なため、最後の 1 点は削除できません。",
        };
      }
      const nextKeyframes = current.keyframes.filter((k) => k.id !== keyframeId);
      if (nextKeyframes.length === current.keyframes.length) {
        return { ok: false, error: "対象キーフレームが見つかりません。" };
      }
      return commitMutation(
        scopeKey,
        {
          ...current,
          activePresetId: null,
          keyframes: sortKeyframesStable(nextKeyframes),
        },
        true,
        storageOverride,
      );
    },

    replaceState(scopeKey: string, nextState: PlanarCornerPinState): PlanarMutationResult {
      const check = validatePlanarStateObject(nextState);
      if (!check.ok || !check.value) {
        return { ok: false, error: check.error };
      }
      return commitMutation(scopeKey, check.value, true, storageOverride);
    },

    resetScope(scopeKey: string): PlanarMutationResult {
      const storage = hydrateFromStorage(storageOverride);
      if (globalCorrupted) {
        return {
          ok: false,
          error:
            "保存データのトップレベルが破損しています。全データを明示初期化する操作を行ってください。",
        };
      }
      const prevBuckets = cloneBucketsMap(buckets);
      const prevKnownGoodRaw = lastKnownGoodRaw;
      const prevGlobalCorrupted = globalCorrupted;
      return commitWithRollback(
        scopeKey,
        prevBuckets,
        prevKnownGoodRaw,
        prevGlobalCorrupted,
        createDefaultPlanarState(),
        [],
        [],
        storage,
      );
    },

    resetCorruptedStorage(): PlanarMutationResult {
      const storage = hydrateFromStorage(storageOverride);
      const prevBuckets = cloneBucketsMap(buckets);
      const prevKnownGoodRaw = lastKnownGoodRaw;
      const prevGlobalCorrupted = globalCorrupted;
      buckets = new Map();
      const emptyEnvelope = JSON.stringify({ version: PLANAR_VERSION, scopes: {} });
      if (storage) {
        try {
          storage.setItem(PLANAR_STORAGE_KEY, emptyEnvelope);
          const readBack = storage.getItem(PLANAR_STORAGE_KEY);
          if (readBack !== emptyEnvelope) {
            restoreStorageSafely(storage, prevKnownGoodRaw);
            buckets = prevBuckets;
            lastKnownGoodRaw = prevKnownGoodRaw;
            globalCorrupted = prevGlobalCorrupted;
            clearReadOnlyCache();
            notifyListeners();
            return { ok: false, error: "初期化後の読み戻し検証に失敗しました。" };
          }
        } catch {
          restoreStorageSafely(storage, prevKnownGoodRaw);
          buckets = prevBuckets;
          lastKnownGoodRaw = prevKnownGoodRaw;
          globalCorrupted = prevGlobalCorrupted;
          clearReadOnlyCache();
          notifyListeners();
          return { ok: false, error: "ストレージの初期化に失敗しました。" };
        }
      }
      lastKnownGoodRaw = emptyEnvelope;
      globalCorrupted = false;
      clearReadOnlyCache();
      notifyListeners();
      return { ok: true };
    },

    undo(scopeKey: string): PlanarMutationResult {
      const storage = hydrateFromStorage(storageOverride);
      if (globalCorrupted) {
        return { ok: false, error: "保存データのトップレベルが破損しているため戻せません。" };
      }
      const prevBuckets = cloneBucketsMap(buckets);
      const prevKnownGoodRaw = lastKnownGoodRaw;
      const prevGlobalCorrupted = globalCorrupted;
      const cur = prevBuckets.get(scopeKey);
      if (!cur || cur.undoStack.length === 0) return { ok: true };
      const prevState = cur.undoStack[cur.undoStack.length - 1];
      const nextUndo = cur.undoStack.slice(0, -1);
      const nextRedo = [...cur.redoStack, clonePlanarState(cur.state)].slice(
        -MAX_PLANAR_HISTORY_STEPS,
      );
      return commitWithRollback(
        scopeKey,
        prevBuckets,
        prevKnownGoodRaw,
        prevGlobalCorrupted,
        prevState,
        nextUndo,
        nextRedo,
        storage,
      );
    },

    redo(scopeKey: string): PlanarMutationResult {
      const storage = hydrateFromStorage(storageOverride);
      if (globalCorrupted) {
        return { ok: false, error: "保存データのトップレベルが破損しているためやり直せません。" };
      }
      const prevBuckets = cloneBucketsMap(buckets);
      const prevKnownGoodRaw = lastKnownGoodRaw;
      const prevGlobalCorrupted = globalCorrupted;
      const cur = prevBuckets.get(scopeKey);
      if (!cur || cur.redoStack.length === 0) return { ok: true };
      const nextState = cur.redoStack[cur.redoStack.length - 1];
      const nextRedo = cur.redoStack.slice(0, -1);
      const nextUndo = [...cur.undoStack, clonePlanarState(cur.state)].slice(
        -MAX_PLANAR_HISTORY_STEPS,
      );
      return commitWithRollback(
        scopeKey,
        prevBuckets,
        prevKnownGoodRaw,
        prevGlobalCorrupted,
        nextState,
        nextUndo,
        nextRedo,
        storage,
      );
    },
  };
}

export function __resetPlanarCornerPinStoreForTests(): void {
  buckets = new Map();
  activeStorageRef = null;
  hydrated = false;
  lastKnownGoodRaw = null;
  globalCorrupted = false;
  clearReadOnlyCache();
}

export { buildScopeKey };
