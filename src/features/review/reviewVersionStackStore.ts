import { useSyncExternalStore } from "react";
import {
  AGGREGATE_STORAGE_JSON_LIMITS,
  allocateUniqueId,
  checkApprovalTransitionAllowed,
  enforceBlockerRevertInvariant,
  evaluateApprovalGate,
  isForbiddenPollutionKey,
  normalizeReviewProjectId,
  normalizeVersionLabelKey,
  parseAndValidateReviewStackPack,
  type ReviewApprovalStatus,
  type ReviewImportMode,
  type ReviewNoteCategory,
  type ReviewNoteDraftInput,
  type ReviewNoteFilter,
  type ReviewNoteReply,
  type ReviewNoteSeverity,
  type ReviewNoteStatus,
  type ReviewRole,
  type ReviewThreadNote,
  type ReviewTimelineRate,
  type ReviewValidationResult,
  type ReviewVersionDraftInput,
  type ReviewVersionEntry,
  RVS_APPROVAL_STATUS_LABELS,
  RVS_MAX_NOTES,
  RVS_MAX_REPLIES_PER_NOTE,
  RVS_MAX_VERSIONS,
  RVS_STORAGE_SCHEMA,
  RVS_UNDO_LIMIT,
  SINGLE_PACK_JSON_LIMITS,
  scanStrictJsonText,
  serializeReviewStackStoragePack,
  validateNoteDraft,
  validateReplyDraft,
  validateReviewStackPayloadObject,
  validateVersionDraft,
} from "./reviewVersionStackEngine";

export const RVS_STORAGE_KEY = "shitateya.reviewVersionStack.v1";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface QuarantinedProjectMarker {
  readonly __quarantined: true;
  readonly reason: string;
  readonly raw?: unknown;
}

export interface RvsHistoryEntry {
  readonly versions: readonly ReviewVersionEntry[];
  readonly notes: readonly ReviewThreadNote[];
  readonly activeVersionId: string | null;
  readonly compareBaseId: string | null;
  readonly compareTargetId: string | null;
}

export interface RvsProjectBucket {
  readonly projectKey: string;
  readonly versions: readonly ReviewVersionEntry[];
  readonly notes: readonly ReviewThreadNote[];
  readonly activeVersionId: string | null;
  readonly compareBaseId: string | null;
  readonly compareTargetId: string | null;
  readonly past: readonly RvsHistoryEntry[];
  readonly future: readonly RvsHistoryEntry[];
}

export interface RvsStoreSnapshot {
  readonly hydrated: boolean;
  readonly topLevelCorrupt: boolean;
  readonly quarantinedProjectKeys: readonly string[];
  readonly errorMessage: string | null;
  readonly noticeMessage: string | null;
  readonly busy: boolean;
  readonly filter: ReviewNoteFilter;
  readonly revision: number;
}

export interface RvsProjectViewSnapshot {
  readonly bucket: RvsProjectBucket;
  readonly isQuarantined: boolean;
  readonly quarantineReason: string | null;
  readonly topLevelCorrupt: boolean;
  readonly errorMessage: string | null;
  readonly noticeMessage: string | null;
  readonly busy: boolean;
  readonly filter: ReviewNoteFilter;
  readonly hydrated: boolean;
  readonly revision: number;
}

const DEFAULT_FILTER: ReviewNoteFilter = {
  versionId: "all",
  status: "all",
  severity: "all",
  role: "all",
};

const hasOwn = Object.prototype.hasOwnProperty;

function createNullMap<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

function createEmptyBucket(projectKey: string): RvsProjectBucket {
  return {
    projectKey,
    versions: [],
    notes: [],
    activeVersionId: null,
    compareBaseId: null,
    compareTargetId: null,
    past: [],
    future: [],
  };
}

const POLLUTED_PROJECT_KEY = "__polluted_rejected__";
const POLLUTED_EMPTY_BUCKET: RvsProjectBucket = Object.freeze(
  createEmptyBucket(POLLUTED_PROJECT_KEY),
);

let customStorageOverride: StorageLike | null | undefined;
let hydrated = false;
let topLevelCorrupt = false;
let topLevelCorruptReason: string | null = null;
let idSeq = 1;
let revision = 0;
let busy = false;
let errorMessage: string | null = null;
let noticeMessage: string | null = null;
let filterState: ReviewNoteFilter = DEFAULT_FILTER;

let buckets: Record<string, RvsProjectBucket> = createNullMap();
let quarantinedMarkers: Record<string, QuarantinedProjectMarker> = createNullMap();
let storeSnapshotCache: RvsStoreSnapshot | null = null;
let projectSnapshotCache: Record<string, RvsProjectViewSnapshot> = createNullMap();
let pollutedSnapshotCache: RvsProjectViewSnapshot | null = null;

const listeners = new Set<() => void>();

function clearSnapshotCaches(): void {
  storeSnapshotCache = null;
  projectSnapshotCache = createNullMap();
  pollutedSnapshotCache = null;
}

function emit(): void {
  revision += 1;
  clearSnapshotCaches();
  for (const listener of listeners) {
    listener();
  }
}

function resolveStorage(): StorageLike | null {
  if (customStorageOverride !== undefined) return customStorageOverride;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function isPollutedRawProjectId(projectId: string | null | undefined): boolean {
  if (typeof projectId !== "string") return false;
  return isForbiddenPollutionKey(projectId.trim());
}

function collectExistingIds(bucket: RvsProjectBucket): Set<string> {
  const ids = new Set<string>();
  for (const v of bucket.versions) ids.add(v.id);
  for (const n of bucket.notes) {
    ids.add(n.id);
    for (const r of n.replies) ids.add(r.id);
  }
  return ids;
}

function nextUniqueId(prefix: string, existingIds: Set<string>): string {
  const id = allocateUniqueId(prefix, existingIds, idSeq);
  idSeq += 1;
  existingIds.add(id);
  return id;
}

function cloneBucketsMap(src: Record<string, RvsProjectBucket>): Record<string, RvsProjectBucket> {
  const next = createNullMap<RvsProjectBucket>();
  for (const k of Object.keys(src)) {
    next[k] = src[k];
  }
  return next;
}

function getOrCreateBucket(projectKey: string): RvsProjectBucket {
  if (hasOwn.call(buckets, projectKey)) {
    return buckets[projectKey];
  }
  return createEmptyBucket(projectKey);
}

function isQuarantinedMarker(value: unknown): value is QuarantinedProjectMarker {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return obj.__quarantined === true && typeof obj.reason === "string";
}

function buildQuarantinedKeys(): string[] {
  return Object.keys(quarantinedMarkers).sort();
}

function setBucketCompareDefaults(bucket: RvsProjectBucket): RvsProjectBucket {
  const versionIds = new Set(bucket.versions.map((v) => v.id));
  const activeVersionId =
    bucket.activeVersionId && versionIds.has(bucket.activeVersionId)
      ? bucket.activeVersionId
      : (bucket.versions[bucket.versions.length - 1]?.id ?? null);
  const compareTargetId =
    bucket.compareTargetId && versionIds.has(bucket.compareTargetId)
      ? bucket.compareTargetId
      : (bucket.versions[bucket.versions.length - 1]?.id ?? null);
  const compareBaseId =
    bucket.compareBaseId && versionIds.has(bucket.compareBaseId)
      ? bucket.compareBaseId
      : bucket.versions.length >= 2
        ? bucket.versions[bucket.versions.length - 2].id
        : (bucket.versions[0]?.id ?? null);
  return {
    ...bucket,
    activeVersionId,
    compareBaseId,
    compareTargetId,
  };
}

/**
 * Hydrates all projects from `localStorage`.
 * - SSR-safe: returns immediately without setting `hydrated = true` when `storage` is absent.
 * - Uses aggregate storage limits (4 MiB / 100,000 nodes / depth 16).
 * - Top-level corruption preserves raw storage untouched and reports a single error.
 * - Per-project corruption quarantines ONLY the damaged project while keeping healthy ones usable.
 */
export function hydrateReviewVersionStackFromStorage(): void {
  if (hydrated) return;
  const storage = resolveStorage();
  if (!storage) return;
  hydrated = true;
  clearSnapshotCaches();

  let raw: string | null = null;
  try {
    raw = storage.getItem(RVS_STORAGE_KEY);
  } catch {
    topLevelCorrupt = true;
    topLevelCorruptReason =
      "保存領域の読み込みに失敗しました。既存データ保護のため書き込みを停止し、メモリ上で続行します。";
    errorMessage = topLevelCorruptReason;
    clearSnapshotCaches();
    return;
  }

  if (raw === null || raw === "") {
    topLevelCorrupt = false;
    topLevelCorruptReason = null;
    clearSnapshotCaches();
    return;
  }

  const scanRes = scanStrictJsonText(raw, AGGREGATE_STORAGE_JSON_LIMITS);
  if (!scanRes.ok) {
    topLevelCorrupt = true;
    topLevelCorruptReason = `保存済みレビューデータが破損しているため生データを保持したまま安全に初期状態で開きました（${scanRes.error ?? "形式不正"}）。`;
    errorMessage = topLevelCorruptReason;
    clearSnapshotCaches();
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    topLevelCorrupt = true;
    topLevelCorruptReason =
      "保存済みレビューデータの構文が不正なため生データを保持したまま安全に初期状態で開きました。";
    errorMessage = topLevelCorruptReason;
    clearSnapshotCaches();
    return;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    topLevelCorrupt = true;
    topLevelCorruptReason =
      "保存済みレビューデータのルート形式が不正なため生データを保持して起動しました。";
    errorMessage = topLevelCorruptReason;
    clearSnapshotCaches();
    return;
  }
  const rootObj = parsed as Record<string, unknown>;
  if (rootObj.schema !== RVS_STORAGE_SCHEMA) {
    topLevelCorrupt = true;
    topLevelCorruptReason = "未対応のレビュー保存形式のため生データを保持して起動しました。";
    errorMessage = topLevelCorruptReason;
    clearSnapshotCaches();
    return;
  }
  if (
    !rootObj.projects ||
    typeof rootObj.projects !== "object" ||
    Array.isArray(rootObj.projects)
  ) {
    topLevelCorrupt = true;
    topLevelCorruptReason =
      "保存済みレビューデータの作品マップが不正なため生データを保持して起動しました。";
    errorMessage = topLevelCorruptReason;
    clearSnapshotCaches();
    return;
  }

  const projectsObj = rootObj.projects as Record<string, unknown>;
  const nextBuckets = createNullMap<RvsProjectBucket>();
  const nextQuarantined = createNullMap<QuarantinedProjectMarker>();
  let quarantineCount = 0;

  for (const key of Object.keys(projectsObj)) {
    if (isForbiddenPollutionKey(key)) {
      topLevelCorrupt = true;
      topLevelCorruptReason =
        "保存済みレビューデータに禁止されたキーが含まれていたため生データを保持して起動しました。";
      errorMessage = topLevelCorruptReason;
      clearSnapshotCaches();
      return;
    }
    const entry = projectsObj[key];
    if (isQuarantinedMarker(entry)) {
      nextQuarantined[key] = {
        __quarantined: true,
        reason: entry.reason,
        ...(hasOwn.call(entry, "raw")
          ? { raw: typeof entry.raw === "string" ? entry.raw : JSON.stringify(entry.raw) }
          : {}),
      };
      quarantineCount += 1;
      continue;
    }
    const validated = validateReviewStackPayloadObject(entry);
    if (!validated.ok || !validated.value) {
      nextQuarantined[key] = {
        __quarantined: true,
        reason: validated.error ?? "作品データ破損",
        raw: typeof entry === "string" ? entry : JSON.stringify(entry),
      };
      quarantineCount += 1;
      continue;
    }
    const pack = validated.value;
    nextBuckets[key] = setBucketCompareDefaults({
      projectKey: key,
      versions: pack.versions,
      notes: pack.notes,
      activeVersionId: pack.versions[pack.versions.length - 1]?.id ?? null,
      compareBaseId:
        pack.versions.length >= 2
          ? pack.versions[pack.versions.length - 2].id
          : (pack.versions[0]?.id ?? null),
      compareTargetId: pack.versions[pack.versions.length - 1]?.id ?? null,
      past: [],
      future: [],
    });
  }

  buckets = nextBuckets;
  quarantinedMarkers = nextQuarantined;
  topLevelCorrupt = false;
  topLevelCorruptReason = null;
  if (quarantineCount > 0) {
    errorMessage = `${quarantineCount} 件の作品データが破損していたため隔離しました。他の作品は引き続き利用できます。`;
  }
  clearSnapshotCaches();
}

function serializeAggregateStorage(
  targetBuckets: Record<string, RvsProjectBucket>,
  rate?: ReviewTimelineRate | null,
): string {
  const projects = createNullMap<unknown>();
  for (const key of Object.keys(quarantinedMarkers)) {
    const marker = quarantinedMarkers[key];
    projects[key] = {
      __quarantined: true,
      reason: marker.reason,
      ...(hasOwn.call(marker, "raw") ? { raw: marker.raw } : {}),
    };
  }
  for (const key of Object.keys(targetBuckets)) {
    if (hasOwn.call(quarantinedMarkers, key)) continue;
    const b = targetBuckets[key];
    if (b.versions.length === 0 && b.notes.length === 0) continue;
    projects[key] = serializeReviewStackStoragePack(b.versions, b.notes, rate);
  }
  return JSON.stringify({
    schema: RVS_STORAGE_SCHEMA,
    projects,
  });
}

function persistWithThreePointRollback(
  projectKey: string,
  prevBuckets: Record<string, RvsProjectBucket>,
  nextBuckets: Record<string, RvsProjectBucket>,
  rate?: ReviewTimelineRate | null,
): ReviewValidationResult<true> {
  const storage = resolveStorage();
  if (!storage) {
    return { ok: true, value: true };
  }

  // Never overwrite top-level corrupt raw storage
  if (topLevelCorrupt) {
    return {
      ok: false,
      error:
        topLevelCorruptReason ??
        "保存領域の破損データを保護しているため、この変更は保存できませんでした。",
    };
  }

  let prevRaw: string | null = null;
  let prevReadOk = false;
  try {
    prevRaw = storage.getItem(RVS_STORAGE_KEY);
    prevReadOk = true;
  } catch {
    return {
      ok: false,
      error:
        "保存領域へアクセスできないため変更を保存できませんでした。既存データ保護のため直前の状態へ戻しました。",
    };
  }

  // Single-pack preflight strictly checks the mutated project against single-pack limits
  const mutatedBucket = nextBuckets[projectKey];
  if (mutatedBucket && (mutatedBucket.versions.length > 0 || mutatedBucket.notes.length > 0)) {
    const singlePackJson = JSON.stringify(
      serializeReviewStackStoragePack(mutatedBucket.versions, mutatedBucket.notes, rate),
    );
    const singlePreflight = parseAndValidateReviewStackPack(
      singlePackJson,
      SINGLE_PACK_JSON_LIMITS,
    );
    if (!singlePreflight.ok) {
      return {
        ok: false,
        error: `単一作品の保存上限または整合性検査を超えたため、変更を保存せず巻き戻しました（${singlePreflight.error ?? "形式不正"}）。`,
      };
    }
  }

  const serialized = serializeAggregateStorage(nextBuckets, rate);
  const aggPreflight = scanStrictJsonText(serialized, AGGREGATE_STORAGE_JSON_LIMITS);
  if (!aggPreflight.ok) {
    return {
      ok: false,
      error: `合算保存容量の上限を超えたため、変更を保存せず巻き戻しました（${aggPreflight.error ?? "上限超過"}）。`,
    };
  }

  const restoreStorage = () => {
    if (!prevReadOk) return;
    try {
      if (prevRaw !== null) {
        storage.setItem(RVS_STORAGE_KEY, prevRaw);
      } else {
        storage.removeItem(RVS_STORAGE_KEY);
      }
    } catch {
      // Best-effort storage rollback
    }
  };

  try {
    storage.setItem(RVS_STORAGE_KEY, serialized);
    const readBack = storage.getItem(RVS_STORAGE_KEY);
    if (readBack !== serialized) {
      restoreStorage();
      buckets = prevBuckets;
      clearSnapshotCaches();
      return {
        ok: false,
        error: "保存内容の読み戻し検証に失敗したため、メモリ・履歴・保存領域を巻き戻しました。",
      };
    }
    return { ok: true, value: true };
  } catch {
    restoreStorage();
    buckets = prevBuckets;
    clearSnapshotCaches();
    return {
      ok: false,
      error:
        "保存領域への書き込みに失敗したため（容量超過等）、メモリ・履歴・保存領域を巻き戻しました。",
    };
  }
}

function makeHistoryEntry(bucket: RvsProjectBucket): RvsHistoryEntry {
  return {
    versions: bucket.versions,
    notes: bucket.notes,
    activeVersionId: bucket.activeVersionId,
    compareBaseId: bucket.compareBaseId,
    compareTargetId: bucket.compareTargetId,
  };
}

function pushHistory(
  prevBucket: RvsProjectBucket,
  nextData: {
    readonly versions: readonly ReviewVersionEntry[];
    readonly notes: readonly ReviewThreadNote[];
    readonly activeVersionId?: string | null;
    readonly compareBaseId?: string | null;
    readonly compareTargetId?: string | null;
  },
): RvsProjectBucket {
  const nextPast = [...prevBucket.past.slice(-(RVS_UNDO_LIMIT - 1)), makeHistoryEntry(prevBucket)];
  return setBucketCompareDefaults({
    projectKey: prevBucket.projectKey,
    versions: nextData.versions,
    notes: nextData.notes,
    activeVersionId:
      nextData.activeVersionId !== undefined
        ? nextData.activeVersionId
        : prevBucket.activeVersionId,
    compareBaseId:
      nextData.compareBaseId !== undefined ? nextData.compareBaseId : prevBucket.compareBaseId,
    compareTargetId:
      nextData.compareTargetId !== undefined
        ? nextData.compareTargetId
        : prevBucket.compareTargetId,
    past: nextPast,
    future: [],
  });
}

function commitMutation(
  projectId: string | null | undefined,
  rate: ReviewTimelineRate | null | undefined,
  mutator: (prevBucket: RvsProjectBucket) => ReviewValidationResult<{
    readonly nextBucket: RvsProjectBucket;
    readonly notice: string | null;
  }>,
): ReviewValidationResult<true> {
  if (busy) {
    return { ok: false, error: "別の処理を実行中です。完了後に再試行してください。" };
  }
  if (isPollutedRawProjectId(projectId)) {
    const err = "不正な作品識別子（禁止キー）のため操作を拒否しました。";
    errorMessage = err;
    noticeMessage = null;
    emit();
    return { ok: false, error: err };
  }

  hydrateReviewVersionStackFromStorage();
  const prevBuckets = cloneBucketsMap(buckets);
  const key = normalizeReviewProjectId(projectId);

  if (hasOwn.call(quarantinedMarkers, key)) {
    const err = `この作品のデータは破損隔離中のため変更できません（${quarantinedMarkers[key].reason}）。隔離解除または新規パック置換を行ってください。`;
    errorMessage = err;
    noticeMessage = null;
    emit();
    return { ok: false, error: err };
  }

  const prevBucket = getOrCreateBucket(key);
  const res = mutator(prevBucket);
  if (!res.ok || !res.value) {
    errorMessage = res.error ?? "操作を実行できませんでした。";
    noticeMessage = null;
    emit();
    return { ok: false, error: res.error };
  }

  const nextBuckets = cloneBucketsMap(prevBuckets);
  nextBuckets[key] = res.value.nextBucket;

  const persistRes = persistWithThreePointRollback(key, prevBuckets, nextBuckets, rate);
  if (!persistRes.ok) {
    // Ensure memory & Undo/Redo history stay at prevBuckets
    buckets = prevBuckets;
    errorMessage = persistRes.error ?? "保存に失敗したため巻き戻しました。";
    noticeMessage = null;
    emit();
    return { ok: false, error: persistRes.error };
  }

  buckets = nextBuckets;
  errorMessage = null;
  noticeMessage = res.value.notice;
  emit();
  return { ok: true, value: true };
}

export function getReviewVersionStackStoreSnapshot(): RvsStoreSnapshot {
  if (!storeSnapshotCache) {
    storeSnapshotCache = {
      hydrated,
      topLevelCorrupt,
      quarantinedProjectKeys: buildQuarantinedKeys(),
      errorMessage,
      noticeMessage,
      busy,
      filter: filterState,
      revision,
    };
  }
  return storeSnapshotCache;
}

export function getReviewVersionStackProjectSnapshot(
  projectId: string | null | undefined,
): RvsProjectViewSnapshot {
  if (isPollutedRawProjectId(projectId)) {
    if (!pollutedSnapshotCache) {
      pollutedSnapshotCache = {
        bucket: POLLUTED_EMPTY_BUCKET,
        isQuarantined: false,
        quarantineReason: null,
        topLevelCorrupt,
        errorMessage,
        noticeMessage,
        busy,
        filter: filterState,
        hydrated,
        revision,
      };
    }
    return pollutedSnapshotCache;
  }

  const key = normalizeReviewProjectId(projectId);
  if (hasOwn.call(projectSnapshotCache, key)) {
    return projectSnapshotCache[key];
  }
  const quarantined = hasOwn.call(quarantinedMarkers, key) ? quarantinedMarkers[key] : null;
  const snapshot: RvsProjectViewSnapshot = {
    bucket: getOrCreateBucket(key),
    isQuarantined: Boolean(quarantined),
    quarantineReason: quarantined?.reason ?? null,
    topLevelCorrupt,
    errorMessage,
    noticeMessage,
    busy,
    filter: filterState,
    hydrated,
    revision,
  };
  projectSnapshotCache[key] = snapshot;
  return snapshot;
}

export function subscribeReviewVersionStackStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useReviewVersionStackProject(
  projectId: string | null | undefined,
): RvsProjectViewSnapshot {
  return useSyncExternalStore(
    subscribeReviewVersionStackStore,
    () => getReviewVersionStackProjectSnapshot(projectId),
    () => getReviewVersionStackProjectSnapshot(projectId),
  );
}

export function useReviewVersionStackStoreMeta(): RvsStoreSnapshot {
  return useSyncExternalStore(
    subscribeReviewVersionStackStore,
    getReviewVersionStackStoreSnapshot,
    getReviewVersionStackStoreSnapshot,
  );
}

export const reviewVersionStackActions = {
  setStorageForTesting(storage: StorageLike | null | undefined): void {
    customStorageOverride = storage;
  },

  resetAllForTesting(): void {
    customStorageOverride = undefined;
    hydrated = false;
    topLevelCorrupt = false;
    topLevelCorruptReason = null;
    idSeq = 1;
    busy = false;
    errorMessage = null;
    noticeMessage = null;
    filterState = DEFAULT_FILTER;
    buckets = createNullMap();
    quarantinedMarkers = createNullMap();
    emit();
  },

  hydrate(): void {
    const wasHydrated = hydrated;
    hydrateReviewVersionStackFromStorage();
    if (!wasHydrated && hydrated) {
      emit();
    }
  },

  clearError(): void {
    if (errorMessage === null) return;
    errorMessage = null;
    emit();
  },

  clearNotice(): void {
    if (noticeMessage === null) return;
    noticeMessage = null;
    emit();
  },

  setError(msg: string): void {
    errorMessage = msg;
    noticeMessage = null;
    emit();
  },

  setNotice(msg: string): void {
    noticeMessage = msg;
    errorMessage = null;
    emit();
  },

  setBusy(nextBusy: boolean): void {
    if (busy === nextBusy) return;
    busy = nextBusy;
    emit();
  },

  setFilter(patch: Partial<ReviewNoteFilter>): void {
    filterState = {
      versionId: patch.versionId ?? filterState.versionId,
      status: patch.status ?? filterState.status,
      severity: patch.severity ?? filterState.severity,
      role: patch.role ?? filterState.role,
    };
    emit();
  },

  selectVersion(projectId: string | null | undefined, versionId: string): void {
    if (isPollutedRawProjectId(projectId)) return;
    hydrateReviewVersionStackFromStorage();
    const key = normalizeReviewProjectId(projectId);
    const bucket = getOrCreateBucket(key);
    if (!bucket.versions.some((v) => v.id === versionId)) return;
    if (bucket.activeVersionId === versionId) return;
    buckets = cloneBucketsMap(buckets);
    buckets[key] = { ...bucket, activeVersionId: versionId };
    emit();
  },

  setComparePair(
    projectId: string | null | undefined,
    baseVersionId: string,
    targetVersionId: string,
  ): void {
    if (isPollutedRawProjectId(projectId)) return;
    hydrateReviewVersionStackFromStorage();
    const key = normalizeReviewProjectId(projectId);
    const bucket = getOrCreateBucket(key);
    const validIds = new Set(bucket.versions.map((v) => v.id));
    if (!validIds.has(baseVersionId) || !validIds.has(targetVersionId)) return;
    buckets = cloneBucketsMap(buckets);
    buckets[key] = {
      ...bucket,
      compareBaseId: baseVersionId,
      compareTargetId: targetVersionId,
    };
    emit();
  },

  addVersion(
    projectId: string | null | undefined,
    draft: ReviewVersionDraftInput,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<ReviewVersionEntry> {
    let created: ReviewVersionEntry | undefined;
    const res = commitMutation(projectId, rate, (prev) => {
      const valid = validateVersionDraft(draft, prev.versions);
      if (!valid.ok || !valid.value) return { ok: false, error: valid.error };
      const existingIds = collectExistingIds(prev);
      const now = new Date().toISOString();
      const entry: ReviewVersionEntry = {
        id: nextUniqueId("rv", existingIds),
        versionLabel: valid.value.versionLabel,
        author: valid.value.author,
        role: valid.value.role,
        summary: valid.value.summary,
        approvalStatus: "in_review",
        createdAt: now,
        updatedAt: now,
      };
      created = entry;
      const nextVersions = [...prev.versions, entry];
      const nextBase = prev.versions[prev.versions.length - 1]?.id ?? entry.id;
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: nextVersions,
            notes: prev.notes,
            activeVersionId: entry.id,
            compareBaseId: nextBase,
            compareTargetId: entry.id,
          }),
          notice: `改訂版「${entry.versionLabel}」を追加しました`,
        },
      };
    });
    if (!res.ok || !created) return { ok: false, error: res.error };
    return { ok: true, value: created };
  },

  changeVersionApprovalStatus(
    projectId: string | null | undefined,
    versionId: string,
    targetStatus: ReviewApprovalStatus,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<true> {
    return commitMutation(projectId, rate, (prev) => {
      const target = prev.versions.find((v) => v.id === versionId);
      if (!target) return { ok: false, error: "対象の改訂版が見つかりません。" };
      const gate = evaluateApprovalGate(versionId, prev.notes);
      const allowed = checkApprovalTransitionAllowed(targetStatus, gate);
      if (!allowed.ok) return { ok: false, error: allowed.error };
      if (target.approvalStatus === targetStatus) {
        return { ok: true, value: { nextBucket: prev, notice: null } };
      }
      const now = new Date().toISOString();
      const nextVersions = prev.versions.map((v) =>
        v.id === versionId ? { ...v, approvalStatus: targetStatus, updatedAt: now } : v,
      );
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: nextVersions,
            notes: prev.notes,
          }),
          notice: `改訂版「${target.versionLabel}」の状態を「${RVS_APPROVAL_STATUS_LABELS[targetStatus]}」に更新しました`,
        },
      };
    });
  },

  removeVersion(
    projectId: string | null | undefined,
    versionId: string,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<true> {
    const res = commitMutation(projectId, rate, (prev) => {
      const target = prev.versions.find((v) => v.id === versionId);
      if (!target) return { ok: false, error: "対象の改訂版が見つかりません。" };
      const nextVersions = prev.versions.filter((v) => v.id !== versionId);
      const nextNotes = prev.notes.filter((n) => n.versionId !== versionId);
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: nextVersions,
            notes: nextNotes,
          }),
          notice: `改訂版「${target.versionLabel}」と紐づく指摘を削除しました`,
        },
      };
    });
    if (res.ok && filterState.versionId === versionId) {
      filterState = { ...filterState, versionId: "all" };
      emit();
    }
    return res;
  },

  addNote(
    projectId: string | null | undefined,
    draft: ReviewNoteDraftInput,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<ReviewThreadNote> {
    let created: ReviewThreadNote | undefined;
    const res = commitMutation(projectId, rate, (prev) => {
      const valid = validateNoteDraft(draft, prev.versions, prev.notes);
      if (!valid.ok || !valid.value) return { ok: false, error: valid.error };
      const existingIds = collectExistingIds(prev);
      const now = new Date().toISOString();
      const note: ReviewThreadNote = {
        id: nextUniqueId("rn", existingIds),
        versionId: valid.value.versionId,
        frameIndex: valid.value.frameIndex,
        author: valid.value.author,
        role: valid.value.role,
        category: valid.value.category,
        severity: valid.value.severity,
        assignee: valid.value.assignee,
        status: "open",
        body: valid.value.body,
        replies: [],
        createdAt: now,
        updatedAt: now,
      };
      created = note;
      const nextNotes = [...prev.notes, note];
      const { versions: nextVersions, revertedLabels } = enforceBlockerRevertInvariant(
        prev.versions,
        nextNotes,
        now,
      );
      const notice =
        revertedLabels.length > 0
          ? `重大指摘が追加されたため「${revertedLabels.join("・")}」を差し戻しへ変更しました`
          : "差し戻し指摘を登録しました";
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: nextVersions,
            notes: nextNotes,
          }),
          notice,
        },
      };
    });
    if (!res.ok || !created) return { ok: false, error: res.error };
    return { ok: true, value: created };
  },

  updateNoteStatus(
    projectId: string | null | undefined,
    noteId: string,
    nextStatus: ReviewNoteStatus,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<true> {
    return commitMutation(projectId, rate, (prev) => {
      const target = prev.notes.find((n) => n.id === noteId);
      if (!target) return { ok: false, error: "対象の指摘が見つかりません。" };
      if (target.status === nextStatus) {
        return { ok: true, value: { nextBucket: prev, notice: null } };
      }
      const now = new Date().toISOString();
      const nextNotes = prev.notes.map((n) =>
        n.id === noteId ? { ...n, status: nextStatus, updatedAt: now } : n,
      );
      const { versions: nextVersions, revertedLabels } = enforceBlockerRevertInvariant(
        prev.versions,
        nextNotes,
        now,
      );
      const notice =
        revertedLabels.length > 0
          ? `未解決の重大指摘により「${revertedLabels.join("・")}」を差し戻しへ変更しました`
          : "指摘ステータスを更新しました";
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: nextVersions,
            notes: nextNotes,
          }),
          notice,
        },
      };
    });
  },

  updateNoteSeverity(
    projectId: string | null | undefined,
    noteId: string,
    nextSeverity: ReviewNoteSeverity,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<true> {
    return commitMutation(projectId, rate, (prev) => {
      const target = prev.notes.find((n) => n.id === noteId);
      if (!target) return { ok: false, error: "対象の指摘が見つかりません。" };
      if (target.severity === nextSeverity) {
        return { ok: true, value: { nextBucket: prev, notice: null } };
      }
      const now = new Date().toISOString();
      const nextNotes = prev.notes.map((n) =>
        n.id === noteId ? { ...n, severity: nextSeverity, updatedAt: now } : n,
      );
      const { versions: nextVersions, revertedLabels } = enforceBlockerRevertInvariant(
        prev.versions,
        nextNotes,
        now,
      );
      const notice =
        revertedLabels.length > 0
          ? `重大指摘への昇格により「${revertedLabels.join("・")}」を差し戻しへ変更しました`
          : "指摘の重要度を更新しました";
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: nextVersions,
            notes: nextNotes,
          }),
          notice,
        },
      };
    });
  },

  addReply(
    projectId: string | null | undefined,
    noteId: string,
    authorRaw: string,
    role: ReviewRole,
    bodyRaw: string,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<ReviewNoteReply> {
    let created: ReviewNoteReply | undefined;
    const res = commitMutation(projectId, rate, (prev) => {
      const target = prev.notes.find((n) => n.id === noteId);
      if (!target) return { ok: false, error: "対象の指摘が見つかりません。" };
      const valid = validateReplyDraft(authorRaw, role, bodyRaw, target.replies.length);
      if (!valid.ok || !valid.value) return { ok: false, error: valid.error };
      if (target.replies.length >= RVS_MAX_REPLIES_PER_NOTE) {
        return {
          ok: false,
          error: `返信件数が上限（${RVS_MAX_REPLIES_PER_NOTE} 件）に達しています。`,
        };
      }
      const existingIds = collectExistingIds(prev);
      const now = new Date().toISOString();
      const reply: ReviewNoteReply = {
        id: nextUniqueId("rr", existingIds),
        author: valid.value.author,
        role: valid.value.role,
        body: valid.value.body,
        createdAt: now,
      };
      created = reply;
      const nextNotes = prev.notes.map((n) =>
        n.id === noteId ? { ...n, replies: [...n.replies, reply], updatedAt: now } : n,
      );
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: prev.versions,
            notes: nextNotes,
          }),
          notice: "返信を追加しました",
        },
      };
    });
    if (!res.ok || !created) return { ok: false, error: res.error };
    return { ok: true, value: created };
  },

  removeNote(
    projectId: string | null | undefined,
    noteId: string,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<true> {
    return commitMutation(projectId, rate, (prev) => {
      const target = prev.notes.find((n) => n.id === noteId);
      if (!target) return { ok: false, error: "対象の指摘が見つかりません。" };
      const nextNotes = prev.notes.filter((n) => n.id !== noteId);
      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: prev.versions,
            notes: nextNotes,
          }),
          notice: "指摘を削除しました",
        },
      };
    });
  },

  importPackJson(
    projectId: string | null | undefined,
    rawJson: string,
    mode: ReviewImportMode,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<{ readonly versionCount: number; readonly noteCount: number }> {
    if (busy) {
      return { ok: false, error: "別の処理を実行中です。完了後に再試行してください。" };
    }
    if (isPollutedRawProjectId(projectId)) {
      const err = "不正な作品識別子（禁止キー）のため取り込みを拒否しました。";
      errorMessage = err;
      noticeMessage = null;
      emit();
      return { ok: false, error: err };
    }
    const parsed = parseAndValidateReviewStackPack(rawJson, SINGLE_PACK_JSON_LIMITS);
    if (!parsed.ok || !parsed.value) {
      errorMessage = parsed.error ?? "JSON の検証に失敗しました。";
      noticeMessage = null;
      emit();
      return { ok: false, error: parsed.error };
    }
    const pack = parsed.value;
    const key = normalizeReviewProjectId(projectId);

    // Allow replacing a quarantined project atomically
    hydrateReviewVersionStackFromStorage();
    if (mode === "replace" && hasOwn.call(quarantinedMarkers, key)) {
      const prevBuckets = cloneBucketsMap(buckets);
      const prevQuarantined = createNullMap<QuarantinedProjectMarker>();
      for (const qk of Object.keys(quarantinedMarkers))
        prevQuarantined[qk] = quarantinedMarkers[qk];
      const nextQuarantined = createNullMap<QuarantinedProjectMarker>();
      for (const qk of Object.keys(quarantinedMarkers)) {
        if (qk !== key) nextQuarantined[qk] = quarantinedMarkers[qk];
      }
      const nextBuckets = cloneBucketsMap(prevBuckets);
      nextBuckets[key] = setBucketCompareDefaults({
        ...createEmptyBucket(key),
        versions: pack.versions,
        notes: pack.notes,
      });
      quarantinedMarkers = nextQuarantined;
      const persistRes = persistWithThreePointRollback(key, prevBuckets, nextBuckets, rate);
      if (!persistRes.ok) {
        buckets = prevBuckets;
        quarantinedMarkers = prevQuarantined;
        errorMessage = persistRes.error ?? "保存に失敗したため巻き戻しました。";
        noticeMessage = null;
        emit();
        return { ok: false, error: persistRes.error };
      }
      buckets = nextBuckets;
      errorMessage = null;
      noticeMessage = `隔離を解除し ${pack.versions.length} 版・${pack.notes.length} 件を読み込みました`;
      emit();
      return {
        ok: true,
        value: { versionCount: pack.versions.length, noteCount: pack.notes.length },
      };
    }

    const res = commitMutation(projectId, rate, (prev) => {
      if (mode === "replace") {
        return {
          ok: true,
          value: {
            nextBucket: pushHistory(prev, {
              versions: pack.versions,
              notes: pack.notes,
              activeVersionId: pack.versions[pack.versions.length - 1]?.id ?? null,
              compareBaseId:
                pack.versions.length >= 2
                  ? pack.versions[pack.versions.length - 2].id
                  : (pack.versions[0]?.id ?? null),
              compareTargetId: pack.versions[pack.versions.length - 1]?.id ?? null,
            }),
            notice: `${pack.versions.length} 版・${pack.notes.length} 件のレビューパックを読み込み（置換）しました`,
          },
        };
      }

      // merge mode: strictly reject any ID/label collision or limit overflow atomically
      if (prev.versions.length + pack.versions.length > RVS_MAX_VERSIONS) {
        return {
          ok: false,
          error: `マージ後の改訂版数が上限（${RVS_MAX_VERSIONS} 版）を超えるため中止しました。`,
        };
      }
      if (prev.notes.length + pack.notes.length > RVS_MAX_NOTES) {
        return {
          ok: false,
          error: `マージ後の指摘件数が上限（${RVS_MAX_NOTES} 件）を超えるため中止しました。`,
        };
      }
      const existingIds = collectExistingIds(prev);
      const existingLabels = new Set(
        prev.versions.map((v) => normalizeVersionLabelKey(v.versionLabel)),
      );
      for (const v of pack.versions) {
        if (existingIds.has(v.id)) {
          return { ok: false, error: `既存の ID（${v.id}）と重複するためマージを中止しました。` };
        }
        if (existingLabels.has(normalizeVersionLabelKey(v.versionLabel))) {
          return {
            ok: false,
            error: `既存の版番号（${v.versionLabel}）と重複するためマージを中止しました。`,
          };
        }
      }
      for (const n of pack.notes) {
        if (existingIds.has(n.id)) {
          return {
            ok: false,
            error: `既存の指摘 ID（${n.id}）と重複するためマージを中止しました。`,
          };
        }
        for (const r of n.replies) {
          if (existingIds.has(r.id)) {
            return {
              ok: false,
              error: `既存の返信 ID（${r.id}）と重複するためマージを中止しました。`,
            };
          }
        }
      }

      return {
        ok: true,
        value: {
          nextBucket: pushHistory(prev, {
            versions: [...prev.versions, ...pack.versions],
            notes: [...prev.notes, ...pack.notes],
          }),
          notice: `${pack.versions.length} 版・${pack.notes.length} 件を追加マージしました`,
        },
      };
    });

    if (!res.ok) return { ok: false, error: res.error };
    return {
      ok: true,
      value: { versionCount: pack.versions.length, noteCount: pack.notes.length },
    };
  },

  undo(
    projectId: string | null | undefined,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<true> {
    if (busy) return { ok: false, error: "別の処理を実行中です。" };
    if (isPollutedRawProjectId(projectId)) {
      return { ok: false, error: "不正な作品識別子です。" };
    }
    hydrateReviewVersionStackFromStorage();
    const prevBuckets = cloneBucketsMap(buckets);
    const key = normalizeReviewProjectId(projectId);
    if (hasOwn.call(quarantinedMarkers, key)) {
      const err = `この作品のデータは破損隔離中のため取り消せません（${quarantinedMarkers[key].reason}）。`;
      errorMessage = err;
      noticeMessage = null;
      emit();
      return { ok: false, error: err };
    }
    const prevBucket = getOrCreateBucket(key);
    if (prevBucket.past.length === 0) {
      return { ok: false, error: "取り消す履歴がありません。" };
    }
    const target = prevBucket.past[prevBucket.past.length - 1];
    const nextBucket = setBucketCompareDefaults({
      projectKey: key,
      versions: target.versions,
      notes: target.notes,
      activeVersionId: target.activeVersionId,
      compareBaseId: target.compareBaseId,
      compareTargetId: target.compareTargetId,
      past: prevBucket.past.slice(0, -1),
      future: [makeHistoryEntry(prevBucket), ...prevBucket.future].slice(0, RVS_UNDO_LIMIT),
    });
    const nextBuckets = cloneBucketsMap(prevBuckets);
    nextBuckets[key] = nextBucket;
    const persistRes = persistWithThreePointRollback(key, prevBuckets, nextBuckets, rate);
    if (!persistRes.ok) {
      buckets = prevBuckets;
      errorMessage = persistRes.error ?? "取り消しの保存に失敗しました。";
      noticeMessage = null;
      emit();
      return { ok: false, error: persistRes.error };
    }
    buckets = nextBuckets;
    errorMessage = null;
    noticeMessage = "操作を取り消しました";
    emit();
    return { ok: true, value: true };
  },

  redo(
    projectId: string | null | undefined,
    rate?: ReviewTimelineRate | null,
  ): ReviewValidationResult<true> {
    if (busy) return { ok: false, error: "別の処理を実行中です。" };
    if (isPollutedRawProjectId(projectId)) {
      return { ok: false, error: "不正な作品識別子です。" };
    }
    hydrateReviewVersionStackFromStorage();
    const prevBuckets = cloneBucketsMap(buckets);
    const key = normalizeReviewProjectId(projectId);
    if (hasOwn.call(quarantinedMarkers, key)) {
      const err = `この作品のデータは破損隔離中のためやり直せません（${quarantinedMarkers[key].reason}）。`;
      errorMessage = err;
      noticeMessage = null;
      emit();
      return { ok: false, error: err };
    }
    const prevBucket = getOrCreateBucket(key);
    if (prevBucket.future.length === 0) {
      return { ok: false, error: "やり直す履歴がありません。" };
    }
    const target = prevBucket.future[0];
    const nextBucket = setBucketCompareDefaults({
      projectKey: key,
      versions: target.versions,
      notes: target.notes,
      activeVersionId: target.activeVersionId,
      compareBaseId: target.compareBaseId,
      compareTargetId: target.compareTargetId,
      past: [...prevBucket.past.slice(-(RVS_UNDO_LIMIT - 1)), makeHistoryEntry(prevBucket)],
      future: prevBucket.future.slice(1),
    });
    const nextBuckets = cloneBucketsMap(prevBuckets);
    nextBuckets[key] = nextBucket;
    const persistRes = persistWithThreePointRollback(key, prevBuckets, nextBuckets, rate);
    if (!persistRes.ok) {
      buckets = prevBuckets;
      errorMessage = persistRes.error ?? "やり直しの保存に失敗しました。";
      noticeMessage = null;
      emit();
      return { ok: false, error: persistRes.error };
    }
    buckets = nextBuckets;
    errorMessage = null;
    noticeMessage = "操作をやり直しました";
    emit();
    return { ok: true, value: true };
  },
};

export type { ReviewNoteCategory };
