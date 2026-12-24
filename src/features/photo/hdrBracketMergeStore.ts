/**
 * Scoped Persistence Store for 32-bit HDR Bracket Merge Studio (Issue #1387).
 *
 * Security & Integrity Guarantees:
 * - Reversible tag-encoded `projectId` separation with separate normal / quarantine keys
 * - `useSyncExternalStore` with cached immutable snapshots (`getServerSnapshot` safe)
 * - 50-step Undo/Redo (oldest evicted on 51st, no-op skipped, redo cleared on new edit)
 * - Non-destructive `hydrateFromStorage` restoring both keys & clearing `snapshotCache`
 * - Zero deadlock when BOTH normal and quarantine keys are corrupted
 * - `clearScopeQuarantine` guards `topLevelCorrupted` at the very top (0 writes)
 * - Single `prevRead` per write inside `persistBothKeysWithReadback` (never overwrites with stale `prevRawCache`)
 * - Full 3-point rollback across ALL write paths incl. `clearTopLevelCorruption()` silent readback mismatch
 *   (restoring both keys, removing absent keys, absorbing rollback exceptions, unconditionally restoring `lastError = prevLastError`)
 * - Rejects unhydrated writes & `prevRead` failures early
 * - Pre-write combined UTF-8 4 MiB & 100,000-node budget check
 * - `Map` + `Object.create(null)` + `Object.hasOwn` everywhere; all 6 polluted keys safe
 * - Rejects duplicate keys, missing required keys, and unknown envelope keys
 */

import { useSyncExternalStore } from "react";
import {
  areHdrConfigsEqual,
  cloneHdrConfig,
  createDefaultHdrConfig,
  HDR_MAX_DEPTH,
  HDR_MERGE_FORMAT,
  HDR_MERGE_SCHEMA_VERSION,
  HDR_STORAGE_MAX_NODES,
  HDR_STORAGE_MAX_UTF8_BYTES,
  type HdrBracketMergeConfig,
  measureUtf8Bytes,
  scanAndParseStrictHdrJson,
  validateHdrConfigStrict,
} from "./hdrBracketMergeEngine";

export const HDR_MERGE_STORAGE_PREFIX = "shitateya.photo.hdrBracketMerge.v1";
export const HDR_MERGE_HISTORY_LIMIT = 50;

const DEFAULT_QUARANTINE_REASON =
  "保存データが破損していたため安全のため隔離しました。確認操作で隔離を解除すると初期状態へ復旧できます。";
const TOP_LEVEL_CORRUPT_REASON =
  "保存領域のデータ構造が破損しているため保護しています。確認操作で初期化すると復旧できます。";

const ALLOWED_DATA_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  "format",
  "schemaVersion",
  "config",
  "undoStack",
  "redoStack",
]);
const ALLOWED_QUARANTINE_KEYS: ReadonlySet<string> = new Set([
  "__quarantined",
  "rawPayload",
  "reason",
]);

export interface HdrProjectSnapshot {
  readonly scopeKey: string;
  readonly config: HdrBracketMergeConfig;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly isQuarantined: boolean;
  readonly isTopLevelCorrupted: boolean;
  readonly quarantineReason: string | null;
  readonly lastError: string | null;
  readonly hydrated: boolean;
}

export interface HdrStoreResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly error: string | null;
}

interface QuarantinedRecord {
  readonly __quarantined: true;
  readonly reason: string;
  readonly rawPayload: string | null;
}

interface ProjectBucket {
  config: HdrBracketMergeConfig;
  undoStack: HdrBracketMergeConfig[];
  redoStack: HdrBracketMergeConfig[];
  isQuarantined: boolean;
  quarantineRecord: QuarantinedRecord | null;
  isTopLevelCorrupted: boolean;
  lastError: string | null;
  hydrated: boolean;
  hydratedStorage: Storage | null | undefined;
}

/**
 * Collision-free reversible encoding of `projectId`.
 * Guarantees `null`, `undefined`, `""`, `"null"`, `"a:b"`, `"a_b"`, and all 6 polluted keys never collide.
 */
export function encodeHdrProjectTag(projectId: string | null | undefined): string {
  if (projectId === null) return "N";
  if (projectId === undefined) return "U";
  if (projectId.length === 0) return "E";
  const body = Array.from(projectId)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x2d
      ) {
        return ch;
      }
      return `_${code.toString(16)}_`;
    })
    .join("");
  return `S_${body}`;
}

export function getHdrDataKey(projectId: string | null | undefined): string {
  return `${HDR_MERGE_STORAGE_PREFIX}.data.${encodeHdrProjectTag(projectId)}`;
}

export function getHdrQuarantineKey(projectId: string | null | undefined): string {
  return `${HDR_MERGE_STORAGE_PREFIX}.quarantine.${encodeHdrProjectTag(projectId)}`;
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      const s = globalThis.localStorage;
      if (s && typeof s.getItem === "function" && typeof s.setItem === "function") {
        return s;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function countJsonNodesIterative(root: unknown): number {
  let nodes = 0;
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    nodes += 1;
    if (nodes > HDR_STORAGE_MAX_NODES) return nodes;
    if (cur && typeof cur === "object") {
      if (Array.isArray(cur)) {
        for (let i = 0; i < cur.length; i += 1) stack.push(cur[i]);
      } else {
        const rec = cur as Record<string, unknown>;
        for (const k of Object.keys(rec)) {
          if (Object.hasOwn(rec, k)) stack.push(rec[k]);
        }
      }
    }
  }
  return nodes;
}

function checkCombinedStorageBudget(
  dataText: string | null,
  quarantineText: string | null,
): string | null {
  const dataBytes = dataText !== null ? measureUtf8Bytes(dataText) : 0;
  const qBytes = quarantineText !== null ? measureUtf8Bytes(quarantineText) : 0;
  if (dataBytes + qBytes > HDR_STORAGE_MAX_UTF8_BYTES) {
    return `保存データ合算サイズ（${dataBytes + qBytes} B）が上限（${HDR_STORAGE_MAX_UTF8_BYTES} B）を超過しています。`;
  }
  let totalNodes = 0;
  if (dataText !== null) {
    const parsed = scanAndParseStrictHdrJson(dataText, {
      maxUtf8Bytes: HDR_STORAGE_MAX_UTF8_BYTES,
      maxNodes: HDR_STORAGE_MAX_NODES,
      maxDepth: HDR_MAX_DEPTH,
      allowQuarantinedKey: false,
    });
    if (!parsed.ok) return parsed.error;
    totalNodes += countJsonNodesIterative(parsed.value);
  }
  if (quarantineText !== null) {
    const parsed = scanAndParseStrictHdrJson(quarantineText, {
      maxUtf8Bytes: HDR_STORAGE_MAX_UTF8_BYTES,
      maxNodes: HDR_STORAGE_MAX_NODES,
      maxDepth: HDR_MAX_DEPTH,
      allowQuarantinedKey: true,
    });
    if (!parsed.ok) return parsed.error;
    totalNodes += countJsonNodesIterative(parsed.value);
  }
  if (totalNodes > HDR_STORAGE_MAX_NODES) {
    return `保存データ合算ノード数（${totalNodes}）が上限（${HDR_STORAGE_MAX_NODES}）を超過しています。`;
  }
  return null;
}

function readKeySafe(
  storage: Storage,
  key: string,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  try {
    return { ok: true, value: storage.getItem(key) };
  } catch {
    return { ok: false };
  }
}

function restoreSingleKeyBestEffort(storage: Storage, key: string, prevValue: string | null): void {
  try {
    if (prevValue === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, prevValue);
    }
  } catch {
    // Absorb secondary rollback errors so memory restoration & error return always finish cleanly
  }
}

function makeQuarantineRecord(reason: string, rawPayload: string | null): QuarantinedRecord {
  return Object.assign(Object.create(null), {
    __quarantined: true as const,
    reason,
    rawPayload,
  }) as QuarantinedRecord;
}

function createEmptyBucket(): ProjectBucket {
  return {
    config: createDefaultHdrConfig(),
    undoStack: [],
    redoStack: [],
    isQuarantined: false,
    quarantineRecord: null,
    isTopLevelCorrupted: false,
    lastError: null,
    hydrated: false,
    hydratedStorage: undefined,
  };
}

function buildSnapshot(tag: string, bucket: ProjectBucket): HdrProjectSnapshot {
  return {
    scopeKey: tag,
    config: cloneHdrConfig(bucket.config),
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    isQuarantined: bucket.isQuarantined,
    isTopLevelCorrupted: bucket.isTopLevelCorrupted,
    quarantineReason: bucket.quarantineRecord?.reason ?? null,
    lastError: bucket.lastError,
    hydrated: bucket.hydrated,
  };
}

function serializeDataEnvelope(
  config: HdrBracketMergeConfig,
  undoStack: readonly HdrBracketMergeConfig[],
  redoStack: readonly HdrBracketMergeConfig[],
): string {
  return JSON.stringify({
    format: HDR_MERGE_FORMAT,
    schemaVersion: HDR_MERGE_SCHEMA_VERSION,
    config: cloneHdrConfig(config),
    undoStack: undoStack.map(cloneHdrConfig),
    redoStack: redoStack.map(cloneHdrConfig),
  });
}

function validateHistoryStack(raw: unknown): HdrBracketMergeConfig[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > HDR_MERGE_HISTORY_LIMIT) return null;
  const out: HdrBracketMergeConfig[] = [];
  for (const item of raw) {
    const res = validateHdrConfigStrict(item);
    if (!res.ok) return null;
    out.push(res.config);
  }
  return out;
}

export function createHdrBracketMergeStore(defaultStorageOverride?: Storage | null) {
  const buckets = new Map<string, ProjectBucket>();
  let snapshotCache = new Map<string, HdrProjectSnapshot>();
  const serverSnapshotCache = new Map<string, HdrProjectSnapshot>();
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function resolveStorage(override?: Storage | null): Storage | null {
    if (override !== undefined) return override;
    if (defaultStorageOverride !== undefined) return defaultStorageOverride;
    return getDefaultStorage();
  }

  function getOrCreateBucket(tag: string): ProjectBucket {
    let bucket = buckets.get(tag);
    if (!bucket) {
      bucket = createEmptyBucket();
      buckets.set(tag, bucket);
    }
    return bucket;
  }

  function setSnapshot(tag: string, bucket: ProjectBucket): HdrProjectSnapshot {
    const snap = buildSnapshot(tag, bucket);
    snapshotCache.set(tag, snap);
    return snap;
  }

  function hydrateFromStorage(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
    force = false,
  ): ProjectBucket {
    const tag = encodeHdrProjectTag(projectId);
    const bucket = getOrCreateBucket(tag);
    const storage = resolveStorage(storageOverride);

    if (!force && bucket.hydrated && bucket.hydratedStorage === storage) {
      return bucket;
    }

    // Clear snapshotCache on hydrate to prevent stale references
    snapshotCache = new Map();

    bucket.hydratedStorage = storage;
    bucket.config = createDefaultHdrConfig();
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.isQuarantined = false;
    bucket.quarantineRecord = null;
    bucket.isTopLevelCorrupted = false;
    bucket.lastError = null;

    if (!storage) {
      bucket.hydrated = true;
      setSnapshot(tag, bucket);
      return bucket;
    }

    const dataKey = getHdrDataKey(projectId);
    const qKey = getHdrQuarantineKey(projectId);
    const dRead = readKeySafe(storage, dataKey);
    const qRead = readKeySafe(storage, qKey);

    if (!dRead.ok || !qRead.ok) {
      bucket.isTopLevelCorrupted = true;
      bucket.quarantineRecord = makeQuarantineRecord("ストレージの読み取りに失敗しました。", null);
      bucket.lastError = bucket.quarantineRecord.reason;
      bucket.hydrated = true;
      setSnapshot(tag, bucket);
      return bucket;
    }

    // 1. Non-destructively restore quarantine key
    if (qRead.value !== null) {
      const checkedQ = scanAndParseStrictHdrJson(qRead.value, {
        maxUtf8Bytes: HDR_STORAGE_MAX_UTF8_BYTES,
        maxNodes: HDR_STORAGE_MAX_NODES,
        maxDepth: HDR_MAX_DEPTH,
        allowQuarantinedKey: true,
      });
      if (checkedQ.ok && isPlainRecord(checkedQ.value)) {
        const rec = checkedQ.value;
        const keysOk = Object.keys(rec).every((k) => ALLOWED_QUARANTINE_KEYS.has(k));
        if (
          keysOk &&
          Object.hasOwn(rec, "__quarantined") &&
          rec.__quarantined === true &&
          Object.hasOwn(rec, "reason") &&
          typeof rec.reason === "string" &&
          Object.hasOwn(rec, "rawPayload") &&
          (typeof rec.rawPayload === "string" || rec.rawPayload === null)
        ) {
          bucket.isQuarantined = true;
          bucket.quarantineRecord = makeQuarantineRecord(
            rec.reason.trim() || DEFAULT_QUARANTINE_REASON,
            rec.rawPayload,
          );
        } else {
          // Corrupt quarantine key marks top-level corruption without deadlocking recovery
          bucket.isQuarantined = true;
          bucket.isTopLevelCorrupted = true;
          bucket.quarantineRecord = makeQuarantineRecord(TOP_LEVEL_CORRUPT_REASON, qRead.value);
        }
      } else {
        bucket.isQuarantined = true;
        bucket.isTopLevelCorrupted = true;
        bucket.quarantineRecord = makeQuarantineRecord(TOP_LEVEL_CORRUPT_REASON, qRead.value);
      }
      bucket.lastError = bucket.quarantineRecord.reason;
    }

    // 2. Non-destructively restore data key with combined UTF-8 byte & node budget check
    if (dRead.value !== null) {
      const dBytes = measureUtf8Bytes(dRead.value);
      const qBytes = qRead.value !== null ? measureUtf8Bytes(qRead.value) : 0;
      if (dBytes + qBytes > HDR_STORAGE_MAX_UTF8_BYTES) {
        bucket.isTopLevelCorrupted = true;
        bucket.quarantineRecord =
          bucket.quarantineRecord ??
          makeQuarantineRecord(
            "保存データ合算サイズが上限を超過しているため保護しています。",
            null,
          );
        bucket.lastError = bucket.quarantineRecord.reason;
      } else {
        const checkedD = scanAndParseStrictHdrJson(dRead.value, {
          maxUtf8Bytes: HDR_STORAGE_MAX_UTF8_BYTES,
          maxNodes: HDR_STORAGE_MAX_NODES,
          maxDepth: HDR_MAX_DEPTH,
          allowQuarantinedKey: false,
        });
        const checkedQForNodes =
          qRead.value !== null
            ? scanAndParseStrictHdrJson(qRead.value, {
                maxUtf8Bytes: HDR_STORAGE_MAX_UTF8_BYTES,
                maxNodes: HDR_STORAGE_MAX_NODES,
                maxDepth: HDR_MAX_DEPTH,
                allowQuarantinedKey: true,
              })
            : null;
        const combinedNodes =
          (checkedD.ok ? countJsonNodesIterative(checkedD.value) : 0) +
          (checkedQForNodes?.ok ? countJsonNodesIterative(checkedQForNodes.value) : 0);
        if (combinedNodes > HDR_STORAGE_MAX_NODES) {
          bucket.isTopLevelCorrupted = true;
          bucket.quarantineRecord =
            bucket.quarantineRecord ??
            makeQuarantineRecord(
              "保存データ合算ノード数が上限を超過しているため保護しています。",
              null,
            );
          bucket.lastError = bucket.quarantineRecord.reason;
        } else if (!checkedD.ok || !isPlainRecord(checkedD.value)) {
          bucket.isTopLevelCorrupted = true;
          bucket.quarantineRecord =
            bucket.quarantineRecord ?? makeQuarantineRecord(TOP_LEVEL_CORRUPT_REASON, dRead.value);
          bucket.lastError = bucket.quarantineRecord.reason;
        } else {
          const env = checkedD.value;
          const keysOk = Object.keys(env).every((k) => ALLOWED_DATA_ENVELOPE_KEYS.has(k));
          const requiredOk =
            Object.hasOwn(env, "format") &&
            env.format === HDR_MERGE_FORMAT &&
            Object.hasOwn(env, "schemaVersion") &&
            env.schemaVersion === HDR_MERGE_SCHEMA_VERSION &&
            Object.hasOwn(env, "config") &&
            Object.hasOwn(env, "undoStack") &&
            Object.hasOwn(env, "redoStack");
          if (!keysOk || !requiredOk) {
            bucket.isTopLevelCorrupted = true;
            bucket.quarantineRecord =
              bucket.quarantineRecord ??
              makeQuarantineRecord(TOP_LEVEL_CORRUPT_REASON, dRead.value);
            bucket.lastError = bucket.quarantineRecord.reason;
          } else {
            const cfgRes = validateHdrConfigStrict(env.config);
            const undoRes = validateHistoryStack(env.undoStack);
            const redoRes = validateHistoryStack(env.redoStack);
            if (!cfgRes.ok || !undoRes || !redoRes) {
              bucket.isQuarantined = true;
              bucket.quarantineRecord =
                bucket.quarantineRecord ??
                makeQuarantineRecord(DEFAULT_QUARANTINE_REASON, dRead.value);
              bucket.lastError = bucket.quarantineRecord.reason;
            } else {
              bucket.config = cfgRes.config;
              bucket.undoStack = undoRes;
              bucket.redoStack = redoRes;
            }
          }
        }
      }
    }

    // ZERO localStorage.setItem / removeItem during hydrate!
    bucket.hydrated = true;
    setSnapshot(tag, bucket);
    return bucket;
  }

  function getSnapshot(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): HdrProjectSnapshot {
    const tag = encodeHdrProjectTag(projectId);
    const bucket = hydrateFromStorage(projectId, storageOverride);
    const cached = snapshotCache.get(tag);
    if (cached) return cached;
    return setSnapshot(tag, bucket);
  }

  function getServerSnapshot(projectId: string | null | undefined): HdrProjectSnapshot {
    const tag = encodeHdrProjectTag(projectId);
    const cached = serverSnapshotCache.get(tag);
    if (cached) return cached;
    const empty = createEmptyBucket();
    const snap = buildSnapshot(tag, empty);
    serverSnapshotCache.set(tag, snap);
    return snap;
  }

  function captureSaved(bucket: ProjectBucket) {
    return {
      config: cloneHdrConfig(bucket.config),
      undoStack: bucket.undoStack.map(cloneHdrConfig),
      redoStack: bucket.redoStack.map(cloneHdrConfig),
      isQuarantined: bucket.isQuarantined,
      quarantineRecord: bucket.quarantineRecord
        ? makeQuarantineRecord(bucket.quarantineRecord.reason, bucket.quarantineRecord.rawPayload)
        : null,
      isTopLevelCorrupted: bucket.isTopLevelCorrupted,
      lastError: bucket.lastError,
    };
  }

  function requireHydratedBucket(
    projectId: string | null | undefined,
  ):
    | { readonly ok: true; readonly tag: string; readonly bucket: ProjectBucket }
    | { readonly ok: false; readonly changed: false; readonly error: string } {
    const tag = encodeHdrProjectTag(projectId);
    const bucket = buckets.get(tag);
    if (!bucket?.hydrated) {
      return {
        ok: false,
        changed: false,
        error: "ストアのハイドレート完了前には変更を実行できません。",
      };
    }
    return { ok: true, tag, bucket };
  }

  /**
   * Single `prevRead` per write operation + combined 4 MiB / 100k-node pre-check +
   * both-key write + silent readback verification + full 3-point rollback
   * (storage both keys, memory/history, `snapshotCache`, and `lastError = prevLastError`).
   */
  function persistBothKeysWithReadback(
    tag: string,
    bucket: ProjectBucket,
    storage: Storage | null,
    dataKey: string,
    qKey: string,
    nextDataRaw: string | null,
    nextQRaw: string | null,
    saved: ReturnType<typeof captureSaved>,
  ): HdrStoreResult {
    const restoreMemory = () => {
      bucket.config = saved.config;
      bucket.undoStack = saved.undoStack;
      bucket.redoStack = saved.redoStack;
      bucket.isQuarantined = saved.isQuarantined;
      bucket.quarantineRecord = saved.quarantineRecord;
      bucket.isTopLevelCorrupted = saved.isTopLevelCorrupted;
      bucket.lastError = saved.lastError;
      snapshotCache.delete(tag);
      setSnapshot(tag, bucket);
    };

    if (!storage) {
      snapshotCache.delete(tag);
      setSnapshot(tag, bucket);
      notify();
      return { ok: true, changed: true, error: null };
    }

    // Single prevRead inside persistBothKeysWithReadback (no stale prevRawCache!)
    const prevDataRead = readKeySafe(storage, dataKey);
    const prevQRead = readKeySafe(storage, qKey);
    if (!prevDataRead.ok || !prevQRead.ok) {
      restoreMemory();
      notify();
      return {
        ok: false,
        changed: false,
        error: "事前ストレージ読み取りに失敗したため変更を中止しました。",
      };
    }
    const prevDataRaw = prevDataRead.value;
    const prevQRaw = prevQRead.value;

    const budgetError = checkCombinedStorageBudget(nextDataRaw, nextQRaw);
    if (budgetError) {
      restoreMemory();
      notify();
      return { ok: false, changed: false, error: budgetError };
    }

    const rollbackBothKeys = () => {
      restoreSingleKeyBestEffort(storage, dataKey, prevDataRaw);
      restoreSingleKeyBestEffort(storage, qKey, prevQRaw);
    };

    try {
      if (nextDataRaw === null) storage.removeItem(dataKey);
      else storage.setItem(dataKey, nextDataRaw);

      if (nextQRaw === null) storage.removeItem(qKey);
      else storage.setItem(qKey, nextQRaw);

      // Silent readback verification on BOTH keys
      const readBackData = storage.getItem(dataKey);
      const readBackQ = storage.getItem(qKey);
      if (readBackData !== nextDataRaw || readBackQ !== nextQRaw) {
        rollbackBothKeys();
        restoreMemory();
        notify();
        return {
          ok: false,
          changed: false,
          error: "保存結果の読み戻し検証に失敗したため直前の状態へ戻しました。",
        };
      }
    } catch {
      rollbackBothKeys();
      restoreMemory();
      notify();
      return {
        ok: false,
        changed: false,
        error: "ストレージ書き込みに失敗したため直前の状態へ戻しました。",
      };
    }

    snapshotCache.delete(tag);
    setSnapshot(tag, bucket);
    notify();
    return { ok: true, changed: true, error: null };
  }

  function guardNotProtected(bucket: ProjectBucket, actionLabel: string): HdrStoreResult | null {
    if (bucket.isTopLevelCorrupted || bucket.isQuarantined) {
      return {
        ok: false,
        changed: false,
        error: `隔離・破損保護中のため${actionLabel}できません。明示的な解除操作を行ってください。`,
      };
    }
    return null;
  }

  function commitConfig(
    projectId: string | null | undefined,
    nextConfig: HdrBracketMergeConfig,
    storageOverride?: Storage | null,
  ): HdrStoreResult {
    const req = requireHydratedBucket(projectId);
    if (!req.ok) return req;
    const { tag, bucket } = req;
    const blocked = guardNotProtected(bucket, "変更");
    if (blocked) return blocked;

    const validated = validateHdrConfigStrict(nextConfig);
    if (!validated.ok) return { ok: false, changed: false, error: validated.error };

    if (areHdrConfigsEqual(bucket.config, validated.config)) {
      return { ok: true, changed: false, error: null };
    }

    const saved = captureSaved(bucket);
    bucket.undoStack = [...bucket.undoStack, cloneHdrConfig(bucket.config)].slice(
      -HDR_MERGE_HISTORY_LIMIT,
    );
    bucket.redoStack = [];
    bucket.config = cloneHdrConfig(validated.config);
    bucket.lastError = null;

    const storage = resolveStorage(storageOverride);
    const dataKey = getHdrDataKey(projectId);
    const qKey = getHdrQuarantineKey(projectId);
    const nextDataRaw = serializeDataEnvelope(bucket.config, bucket.undoStack, bucket.redoStack);
    return persistBothKeysWithReadback(
      tag,
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      null,
      saved,
    );
  }

  function undo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): HdrStoreResult {
    const req = requireHydratedBucket(projectId);
    if (!req.ok) return req;
    const { tag, bucket } = req;
    const blocked = guardNotProtected(bucket, "元に戻す操作");
    if (blocked) return blocked;
    if (bucket.undoStack.length === 0) return { ok: true, changed: false, error: null };

    const saved = captureSaved(bucket);
    const target = bucket.undoStack[bucket.undoStack.length - 1];
    bucket.undoStack = bucket.undoStack.slice(0, -1);
    bucket.redoStack = [...bucket.redoStack, cloneHdrConfig(bucket.config)].slice(
      -HDR_MERGE_HISTORY_LIMIT,
    );
    bucket.config = cloneHdrConfig(target);
    bucket.lastError = null;

    const storage = resolveStorage(storageOverride);
    const dataKey = getHdrDataKey(projectId);
    const qKey = getHdrQuarantineKey(projectId);
    const nextDataRaw = serializeDataEnvelope(bucket.config, bucket.undoStack, bucket.redoStack);
    return persistBothKeysWithReadback(
      tag,
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      null,
      saved,
    );
  }

  function redo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): HdrStoreResult {
    const req = requireHydratedBucket(projectId);
    if (!req.ok) return req;
    const { tag, bucket } = req;
    const blocked = guardNotProtected(bucket, "やり直す操作");
    if (blocked) return blocked;
    if (bucket.redoStack.length === 0) return { ok: true, changed: false, error: null };

    const saved = captureSaved(bucket);
    const target = bucket.redoStack[bucket.redoStack.length - 1];
    bucket.redoStack = bucket.redoStack.slice(0, -1);
    bucket.undoStack = [...bucket.undoStack, cloneHdrConfig(bucket.config)].slice(
      -HDR_MERGE_HISTORY_LIMIT,
    );
    bucket.config = cloneHdrConfig(target);
    bucket.lastError = null;

    const storage = resolveStorage(storageOverride);
    const dataKey = getHdrDataKey(projectId);
    const qKey = getHdrQuarantineKey(projectId);
    const nextDataRaw = serializeDataEnvelope(bucket.config, bucket.undoStack, bucket.redoStack);
    return persistBothKeysWithReadback(
      tag,
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      null,
      saved,
    );
  }

  function reset(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): HdrStoreResult {
    return commitConfig(projectId, createDefaultHdrConfig(), storageOverride);
  }

  function importConfig(
    projectId: string | null | undefined,
    imported: HdrBracketMergeConfig,
    storageOverride?: Storage | null,
  ): HdrStoreResult {
    return commitConfig(projectId, imported, storageOverride);
  }

  function clearScopeQuarantine(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): HdrStoreResult {
    const req = requireHydratedBucket(projectId);
    if (!req.ok) return req;
    const { tag, bucket } = req;
    // Top-level corruption MUST be cleared explicitly via clearTopLevelCorruption() (0 writes here)
    if (bucket.isTopLevelCorrupted) {
      return {
        ok: false,
        changed: false,
        error:
          "トップレベル破損中のため単一スコープ隔離解除は実行できません。保存領域の初期化を実行してください。",
      };
    }
    if (!bucket.isQuarantined) return { ok: true, changed: false, error: null };

    const saved = captureSaved(bucket);
    const fresh = createDefaultHdrConfig();
    bucket.config = fresh;
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.isQuarantined = false;
    bucket.quarantineRecord = null;
    bucket.lastError = null;

    const storage = resolveStorage(storageOverride);
    const dataKey = getHdrDataKey(projectId);
    const qKey = getHdrQuarantineKey(projectId);
    const nextDataRaw = serializeDataEnvelope(fresh, [], []);
    return persistBothKeysWithReadback(
      tag,
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      null,
      saved,
    );
  }

  function clearTopLevelCorruption(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): HdrStoreResult {
    const req = requireHydratedBucket(projectId);
    if (!req.ok) return req;
    const { tag, bucket } = req;
    if (!bucket.isTopLevelCorrupted && !bucket.isQuarantined) {
      return { ok: true, changed: false, error: null };
    }

    const saved = captureSaved(bucket);
    const fresh = createDefaultHdrConfig();
    bucket.config = fresh;
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.isQuarantined = false;
    bucket.quarantineRecord = null;
    bucket.isTopLevelCorrupted = false;
    bucket.lastError = null;

    const storage = resolveStorage(storageOverride);
    const dataKey = getHdrDataKey(projectId);
    const qKey = getHdrQuarantineKey(projectId);
    return persistBothKeysWithReadback(tag, bucket, storage, dataKey, qKey, null, null, saved);
  }

  function resetAllForTest(): void {
    buckets.clear();
    snapshotCache = new Map();
    notify();
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    hydrateFromStorage,
    getSnapshot,
    getServerSnapshot,
    commitConfig,
    undo,
    redo,
    reset,
    importConfig,
    clearScopeQuarantine,
    clearTopLevelCorruption,
    resetAllForTest,
    subscribe,
  };
}

export const defaultHdrBracketMergeStore = createHdrBracketMergeStore();

export function useHdrBracketMergeSnapshot(
  projectId: string | null | undefined,
  storage?: Storage | null,
  store = defaultHdrBracketMergeStore,
): HdrProjectSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot(projectId, storage),
    () => store.getServerSnapshot(projectId),
  );
}
