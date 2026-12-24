import { useSyncExternalStore } from "react";
import {
  type BrushDynamicsSettings,
  type BrushPresetId,
  brushSettingsEqual,
  cloneBrushSettings,
  DEFAULT_BRUSH_DYNAMICS_SETTINGS,
  getBrushPresetById,
  isNullOrPlainObject,
  MAX_BRUSH_HISTORY_STEPS,
  STORAGE_JSON_LIMITS,
  scanStrictJson,
  validateBrushSettingsStrict,
  validatePresetLabel,
} from "./brushDynamicsEngine";

export const BRUSH_DYNAMICS_STORAGE_KEY = "shitateya.photo.brushDynamics.v1" as const;
const STORAGE_VERSION = 1 as const;
const DEFAULT_PROJECT_ID = "default_project";
const DEFAULT_LAYER_NAME = "default_layer";
const QUARANTINED_MARKER = { __quarantined: true as const };

export interface BrushDynamicsScopeState {
  readonly presetName: string;
  readonly settings: BrushDynamicsSettings;
}

export interface BrushDynamicsScopeSnapshot {
  readonly state: BrushDynamicsScopeState;
  readonly undoStack: readonly BrushDynamicsScopeState[];
  readonly redoStack: readonly BrushDynamicsScopeState[];
  readonly quarantined: boolean;
  readonly loadCorrupted: boolean;
  readonly globalCorrupted: boolean;
}

export interface BrushDynamicsMutationResult {
  readonly ok: boolean;
  readonly error?: string;
}

interface InternalScopeBucket {
  state: BrushDynamicsScopeState;
  undoStack: BrushDynamicsScopeState[];
  redoStack: BrushDynamicsScopeState[];
  quarantined: boolean;
  loadCorrupted: boolean;
  snapshot: BrushDynamicsScopeSnapshot;
}

const listeners = new Set<() => void>();
let buckets = new Map<string, InternalScopeBucket>();
let rawQuarantinedMap = new Map<string, unknown>();
let activeStorageRef: Storage | null = null;
let hydrated = false;
let lastKnownGoodRaw: string | null = null;
let globalCorrupted = false;

// Read-only cache (reads never mutate `buckets` or `localStorage`)
let roCacheRaw: string | null | undefined;
let roCacheStorage: Storage | null = null;
let roCacheCorrupted = false;
let roCacheMap = new Map<string, BrushDynamicsScopeSnapshot>();

function createDefaultState(): BrushDynamicsScopeState {
  return {
    presetName: getBrushPresetById("g_pen").label,
    settings: cloneBrushSettings(DEFAULT_BRUSH_DYNAMICS_SETTINGS),
  };
}

function cloneScopeState(state: BrushDynamicsScopeState): BrushDynamicsScopeState {
  return {
    presetName: state.presetName,
    settings: cloneBrushSettings(state.settings),
  };
}

function scopeStatesEqual(a: BrushDynamicsScopeState, b: BrushDynamicsScopeState): boolean {
  return a.presetName === b.presetName && brushSettingsEqual(a.settings, b.settings);
}

const DEFAULT_SNAPSHOT_NORMAL: BrushDynamicsScopeSnapshot = {
  state: createDefaultState(),
  undoStack: [],
  redoStack: [],
  quarantined: false,
  loadCorrupted: false,
  globalCorrupted: false,
};

const DEFAULT_SNAPSHOT_CORRUPTED: BrushDynamicsScopeSnapshot = {
  state: createDefaultState(),
  undoStack: [],
  redoStack: [],
  quarantined: true,
  loadCorrupted: true,
  globalCorrupted: true,
};

/**
 * Replaces lone surrogates so `encodeURIComponent` never throws URIError.
 */
function sanitizeForUriEncoding(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += raw[i] + raw[i + 1];
        i += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += raw[i];
    }
  }
  return out;
}

export function buildBrushDynamicsScopeKey(projectId?: string, layerName?: string): string {
  const pid =
    typeof projectId === "string" && projectId.trim().length > 0
      ? projectId.trim()
      : DEFAULT_PROJECT_ID;
  const lname =
    typeof layerName === "string" && layerName.trim().length > 0
      ? layerName.trim()
      : DEFAULT_LAYER_NAME;
  return `${encodeURIComponent(sanitizeForUriEncoding(pid))}::${encodeURIComponent(sanitizeForUriEncoding(lname))}`;
}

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

function safeGetItem(storage: Storage | null): { ok: true; raw: string | null } | { ok: false } {
  if (!storage) return { ok: true, raw: null };
  try {
    return { ok: true, raw: storage.getItem(BRUSH_DYNAMICS_STORAGE_KEY) };
  } catch {
    return { ok: false };
  }
}

function clearReadOnlyCache(): void {
  roCacheRaw = undefined;
  roCacheStorage = null;
  roCacheCorrupted = false;
  roCacheMap = new Map();
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function buildSnapshot(
  bucket: {
    state: BrushDynamicsScopeState;
    undoStack: BrushDynamicsScopeState[];
    redoStack: BrushDynamicsScopeState[];
    quarantined: boolean;
    loadCorrupted: boolean;
  },
  isGlobalCorrupted: boolean,
): BrushDynamicsScopeSnapshot {
  return {
    state: cloneScopeState(bucket.state),
    undoStack: bucket.undoStack.map(cloneScopeState),
    redoStack: bucket.redoStack.map(cloneScopeState),
    quarantined: bucket.quarantined,
    loadCorrupted: bucket.loadCorrupted,
    globalCorrupted: isGlobalCorrupted,
  };
}

function parseEnvelope(raw: string): {
  globalCorrupted: boolean;
  buckets: Map<string, InternalScopeBucket>;
  quarantinedRaw: Map<string, unknown>;
} {
  const scanned = scanStrictJson(raw, {
    limits: STORAGE_JSON_LIMITS,
    allowQuarantinedKey: true,
    allowForbiddenKeysInMapKeys: true,
  });
  if (!scanned.ok || !isNullOrPlainObject(scanned.value)) {
    return { globalCorrupted: true, buckets: new Map(), quarantinedRaw: new Map() };
  }

  const root = scanned.value;
  if (root.version !== STORAGE_VERSION || !isNullOrPlainObject(root.scopes)) {
    return { globalCorrupted: true, buckets: new Map(), quarantinedRaw: new Map() };
  }
  for (const key of Object.keys(root)) {
    if (key !== "version" && key !== "scopes" && key !== "__quarantined") {
      return { globalCorrupted: true, buckets: new Map(), quarantinedRaw: new Map() };
    }
  }
  if (Object.hasOwn(root, "__quarantined") && !isNullOrPlainObject(root.__quarantined)) {
    return { globalCorrupted: true, buckets: new Map(), quarantinedRaw: new Map() };
  }

  const parsedBuckets = new Map<string, InternalScopeBucket>();
  const parsedQuarantined = new Map<string, unknown>();

  if (isNullOrPlainObject(root.__quarantined)) {
    for (const qKey of Object.keys(root.__quarantined)) {
      if (Object.hasOwn(root.__quarantined, qKey)) {
        parsedQuarantined.set(qKey, root.__quarantined[qKey]);
      }
    }
  }

  const scopes = root.scopes;
  for (const scopeKey of Object.keys(scopes)) {
    if (!Object.hasOwn(scopes, scopeKey)) continue;
    const entry = scopes[scopeKey];
    const isMarkedQuarantined =
      isNullOrPlainObject(entry) &&
      Object.hasOwn(entry, "__quarantined") &&
      entry.__quarantined === true;

    if (isMarkedQuarantined || parsedQuarantined.has(scopeKey)) {
      const def = createDefaultState();
      const bucket: InternalScopeBucket = {
        state: def,
        undoStack: [],
        redoStack: [],
        quarantined: true,
        loadCorrupted: true,
        snapshot: DEFAULT_SNAPSHOT_NORMAL,
      };
      bucket.snapshot = buildSnapshot(bucket, false);
      parsedBuckets.set(scopeKey, bucket);
      if (!parsedQuarantined.has(scopeKey)) {
        parsedQuarantined.set(scopeKey, QUARANTINED_MARKER);
      }
      continue;
    }

    if (!isNullOrPlainObject(entry)) {
      const def = createDefaultState();
      const bucket: InternalScopeBucket = {
        state: def,
        undoStack: [],
        redoStack: [],
        quarantined: true,
        loadCorrupted: true,
        snapshot: DEFAULT_SNAPSHOT_NORMAL,
      };
      bucket.snapshot = buildSnapshot(bucket, false);
      parsedBuckets.set(scopeKey, bucket);
      parsedQuarantined.set(scopeKey, QUARANTINED_MARKER);
      continue;
    }

    const entryKeys = Object.keys(entry);
    const hasUnexpectedKey = entryKeys.some((k) => k !== "presetName" && k !== "settings");
    const labelRes = validatePresetLabel(entry.presetName);
    const settingsRes = validateBrushSettingsStrict(entry.settings);
    if (hasUnexpectedKey || !labelRes.ok || !settingsRes.ok) {
      const def = createDefaultState();
      const bucket: InternalScopeBucket = {
        state: def,
        undoStack: [],
        redoStack: [],
        quarantined: true,
        loadCorrupted: true,
        snapshot: DEFAULT_SNAPSHOT_NORMAL,
      };
      bucket.snapshot = buildSnapshot(bucket, false);
      parsedBuckets.set(scopeKey, bucket);
      parsedQuarantined.set(scopeKey, QUARANTINED_MARKER);
      continue;
    }

    const state: BrushDynamicsScopeState = {
      presetName: labelRes.value,
      settings: settingsRes.value,
    };
    const bucket: InternalScopeBucket = {
      state,
      undoStack: [],
      redoStack: [],
      quarantined: false,
      loadCorrupted: false,
      snapshot: DEFAULT_SNAPSHOT_NORMAL,
    };
    bucket.snapshot = buildSnapshot(bucket, false);
    parsedBuckets.set(scopeKey, bucket);
  }

  // Ensure quarantined keys absent from `scopes` still surface as quarantined
  for (const qKey of parsedQuarantined.keys()) {
    if (!parsedBuckets.has(qKey)) {
      const def = createDefaultState();
      const bucket: InternalScopeBucket = {
        state: def,
        undoStack: [],
        redoStack: [],
        quarantined: true,
        loadCorrupted: true,
        snapshot: DEFAULT_SNAPSHOT_NORMAL,
      };
      bucket.snapshot = buildSnapshot(bucket, false);
      parsedBuckets.set(qKey, bucket);
    }
  }

  return {
    globalCorrupted: false,
    buckets: parsedBuckets,
    quarantinedRaw: parsedQuarantined,
  };
}

function serializeEnvelope(
  targetBuckets: Map<string, InternalScopeBucket>,
  targetQuarantined: Map<string, unknown>,
): string {
  const scopes = Object.create(null) as Record<string, unknown>;
  for (const [k, bucket] of targetBuckets.entries()) {
    if (bucket.quarantined) {
      scopes[k] = QUARANTINED_MARKER;
    } else {
      scopes[k] = {
        presetName: bucket.state.presetName,
        settings: bucket.state.settings,
      };
    }
  }

  const envelope = Object.create(null) as Record<string, unknown>;
  envelope.version = STORAGE_VERSION;
  envelope.scopes = scopes;
  if (targetQuarantined.size > 0) {
    const qObj = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of targetQuarantined.entries()) {
      qObj[k] = v;
    }
    envelope.__quarantined = qObj;
  }
  return JSON.stringify(envelope);
}

export function hydrateBrushDynamicsFromStorage(storageOverride?: Storage | null): void {
  const storage = resolveStorage(storageOverride);
  const read = safeGetItem(storage);
  activeStorageRef = storage;
  hydrated = true;

  if (!read.ok) {
    globalCorrupted = true;
    buckets = new Map();
    rawQuarantinedMap = new Map();
    lastKnownGoodRaw = null;
    clearReadOnlyCache();
    return;
  }

  if (read.raw === null) {
    globalCorrupted = false;
    buckets = new Map();
    rawQuarantinedMap = new Map();
    lastKnownGoodRaw = null;
    clearReadOnlyCache();
    return;
  }

  const parsed = parseEnvelope(read.raw);
  globalCorrupted = parsed.globalCorrupted;
  buckets = parsed.buckets;
  rawQuarantinedMap = parsed.quarantinedRaw;
  lastKnownGoodRaw = read.raw;
  clearReadOnlyCache();
}

function ensureHydrated(storageOverride?: Storage | null): Storage | null {
  const storage = resolveStorage(storageOverride);
  if (!hydrated || activeStorageRef !== storage) {
    hydrateBrushDynamicsFromStorage(storage);
  }
  return storage;
}

function snapshotAllBuckets(
  source: Map<string, InternalScopeBucket>,
): Map<string, InternalScopeBucket> {
  const copy = new Map<string, InternalScopeBucket>();
  for (const [k, b] of source.entries()) {
    copy.set(k, {
      state: cloneScopeState(b.state),
      undoStack: b.undoStack.map(cloneScopeState),
      redoStack: b.redoStack.map(cloneScopeState),
      quarantined: b.quarantined,
      loadCorrupted: b.loadCorrupted,
      snapshot: b.snapshot,
    });
  }
  return copy;
}

function restoreStorageQuietly(storage: Storage | null, prevRaw: string | null): void {
  if (!storage) return;
  try {
    if (prevRaw === null) storage.removeItem(BRUSH_DYNAMICS_STORAGE_KEY);
    else storage.setItem(BRUSH_DYNAMICS_STORAGE_KEY, prevRaw);
  } catch {
    // Keep memory rollback intact even if storage recovery write fails
  }
}

function persistWithThreePointRollback(
  storage: Storage | null,
  prevBuckets: Map<string, InternalScopeBucket>,
  prevQuarantined: Map<string, unknown>,
  prevRaw: string | null,
  prevGlobalCorrupted: boolean,
): BrushDynamicsMutationResult {
  const nextRaw = serializeEnvelope(buckets, rawQuarantinedMap);
  const byteLen = new TextEncoder().encode(nextRaw).byteLength;
  if (byteLen > STORAGE_JSON_LIMITS.maxBytes) {
    buckets = prevBuckets;
    rawQuarantinedMap = prevQuarantined;
    lastKnownGoodRaw = prevRaw;
    globalCorrupted = prevGlobalCorrupted;
    clearReadOnlyCache();
    return {
      ok: false,
      error: "保存データサイズが上限（4 MiB）を超えたため変更を取り消しました。",
    };
  }

  if (storage) {
    try {
      storage.setItem(BRUSH_DYNAMICS_STORAGE_KEY, nextRaw);
      const readBack = storage.getItem(BRUSH_DYNAMICS_STORAGE_KEY);
      if (readBack !== nextRaw) {
        throw new Error("read-back mismatch");
      }
    } catch {
      // 3-point rollback: memory buckets, lastKnownGoodRaw, localStorage
      buckets = prevBuckets;
      rawQuarantinedMap = prevQuarantined;
      lastKnownGoodRaw = prevRaw;
      globalCorrupted = prevGlobalCorrupted;
      restoreStorageQuietly(storage, prevRaw);
      clearReadOnlyCache();
      return {
        ok: false,
        error: "設定の保存に失敗したため直前の状態へ戻しました。",
      };
    }
  }

  lastKnownGoodRaw = nextRaw;
  clearReadOnlyCache();
  notifyListeners();
  return { ok: true };
}

function getOrCreateBucket(scopeKey: string): InternalScopeBucket {
  let bucket = buckets.get(scopeKey);
  if (!bucket) {
    const def = createDefaultState();
    bucket = {
      state: def,
      undoStack: [],
      redoStack: [],
      quarantined: false,
      loadCorrupted: false,
      snapshot: DEFAULT_SNAPSHOT_NORMAL,
    };
    bucket.snapshot = buildSnapshot(bucket, globalCorrupted);
    buckets.set(scopeKey, bucket);
  }
  return bucket;
}

/**
 * Pure read-only snapshot getter for `useSyncExternalStore`.
 * Never mutates `buckets` or `localStorage`, and maintains referential stability.
 */
export function getBrushDynamicsSnapshot(
  scopeKey: string,
  storageOverride?: Storage | null,
): BrushDynamicsScopeSnapshot {
  const storage = resolveStorage(storageOverride);

  if (hydrated && activeStorageRef === storage) {
    const existing = buckets.get(scopeKey);
    if (existing) return existing.snapshot;
    return globalCorrupted ? DEFAULT_SNAPSHOT_CORRUPTED : DEFAULT_SNAPSHOT_NORMAL;
  }

  // Read-only cache path (before hydration)
  const read = safeGetItem(storage);
  if (!read.ok) {
    if (roCacheStorage !== storage || !roCacheCorrupted || roCacheRaw !== "__read_error__") {
      roCacheStorage = storage;
      roCacheRaw = "__read_error__";
      roCacheCorrupted = true;
      roCacheMap = new Map();
    }
    return DEFAULT_SNAPSHOT_CORRUPTED;
  }

  if (read.raw === null) {
    roCacheStorage = storage;
    roCacheRaw = null;
    roCacheCorrupted = false;
    roCacheMap = new Map();
    return DEFAULT_SNAPSHOT_NORMAL;
  }

  if (roCacheStorage === storage && roCacheRaw === read.raw) {
    const cached = roCacheMap.get(scopeKey);
    if (cached) return cached;
    return roCacheCorrupted ? DEFAULT_SNAPSHOT_CORRUPTED : DEFAULT_SNAPSHOT_NORMAL;
  }

  const parsed = parseEnvelope(read.raw);
  roCacheStorage = storage;
  roCacheRaw = read.raw;
  roCacheCorrupted = parsed.globalCorrupted;
  roCacheMap = new Map();
  for (const [k, b] of parsed.buckets.entries()) {
    roCacheMap.set(k, buildSnapshot(b, parsed.globalCorrupted));
  }
  const hit = roCacheMap.get(scopeKey);
  if (hit) return hit;
  return parsed.globalCorrupted ? DEFAULT_SNAPSHOT_CORRUPTED : DEFAULT_SNAPSHOT_NORMAL;
}

export function subscribeBrushDynamics(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBrushDynamicsScope(scopeKey: string): BrushDynamicsScopeSnapshot {
  return useSyncExternalStore(
    subscribeBrushDynamics,
    () => getBrushDynamicsSnapshot(scopeKey),
    () => DEFAULT_SNAPSHOT_NORMAL,
  );
}

export function commitBrushDynamicsState(
  scopeKey: string,
  nextState: BrushDynamicsScopeState,
  storageOverride?: Storage | null,
): BrushDynamicsMutationResult {
  const storage = ensureHydrated(storageOverride);
  if (globalCorrupted) {
    return {
      ok: false,
      error: "保存データ全体が破損しているため書き込めません。初期化してください。",
    };
  }
  const existing = buckets.get(scopeKey);
  if (existing?.quarantined) {
    return {
      ok: false,
      error: "このレイヤーの設定は隔離中です。隔離解除後に編集してください。",
    };
  }

  const prevState = existing ? existing.state : createDefaultState();
  const normalizedNext = cloneScopeState(nextState);
  if (scopeStatesEqual(prevState, normalizedNext)) {
    return { ok: true }; // no-op: do not write or push undo history
  }

  const prevBuckets = snapshotAllBuckets(buckets);
  const prevQuarantined = new Map(rawQuarantinedMap);
  const prevRaw = lastKnownGoodRaw;
  const prevGlobal = globalCorrupted;

  const bucket = getOrCreateBucket(scopeKey);
  bucket.undoStack.push(cloneScopeState(prevState));
  if (bucket.undoStack.length > MAX_BRUSH_HISTORY_STEPS) {
    bucket.undoStack.shift();
  }
  bucket.redoStack = [];
  bucket.state = normalizedNext;
  bucket.snapshot = buildSnapshot(bucket, globalCorrupted);

  return persistWithThreePointRollback(storage, prevBuckets, prevQuarantined, prevRaw, prevGlobal);
}

export function applyBrushPreset(
  scopeKey: string,
  presetId: BrushPresetId,
  storageOverride?: Storage | null,
): BrushDynamicsMutationResult {
  const preset = getBrushPresetById(presetId);
  return commitBrushDynamicsState(
    scopeKey,
    { presetName: preset.label, settings: cloneBrushSettings(preset.settings) },
    storageOverride,
  );
}

export function undoBrushDynamics(
  scopeKey: string,
  storageOverride?: Storage | null,
): BrushDynamicsMutationResult {
  const storage = ensureHydrated(storageOverride);
  if (globalCorrupted) {
    return { ok: false, error: "保存データ全体が破損しています。" };
  }
  const bucket = buckets.get(scopeKey);
  if (!bucket || bucket.quarantined || bucket.undoStack.length === 0) {
    return { ok: true };
  }

  const prevBuckets = snapshotAllBuckets(buckets);
  const prevQuarantined = new Map(rawQuarantinedMap);
  const prevRaw = lastKnownGoodRaw;
  const prevGlobal = globalCorrupted;

  const target = bucket.undoStack.pop();
  if (!target) return { ok: true };
  bucket.redoStack.push(cloneScopeState(bucket.state));
  if (bucket.redoStack.length > MAX_BRUSH_HISTORY_STEPS) {
    bucket.redoStack.shift();
  }
  bucket.state = cloneScopeState(target);
  bucket.snapshot = buildSnapshot(bucket, globalCorrupted);

  return persistWithThreePointRollback(storage, prevBuckets, prevQuarantined, prevRaw, prevGlobal);
}

export function redoBrushDynamics(
  scopeKey: string,
  storageOverride?: Storage | null,
): BrushDynamicsMutationResult {
  const storage = ensureHydrated(storageOverride);
  if (globalCorrupted) {
    return { ok: false, error: "保存データ全体が破損しています。" };
  }
  const bucket = buckets.get(scopeKey);
  if (!bucket || bucket.quarantined || bucket.redoStack.length === 0) {
    return { ok: true };
  }

  const prevBuckets = snapshotAllBuckets(buckets);
  const prevQuarantined = new Map(rawQuarantinedMap);
  const prevRaw = lastKnownGoodRaw;
  const prevGlobal = globalCorrupted;

  const target = bucket.redoStack.pop();
  if (!target) return { ok: true };
  bucket.undoStack.push(cloneScopeState(bucket.state));
  if (bucket.undoStack.length > MAX_BRUSH_HISTORY_STEPS) {
    bucket.undoStack.shift();
  }
  bucket.state = cloneScopeState(target);
  bucket.snapshot = buildSnapshot(bucket, globalCorrupted);

  return persistWithThreePointRollback(storage, prevBuckets, prevQuarantined, prevRaw, prevGlobal);
}

export function resetBrushDynamicsScope(
  scopeKey: string,
  storageOverride?: Storage | null,
): BrushDynamicsMutationResult {
  const storage = ensureHydrated(storageOverride);
  if (globalCorrupted) {
    return {
      ok: false,
      error: "保存データ全体が破損しているため個別初期化できません。全体初期化を使ってください。",
    };
  }
  const prevBuckets = snapshotAllBuckets(buckets);
  const prevQuarantined = new Map(rawQuarantinedMap);
  const prevRaw = lastKnownGoodRaw;
  const prevGlobal = globalCorrupted;

  const def = createDefaultState();
  const bucket = getOrCreateBucket(scopeKey);
  bucket.state = def;
  bucket.undoStack = [];
  bucket.redoStack = [];
  bucket.quarantined = false;
  bucket.loadCorrupted = false;
  bucket.snapshot = buildSnapshot(bucket, false);
  rawQuarantinedMap.delete(scopeKey);

  return persistWithThreePointRollback(storage, prevBuckets, prevQuarantined, prevRaw, prevGlobal);
}

export function resetAllBrushDynamicsStorage(
  storageOverride?: Storage | null,
): BrushDynamicsMutationResult {
  const storage = ensureHydrated(storageOverride);
  const prevBuckets = snapshotAllBuckets(buckets);
  const prevQuarantined = new Map(rawQuarantinedMap);
  const prevRaw = lastKnownGoodRaw;
  const prevGlobal = globalCorrupted;

  buckets = new Map();
  rawQuarantinedMap = new Map();
  globalCorrupted = false;

  if (storage) {
    try {
      storage.removeItem(BRUSH_DYNAMICS_STORAGE_KEY);
    } catch {
      buckets = prevBuckets;
      rawQuarantinedMap = prevQuarantined;
      lastKnownGoodRaw = prevRaw;
      globalCorrupted = prevGlobal;
      clearReadOnlyCache();
      return { ok: false, error: "全体初期化に失敗したため直前の状態へ戻しました。" };
    }
  }

  lastKnownGoodRaw = null;
  clearReadOnlyCache();
  notifyListeners();
  return { ok: true };
}

export function clearBrushDynamicsStoreForTests(): void {
  listeners.clear();
  buckets = new Map();
  rawQuarantinedMap = new Map();
  activeStorageRef = null;
  hydrated = false;
  lastKnownGoodRaw = null;
  globalCorrupted = false;
  clearReadOnlyCache();
}
