import { useSyncExternalStore } from "react";
import {
  areRecipesEqual,
  DEFAULT_PHOTO_RESTORATION_RECIPE,
  PHOTO_RESTORATION_FORMAT,
  PHOTO_RESTORATION_MAX_DEPTH,
  PHOTO_RESTORATION_SCHEMA_VERSION,
  PHOTO_RESTORATION_STORAGE_MAX_NODES,
  PHOTO_RESTORATION_STORAGE_MAX_UTF8_BYTES,
  type PhotoRestorationRecipe,
  scanAndParseStrictJson,
  validateRecipeStrict,
} from "./photoRestorationUiEngine";

export const PHOTO_RESTORATION_STORAGE_KEY = "shitateya.photo.restorationRaw.v1";
export const PHOTO_RESTORATION_HISTORY_LIMIT = 50;
const DEFAULT_SCOPE = "__default__";

export interface QuarantinedBucketMarker {
  readonly __quarantined: true;
  readonly rawPayload: string;
  readonly reason: string;
}

export interface ProjectRestorationBucket {
  readonly recipe: PhotoRestorationRecipe;
  readonly label: string;
  readonly updatedAt: string;
  readonly undoStack: readonly PhotoRestorationRecipe[];
  readonly redoStack: readonly PhotoRestorationRecipe[];
}

export interface ProjectRestorationSnapshot {
  readonly scopeId: string;
  readonly recipe: PhotoRestorationRecipe;
  readonly label: string;
  readonly updatedAt: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly alertMessage: string | null;
}

export interface StoreMutationResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly error: string | null;
}

type PersistedBucket = ProjectRestorationBucket | QuarantinedBucketMarker;

interface StorageEnvelope {
  readonly format: typeof PHOTO_RESTORATION_FORMAT;
  readonly schemaVersion: typeof PHOTO_RESTORATION_SCHEMA_VERSION;
  readonly projects: Record<string, PersistedBucket>;
}

function normalizeScopeId(projectId: string | null | undefined): string {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";
  return trimmed.length > 0 ? trimmed : DEFAULT_SCOPE;
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isQuarantinedMarker(v: unknown): v is QuarantinedBucketMarker {
  return (
    isPlainRecord(v) &&
    v.__quarantined === true &&
    typeof v.rawPayload === "string" &&
    typeof v.reason === "string"
  );
}

function createDefaultBucket(): ProjectRestorationBucket {
  return {
    recipe: { ...DEFAULT_PHOTO_RESTORATION_RECIPE },
    label: "写真修復レシピ",
    updatedAt: "",
    undoStack: [],
    redoStack: [],
  };
}

const DEFAULT_QUARANTINE_REASON =
  "保存データの一部が破損していたため隔離しました。明示的な隔離解除で復旧できます。";

let hydrated = false;
let envelopeQuarantined = false;
let envelopeQuarantineReason: string | null = null;
let envelopeCorruptRaw: string | null = null;
let buckets = new Map<string, ProjectRestorationBucket>();
const quarantinedByScope = new Map<string, QuarantinedBucketMarker>();
// Fixed cache per corrupted key so repeated reads + StrictMode double renders never oscillate alerts
const snapshotCache = new Map<string, ProjectRestorationSnapshot>();
const listeners = new Set<() => void>();

function clearCaches(): void {
  snapshotCache.clear();
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function parseSingleProjectBucket(
  rawEntry: unknown,
): { ok: true; bucket: ProjectRestorationBucket } | { ok: false; marker: QuarantinedBucketMarker } {
  if (isQuarantinedMarker(rawEntry)) {
    const normalizedReason =
      rawEntry.reason.trim().length > 0 ? rawEntry.reason : DEFAULT_QUARANTINE_REASON;
    return {
      ok: false,
      marker: {
        __quarantined: true,
        rawPayload: rawEntry.rawPayload,
        reason: normalizedReason,
      },
    };
  }
  if (!isPlainRecord(rawEntry)) {
    return {
      ok: false,
      marker: {
        __quarantined: true,
        rawPayload: safeStringify(rawEntry),
        reason: "保存された作品データが不正な形式のため隔離しました。",
      },
    };
  }
  const recipeRes = validateRecipeStrict(rawEntry.recipe);
  if (!recipeRes.ok) {
    return {
      ok: false,
      marker: {
        __quarantined: true,
        rawPayload: safeStringify(rawEntry),
        reason: `保存レシピが破損していたため隔離しました（${recipeRes.error}）。`,
      },
    };
  }
  const label = typeof rawEntry.label === "string" ? rawEntry.label : "写真修復レシピ";
  const updatedAt = typeof rawEntry.updatedAt === "string" ? rawEntry.updatedAt : "";
  const undoStack: PhotoRestorationRecipe[] = [];
  if (Array.isArray(rawEntry.undoStack)) {
    for (const item of rawEntry.undoStack.slice(-PHOTO_RESTORATION_HISTORY_LIMIT)) {
      const r = validateRecipeStrict(item);
      if (!r.ok) {
        return {
          ok: false,
          marker: {
            __quarantined: true,
            rawPayload: safeStringify(rawEntry),
            reason: `Undo 履歴が破損していたため隔離しました（${r.error}）。`,
          },
        };
      }
      undoStack.push(r.recipe);
    }
  }
  const redoStack: PhotoRestorationRecipe[] = [];
  if (Array.isArray(rawEntry.redoStack)) {
    for (const item of rawEntry.redoStack.slice(-PHOTO_RESTORATION_HISTORY_LIMIT)) {
      const r = validateRecipeStrict(item);
      if (!r.ok) {
        return {
          ok: false,
          marker: {
            __quarantined: true,
            rawPayload: safeStringify(rawEntry),
            reason: `Redo 履歴が破損していたため隔離しました（${r.error}）。`,
          },
        };
      }
      redoStack.push(r.recipe);
    }
  }
  return {
    ok: true,
    bucket: {
      recipe: recipeRes.recipe,
      label,
      updatedAt,
      undoStack,
      redoStack,
    },
  };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

export function hydrateFromStorage(): void {
  if (hydrated) return;
  const storage = getStorage();
  if (!storage) return;
  hydrated = true;

  let raw: string | null = null;
  try {
    raw = storage.getItem(PHOTO_RESTORATION_STORAGE_KEY);
  } catch {
    envelopeQuarantined = true;
    envelopeQuarantineReason =
      "保存領域の読み込みに失敗しました。既存データ保護のため書き込みを一時停止します。";
    envelopeCorruptRaw = null;
    clearCaches();
    return;
  }

  if (raw === null || raw.trim().length === 0) {
    buckets = new Map();
    quarantinedByScope.clear();
    envelopeQuarantined = false;
    envelopeQuarantineReason = null;
    envelopeCorruptRaw = null;
    clearCaches();
    return;
  }

  const parsed = scanAndParseStrictJson(raw, {
    maxUtf8Bytes: PHOTO_RESTORATION_STORAGE_MAX_UTF8_BYTES,
    maxNodes: PHOTO_RESTORATION_STORAGE_MAX_NODES,
    maxDepth: PHOTO_RESTORATION_MAX_DEPTH,
    rejectQuarantinedKey: false,
  });
  if (!parsed.ok || !isPlainRecord(parsed.value)) {
    envelopeQuarantined = true;
    envelopeCorruptRaw = raw;
    envelopeQuarantineReason = parsed.ok
      ? "保存データ全体の構造が不正なため隔離しました。明示的な初期化で復旧できます。"
      : `保存データ全体が破損していたため隔離しました（${parsed.error}）。`;
    buckets = new Map();
    quarantinedByScope.clear();
    clearCaches();
    return;
  }

  const env = parsed.value;
  if (
    env.format !== PHOTO_RESTORATION_FORMAT ||
    env.schemaVersion !== PHOTO_RESTORATION_SCHEMA_VERSION ||
    !isPlainRecord(env.projects)
  ) {
    envelopeQuarantined = true;
    envelopeCorruptRaw = raw;
    envelopeQuarantineReason =
      "保存データの形式またはバージョンが不正なため隔離しました。明示的な初期化で復旧できます。";
    buckets = new Map();
    quarantinedByScope.clear();
    clearCaches();
    return;
  }

  const nextBuckets = new Map<string, ProjectRestorationBucket>();
  const nextQuarantined = new Map<string, QuarantinedBucketMarker>();

  for (const [scopeKey, entry] of Object.entries(env.projects)) {
    const res = parseSingleProjectBucket(entry);
    if (res.ok) {
      nextBuckets.set(scopeKey, res.bucket);
    } else {
      nextQuarantined.set(scopeKey, res.marker);
    }
  }

  buckets = nextBuckets;
  quarantinedByScope.clear();
  for (const [k, v] of nextQuarantined.entries()) {
    quarantinedByScope.set(k, v);
  }
  envelopeQuarantined = false;
  envelopeQuarantineReason = null;
  envelopeCorruptRaw = null;
  clearCaches();
}

function buildEnvelope(): StorageEnvelope {
  const projects: Record<string, PersistedBucket> = Object.create(null);
  for (const [scope, bucket] of buckets.entries()) {
    projects[scope] = bucket;
  }
  for (const [scope, marker] of quarantinedByScope.entries()) {
    projects[scope] = marker;
  }
  return {
    format: PHOTO_RESTORATION_FORMAT,
    schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
    projects,
  };
}

function safeReadRawStorage(storage: Storage): { ok: boolean; raw: string | null } {
  try {
    return { ok: true, raw: storage.getItem(PHOTO_RESTORATION_STORAGE_KEY) };
  } catch {
    return { ok: false, raw: null };
  }
}

function safeRollbackStorage(
  storage: Storage,
  prevRead: { ok: boolean; raw: string | null },
): void {
  try {
    if (!prevRead.ok) return; // Never overwrite unknown/corrupt raw storage
    if (prevRead.raw === null) {
      storage.removeItem(PHOTO_RESTORATION_STORAGE_KEY);
    } else {
      storage.setItem(PHOTO_RESTORATION_STORAGE_KEY, prevRead.raw);
    }
  } catch {
    // Capture secondary rollback exception to keep in-memory rollback intact
  }
}

function persistWithRollback(
  prevBuckets: Map<string, ProjectRestorationBucket>,
  prevEnvelopeQuarantined: boolean,
  prevEnvelopeReason: string | null,
  prevEnvelopeRaw: string | null,
  prevQuarantined: Map<string, QuarantinedBucketMarker>,
): { ok: true } | { ok: false; error: string } {
  const storage = getStorage();
  if (!storage) {
    return { ok: true };
  }
  const prevRead = safeReadRawStorage(storage);
  try {
    const serialized = JSON.stringify(buildEnvelope());
    storage.setItem(PHOTO_RESTORATION_STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    // 3-point rollback: storage + memory buckets + undo/redo stacks (contained inside buckets)
    safeRollbackStorage(storage, prevRead);
    buckets = prevBuckets;
    envelopeQuarantined = prevEnvelopeQuarantined;
    envelopeQuarantineReason = prevEnvelopeReason;
    envelopeCorruptRaw = prevEnvelopeRaw;
    quarantinedByScope.clear();
    for (const [k, v] of prevQuarantined.entries()) {
      quarantinedByScope.set(k, v);
    }
    clearCaches();
    return {
      ok: false,
      error: "保存領域への書き込みに失敗したため、直前の状態へ戻しました。",
    };
  }
}

export function getPhotoRestorationSnapshot(projectId?: string | null): ProjectRestorationSnapshot {
  hydrateFromStorage();
  const scopeId = normalizeScopeId(projectId);
  const cached = snapshotCache.get(scopeId);
  if (cached) return cached;

  const qMarker = quarantinedByScope.get(scopeId);
  const quarantined = envelopeQuarantined || qMarker !== undefined;
  const alertMessage = envelopeQuarantined
    ? (envelopeQuarantineReason ?? DEFAULT_QUARANTINE_REASON)
    : qMarker
      ? qMarker.reason.trim().length > 0
        ? qMarker.reason
        : DEFAULT_QUARANTINE_REASON
      : null;
  const bucket = buckets.get(scopeId) ?? createDefaultBucket();

  const snapshot: ProjectRestorationSnapshot = Object.freeze({
    scopeId,
    recipe: bucket.recipe,
    label: bucket.label,
    updatedAt: bucket.updatedAt,
    canUndo: !quarantined && bucket.undoStack.length > 0,
    canRedo: !quarantined && bucket.redoStack.length > 0,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    quarantined,
    alertMessage,
  });
  snapshotCache.set(scopeId, snapshot);
  return snapshot;
}

export function subscribePhotoRestoration(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePhotoRestorationProjectState(
  projectId?: string | null,
): ProjectRestorationSnapshot {
  const scopeId = normalizeScopeId(projectId);
  return useSyncExternalStore(
    subscribePhotoRestoration,
    () => getPhotoRestorationSnapshot(scopeId),
    () => getPhotoRestorationSnapshot(scopeId),
  );
}

function isScopeBlocked(scopeId: string): { blocked: true; error: string } | { blocked: false } {
  if (envelopeQuarantined) {
    return {
      blocked: true,
      error:
        envelopeQuarantineReason ??
        "保存データ全体が隔離中のため通常保存をブロックしました。明示的な初期化を行ってください。",
    };
  }
  const marker = quarantinedByScope.get(scopeId);
  if (marker) {
    return {
      blocked: true,
      error: `${marker.reason} 破損データ保護のため変更をブロックしました。明示的な隔離解除を行ってください。`,
    };
  }
  return { blocked: false };
}

function cloneBuckets(): Map<string, ProjectRestorationBucket> {
  const out = new Map<string, ProjectRestorationBucket>();
  for (const [k, v] of buckets.entries()) {
    out.set(k, {
      ...v,
      recipe: { ...v.recipe },
      undoStack: v.undoStack.map((r) => ({ ...r })),
      redoStack: v.redoStack.map((r) => ({ ...r })),
    });
  }
  return out;
}

function cloneQuarantined(): Map<string, QuarantinedBucketMarker> {
  return new Map(quarantinedByScope.entries());
}

export const photoRestorationActions = {
  commitMutation(
    projectId: string | null | undefined,
    nextRecipe: PhotoRestorationRecipe,
    nextLabel?: string,
  ): StoreMutationResult {
    hydrateFromStorage();
    const scopeId = normalizeScopeId(projectId);
    const gate = isScopeBlocked(scopeId);
    if (gate.blocked) {
      return { ok: false, changed: false, error: gate.error };
    }
    const valid = validateRecipeStrict(nextRecipe);
    if (!valid.ok) {
      return { ok: false, changed: false, error: valid.error };
    }
    const current = buckets.get(scopeId) ?? createDefaultBucket();
    const labelToUse = nextLabel !== undefined ? nextLabel : current.label;
    if (areRecipesEqual(current.recipe, valid.recipe) && labelToUse === current.label) {
      return { ok: true, changed: false, error: null };
    }

    const prevBuckets = cloneBuckets();
    const prevEnvQ = envelopeQuarantined;
    const prevEnvR = envelopeQuarantineReason;
    const prevEnvRaw = envelopeCorruptRaw;
    const prevQ = cloneQuarantined();

    const nextUndo = [...current.undoStack, { ...current.recipe }].slice(
      -PHOTO_RESTORATION_HISTORY_LIMIT,
    );
    const nextMap = cloneBuckets();
    nextMap.set(scopeId, {
      recipe: valid.recipe,
      label: labelToUse,
      updatedAt: new Date().toISOString(),
      undoStack: nextUndo,
      redoStack: [],
    });
    buckets = nextMap;
    clearCaches();

    const persisted = persistWithRollback(prevBuckets, prevEnvQ, prevEnvR, prevEnvRaw, prevQ);
    if (!persisted.ok) {
      notifyListeners();
      return { ok: false, changed: false, error: persisted.error };
    }
    notifyListeners();
    return { ok: true, changed: true, error: null };
  },

  undo(projectId?: string | null): StoreMutationResult {
    hydrateFromStorage();
    const scopeId = normalizeScopeId(projectId);
    const gate = isScopeBlocked(scopeId);
    if (gate.blocked) {
      return { ok: false, changed: false, error: gate.error };
    }
    const current = buckets.get(scopeId);
    if (!current || current.undoStack.length === 0) {
      return { ok: true, changed: false, error: null };
    }

    const prevBuckets = cloneBuckets();
    const prevEnvQ = envelopeQuarantined;
    const prevEnvR = envelopeQuarantineReason;
    const prevEnvRaw = envelopeCorruptRaw;
    const prevQ = cloneQuarantined();

    const target = current.undoStack[current.undoStack.length - 1];
    const nextUndo = current.undoStack.slice(0, -1);
    const nextRedo = [...current.redoStack, { ...current.recipe }].slice(
      -PHOTO_RESTORATION_HISTORY_LIMIT,
    );

    const nextMap = cloneBuckets();
    nextMap.set(scopeId, {
      ...current,
      recipe: target,
      updatedAt: new Date().toISOString(),
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    buckets = nextMap;
    clearCaches();

    const persisted = persistWithRollback(prevBuckets, prevEnvQ, prevEnvR, prevEnvRaw, prevQ);
    if (!persisted.ok) {
      notifyListeners();
      return { ok: false, changed: false, error: persisted.error };
    }
    notifyListeners();
    return { ok: true, changed: true, error: null };
  },

  redo(projectId?: string | null): StoreMutationResult {
    hydrateFromStorage();
    const scopeId = normalizeScopeId(projectId);
    const gate = isScopeBlocked(scopeId);
    if (gate.blocked) {
      return { ok: false, changed: false, error: gate.error };
    }
    const current = buckets.get(scopeId);
    if (!current || current.redoStack.length === 0) {
      return { ok: true, changed: false, error: null };
    }

    const prevBuckets = cloneBuckets();
    const prevEnvQ = envelopeQuarantined;
    const prevEnvR = envelopeQuarantineReason;
    const prevEnvRaw = envelopeCorruptRaw;
    const prevQ = cloneQuarantined();

    const target = current.redoStack[current.redoStack.length - 1];
    const nextRedo = current.redoStack.slice(0, -1);
    const nextUndo = [...current.undoStack, { ...current.recipe }].slice(
      -PHOTO_RESTORATION_HISTORY_LIMIT,
    );

    const nextMap = cloneBuckets();
    nextMap.set(scopeId, {
      ...current,
      recipe: target,
      updatedAt: new Date().toISOString(),
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    buckets = nextMap;
    clearCaches();

    const persisted = persistWithRollback(prevBuckets, prevEnvQ, prevEnvR, prevEnvRaw, prevQ);
    if (!persisted.ok) {
      notifyListeners();
      return { ok: false, changed: false, error: persisted.error };
    }
    notifyListeners();
    return { ok: true, changed: true, error: null };
  },

  clearQuarantineAndReset(projectId?: string | null): StoreMutationResult {
    hydrateFromStorage();
    const scopeId = normalizeScopeId(projectId);
    const prevBuckets = cloneBuckets();
    const prevEnvQ = envelopeQuarantined;
    const prevEnvR = envelopeQuarantineReason;
    const prevEnvRaw = envelopeCorruptRaw;
    const prevQ = cloneQuarantined();

    if (envelopeQuarantined) {
      envelopeQuarantined = false;
      envelopeQuarantineReason = null;
      envelopeCorruptRaw = null;
      buckets = new Map([[scopeId, createDefaultBucket()]]);
      quarantinedByScope.clear();
    } else {
      quarantinedByScope.delete(scopeId);
      const nextMap = cloneBuckets();
      nextMap.set(scopeId, createDefaultBucket());
      buckets = nextMap;
    }
    clearCaches();

    const persisted = persistWithRollback(prevBuckets, prevEnvQ, prevEnvR, prevEnvRaw, prevQ);
    if (!persisted.ok) {
      notifyListeners();
      return { ok: false, changed: false, error: persisted.error };
    }
    notifyListeners();
    return { ok: true, changed: true, error: null };
  },

  getRawCorruptEnvelope(): string | null {
    return envelopeCorruptRaw;
  },

  getQuarantinedMarker(projectId?: string | null): QuarantinedBucketMarker | null {
    hydrateFromStorage();
    return quarantinedByScope.get(normalizeScopeId(projectId)) ?? null;
  },

  resetHydrationForTests(): void {
    hydrated = false;
    envelopeQuarantined = false;
    envelopeQuarantineReason = null;
    envelopeCorruptRaw = null;
    buckets = new Map();
    quarantinedByScope.clear();
    clearCaches();
    notifyListeners();
  },
};
