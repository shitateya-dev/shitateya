/**
 * Project-isolated localStorage store for Subtitle Timing QC & Auto-Repair Studio (Issue #1371).
 *
 * Security & durability contracts:
 * - Physical key separation: normal key vs quarantine key.
 * - Reversible `projectId` key encoding (`__default__` or `id:${JSON.stringify(trimmed)}`).
 * - Read-only hydration (ZERO setItem / removeItem during load or render).
 * - Preserves quarantined data non-destructively in quarantine key + clears on explicit recovery.
 * - 50-step Undo/Redo per project.
 * - Full BOTH-KEY 3-point rollback (memory + history + BOTH storage keys) on EVERY write path
 *   including `clearTopLevelCorruption()` and silent read-back mismatches.
 * - Unconditional `lastError = prevLastError` restore & `prevRawCache` restore on rollback.
 * - Early reject when unhydrated or when `prevRead` fails.
 * - Safe entry-array JSON serialization round-tripping ALL 6 polluted keys
 *   (`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf`).
 * - Pre-write combined storage check (4 MiB / 100,000 nodes / depth 16).
 */

import { useSyncExternalStore } from "react";
import {
  areConfigsEqual,
  autoRepairSubtitleCues,
  cloneSubtitleTimingQcConfig,
  createDefaultSubtitleTimingQcConfig,
  getSubtitleQcSample,
  isPlainRecord,
  isPollutedObjectKey,
  parseSubtitleQcPackJson,
  SUBTITLE_QC_MAX_JSON_DEPTH,
  SUBTITLE_QC_MAX_STORAGE_BYTES,
  SUBTITLE_QC_MAX_STORAGE_NODES,
  type SubtitleQcSampleId,
  type SubtitleTimingQcConfig,
  scanStrictSubtitleQcJson,
  utf8ByteLength,
  validateSubtitleTimingQcConfig,
} from "./subtitleTimingQcEngine";

export const SUBTITLE_TIMING_QC_STORAGE_KEY = "shitateya:subtitle-timing-qc:v1";
export const SUBTITLE_TIMING_QC_QUARANTINE_KEY = "shitateya:subtitle-timing-qc:quarantine:v1";
export const SUBTITLE_TIMING_QC_STORAGE_VERSION = 1;
export const SUBTITLE_TIMING_QC_MAX_HISTORY = 50;

const RESERVED_DEFAULT_PROJECT_KEY = "__default__";

export interface QuarantinedRecord {
  readonly raw: unknown;
  readonly reason: string;
}

interface ProjectBucket {
  config: SubtitleTimingQcConfig;
  updatedAt: string;
  undoStack: SubtitleTimingQcConfig[];
  redoStack: SubtitleTimingQcConfig[];
  quarantined: QuarantinedRecord | null;
}

export interface SubtitleTimingQcSnapshot {
  readonly projectKey: string;
  readonly config: SubtitleTimingQcConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
  readonly hydrated: boolean;
}

export interface StoreActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";
const ALLOWED_ENVELOPE_KEYS = new Set(["version", "entries"]);
const ALLOWED_ENTRY_KEYS = new Set(["projectKey", "config", "updatedAt"]);
const ALLOWED_QUARANTINE_ENVELOPE_KEYS = new Set(["version", "entries"]);
const ALLOWED_QUARANTINE_ENTRY_KEYS = new Set(["projectKey", "raw", "reason"]);

const STORAGE_SCAN_LIMITS = {
  maxBytes: SUBTITLE_QC_MAX_STORAGE_BYTES,
  maxNodes: SUBTITLE_QC_MAX_STORAGE_NODES,
  maxDepth: SUBTITLE_QC_MAX_JSON_DEPTH,
  forbidQuarantinedKey: false,
} as const;

export function resolveSubtitleTimingQcProjectKey(projectId: string | null | undefined): string {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";
  if (!trimmed) return RESERVED_DEFAULT_PROJECT_KEY;
  return `id:${JSON.stringify(trimmed.slice(0, 256))}`;
}

function resolveStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    const s = globalThis.localStorage;
    if (!s || typeof s.getItem !== "function" || typeof s.setItem !== "function") {
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

let hydrated = false;
let hydratedStorageRef: Storage | null = null;
let storageCorrupted = false;
let prevRawCache: string | null = null;
let prevQuarantineRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ProjectBucket>();
let snapshotCache = new Map<string, SubtitleTimingQcSnapshot>();
const listeners = new Set<() => void>();

function createEmptyBucket(): ProjectBucket {
  return {
    config: createDefaultSubtitleTimingQcConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(src: ProjectBucket): ProjectBucket {
  return {
    config: cloneSubtitleTimingQcConfig(src.config),
    updatedAt: src.updatedAt,
    undoStack: src.undoStack.map(cloneSubtitleTimingQcConfig),
    redoStack: src.redoStack.map(cloneSubtitleTimingQcConfig),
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
    b = createEmptyBucket();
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

function serializeNormalBuckets(src: Map<string, ProjectBucket>): string {
  const entries: Array<{
    readonly projectKey: string;
    readonly config: SubtitleTimingQcConfig;
    readonly updatedAt: string;
  }> = [];
  for (const [projectKey, bucket] of src.entries()) {
    if (bucket.quarantined) continue;
    entries.push({
      projectKey,
      config: cloneSubtitleTimingQcConfig(bucket.config),
      updatedAt: bucket.updatedAt,
    });
  }
  return JSON.stringify({
    version: SUBTITLE_TIMING_QC_STORAGE_VERSION,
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
    version: SUBTITLE_TIMING_QC_STORAGE_VERSION,
    entries,
  });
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

function hydrateFromStorage(storageOverride?: Storage | null): void {
  const storage = resolveStorage(storageOverride);
  if (!storage) return; // SSR / SecurityError: never flip hydrated = true
  if (hydrated && hydratedStorageRef === storage) return;

  const normalRead = readKey(storage, SUBTITLE_TIMING_QC_STORAGE_KEY);
  const quarantineRead = readKey(storage, SUBTITLE_TIMING_QC_QUARANTINE_KEY);
  if (!normalRead.ok || !quarantineRead.ok) {
    return; // Keep unhydrated on read failure
  }

  hydrated = true;
  hydratedStorageRef = storage;
  prevRawCache = normalRead.raw;
  prevQuarantineRawCache = quarantineRead.raw;
  buckets = new Map();
  storageCorrupted = false;
  lastError = null;
  clearCaches();

  const markCorrupt = (reason: string) => {
    storageCorrupted = true;
    buckets = new Map();
    lastError = reason;
    clearCaches();
  };

  // Parse normal key (non-destructive)
  const seenKeys = new Set<string>();
  if (normalRead.raw !== null && normalRead.raw.length > 0) {
    const scan = scanStrictSubtitleQcJson(normalRead.raw, STORAGE_SCAN_LIMITS);
    if (!scan.ok || !isPlainRecord(scan.value)) {
      markCorrupt(
        `保存データが破損しているため読取専用で保護しています（${!scan.ok ? scan.error : "形式不正"}）。`,
      );
      return;
    }
    const envErr = hasExactAllowedKeys(scan.value, ALLOWED_ENVELOPE_KEYS);
    if (envErr) {
      markCorrupt(`保存データ形式が不正なため保護しています（${envErr}）。`);
      return;
    }
    if (
      scan.value.version !== SUBTITLE_TIMING_QC_STORAGE_VERSION ||
      !Array.isArray(scan.value.entries)
    ) {
      markCorrupt("保存領域のエンベロープ形式が未対応のため保護しています。");
      return;
    }
    for (const entry of scan.value.entries) {
      if (!isPlainRecord(entry)) {
        markCorrupt("保存領域エントリに不正な要素が含まれています。");
        return;
      }
      const entryErr = hasExactAllowedKeys(entry, ALLOWED_ENTRY_KEYS);
      if (entryErr) {
        markCorrupt(`保存領域エントリ形式不正（${entryErr}）。`);
        return;
      }
      if (typeof entry.projectKey !== "string" || entry.projectKey.length === 0) {
        markCorrupt("保存領域プロジェクトキーが不正です。");
        return;
      }
      if (seenKeys.has(entry.projectKey)) {
        markCorrupt(`重複するプロジェクトキー「${entry.projectKey}」を検出しました。`);
        return;
      }
      seenKeys.add(entry.projectKey);
      const updatedAt = typeof entry.updatedAt === "string" ? entry.updatedAt : DEFAULT_UPDATED_AT;
      const validCfg = validateSubtitleTimingQcConfig(entry.config);
      if (validCfg.ok) {
        buckets.set(entry.projectKey, {
          config: validCfg.value,
          updatedAt,
          undoStack: [],
          redoStack: [],
          quarantined: null,
        });
      } else {
        // Isolate broken project in memory WITHOUT writing to storage during hydration
        buckets.set(entry.projectKey, {
          config: createDefaultSubtitleTimingQcConfig(),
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

  // Parse separated quarantine key (non-destructive)
  if (quarantineRead.raw !== null && quarantineRead.raw.length > 0) {
    const qScan = scanStrictSubtitleQcJson(quarantineRead.raw, STORAGE_SCAN_LIMITS);
    if (!qScan.ok || !isPlainRecord(qScan.value)) {
      markCorrupt(
        `隔離領域データが破損しているため保護しています（${!qScan.ok ? qScan.error : "形式不正"}）。`,
      );
      return;
    }
    const qEnvErr = hasExactAllowedKeys(qScan.value, ALLOWED_QUARANTINE_ENVELOPE_KEYS);
    if (qEnvErr) {
      markCorrupt(`隔離領域形式が不正なため保護しています（${qEnvErr}）。`);
      return;
    }
    if (
      qScan.value.version !== SUBTITLE_TIMING_QC_STORAGE_VERSION ||
      !Array.isArray(qScan.value.entries)
    ) {
      markCorrupt("隔離領域エンベロープが未対応のため保護しています。");
      return;
    }
    for (const qEntry of qScan.value.entries) {
      if (!isPlainRecord(qEntry)) {
        markCorrupt("隔離エントリ形式が不正です。");
        return;
      }
      const qErr = hasExactAllowedKeys(qEntry, ALLOWED_QUARANTINE_ENTRY_KEYS);
      if (qErr) {
        markCorrupt(`隔離エントリ項目不正（${qErr}）。`);
        return;
      }
      if (
        typeof qEntry.projectKey !== "string" ||
        qEntry.projectKey.length === 0 ||
        typeof qEntry.reason !== "string"
      ) {
        markCorrupt("隔離エントリのキーまたは理由が不正です。");
        return;
      }
      if (seenKeys.has(qEntry.projectKey)) {
        markCorrupt(`重複する隔離プロジェクトキー「${qEntry.projectKey}」を検出しました。`);
        return;
      }
      seenKeys.add(qEntry.projectKey);
      buckets.set(qEntry.projectKey, {
        config: createDefaultSubtitleTimingQcConfig(),
        updatedAt: DEFAULT_UPDATED_AT,
        undoStack: [],
        redoStack: [],
        quarantined: {
          raw: Object.hasOwn(qEntry, "raw") ? qEntry.raw : null,
          reason: qEntry.reason,
        },
      });
    }
  }
}

function writeOrRemoveKey(storage: Storage, key: string, value: string | null): boolean {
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
    if (value === null) {
      return readBack.raw === null || readBack.raw === "";
    }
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
        storage.removeItem(SUBTITLE_TIMING_QC_STORAGE_KEY);
      }
    } else {
      storage.setItem(SUBTITLE_TIMING_QC_STORAGE_KEY, prevNormalRaw);
    }
  } catch {
    // Best-effort rollback
  }
  try {
    if (prevQuarantineRaw === null) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(SUBTITLE_TIMING_QC_QUARANTINE_KEY);
      }
    } else {
      storage.setItem(SUBTITLE_TIMING_QC_QUARANTINE_KEY, prevQuarantineRaw);
    }
  } catch {
    // Best-effort rollback
  }
}

function persistWithFullThreePointRollback(
  nextBuckets: Map<string, ProjectBucket>,
  prevBuckets: Map<string, ProjectBucket>,
  prevCorrupted: boolean,
  prevNormalCache: string | null,
  prevQCache: string | null,
  prevLastError: string | null,
  storageOverride?: Storage | null,
): StoreActionResult {
  const storage = resolveStorage(storageOverride);

  // Restore all 3 points cleanly including unconditional lastError & prevRawCache restoration
  const restoreMemory = () => {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    prevRawCache = prevNormalCache;
    prevQuarantineRawCache = prevQCache;
    lastError = prevLastError;
    emit();
  };

  if (!storage) {
    // Unhydrated SSR / unavailable storage: early reject persistence rather than silent loss
    if (storageOverride === null) {
      buckets = nextBuckets;
      storageCorrupted = false;
      emit();
      return { ok: true };
    }
    restoreMemory();
    return { ok: false, error: "保存領域が利用できないため変更を中止しました。" };
  }

  // Must be hydrated before mutating storage
  if (!hydrated || hydratedStorageRef !== storage) {
    restoreMemory();
    return { ok: false, error: "保存領域の初期化が完了していないため変更を中止しました。" };
  }

  // Pre-write read-back snapshot of BOTH keys
  const prevNormalRead = readKey(storage, SUBTITLE_TIMING_QC_STORAGE_KEY);
  const prevQuarantineRead = readKey(storage, SUBTITLE_TIMING_QC_QUARANTINE_KEY);
  if (!prevNormalRead.ok || !prevQuarantineRead.ok) {
    restoreMemory();
    return { ok: false, error: "保存領域の事前読み取りに失敗したため変更を中止しました。" };
  }

  let normalSerialized: string;
  let quarantineSerialized: string | null;
  try {
    normalSerialized = serializeNormalBuckets(nextBuckets);
    quarantineSerialized = serializeQuarantineBuckets(nextBuckets);
  } catch {
    restoreMemory();
    return { ok: false, error: "保存データの直列化に失敗したため変更を巻き戻しました。" };
  }

  // Combined 4 MiB byte cap check across normal + quarantine keys
  const combinedBytes =
    utf8ByteLength(normalSerialized) +
    (quarantineSerialized !== null ? utf8ByteLength(quarantineSerialized) : 0);
  if (combinedBytes > SUBTITLE_QC_MAX_STORAGE_BYTES) {
    restoreMemory();
    return {
      ok: false,
      error: "保存データ合算サイズが上限（4 MiB）を超えるため変更を巻き戻しました。",
    };
  }

  const normalScan = scanStrictSubtitleQcJson(normalSerialized, STORAGE_SCAN_LIMITS);
  if (!normalScan.ok) {
    restoreMemory();
    return { ok: false, error: `通常保存領域の事前検証に失敗しました（${normalScan.error}）。` };
  }
  let combinedNodes = normalScan.nodeCount ?? 0;
  if (quarantineSerialized !== null) {
    const qScan = scanStrictSubtitleQcJson(quarantineSerialized, STORAGE_SCAN_LIMITS);
    if (!qScan.ok) {
      restoreMemory();
      return { ok: false, error: `隔離保存領域の事前検証に失敗しました（${qScan.error}）。` };
    }
    combinedNodes += qScan.nodeCount ?? 0;
  }
  if (combinedNodes > SUBTITLE_QC_MAX_STORAGE_NODES) {
    restoreMemory();
    return {
      ok: false,
      error: "保存データ合算ノード数が上限（100,000）を超えるため変更を巻き戻しました。",
    };
  }

  // Write normal key with read-back check
  const normalOk = writeOrRemoveKey(storage, SUBTITLE_TIMING_QC_STORAGE_KEY, normalSerialized);
  if (!normalOk) {
    rollbackBothKeys(storage, prevNormalRead.raw, prevQuarantineRead.raw);
    restoreMemory();
    return {
      ok: false,
      error: "通常保存領域の書き込み検証に失敗したため両領域と履歴を巻き戻しました。",
    };
  }

  // Write/clear quarantine key with read-back check
  const qOk = writeOrRemoveKey(storage, SUBTITLE_TIMING_QC_QUARANTINE_KEY, quarantineSerialized);
  if (!qOk) {
    rollbackBothKeys(storage, prevNormalRead.raw, prevQuarantineRead.raw);
    restoreMemory();
    return {
      ok: false,
      error: "隔離保存領域の書き込み検証に失敗したため両領域と履歴を巻き戻しました。",
    };
  }

  // Commit succeeded
  buckets = nextBuckets;
  storageCorrupted = false;
  prevRawCache = normalSerialized;
  prevQuarantineRawCache = quarantineSerialized;
  lastError = null;
  emit();
  return { ok: true };
}

function buildSnapshot(projectId: string | null | undefined): SubtitleTimingQcSnapshot {
  const projectKey = resolveSubtitleTimingQcProjectKey(projectId);
  const cached = snapshotCache.get(projectKey);
  if (cached) return cached;
  const bucket = buckets.get(projectKey);
  const snap: SubtitleTimingQcSnapshot = {
    projectKey,
    config: bucket
      ? cloneSubtitleTimingQcConfig(bucket.config)
      : createDefaultSubtitleTimingQcConfig(),
    updatedAt: bucket?.updatedAt ?? DEFAULT_UPDATED_AT,
    undoCount: bucket?.undoStack.length ?? 0,
    redoCount: bucket?.redoStack.length ?? 0,
    quarantined: Boolean(bucket?.quarantined),
    quarantineReason: bucket?.quarantined?.reason ?? null,
    storageCorrupted,
    lastError,
    hydrated,
  };
  snapshotCache.set(projectKey, snap);
  return snap;
}

function commitConfig(
  projectId: string | null | undefined,
  nextConfig: SubtitleTimingQcConfig,
  recordHistory: boolean,
  storageOverride?: Storage | null,
): StoreActionResult {
  hydrateFromStorage(storageOverride);
  const storage = resolveStorage(storageOverride);
  if (storage && (!hydrated || hydratedStorageRef !== storage)) {
    return { ok: false, error: "保存領域が初期化できていないため保存を中止しました。" };
  }
  if (storageCorrupted) {
    return {
      ok: false,
      error: "保存領域全体が破損しています。先に破損状態の解除を実行してください。",
    };
  }
  const valid = validateSubtitleTimingQcConfig(nextConfig);
  if (!valid.ok) {
    return { ok: false, error: valid.error };
  }
  const projectKey = resolveSubtitleTimingQcProjectKey(projectId);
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
  if (areConfigsEqual(bucket.config, valid.value)) {
    return { ok: true };
  }
  if (recordHistory) {
    const nextUndo = [...bucket.undoStack, cloneSubtitleTimingQcConfig(bucket.config)];
    if (nextUndo.length > SUBTITLE_TIMING_QC_MAX_HISTORY) {
      nextUndo.splice(0, nextUndo.length - SUBTITLE_TIMING_QC_MAX_HISTORY);
    }
    bucket.undoStack = nextUndo;
    bucket.redoStack = [];
  }
  bucket.config = cloneSubtitleTimingQcConfig(valid.value);
  bucket.updatedAt = new Date().toISOString();

  return persistWithFullThreePointRollback(
    nextBuckets,
    prevBuckets,
    storageCorrupted,
    prevRawCache,
    prevQuarantineRawCache,
    lastError,
    storageOverride,
  );
}

export const subtitleTimingQcActions = {
  hydrate(storageOverride?: Storage | null): void {
    hydrateFromStorage(storageOverride);
    emit();
  },

  getSnapshot(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): SubtitleTimingQcSnapshot {
    hydrateFromStorage(storageOverride);
    return buildSnapshot(projectId);
  },

  updateConfig(
    projectId: string | null | undefined,
    patch: Partial<SubtitleTimingQcConfig>,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    hydrateFromStorage(storageOverride);
    const key = resolveSubtitleTimingQcProjectKey(projectId);
    const cur = buckets.get(key)?.config ?? createDefaultSubtitleTimingQcConfig();
    const merged: SubtitleTimingQcConfig = {
      profileId: patch.profileId ?? cur.profileId,
      languageMode: patch.languageMode ?? cur.languageMode,
      fps: patch.fps ?? cur.fps,
      snapFrames: patch.snapFrames ?? cur.snapFrames,
      cues: patch.cues ?? cur.cues,
      shotCutMs: patch.shotCutMs ?? cur.shotCutMs,
    };
    return commitConfig(projectId, merged, true, storageOverride);
  },

  loadSample(
    projectId: string | null | undefined,
    sampleId: SubtitleQcSampleId,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    const sample = getSubtitleQcSample(sampleId);
    return commitConfig(projectId, sample.config, true, storageOverride);
  },

  applyAutoRepair(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): StoreActionResult & { readonly changedCount?: number; readonly unresolvableCount?: number } {
    hydrateFromStorage(storageOverride);
    const storage = resolveStorage(storageOverride);
    if (storage && (!hydrated || hydratedStorageRef !== storage)) {
      return { ok: false, error: "保存領域が初期化できていないため変更を中止しました。" };
    }
    if (storageCorrupted) {
      return {
        ok: false,
        error: "保存領域全体が破損しています。先に破損状態の解除を実行してください。",
      };
    }
    const key = resolveSubtitleTimingQcProjectKey(projectId);
    const existing = buckets.get(key);
    if (existing?.quarantined) {
      return {
        ok: false,
        error: "この作品の保存データは隔離されています。先に隔離を解除してください。",
      };
    }
    const cur = existing?.config ?? createDefaultSubtitleTimingQcConfig();
    const res = autoRepairSubtitleCues(cur);
    if (res.changedCount === 0) {
      return { ok: true, changedCount: 0, unresolvableCount: res.unresolvableCount };
    }
    const saveRes = commitConfig(
      projectId,
      { ...cur, cues: res.repairedCues },
      true,
      storageOverride,
    );
    return {
      ...saveRes,
      changedCount: saveRes.ok ? res.changedCount : 0,
      unresolvableCount: res.unresolvableCount,
    };
  },

  importPackJson(
    projectId: string | null | undefined,
    rawJson: string,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    const parsed = parseSubtitleQcPackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitConfig(projectId, parsed.value, true, storageOverride);
  },

  undo(projectId: string | null | undefined, storageOverride?: Storage | null): StoreActionResult {
    hydrateFromStorage(storageOverride);
    if (storageCorrupted) {
      return { ok: false, error: "保存領域が破損しているため取り消しできません。" };
    }
    const key = resolveSubtitleTimingQcProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing || existing.quarantined || existing.undoStack.length === 0) {
      return { ok: false, error: "取り消せる操作履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, key);
    const restored = bucket.undoStack.pop();
    if (!restored) return { ok: false, error: "取り消せる操作履歴がありません。" };
    bucket.redoStack.push(cloneSubtitleTimingQcConfig(bucket.config));
    if (bucket.redoStack.length > SUBTITLE_TIMING_QC_MAX_HISTORY) {
      bucket.redoStack.splice(0, bucket.redoStack.length - SUBTITLE_TIMING_QC_MAX_HISTORY);
    }
    bucket.config = restored;
    bucket.updatedAt = new Date().toISOString();

    return persistWithFullThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      prevRawCache,
      prevQuarantineRawCache,
      lastError,
      storageOverride,
    );
  },

  redo(projectId: string | null | undefined, storageOverride?: Storage | null): StoreActionResult {
    hydrateFromStorage(storageOverride);
    if (storageCorrupted) {
      return { ok: false, error: "保存領域が破損しているためやり直しできません。" };
    }
    const key = resolveSubtitleTimingQcProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing || existing.quarantined || existing.redoStack.length === 0) {
      return { ok: false, error: "やり直せる操作履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, key);
    const restored = bucket.redoStack.pop();
    if (!restored) return { ok: false, error: "やり直せる操作履歴がありません。" };
    bucket.undoStack.push(cloneSubtitleTimingQcConfig(bucket.config));
    if (bucket.undoStack.length > SUBTITLE_TIMING_QC_MAX_HISTORY) {
      bucket.undoStack.splice(0, bucket.undoStack.length - SUBTITLE_TIMING_QC_MAX_HISTORY);
    }
    bucket.config = restored;
    bucket.updatedAt = new Date().toISOString();

    return persistWithFullThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      prevRawCache,
      prevQuarantineRawCache,
      lastError,
      storageOverride,
    );
  },

  clearProjectQuarantine(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): StoreActionResult {
    hydrateFromStorage(storageOverride);
    if (storageCorrupted) {
      return {
        ok: false,
        error: "保存領域全体が破損しています。先に全体破損の解除を実行してください。",
      };
    }
    const key = resolveSubtitleTimingQcProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing?.quarantined) return { ok: true };

    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, key);
    bucket.quarantined = null;
    bucket.config = createDefaultSubtitleTimingQcConfig();
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.updatedAt = new Date().toISOString();

    return persistWithFullThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      prevRawCache,
      prevQuarantineRawCache,
      lastError,
      storageOverride,
    );
  },

  clearTopLevelCorruption(storageOverride?: Storage | null): StoreActionResult {
    hydrateFromStorage(storageOverride);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevNormalCache = prevRawCache;
    const prevQCache = prevQuarantineRawCache;
    const prevErr = lastError;
    const nextBuckets = new Map<string, ProjectBucket>();
    return persistWithFullThreePointRollback(
      nextBuckets,
      prevBuckets,
      prevCorrupted,
      prevNormalCache,
      prevQCache,
      prevErr,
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
          storage.removeItem(SUBTITLE_TIMING_QC_STORAGE_KEY);
          storage.removeItem(SUBTITLE_TIMING_QC_QUARANTINE_KEY);
        } catch {
          // Ignore
        }
      }
    }
    hydrated = false;
    hydratedStorageRef = null;
    storageCorrupted = false;
    prevRawCache = null;
    prevQuarantineRawCache = null;
    lastError = null;
    buckets = new Map();
    emit();
  },
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSubtitleTimingQcStore(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): SubtitleTimingQcSnapshot {
  const projectKey = resolveSubtitleTimingQcProjectKey(projectId);
  return useSyncExternalStore(
    subscribe,
    () => {
      hydrateFromStorage(storageOverride);
      return buildSnapshot(projectKey === RESERVED_DEFAULT_PROJECT_KEY ? null : projectId);
    },
    () => {
      // Pure SSR snapshot — zero localStorage access
      return buildSnapshot(projectKey === RESERVED_DEFAULT_PROJECT_KEY ? null : projectId);
    },
  );
}
