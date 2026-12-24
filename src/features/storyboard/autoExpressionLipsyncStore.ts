/**
 * Per-project isolated localStorage persistence store for Auto Expression & Lipsync Studio
 * (Issue #1375).
 *
 * Durability & security guarantees:
 * - Reversible tagged projectId encoding (`encodeURIComponent` + `!'()*` escaping).
 * - Separate normal and quarantine storage keys per project.
 * - Read-only `hydrateProject()` (zero `setItem` / `removeItem` calls during hydration).
 * - Restores quarantined records non-destructively across reloads until explicitly cleared.
 * - Full dual-key 3-point rollback (state + Undo/Redo + lastError + rawCache + removeItem for absent keys)
 *   on EVERY write path including `clearTopLevelCorruption()` silent readback mismatches.
 * - Handles SSR, unavailable/throwing `localStorage`, unhydrated state, and `prevRead` failure safely.
 * - Enforces combined 4 MiB UTF-8 & 100,000-node limit before every write.
 */

import { useSyncExternalStore } from "react";
import {
  areExpressionConfigsEqual,
  cloneExpressionConfig,
  createDefaultExpressionConfig,
  EXPRESSION_MAX_STORAGE_BYTES,
  EXPRESSION_MAX_STORAGE_DEPTH,
  EXPRESSION_MAX_STORAGE_NODES,
  EXPRESSION_PRESETS,
  type ExpressionLipsyncConfig,
  type ExpressionPresetId,
  importExpressionPackJson,
  scanStrictExpressionJson,
  utf8ByteLength,
  validateExpressionLipsyncConfig,
} from "./autoExpressionLipsyncEngine";

export const AUTO_EXPRESSION_NORMAL_KEY_PREFIX = "shitateya.storyboard.autoExpressionLipsync.v1.p=";
export const AUTO_EXPRESSION_QUARANTINE_KEY_PREFIX =
  "shitateya.storyboard.autoExpressionLipsync.quarantine.v1.p=";
export const AUTO_EXPRESSION_STORAGE_VERSION = 1;
export const AUTO_EXPRESSION_MAX_HISTORY = 50;

const ALLOWED_NORMAL_ENVELOPE_KEYS = new Set(["version", "projectKey", "config", "updatedAt"]);
const ALLOWED_QUARANTINE_ENVELOPE_KEYS = new Set(["version", "projectKey", "reason", "rawText"]);

export interface ExpressionProjectSnapshot {
  readonly projectKey: string;
  readonly normalKey: string;
  readonly quarantineKey: string;
  readonly config: ExpressionLipsyncConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
  readonly hydrated: boolean;
}

export interface ExpressionActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

interface ProjectBucket {
  hydrated: boolean;
  config: ExpressionLipsyncConfig;
  updatedAt: string;
  undoStack: ExpressionLipsyncConfig[];
  redoStack: ExpressionLipsyncConfig[];
  quarantined: boolean;
  quarantineReason: string | null;
  quarantineRawText: string | null;
  storageCorrupted: boolean;
  corruptedRawCache: string | null;
  lastError: string | null;
}

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";
const buckets = new Map<string, ProjectBucket>();
const snapshotCache = new Map<string, ExpressionProjectSnapshot>();
const listeners = new Set<() => void>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function stripCtrlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) continue;
    out += text[i];
  }
  return out;
}

/**
 * Reversible encoding using encodeURIComponent plus RFC 3986 sub-delims !'()*
 */
export function normalizeExpressionProjectKey(rawProjectId?: string | null): string {
  if (typeof rawProjectId !== "string") return "default";
  const cleaned = stripCtrlChars(rawProjectId).trim();
  if (cleaned.length === 0) return "default";
  const bounded = cleaned.slice(0, 128);
  return encodeURIComponent(bounded).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function resolveExpressionStorageKeys(rawProjectId?: string | null): {
  readonly projectKey: string;
  readonly normalKey: string;
  readonly quarantineKey: string;
} {
  const projectKey = normalizeExpressionProjectKey(rawProjectId);
  return {
    projectKey,
    normalKey: `${AUTO_EXPRESSION_NORMAL_KEY_PREFIX}${projectKey}`,
    quarantineKey: `${AUTO_EXPRESSION_QUARANTINE_KEY_PREFIX}${projectKey}`,
  };
}

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined") return null;
    if (!("localStorage" in globalThis)) return null;
    const s = (globalThis as { localStorage?: Storage }).localStorage;
    if (!s || typeof s.getItem !== "function" || typeof s.setItem !== "function") return null;
    return s;
  } catch {
    return null;
  }
}

function readKeySafe(
  storage: Storage,
  key: string,
): { ok: true; raw: string | null } | { ok: false; error: string } {
  try {
    const raw = storage.getItem(key);
    if (raw === null || raw === undefined) return { ok: true, raw: null };
    if (typeof raw !== "string") return { ok: false, error: "保存値の型が不正です。" };
    return { ok: true, raw };
  } catch {
    return { ok: false, error: "保存領域の読み取りに失敗しました。" };
  }
}

function cloneBucket(b: ProjectBucket): ProjectBucket {
  return {
    hydrated: b.hydrated,
    config: cloneExpressionConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map(cloneExpressionConfig),
    redoStack: b.redoStack.map(cloneExpressionConfig),
    quarantined: b.quarantined,
    quarantineReason: b.quarantineReason,
    quarantineRawText: b.quarantineRawText,
    storageCorrupted: b.storageCorrupted,
    corruptedRawCache: b.corruptedRawCache,
    lastError: b.lastError,
  };
}

function createEmptyBucket(): ProjectBucket {
  return {
    hydrated: false,
    config: createDefaultExpressionConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: false,
    quarantineReason: null,
    quarantineRawText: null,
    storageCorrupted: false,
    corruptedRawCache: null,
    lastError: null,
  };
}

function emit(): void {
  snapshotCache.clear();
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Read-only hydration. ZERO `setItem` / `removeItem` calls.
 */
function hydrateProject(rawProjectId?: string | null): ProjectBucket {
  const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
  const existing = buckets.get(projectKey);
  if (existing?.hydrated) return existing;

  const bucket = existing ?? createEmptyBucket();
  buckets.set(projectKey, bucket);

  const storage = resolveStorage();
  if (!storage) {
    bucket.hydrated = false;
    return bucket;
  }

  const normalRead = readKeySafe(storage, normalKey);
  const qRead = readKeySafe(storage, quarantineKey);
  if (!normalRead.ok || !qRead.ok) {
    bucket.hydrated = false;
    bucket.lastError = !normalRead.ok ? normalRead.error : !qRead.ok ? qRead.error : null;
    return bucket;
  }

  bucket.hydrated = true;
  bucket.config = createDefaultExpressionConfig();
  bucket.updatedAt = DEFAULT_UPDATED_AT;
  bucket.undoStack = [];
  bucket.redoStack = [];
  bucket.quarantined = false;
  bucket.quarantineReason = null;
  bucket.quarantineRawText = null;
  bucket.storageCorrupted = false;
  bucket.corruptedRawCache = null;
  bucket.lastError = null;

  // Check quarantine key first (non-destructive restore)
  if (qRead.raw !== null) {
    const qScan = scanStrictExpressionJson(qRead.raw, {
      maxBytes: EXPRESSION_MAX_STORAGE_BYTES,
      maxNodes: EXPRESSION_MAX_STORAGE_NODES,
      maxDepth: EXPRESSION_MAX_STORAGE_DEPTH,
    });
    if (!qScan.ok || !isPlainObject(qScan.value)) {
      bucket.quarantined = true;
      bucket.quarantineReason = "隔離記録が破損しています。明示解除を実行してください。";
      bucket.quarantineRawText = qRead.raw;
    } else {
      const qEnv = qScan.value;
      const keysOk =
        Object.keys(qEnv).every((k) => ALLOWED_QUARANTINE_ENVELOPE_KEYS.has(k)) &&
        qEnv.version === AUTO_EXPRESSION_STORAGE_VERSION &&
        qEnv.projectKey === projectKey &&
        typeof qEnv.reason === "string" &&
        typeof qEnv.rawText === "string";
      if (!keysOk) {
        bucket.quarantined = true;
        bucket.quarantineReason = "隔離記録の形式が一致しません。明示解除を実行してください。";
        bucket.quarantineRawText = qRead.raw;
      } else {
        bucket.quarantined = true;
        bucket.quarantineReason = qEnv.reason as string;
        bucket.quarantineRawText = qEnv.rawText as string;
      }
    }
  }

  if (normalRead.raw !== null) {
    const nScan = scanStrictExpressionJson(normalRead.raw, {
      maxBytes: EXPRESSION_MAX_STORAGE_BYTES,
      maxNodes: EXPRESSION_MAX_STORAGE_NODES,
      maxDepth: EXPRESSION_MAX_STORAGE_DEPTH,
    });
    if (!nScan.ok || !isPlainObject(nScan.value)) {
      bucket.storageCorrupted = true;
      bucket.corruptedRawCache = normalRead.raw;
      bucket.lastError = nScan.ok
        ? "保存領域の形式が不正なため保護ロック中です。"
        : `保存領域が破損しています（${nScan.error}）。`;
      return bucket;
    }

    const env = nScan.value;
    for (const k of Object.keys(env)) {
      if (!ALLOWED_NORMAL_ENVELOPE_KEYS.has(k)) {
        bucket.storageCorrupted = true;
        bucket.corruptedRawCache = normalRead.raw;
        bucket.lastError = `保存領域に未知のエンベロープキー「${k}」があります。`;
        return bucket;
      }
    }
    for (const req of ALLOWED_NORMAL_ENVELOPE_KEYS) {
      if (!Object.hasOwn(env, req)) {
        bucket.storageCorrupted = true;
        bucket.corruptedRawCache = normalRead.raw;
        bucket.lastError = `保存領域の必須キー「${req}」が欠落しています。`;
        return bucket;
      }
    }
    if (
      env.version !== AUTO_EXPRESSION_STORAGE_VERSION ||
      env.projectKey !== projectKey ||
      typeof env.updatedAt !== "string" ||
      env.updatedAt.length === 0
    ) {
      bucket.storageCorrupted = true;
      bucket.corruptedRawCache = normalRead.raw;
      bucket.lastError = "保存領域のバージョンまたは識別子が一致しません。";
      return bucket;
    }

    const validated = validateExpressionLipsyncConfig(env.config);
    if (!validated.ok) {
      bucket.quarantined = true;
      bucket.quarantineReason = validated.error;
      bucket.quarantineRawText = normalRead.raw;
      return bucket;
    }
    bucket.config = validated.value;
    bucket.updatedAt = env.updatedAt;
  }

  return bucket;
}

function serializeNormalEnvelope(projectKey: string, bucket: ProjectBucket): string {
  const env = Object.create(null) as Record<string, unknown>;
  env.version = AUTO_EXPRESSION_STORAGE_VERSION;
  env.projectKey = projectKey;
  env.config = cloneExpressionConfig(bucket.config);
  env.updatedAt = bucket.updatedAt;
  return JSON.stringify(env);
}

function serializeQuarantineEnvelope(projectKey: string, reason: string, rawText: string): string {
  const env = Object.create(null) as Record<string, unknown>;
  env.version = AUTO_EXPRESSION_STORAGE_VERSION;
  env.projectKey = projectKey;
  env.reason = reason;
  env.rawText = rawText;
  return JSON.stringify(env);
}

function restoreKeyBestEffort(storage: Storage, key: string, prevRaw: string | null): void {
  try {
    if (prevRaw === null) {
      if (typeof storage.removeItem === "function") storage.removeItem(key);
    } else {
      storage.setItem(key, prevRaw);
    }
  } catch {
    // Never leak secondary rollback exceptions.
  }
}

function checkCombinedStorageBudget(
  normalJson: string | null,
  quarantineJson: string | null,
): ExpressionActionResult {
  const totalBytes =
    (normalJson ? utf8ByteLength(normalJson) : 0) +
    (quarantineJson ? utf8ByteLength(quarantineJson) : 0);
  if (totalBytes > EXPRESSION_MAX_STORAGE_BYTES) {
    return {
      ok: false,
      error: `合算保存サイズが上限（${EXPRESSION_MAX_STORAGE_BYTES} B UTF-8）を超えています。`,
    };
  }
  let totalNodes = 0;
  if (normalJson !== null) {
    const scan = scanStrictExpressionJson(normalJson, {
      maxBytes: EXPRESSION_MAX_STORAGE_BYTES,
      maxNodes: EXPRESSION_MAX_STORAGE_NODES,
      maxDepth: EXPRESSION_MAX_STORAGE_DEPTH,
    });
    if (!scan.ok) return { ok: false, error: scan.error };
    totalNodes += scan.nodeCount;
  }
  if (quarantineJson !== null) {
    const scan = scanStrictExpressionJson(quarantineJson, {
      maxBytes: EXPRESSION_MAX_STORAGE_BYTES,
      maxNodes: EXPRESSION_MAX_STORAGE_NODES,
      maxDepth: EXPRESSION_MAX_STORAGE_DEPTH,
    });
    if (!scan.ok) return { ok: false, error: scan.error };
    totalNodes += scan.nodeCount;
  }
  if (totalNodes > EXPRESSION_MAX_STORAGE_NODES) {
    return {
      ok: false,
      error: `合算ノード数が上限（${EXPRESSION_MAX_STORAGE_NODES}）を超えています。`,
    };
  }
  return { ok: true };
}

/**
 * Writes both normalKey and quarantineKey atomically with full dual-key 3-point rollback:
 * - memory bucket (config, undo/redo, quarantined, storageCorrupted, raw caches)
 * - lastError = prevLastError unconditionally on rollback
 * - both localStorage keys restored (or removeItem if previously absent)
 */
function persistDualKeyWithRollback(
  projectKey: string,
  normalKey: string,
  quarantineKey: string,
  prevBucket: ProjectBucket,
  nextBucket: ProjectBucket,
  nextNormalRaw: string | null,
  nextQuarantineRaw: string | null,
  options?: { readonly skipQuarantineBudgetScan?: boolean },
): ExpressionActionResult {
  const storage = resolveStorage();
  if (!storage) {
    buckets.set(projectKey, cloneBucket(prevBucket));
    emit();
    return { ok: false, error: "この環境ではローカル保存領域を利用できません。" };
  }

  // Verify pre-write read succeeds before attempting mutations
  const prevNormalRead = readKeySafe(storage, normalKey);
  const prevQRead = readKeySafe(storage, quarantineKey);
  if (!prevNormalRead.ok || !prevQRead.ok) {
    buckets.set(projectKey, cloneBucket(prevBucket));
    emit();
    return { ok: false, error: "書き込み前の保存領域読み取りに失敗したため中止しました。" };
  }

  // Combined 4 MiB / 100,000-node budget check BEFORE writing.
  // When clearing top-level normalKey corruption, do not re-parse an untouched corrupt quarantineKey
  // (otherwise dual-key corruption would deadlock recovery).
  if (!options?.skipQuarantineBudgetScan) {
    const budget = checkCombinedStorageBudget(nextNormalRaw, nextQuarantineRaw);
    if (!budget.ok) {
      buckets.set(projectKey, cloneBucket(prevBucket));
      emit();
      return budget;
    }
  }

  const rollback = (errorMsg: string): ExpressionActionResult => {
    restoreKeyBestEffort(storage, normalKey, prevNormalRead.raw);
    restoreKeyBestEffort(storage, quarantineKey, prevQRead.raw);
    const restored = cloneBucket(prevBucket);
    restored.lastError = prevBucket.lastError;
    buckets.set(projectKey, restored);
    emit();
    return { ok: false, error: errorMsg };
  };

  try {
    if (nextNormalRaw === null) {
      if (typeof storage.removeItem === "function") storage.removeItem(normalKey);
    } else {
      storage.setItem(normalKey, nextNormalRaw);
    }
    if (nextQuarantineRaw === null) {
      if (typeof storage.removeItem === "function") storage.removeItem(quarantineKey);
    } else {
      storage.setItem(quarantineKey, nextQuarantineRaw);
    }
  } catch {
    return rollback("ローカル保存領域への書き込みに失敗したため元の状態へ復元しました。");
  }

  // Silent readback mismatch detection on BOTH keys
  const afterNormal = readKeySafe(storage, normalKey);
  const afterQ = readKeySafe(storage, quarantineKey);
  if (
    !afterNormal.ok ||
    !afterQ.ok ||
    afterNormal.raw !== nextNormalRaw ||
    afterQ.raw !== nextQuarantineRaw
  ) {
    return rollback("保存後の読み戻し検証で不一致を検出したため元の状態へ復元しました。");
  }

  buckets.set(projectKey, nextBucket);
  emit();
  return { ok: true };
}

export function getExpressionProjectSnapshot(
  rawProjectId?: string | null,
): ExpressionProjectSnapshot {
  const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
  const cached = snapshotCache.get(projectKey);
  if (cached) return cached;
  const bucket = hydrateProject(rawProjectId);
  const snap: ExpressionProjectSnapshot = {
    projectKey,
    normalKey,
    quarantineKey,
    config: cloneExpressionConfig(bucket.config),
    updatedAt: bucket.updatedAt,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    quarantined: bucket.quarantined,
    quarantineReason: bucket.quarantineReason,
    storageCorrupted: bucket.storageCorrupted,
    lastError: bucket.lastError,
    hydrated: bucket.hydrated,
  };
  snapshotCache.set(projectKey, snap);
  return snap;
}

export function subscribeAutoExpressionLipsync(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAutoExpressionLipsync(rawProjectId?: string | null): ExpressionProjectSnapshot {
  return useSyncExternalStore(
    subscribeAutoExpressionLipsync,
    () => getExpressionProjectSnapshot(rawProjectId),
    () => getExpressionProjectSnapshot(rawProjectId),
  );
}

function commitConfig(
  rawProjectId: string | null | undefined,
  candidate: ExpressionLipsyncConfig,
  recordUndo = true,
): ExpressionActionResult {
  const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
  const bucket = hydrateProject(rawProjectId);
  if (!bucket.hydrated) {
    return { ok: false, error: "保存領域が初期化されていないため変更を保存できません。" };
  }
  if (bucket.storageCorrupted) {
    return { ok: false, error: "保存領域が破損しているため通常保存を停止中です。" };
  }
  if (bucket.quarantined) {
    return { ok: false, error: "この作品は隔離中のため通常保存を停止中です。" };
  }

  const validated = validateExpressionLipsyncConfig(candidate);
  if (!validated.ok) return validated;

  if (areExpressionConfigsEqual(bucket.config, validated.value)) {
    return { ok: true };
  }

  const prevBucket = cloneBucket(bucket);
  const nextBucket = cloneBucket(bucket);
  if (recordUndo) {
    nextBucket.undoStack = [
      ...nextBucket.undoStack.slice(-(AUTO_EXPRESSION_MAX_HISTORY - 1)),
      cloneExpressionConfig(nextBucket.config),
    ];
    nextBucket.redoStack = [];
  }
  nextBucket.config = validated.value;
  nextBucket.updatedAt = new Date().toISOString();
  nextBucket.lastError = null;

  const nextNormalRaw = serializeNormalEnvelope(projectKey, nextBucket);
  return persistDualKeyWithRollback(
    projectKey,
    normalKey,
    quarantineKey,
    prevBucket,
    nextBucket,
    nextNormalRaw,
    null,
  );
}

export const autoExpressionLipsyncActions = {
  commitConfig,

  applyPreset(
    rawProjectId: string | null | undefined,
    presetId: ExpressionPresetId,
  ): ExpressionActionResult {
    const preset = EXPRESSION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return { ok: false, error: "指定された演出見本が見つかりません。" };
    return commitConfig(rawProjectId, cloneExpressionConfig(preset.config), true);
  },

  undo(rawProjectId: string | null | undefined): ExpressionActionResult {
    const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
    const bucket = hydrateProject(rawProjectId);
    if (!bucket.hydrated) return { ok: false, error: "保存領域が未初期化です。" };
    if (bucket.storageCorrupted || bucket.quarantined) {
      return { ok: false, error: "保護ロック中は元に戻す操作を実行できません。" };
    }
    if (bucket.undoStack.length === 0) return { ok: false, error: "元に戻せる履歴がありません。" };

    const prevBucket = cloneBucket(bucket);
    const nextBucket = cloneBucket(bucket);
    const popped = nextBucket.undoStack.pop();
    if (!popped) return { ok: false, error: "元に戻せる履歴がありません。" };
    nextBucket.redoStack = [
      ...nextBucket.redoStack.slice(-(AUTO_EXPRESSION_MAX_HISTORY - 1)),
      cloneExpressionConfig(nextBucket.config),
    ];
    nextBucket.config = popped;
    nextBucket.updatedAt = new Date().toISOString();
    nextBucket.lastError = null;

    const nextNormalRaw = serializeNormalEnvelope(projectKey, nextBucket);
    return persistDualKeyWithRollback(
      projectKey,
      normalKey,
      quarantineKey,
      prevBucket,
      nextBucket,
      nextNormalRaw,
      null,
    );
  },

  redo(rawProjectId: string | null | undefined): ExpressionActionResult {
    const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
    const bucket = hydrateProject(rawProjectId);
    if (!bucket.hydrated) return { ok: false, error: "保存領域が未初期化です。" };
    if (bucket.storageCorrupted || bucket.quarantined) {
      return { ok: false, error: "保護ロック中はやり直し操作を実行できません。" };
    }
    if (bucket.redoStack.length === 0) return { ok: false, error: "やり直せる履歴がありません。" };

    const prevBucket = cloneBucket(bucket);
    const nextBucket = cloneBucket(bucket);
    const popped = nextBucket.redoStack.pop();
    if (!popped) return { ok: false, error: "やり直せる履歴がありません。" };
    nextBucket.undoStack = [
      ...nextBucket.undoStack.slice(-(AUTO_EXPRESSION_MAX_HISTORY - 1)),
      cloneExpressionConfig(nextBucket.config),
    ];
    nextBucket.config = popped;
    nextBucket.updatedAt = new Date().toISOString();
    nextBucket.lastError = null;

    const nextNormalRaw = serializeNormalEnvelope(projectKey, nextBucket);
    return persistDualKeyWithRollback(
      projectKey,
      normalKey,
      quarantineKey,
      prevBucket,
      nextBucket,
      nextNormalRaw,
      null,
    );
  },

  resetProject(rawProjectId: string | null | undefined): ExpressionActionResult {
    return commitConfig(rawProjectId, createDefaultExpressionConfig(), true);
  },

  importPackJson(rawProjectId: string | null | undefined, rawJson: string): ExpressionActionResult {
    const parsed = importExpressionPackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitConfig(rawProjectId, parsed.value, true);
  },

  /**
   * Explicitly records a quarantine envelope in the isolated quarantine key.
   */
  quarantineProjectData(
    rawProjectId: string | null | undefined,
    reason: string,
    rawText: string,
  ): ExpressionActionResult {
    const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
    const bucket = hydrateProject(rawProjectId);
    if (!bucket.hydrated) return { ok: false, error: "保存領域が未初期化です。" };

    const storage = resolveStorage();
    if (!storage) return { ok: false, error: "ローカル保存領域を利用できません。" };
    const normalRead = readKeySafe(storage, normalKey);
    if (!normalRead.ok) return { ok: false, error: "保存領域の読み取りに失敗しました。" };

    const prevBucket = cloneBucket(bucket);
    const nextBucket = cloneBucket(bucket);
    nextBucket.quarantined = true;
    nextBucket.quarantineReason = reason;
    nextBucket.quarantineRawText = rawText;
    nextBucket.lastError = null;

    const qJson = serializeQuarantineEnvelope(projectKey, reason, rawText);
    return persistDualKeyWithRollback(
      projectKey,
      normalKey,
      quarantineKey,
      prevBucket,
      nextBucket,
      normalRead.raw,
      qJson,
    );
  },

  clearScopeQuarantine(rawProjectId: string | null | undefined): ExpressionActionResult {
    const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
    const bucket = hydrateProject(rawProjectId);
    if (!bucket.hydrated) return { ok: false, error: "保存領域が未初期化です。" };
    if (bucket.storageCorrupted) {
      return { ok: false, error: "保存領域全体が破損しています。先に破損解除を実行してください。" };
    }
    if (!bucket.quarantined) return { ok: true };

    const prevBucket = cloneBucket(bucket);
    const nextBucket = createEmptyBucket();
    nextBucket.hydrated = true;
    nextBucket.updatedAt = new Date().toISOString();

    const nextNormalRaw = serializeNormalEnvelope(projectKey, nextBucket);
    return persistDualKeyWithRollback(
      projectKey,
      normalKey,
      quarantineKey,
      prevBucket,
      nextBucket,
      nextNormalRaw,
      null,
    );
  },

  clearTopLevelCorruption(rawProjectId: string | null | undefined): ExpressionActionResult {
    const { projectKey, normalKey, quarantineKey } = resolveExpressionStorageKeys(rawProjectId);
    const bucket = hydrateProject(rawProjectId);
    if (!bucket.hydrated) return { ok: false, error: "保存領域が未初期化です。" };

    const storage = resolveStorage();
    if (!storage) return { ok: false, error: "ローカル保存領域を利用できません。" };
    const qRead = readKeySafe(storage, quarantineKey);
    if (!qRead.ok) return { ok: false, error: "隔離領域の読み取りに失敗しました。" };

    const prevBucket = cloneBucket(bucket);
    const nextBucket = cloneBucket(bucket);
    nextBucket.storageCorrupted = false;
    nextBucket.corruptedRawCache = null;
    nextBucket.lastError = null;
    nextBucket.config = createDefaultExpressionConfig();
    nextBucket.undoStack = [];
    nextBucket.redoStack = [];
    nextBucket.updatedAt = new Date().toISOString();

    return persistDualKeyWithRollback(
      projectKey,
      normalKey,
      quarantineKey,
      prevBucket,
      nextBucket,
      null,
      qRead.raw,
      { skipQuarantineBudgetScan: true },
    );
  },

  resetForTesting(clearStorage = true): void {
    if (clearStorage) {
      const storage = resolveStorage();
      if (storage && typeof storage.removeItem === "function") {
        try {
          const toRemove: string[] = [];
          for (let i = 0; i < storage.length; i += 1) {
            const k = storage.key(i);
            if (
              k &&
              (k.startsWith(AUTO_EXPRESSION_NORMAL_KEY_PREFIX) ||
                k.startsWith(AUTO_EXPRESSION_QUARANTINE_KEY_PREFIX))
            ) {
              toRemove.push(k);
            }
          }
          for (const k of toRemove) storage.removeItem(k);
        } catch {}
      }
    }
    buckets.clear();
    snapshotCache.clear();
    emit();
  },
};
