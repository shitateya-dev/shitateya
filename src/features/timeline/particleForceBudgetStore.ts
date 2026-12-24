/**
 * Project-isolated localStorage store for Particle Force & 60fps Budget Studio (Issue #1389).
 *
 * Security & durability contracts:
 * - Physical key separation: normal key vs quarantine key.
 * - Reversible `projectId` encoding (`__default__` for null/empty/whitespace, else `id:${JSON.stringify(trimmed)}`).
 *   All 6 polluted keys & literal `"__default__"` remain collision-free and safe as `projectId`.
 * - Dynamic `resolveStorage()` handling missing `localStorage`, swaps, and getter `SecurityError`.
 * - Non-destructive hydration (ZERO setItem / removeItem during load or collapsed render);
 *   clears `snapshotCache = new Map()`.
 * - Single `prevRead` inside `persistBothKeysWithReadback` (NO duplicate `prevRawCache`).
 * - Full BOTH-KEY 3-point rollback (memory + history + snapshotCache clear + BOTH storage keys)
 *   on EVERY write path including `clearTopLevelCorruption()`, `clearQuarantineCorruption()`,
 *   and silent read-back mismatches; unconditional `lastError = prevLastError` restore;
 *   `removeItem` for absent keys; re-throw absorbed safely.
 * - 3-pattern corruption recovery:
 *   - normal-only corruption: `clearScopeQuarantine` rejects with 0 writes; `clearTopLevelCorruption()` clears normal (preserves valid quarantine).
 *   - quarantine-only corruption: `clearQuarantineCorruption()` clears quarantine ONLY, preserving ALL valid normal projects!
 *   - both corrupted: `clearScopeQuarantine` rejects at top guard (`topLevelCorrupted`); `clearTopLevelCorruption()` clears both without deadlock.
 * - 50-step Undo/Redo per project.
 * - Combined UTF-8 4 MiB & 100,000 nodes pre-write check.
 * - Cached immutable `getServerSnapshot` for `useSyncExternalStore`.
 */

import { useSyncExternalStore } from "react";
import {
  areParticleForceConfigsEqual,
  cloneParticleForceConfig,
  createDefaultParticleForceConfig,
  getParticleVfxSample,
  isPlainRecord,
  isPollutedObjectKey,
  PARTICLE_FORCE_MAX_JSON_DEPTH,
  PARTICLE_FORCE_MAX_STORAGE_BYTES,
  PARTICLE_FORCE_MAX_STORAGE_NODES,
  type ParticleForceBudgetConfig,
  type ParticleVfxSampleId,
  parseParticleForcePackJson,
  scanStrictParticleJson,
  utf8ByteLength,
  validateParticleForceBudgetConfig,
} from "./particleForceBudgetEngine";

export const PARTICLE_FORCE_STORAGE_KEY = "shitateya:particle-force-budget:v1";
export const PARTICLE_FORCE_QUARANTINE_KEY = "shitateya:particle-force-budget:quarantine:v1";
export const PARTICLE_FORCE_STORAGE_VERSION = 1;
export const PARTICLE_FORCE_MAX_HISTORY = 50;

const RESERVED_DEFAULT_PROJECT_KEY = "__default__";
const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";

export interface QuarantinedRecord {
  readonly raw: unknown;
  readonly reason: string;
}

interface ProjectBucket {
  config: ParticleForceBudgetConfig;
  updatedAt: string;
  undoStack: ParticleForceBudgetConfig[];
  redoStack: ParticleForceBudgetConfig[];
  quarantined: QuarantinedRecord | null;
}

export interface ParticleForceBudgetSnapshot {
  readonly projectKey: string;
  readonly config: ParticleForceBudgetConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly topLevelCorrupted: boolean;
  readonly quarantineCorrupted: boolean;
  readonly lastError: string | null;
  readonly hydrated: boolean;
}

export interface StoreActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

const ALLOWED_ENVELOPE_KEYS = new Set(["version", "entries"]);
const ALLOWED_ENTRY_KEYS = new Set(["projectKey", "config", "updatedAt"]);
const ALLOWED_QUARANTINE_ENTRY_KEYS = new Set(["projectKey", "raw", "reason"]);

const STORAGE_SCAN_LIMITS = {
  maxBytes: PARTICLE_FORCE_MAX_STORAGE_BYTES,
  maxNodes: PARTICLE_FORCE_MAX_STORAGE_NODES,
  maxDepth: PARTICLE_FORCE_MAX_JSON_DEPTH,
  forbidQuarantinedKey: false,
} as const;

export function resolveParticleForceProjectKey(projectId: string | null | undefined): string {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";
  if (!trimmed) return RESERVED_DEFAULT_PROJECT_KEY;
  return `id:${JSON.stringify(trimmed.slice(0, 256))}`;
}

function resolveStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    const s = globalThis.localStorage;
    if (!s || typeof s.getItem !== "function" || typeof s.setItem !== "function") return null;
    return s;
  } catch {
    return null;
  }
}

let hydrated = false;
let hydratedStorageRef: Storage | null = null;
let topLevelCorrupted = false;
let quarantineCorrupted = false;
let lastError: string | null = null;
let buckets = new Map<string, ProjectBucket>();
let snapshotCache = new Map<string, ParticleForceBudgetSnapshot>();
let serverSnapshotCache = new Map<string, ParticleForceBudgetSnapshot>();
const listeners = new Set<() => void>();

function cloneBucket(src: ProjectBucket): ProjectBucket {
  return {
    config: cloneParticleForceConfig(src.config),
    updatedAt: src.updatedAt,
    undoStack: src.undoStack.map(cloneParticleForceConfig),
    redoStack: src.redoStack.map(cloneParticleForceConfig),
    quarantined: src.quarantined
      ? { raw: src.quarantined.raw, reason: src.quarantined.reason }
      : null,
  };
}

function cloneBucketsMap(src: Map<string, ProjectBucket>): Map<string, ProjectBucket> {
  const out = new Map<string, ProjectBucket>();
  for (const [k, v] of src.entries()) {
    out.set(k, cloneBucket(v));
  }
  return out;
}

function getOrCreateBucket(map: Map<string, ProjectBucket>, key: string): ProjectBucket {
  let b = map.get(key);
  if (!b) {
    b = {
      config: createDefaultParticleForceConfig(),
      updatedAt: DEFAULT_UPDATED_AT,
      undoStack: [],
      redoStack: [],
      quarantined: null,
    };
    map.set(key, b);
  }
  return b;
}

function clearCaches(): void {
  snapshotCache = new Map();
}

function emit(): void {
  clearCaches();
  for (const listener of listeners) {
    listener();
  }
}

function readKey(storage: Storage, key: string): { ok: true; raw: string | null } | { ok: false } {
  try {
    const val = storage.getItem(key);
    return { ok: true, raw: typeof val === "string" ? val : null };
  } catch {
    return { ok: false };
  }
}

function hasExactAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>): string | null {
  for (const k of Object.keys(obj)) {
    if (isPollutedObjectKey(k) || !allowed.has(k)) {
      return `未知または禁止された項目「${k}」が含まれています`;
    }
  }
  for (const req of allowed) {
    if (!Object.hasOwn(obj, req)) {
      return `必須項目「${req}」が不足しています`;
    }
  }
  return null;
}

function serializeNormalBuckets(src: Map<string, ProjectBucket>): string {
  const entries: Array<{
    readonly projectKey: string;
    readonly config: ParticleForceBudgetConfig;
    readonly updatedAt: string;
  }> = [];
  for (const [projectKey, bucket] of src.entries()) {
    if (bucket.quarantined) continue;
    entries.push({
      projectKey,
      config: cloneParticleForceConfig(bucket.config),
      updatedAt: bucket.updatedAt,
    });
  }
  return JSON.stringify({
    version: PARTICLE_FORCE_STORAGE_VERSION,
    entries,
  });
}

function serializeQuarantineBuckets(src: Map<string, ProjectBucket>): string | null {
  const entries: Array<{
    readonly projectKey: string;
    readonly raw: unknown;
    readonly reason: string;
  }> = [];
  for (const [projectKey, bucket] of src.entries()) {
    if (!bucket.quarantined) continue;
    entries.push({
      projectKey,
      raw: bucket.quarantined.raw,
      reason: bucket.quarantined.reason,
    });
  }
  if (entries.length === 0) return null;
  return JSON.stringify({
    version: PARTICLE_FORCE_STORAGE_VERSION,
    entries,
  });
}

function hydrateFromStorage(storageOverride?: Storage | null): void {
  const storage = resolveStorage(storageOverride);
  if (!storage) return;
  if (hydrated && hydratedStorageRef === storage) return;

  const normalRead = readKey(storage, PARTICLE_FORCE_STORAGE_KEY);
  const quarantineRead = readKey(storage, PARTICLE_FORCE_QUARANTINE_KEY);
  if (!normalRead.ok || !quarantineRead.ok) {
    return;
  }

  hydrated = true;
  hydratedStorageRef = storage;
  buckets = new Map();
  topLevelCorrupted = false;
  quarantineCorrupted = false;
  lastError = null;
  snapshotCache = new Map();

  const seenKeys = new Set<string>();
  const errors: string[] = [];

  // 1. Parse normal key (non-destructive)
  if (normalRead.raw !== null && normalRead.raw.length > 0) {
    const scan = scanStrictParticleJson(normalRead.raw, STORAGE_SCAN_LIMITS);
    if (!scan.ok || !isPlainRecord(scan.value)) {
      topLevelCorrupted = true;
      errors.push(
        `保存データが破損しているため保護しています（${!scan.ok ? scan.error : "形式不正"}）。`,
      );
    } else {
      const envErr = hasExactAllowedKeys(scan.value, ALLOWED_ENVELOPE_KEYS);
      if (envErr) {
        topLevelCorrupted = true;
        errors.push(`保存データ形式が不正なため保護しています（${envErr}）。`);
      } else if (
        scan.value.version !== PARTICLE_FORCE_STORAGE_VERSION ||
        !Array.isArray(scan.value.entries)
      ) {
        topLevelCorrupted = true;
        errors.push("保存領域のエンベロープ形式が未対応のため保護しています。");
      } else {
        for (const entry of scan.value.entries) {
          if (!isPlainRecord(entry)) {
            topLevelCorrupted = true;
            buckets = new Map();
            seenKeys.clear();
            errors.push("保存領域エントリに不正な要素が含まれています。");
            break;
          }
          const entryErr = hasExactAllowedKeys(entry, ALLOWED_ENTRY_KEYS);
          if (entryErr) {
            topLevelCorrupted = true;
            buckets = new Map();
            seenKeys.clear();
            errors.push(`保存領域エントリ形式不正（${entryErr}）。`);
            break;
          }
          if (typeof entry.projectKey !== "string" || entry.projectKey.length === 0) {
            topLevelCorrupted = true;
            buckets = new Map();
            seenKeys.clear();
            errors.push("保存領域プロジェクトキーが不正です。");
            break;
          }
          if (seenKeys.has(entry.projectKey)) {
            topLevelCorrupted = true;
            buckets = new Map();
            seenKeys.clear();
            errors.push(`重複するプロジェクトキー「${entry.projectKey}」を検出しました。`);
            break;
          }
          seenKeys.add(entry.projectKey);
          const updatedAt =
            typeof entry.updatedAt === "string" ? entry.updatedAt : DEFAULT_UPDATED_AT;
          const validCfg = validateParticleForceBudgetConfig(entry.config);
          if (validCfg.ok) {
            buckets.set(entry.projectKey, {
              config: validCfg.value,
              updatedAt,
              undoStack: [],
              redoStack: [],
              quarantined: null,
            });
          } else {
            buckets.set(entry.projectKey, {
              config: createDefaultParticleForceConfig(),
              updatedAt,
              undoStack: [],
              redoStack: [],
              quarantined: {
                raw: Object.hasOwn(entry, "config") ? entry.config : null,
                reason: validCfg.error,
              },
            });
          }
        }
      }
    }
  }

  // 2. Parse separated quarantine key (non-destructive; always parsed so both-key corruption is detected!)
  if (quarantineRead.raw !== null && quarantineRead.raw.length > 0) {
    const qScan = scanStrictParticleJson(quarantineRead.raw, STORAGE_SCAN_LIMITS);
    if (!qScan.ok || !isPlainRecord(qScan.value)) {
      quarantineCorrupted = true;
      errors.push(
        `隔離領域データが破損しているため保護しています（${!qScan.ok ? qScan.error : "形式不正"}）。`,
      );
    } else {
      const qEnvErr = hasExactAllowedKeys(qScan.value, ALLOWED_ENVELOPE_KEYS);
      if (qEnvErr) {
        quarantineCorrupted = true;
        errors.push(`隔離領域形式が不正なため保護しています（${qEnvErr}）。`);
      } else if (
        qScan.value.version !== PARTICLE_FORCE_STORAGE_VERSION ||
        !Array.isArray(qScan.value.entries)
      ) {
        quarantineCorrupted = true;
        errors.push("隔離領域エンベロープが未対応のため保護しています。");
      } else {
        const tempQ: Array<{ projectKey: string; raw: unknown; reason: string }> = [];
        const qSeen = new Set<string>();
        let qFailed = false;
        for (const qEntry of qScan.value.entries) {
          if (!isPlainRecord(qEntry)) {
            qFailed = true;
            errors.push("隔離エントリ形式が不正です。");
            break;
          }
          const qErr = hasExactAllowedKeys(qEntry, ALLOWED_QUARANTINE_ENTRY_KEYS);
          if (qErr) {
            qFailed = true;
            errors.push(`隔離エントリ項目不正（${qErr}）。`);
            break;
          }
          if (
            typeof qEntry.projectKey !== "string" ||
            qEntry.projectKey.length === 0 ||
            typeof qEntry.reason !== "string"
          ) {
            qFailed = true;
            errors.push("隔離エントリのキーまたは理由が不正です。");
            break;
          }
          if (seenKeys.has(qEntry.projectKey) || qSeen.has(qEntry.projectKey)) {
            qFailed = true;
            errors.push(`重複する隔離プロジェクトキー「${qEntry.projectKey}」を検出しました。`);
            break;
          }
          qSeen.add(qEntry.projectKey);
          tempQ.push({
            projectKey: qEntry.projectKey,
            raw: Object.hasOwn(qEntry, "raw") ? qEntry.raw : null,
            reason: qEntry.reason,
          });
        }
        if (qFailed) {
          quarantineCorrupted = true;
        } else {
          for (const item of tempQ) {
            seenKeys.add(item.projectKey);
            buckets.set(item.projectKey, {
              config: createDefaultParticleForceConfig(),
              updatedAt: DEFAULT_UPDATED_AT,
              undoStack: [],
              redoStack: [],
              quarantined: { raw: item.raw, reason: item.reason },
            });
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    lastError = errors.join(" ");
  }
}

function writeOrRemoveKeyWithReadback(
  storage: Storage,
  key: string,
  value: string | null,
): boolean {
  try {
    if (value === null) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(key);
      } else {
        storage.setItem(key, "");
      }
    } else {
      storage.setItem(key, value);
    }
    const readBack = readKey(storage, key);
    if (!readBack.ok) return false;
    if (value === null) return readBack.raw === null || readBack.raw === "";
    return readBack.raw === value;
  } catch {
    return false;
  }
}

function rollbackBothKeys(
  storage: Storage,
  prevNormalRaw: string | null,
  prevQuarantineRaw: string | null,
): void {
  try {
    if (prevNormalRaw === null) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(PARTICLE_FORCE_STORAGE_KEY);
      }
    } else {
      storage.setItem(PARTICLE_FORCE_STORAGE_KEY, prevNormalRaw);
    }
  } catch {
    // Absorb rollback error
  }
  try {
    if (prevQuarantineRaw === null) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(PARTICLE_FORCE_QUARANTINE_KEY);
      }
    } else {
      storage.setItem(PARTICLE_FORCE_QUARANTINE_KEY, prevQuarantineRaw);
    }
  } catch {
    // Absorb rollback error
  }
}

function persistBothKeysWithReadback(
  nextBuckets: Map<string, ProjectBucket>,
  nextTopCorrupted: boolean,
  nextQuarantineCorrupted: boolean,
  prevBuckets: Map<string, ProjectBucket>,
  prevTopCorrupted: boolean,
  prevQuarantineCorrupted: boolean,
  prevLastError: string | null,
  writeOptions: { readonly writeNormal: boolean; readonly writeQuarantine: boolean },
  storageOverride?: Storage | null,
): StoreActionResult {
  const storage = resolveStorage(storageOverride);

  const restoreMemory = () => {
    buckets = prevBuckets;
    topLevelCorrupted = prevTopCorrupted;
    quarantineCorrupted = prevQuarantineCorrupted;
    lastError = prevLastError;
    emit();
  };

  if (!storage) {
    if (storageOverride === null) {
      buckets = nextBuckets;
      topLevelCorrupted = nextTopCorrupted;
      quarantineCorrupted = nextQuarantineCorrupted;
      lastError = null;
      emit();
      return { ok: true };
    }
    restoreMemory();
    return { ok: false, error: "保存領域が利用できないため変更を中止しました。" };
  }

  if (!hydrated || hydratedStorageRef !== storage) {
    restoreMemory();
    return { ok: false, error: "保存領域の初期化が完了していないため変更を中止しました。" };
  }

  // SINGLE prevRead inside persistBothKeysWithReadback (NO prevRawCache duplication)
  const prevNormalRead = readKey(storage, PARTICLE_FORCE_STORAGE_KEY);
  const prevQuarantineRead = readKey(storage, PARTICLE_FORCE_QUARANTINE_KEY);
  if (!prevNormalRead.ok || !prevQuarantineRead.ok) {
    restoreMemory();
    return { ok: false, error: "保存領域の事前読み取りに失敗したため変更を中止しました。" };
  }

  let normalSerialized: string | null = prevNormalRead.raw;
  let quarantineSerialized: string | null = prevQuarantineRead.raw;
  try {
    if (writeOptions.writeNormal) normalSerialized = serializeNormalBuckets(nextBuckets);
    if (writeOptions.writeQuarantine)
      quarantineSerialized = serializeQuarantineBuckets(nextBuckets);
  } catch {
    restoreMemory();
    return { ok: false, error: "保存データの直列化に失敗したため変更を巻き戻しました。" };
  }

  // Combined 4 MiB byte cap & 100,000 node check BEFORE write
  const combinedBytes =
    (normalSerialized !== null ? utf8ByteLength(normalSerialized) : 0) +
    (quarantineSerialized !== null ? utf8ByteLength(quarantineSerialized) : 0);
  if (combinedBytes > PARTICLE_FORCE_MAX_STORAGE_BYTES) {
    restoreMemory();
    return {
      ok: false,
      error: "保存データ合算サイズが上限（4 MiB）を超えるため変更を巻き戻しました。",
    };
  }

  let combinedNodes = 0;
  if (writeOptions.writeNormal && normalSerialized !== null) {
    const nScan = scanStrictParticleJson(normalSerialized, STORAGE_SCAN_LIMITS);
    if (!nScan.ok) {
      restoreMemory();
      return { ok: false, error: `通常保存領域の事前検証に失敗しました（${nScan.error}）。` };
    }
    combinedNodes += nScan.nodeCount ?? 0;
  } else if (normalSerialized !== null && normalSerialized.length > 0 && !nextTopCorrupted) {
    const nScan = scanStrictParticleJson(normalSerialized, STORAGE_SCAN_LIMITS);
    if (nScan.ok) combinedNodes += nScan.nodeCount ?? 0;
  }
  if (writeOptions.writeQuarantine && quarantineSerialized !== null) {
    const qScan = scanStrictParticleJson(quarantineSerialized, STORAGE_SCAN_LIMITS);
    if (!qScan.ok) {
      restoreMemory();
      return { ok: false, error: `隔離保存領域の事前検証に失敗しました（${qScan.error}）。` };
    }
    combinedNodes += qScan.nodeCount ?? 0;
  } else if (
    quarantineSerialized !== null &&
    quarantineSerialized.length > 0 &&
    !nextQuarantineCorrupted
  ) {
    const qScan = scanStrictParticleJson(quarantineSerialized, STORAGE_SCAN_LIMITS);
    if (qScan.ok) combinedNodes += qScan.nodeCount ?? 0;
  }

  if (combinedNodes > PARTICLE_FORCE_MAX_STORAGE_NODES) {
    restoreMemory();
    return {
      ok: false,
      error: "保存データ合算ノード数が上限（100,000）を超えるため変更を巻き戻しました。",
    };
  }

  if (writeOptions.writeNormal) {
    const ok = writeOrRemoveKeyWithReadback(storage, PARTICLE_FORCE_STORAGE_KEY, normalSerialized);
    if (!ok) {
      rollbackBothKeys(storage, prevNormalRead.raw, prevQuarantineRead.raw);
      restoreMemory();
      return {
        ok: false,
        error: "通常保存領域の書き込み検証に失敗したため両領域と履歴を巻き戻しました。",
      };
    }
  }

  if (writeOptions.writeQuarantine) {
    const ok = writeOrRemoveKeyWithReadback(
      storage,
      PARTICLE_FORCE_QUARANTINE_KEY,
      quarantineSerialized,
    );
    if (!ok) {
      rollbackBothKeys(storage, prevNormalRead.raw, prevQuarantineRead.raw);
      restoreMemory();
      return {
        ok: false,
        error: "隔離保存領域の書き込み検証に失敗したため両領域と履歴を巻き戻しました。",
      };
    }
  }

  buckets = nextBuckets;
  topLevelCorrupted = nextTopCorrupted;
  quarantineCorrupted = nextQuarantineCorrupted;
  lastError = null;
  emit();
  return { ok: true };
}

function buildSnapshot(projectId: string | null | undefined): ParticleForceBudgetSnapshot {
  const projectKey = resolveParticleForceProjectKey(projectId);
  const cached = snapshotCache.get(projectKey);
  if (cached) return cached;
  const bucket = buckets.get(projectKey);
  const snap: ParticleForceBudgetSnapshot = {
    projectKey,
    config: bucket ? cloneParticleForceConfig(bucket.config) : createDefaultParticleForceConfig(),
    updatedAt: bucket?.updatedAt ?? DEFAULT_UPDATED_AT,
    undoCount: bucket?.undoStack.length ?? 0,
    redoCount: bucket?.redoStack.length ?? 0,
    quarantined: Boolean(bucket?.quarantined),
    quarantineReason: bucket?.quarantined?.reason ?? null,
    topLevelCorrupted,
    quarantineCorrupted,
    lastError,
    hydrated,
  };
  snapshotCache.set(projectKey, snap);
  return snap;
}

function getCachedServerSnapshot(
  projectId: string | null | undefined,
): ParticleForceBudgetSnapshot {
  const projectKey = resolveParticleForceProjectKey(projectId);
  const existing = serverSnapshotCache.get(projectKey);
  if (existing) return existing;
  const snap: ParticleForceBudgetSnapshot = Object.freeze({
    projectKey,
    config: Object.freeze(createDefaultParticleForceConfig()),
    updatedAt: DEFAULT_UPDATED_AT,
    undoCount: 0,
    redoCount: 0,
    quarantined: false,
    quarantineReason: null,
    topLevelCorrupted: false,
    quarantineCorrupted: false,
    lastError: null,
    hydrated: false,
  });
  serverSnapshotCache.set(projectKey, snap);
  return snap;
}

function hasQuarantinedBucket(map: Map<string, ProjectBucket>): boolean {
  for (const b of map.values()) {
    if (b.quarantined) return true;
  }
  return false;
}

function resolveNormalCommitWriteOptions(nextBuckets: Map<string, ProjectBucket>): {
  readonly blockedError: string | null;
  readonly writeQuarantine: boolean;
} {
  const hasQ = hasQuarantinedBucket(nextBuckets);
  if (hasQ && quarantineCorrupted) {
    return {
      blockedError:
        "隔離領域が破損しているため、隔離データの消失を防ぐ目的で保存を保護しています。先に隔離破損を解除してください。",
      writeQuarantine: false,
    };
  }
  return { blockedError: null, writeQuarantine: hasQ };
}

function commitConfig(
  projectId: string | null | undefined,
  nextConfig: ParticleForceBudgetConfig,
  recordHistory: boolean,
  storageOverride?: Storage | null,
): StoreActionResult {
  hydrateFromStorage(storageOverride);
  const storage = resolveStorage(storageOverride);
  if (storage && (!hydrated || hydratedStorageRef !== storage)) {
    return { ok: false, error: "保存領域が初期化できていないため保存を中止しました。" };
  }
  if (topLevelCorrupted) {
    return {
      ok: false,
      error: "保存領域全体が破損しています。先に破損状態の解除を実行してください。",
    };
  }
  const valid = validateParticleForceBudgetConfig(nextConfig);
  if (!valid.ok) return { ok: false, error: valid.error };

  const projectKey = resolveParticleForceProjectKey(projectId);
  const existing = buckets.get(projectKey);
  if (existing?.quarantined) {
    return {
      ok: false,
      error: "この作品の保存データは隔離されています。先に隔離を解除してください。",
    };
  }
  const prevBuckets = cloneBucketsMap(buckets);
  const nextBuckets = cloneBucketsMap(buckets);
  const bucket = getOrCreateBucket(nextBuckets, projectKey);
  if (areParticleForceConfigsEqual(bucket.config, valid.value)) {
    return { ok: true };
  }
  if (recordHistory) {
    const nextUndo = [...bucket.undoStack, cloneParticleForceConfig(bucket.config)];
    if (nextUndo.length > PARTICLE_FORCE_MAX_HISTORY) {
      nextUndo.splice(0, nextUndo.length - PARTICLE_FORCE_MAX_HISTORY);
    }
    bucket.undoStack = nextUndo;
    bucket.redoStack = [];
  }
  bucket.config = cloneParticleForceConfig(valid.value);
  bucket.updatedAt = new Date().toISOString();

  const opts = resolveNormalCommitWriteOptions(nextBuckets);
  if (opts.blockedError) {
    return { ok: false, error: opts.blockedError };
  }

  return persistBothKeysWithReadback(
    nextBuckets,
    topLevelCorrupted,
    quarantineCorrupted,
    prevBuckets,
    topLevelCorrupted,
    quarantineCorrupted,
    lastError,
    { writeNormal: true, writeQuarantine: opts.writeQuarantine },
    storageOverride,
  );
}

export const particleForceBudgetActions = {
  hydrate(storageOverride?: Storage | null): void {
    hydrateFromStorage(storageOverride);
    emit();
  },

  getSnapshot(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): ParticleForceBudgetSnapshot {
    hydrateFromStorage(storageOverride);
    return buildSnapshot(projectId);
  },

  updateConfig(
    projectId: string | null | undefined,
    patch: Partial<ParticleForceBudgetConfig>,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    hydrateFromStorage(storageOverride);
    const key = resolveParticleForceProjectKey(projectId);
    const cur = buckets.get(key)?.config ?? createDefaultParticleForceConfig();
    const merged: ParticleForceBudgetConfig = {
      label: patch.label ?? cur.label,
      emitterShape: patch.emitterShape ?? cur.emitterShape,
      blendMode: patch.blendMode ?? cur.blendMode,
      emitRatePerSec: patch.emitRatePerSec ?? cur.emitRatePerSec,
      lifetimeSec: patch.lifetimeSec ?? cur.lifetimeSec,
      initialSpeedPxPerSec: patch.initialSpeedPxPerSec ?? cur.initialSpeedPxPerSec,
      coneSpreadDeg: patch.coneSpreadDeg ?? cur.coneSpreadDeg,
      particleSizePx: patch.particleSizePx ?? cur.particleSizePx,
      endSizeScale: patch.endSizeScale ?? cur.endSizeScale,
      gravityYPxPerSec2: patch.gravityYPxPerSec2 ?? cur.gravityYPxPerSec2,
      windXPxPerSec2: patch.windXPxPerSec2 ?? cur.windXPxPerSec2,
      airDrag: patch.airDrag ?? cur.airDrag,
      turbulenceAmp: patch.turbulenceAmp ?? cur.turbulenceAmp,
      previewTimeSec: patch.previewTimeSec ?? cur.previewTimeSec,
      seed: patch.seed ?? cur.seed,
    };
    return commitConfig(projectId, merged, true, storageOverride);
  },

  loadSample(
    projectId: string | null | undefined,
    sampleId: ParticleVfxSampleId,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    return commitConfig(projectId, getParticleVfxSample(sampleId).config, true, storageOverride);
  },

  importPackJson(
    projectId: string | null | undefined,
    rawJson: string,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    const parsed = parseParticleForcePackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitConfig(projectId, parsed.value, true, storageOverride);
  },

  undo(projectId: string | null | undefined, storageOverride?: Storage | null): StoreActionResult {
    hydrateFromStorage(storageOverride);
    if (topLevelCorrupted) {
      return { ok: false, error: "保存領域が破損しているため取り消しできません。" };
    }
    const key = resolveParticleForceProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing || existing.quarantined || existing.undoStack.length === 0) {
      return { ok: false, error: "取り消せる操作履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, key);
    const restored = bucket.undoStack.pop();
    if (!restored) return { ok: false, error: "取り消せる操作履歴がありません。" };
    bucket.redoStack.push(cloneParticleForceConfig(bucket.config));
    if (bucket.redoStack.length > PARTICLE_FORCE_MAX_HISTORY) {
      bucket.redoStack.splice(0, bucket.redoStack.length - PARTICLE_FORCE_MAX_HISTORY);
    }
    bucket.config = restored;
    bucket.updatedAt = new Date().toISOString();

    const undoOpts = resolveNormalCommitWriteOptions(nextBuckets);
    if (undoOpts.blockedError) return { ok: false, error: undoOpts.blockedError };

    return persistBothKeysWithReadback(
      nextBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      prevBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      lastError,
      { writeNormal: true, writeQuarantine: undoOpts.writeQuarantine },
      storageOverride,
    );
  },

  redo(projectId: string | null | undefined, storageOverride?: Storage | null): StoreActionResult {
    hydrateFromStorage(storageOverride);
    if (topLevelCorrupted) {
      return { ok: false, error: "保存領域が破損しているためやり直しできません。" };
    }
    const key = resolveParticleForceProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing || existing.quarantined || existing.redoStack.length === 0) {
      return { ok: false, error: "やり直せる操作履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, key);
    const restored = bucket.redoStack.pop();
    if (!restored) return { ok: false, error: "やり直せる操作履歴がありません。" };
    bucket.undoStack.push(cloneParticleForceConfig(bucket.config));
    if (bucket.undoStack.length > PARTICLE_FORCE_MAX_HISTORY) {
      bucket.undoStack.splice(0, bucket.undoStack.length - PARTICLE_FORCE_MAX_HISTORY);
    }
    bucket.config = restored;
    bucket.updatedAt = new Date().toISOString();

    const redoOpts = resolveNormalCommitWriteOptions(nextBuckets);
    if (redoOpts.blockedError) return { ok: false, error: redoOpts.blockedError };

    return persistBothKeysWithReadback(
      nextBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      prevBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      lastError,
      { writeNormal: true, writeQuarantine: redoOpts.writeQuarantine },
      storageOverride,
    );
  },

  clearScopeQuarantine(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    hydrateFromStorage(storageOverride);
    // Top-level corruption guard FIRST (0 writes)
    if (topLevelCorrupted) {
      return {
        ok: false,
        error: "保存領域全体が破損しています。先に全体破損の解除を実行してください。",
      };
    }
    const key = resolveParticleForceProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing?.quarantined) return { ok: true };

    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, key);
    bucket.quarantined = null;
    bucket.config = createDefaultParticleForceConfig();
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.updatedAt = new Date().toISOString();

    return persistBothKeysWithReadback(
      nextBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      prevBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      lastError,
      { writeNormal: true, writeQuarantine: !quarantineCorrupted },
      storageOverride,
    );
  },

  clearQuarantineCorruption(storageOverride?: Storage | null): StoreActionResult {
    hydrateFromStorage(storageOverride);
    if (!quarantineCorrupted) return { ok: true };
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    for (const [k, b] of nextBuckets.entries()) {
      if (b.quarantined) nextBuckets.delete(k);
    }
    // Preserve ALL valid normal projects untouched! Only clear quarantine key.
    return persistBothKeysWithReadback(
      nextBuckets,
      topLevelCorrupted,
      false,
      prevBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      lastError,
      { writeNormal: false, writeQuarantine: true },
      storageOverride,
    );
  },

  clearTopLevelCorruption(storageOverride?: Storage | null): StoreActionResult {
    hydrateFromStorage(storageOverride);
    // Do NOT wipe valid normal projects when ONLY quarantine key is corrupted (or neither is corrupted)!
    if (!topLevelCorrupted) {
      if (quarantineCorrupted) {
        return particleForceBudgetActions.clearQuarantineCorruption(storageOverride);
      }
      return { ok: true };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = new Map<string, ProjectBucket>();
    // Preserve valid quarantined entries when ONLY normal key was corrupted
    const shouldWriteQuarantine = quarantineCorrupted;
    if (!shouldWriteQuarantine) {
      for (const [k, b] of prevBuckets.entries()) {
        if (b.quarantined) {
          nextBuckets.set(k, cloneBucket(b));
        }
      }
    }
    return persistBothKeysWithReadback(
      nextBuckets,
      false,
      false,
      prevBuckets,
      topLevelCorrupted,
      quarantineCorrupted,
      lastError,
      { writeNormal: true, writeQuarantine: shouldWriteQuarantine },
      storageOverride,
    );
  },

  clearError(): void {
    if (lastError !== null) {
      lastError = null;
      emit();
    }
  },

  resetForTesting(clearStorage = true, storageOverride?: Storage | null): void {
    if (clearStorage) {
      const storage = resolveStorage(storageOverride);
      if (storage && typeof storage.removeItem === "function") {
        try {
          storage.removeItem(PARTICLE_FORCE_STORAGE_KEY);
          storage.removeItem(PARTICLE_FORCE_QUARANTINE_KEY);
        } catch {
          // Ignore
        }
      }
    }
    hydrated = false;
    hydratedStorageRef = null;
    topLevelCorrupted = false;
    quarantineCorrupted = false;
    lastError = null;
    buckets = new Map();
    serverSnapshotCache = new Map();
    emit();
  },
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useParticleForceBudgetStore(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): ParticleForceBudgetSnapshot {
  const projectKey = resolveParticleForceProjectKey(projectId);
  const effectiveId = projectKey === RESERVED_DEFAULT_PROJECT_KEY ? null : projectId;
  return useSyncExternalStore(
    subscribe,
    () => {
      hydrateFromStorage(storageOverride);
      return buildSnapshot(effectiveId);
    },
    () => getCachedServerSnapshot(effectiveId),
  );
}
