import { useCallback, useSyncExternalStore } from "react";
import {
  areRotoStatesEqual,
  cloneLayer,
  clonePoints,
  cloneRotoState,
  createDefaultPolygonForKind,
  createDefaultRotoMatteState,
  getRotoMattePreset,
  parseStrictRotoJson,
  ROTO_MATTE_LIMITS,
  ROTO_STORAGE_JSON_LIMITS,
  type RotoMatteEasing,
  type RotoMatteLayer,
  type RotoMatteLayerKind,
  type RotoMattePresetId,
  type RotoMatteState,
  type RotoMatteViewMode,
  type RotoPoint,
  sanitizeIdentifierToken,
  sanitizeLayerName,
  upsertKeyframeAtTime,
  validateRotoMatteStateObject,
  validateRotoPolygon,
} from "./rotoMatteEngine";

export const ROTO_MATTE_STORAGE_KEY = "shitateya.rotoMatteStudio.v1";
export const ROTO_MATTE_STORAGE_SCHEMA = "shitateya.roto-matte-storage";
export const ROTO_MATTE_STORAGE_VERSION = 1;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface RotoMatteStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

export interface RotoScopeSnapshot {
  readonly scopeKey: string;
  readonly projectId: string;
  readonly clipId: string;
  readonly state: RotoMatteState;
  readonly past: readonly RotoMatteState[];
  readonly future: readonly RotoMatteState[];
  readonly corrupted: boolean;
  readonly quarantined: boolean;
  readonly globalCorrupted: boolean;
  readonly errorMessage: string | null;
}

export interface RotoMutationResult {
  readonly ok: boolean;
  readonly message: string;
}

interface InternalScopeBucket {
  state: RotoMatteState;
  past: RotoMatteState[];
  future: RotoMatteState[];
  corrupted: boolean;
  quarantined: boolean;
  rawQuarantinedValue?: unknown;
  errorMessage: string | null;
}

export function normalizeScopeIds(
  rawProjectId?: string | null,
  rawClipId?: string | null,
): { projectId: string; clipId: string; scopeKey: string } {
  const projectId = sanitizeIdentifierToken(rawProjectId, "default-project");
  const clipId = sanitizeIdentifierToken(rawClipId, "default-clip");
  // Both ':' and '|' are escaped by encodeURIComponent (%3A, %7C), making this mapping injective
  const scopeKey = `p:${encodeURIComponent(projectId)}|c:${encodeURIComponent(clipId)}`;
  return { projectId, clipId, scopeKey };
}

function defaultBucket(): InternalScopeBucket {
  return {
    state: createDefaultRotoMatteState(),
    past: [],
    future: [],
    corrupted: false,
    quarantined: false,
    errorMessage: null,
  };
}

function cloneBucket(bucket: InternalScopeBucket): InternalScopeBucket {
  return {
    state: cloneRotoState(bucket.state),
    past: bucket.past.map(cloneRotoState),
    future: bucket.future.map(cloneRotoState),
    corrupted: bucket.corrupted,
    quarantined: bucket.quarantined,
    rawQuarantinedValue: bucket.rawQuarantinedValue,
    errorMessage: bucket.errorMessage,
  };
}

function cloneBucketsMap(map: Map<string, InternalScopeBucket>): Map<string, InternalScopeBucket> {
  const next = new Map<string, InternalScopeBucket>();
  for (const [k, v] of map.entries()) next.set(k, cloneBucket(v));
  return next;
}

function resolveDefaultStorage(): RotoMatteStorageLike | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // ignore storage access errors
  }
  return null;
}

function generateId(prefix: string, seq: number): string {
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

export interface RotoMatteStore {
  getState: (projectId?: string | null, clipId?: string | null) => RotoScopeSnapshot;
  subscribe: (listener: () => void) => () => void;
  hydrateFromStorage: () => void;
  isHydrated: () => boolean;
  addLayer: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    kind: RotoMatteLayerKind,
    customName?: string,
  ) => RotoMutationResult;
  duplicateLayer: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
  ) => RotoMutationResult;
  moveLayer: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
    direction: "up" | "down",
  ) => RotoMutationResult;
  deleteLayer: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
  ) => RotoMutationResult;
  toggleLayerLock: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
  ) => RotoMutationResult;
  updateLayerProps: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
    patch: Partial<
      Pick<
        RotoMatteLayer,
        "name" | "enabled" | "inverted" | "featherPx" | "expansionPx" | "opacity"
      >
    >,
  ) => RotoMutationResult;
  updateLayerPointsAtTime: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
    timeMs: number,
    points: readonly RotoPoint[],
    easing?: RotoMatteEasing,
  ) => RotoMutationResult;
  upsertLayerKeyframe: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
    timeMs: number,
    easing: RotoMatteEasing,
    points: readonly RotoPoint[],
  ) => RotoMutationResult;
  deleteLayerKeyframe: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string,
    keyframeId: string,
  ) => RotoMutationResult;
  setViewMode: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    viewMode: RotoMatteViewMode,
  ) => RotoMutationResult;
  setPlayheadMs: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    timeMs: number,
  ) => void;
  selectLayer: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    layerId: string | null,
  ) => void;
  applyPreset: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    presetId: RotoMattePresetId,
  ) => RotoMutationResult;
  replaceState: (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nextState: RotoMatteState,
  ) => RotoMutationResult;
  undo: (projectId?: string | null, clipId?: string | null) => RotoMutationResult;
  redo: (projectId?: string | null, clipId?: string | null) => RotoMutationResult;
  releaseQuarantine: (
    projectId?: string | null,
    clipId?: string | null,
    resetGlobal?: boolean,
  ) => RotoMutationResult;
  clearError: (projectId?: string | null, clipId?: string | null) => void;
}

export function createRotoMatteStore(
  storageOverride?: RotoMatteStorageLike | null,
): RotoMatteStore {
  let buckets = new Map<string, InternalScopeBucket>();
  let snapshotCache = new Map<string, RotoScopeSnapshot>();
  let poisonedKeyCache = new Set<string>();
  let hydrated = false;
  let prevReadOk = true;
  let globalCorruptMessage: string | null = null;
  let rawGlobalCorrupt: string | null = null;
  let idCounter = 1;
  const listeners = new Set<() => void>();

  const getStorage = (): RotoMatteStorageLike | null =>
    storageOverride !== undefined ? storageOverride : resolveDefaultStorage();

  const emit = () => {
    snapshotCache = new Map();
    for (const listener of [...listeners]) listener();
  };

  // Non-destructive hydration (never calls setItem or removeItem)
  const hydrateFromStorage = () => {
    if (hydrated) return;

    const storage = getStorage();
    if (!storage) return;
    hydrated = true;

    let raw: string | null = null;
    try {
      raw = storage.getItem(ROTO_MATTE_STORAGE_KEY);
    } catch {
      prevReadOk = false;
      rawGlobalCorrupt = null;
      globalCorruptMessage =
        "保存領域の読み込みに失敗しました。既存データ保護のため書き込みを停止しています。";
      snapshotCache = new Map();
      return;
    }
    if (raw === null) {
      prevReadOk = true;
      rawGlobalCorrupt = null;
      globalCorruptMessage = null;
      return;
    }

    const parsed = parseStrictRotoJson(raw, ROTO_STORAGE_JSON_LIMITS);
    if (
      !parsed.ok ||
      !parsed.value ||
      typeof parsed.value !== "object" ||
      Array.isArray(parsed.value)
    ) {
      prevReadOk = false;
      rawGlobalCorrupt = raw;
      globalCorruptMessage =
        parsed.error ?? "保存データが破損しているため生データを保護し、既定値で表示しています。";
      snapshotCache = new Map();
      return;
    }

    const root = parsed.value as Record<string, unknown>;
    if (
      root.schema !== ROTO_MATTE_STORAGE_SCHEMA ||
      root.version !== ROTO_MATTE_STORAGE_VERSION ||
      !root.scopes ||
      typeof root.scopes !== "object" ||
      Array.isArray(root.scopes)
    ) {
      prevReadOk = false;
      rawGlobalCorrupt = raw;
      globalCorruptMessage = "保存形式が一致しないため生データを保護し、既定値で表示しています。";
      snapshotCache = new Map();
      return;
    }

    const nextBuckets = new Map<string, InternalScopeBucket>();
    const nextPoisoned = new Set<string>();
    const scopes = root.scopes as Record<string, unknown>;
    for (const key of Object.keys(scopes)) {
      if (FORBIDDEN_KEYS.has(key)) {
        nextPoisoned.add(key);
        continue;
      }
      const entry = scopes[key];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: entry,
          errorMessage: "このクリップの保存データが破損しているため隔離しました。",
        });
        continue;
      }
      const rec = entry as Record<string, unknown>;
      if (rec.__quarantined === true) {
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: rec.raw ?? null,
          errorMessage: "このクリップの保存データは隔離中です（既定値で動作中）。",
        });
        continue;
      }
      const validated = validateRotoMatteStateObject(rec.state);
      if (!validated) {
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: rec,
          errorMessage: "このクリップのマスク設定が不正なため隔離し、既定値で復旧しました。",
        });
        continue;
      }
      nextBuckets.set(key, {
        state: validated,
        past: [],
        future: [],
        corrupted: false,
        quarantined: false,
        errorMessage: null,
      });
    }
    buckets = nextBuckets;
    poisonedKeyCache = nextPoisoned;
    prevReadOk = true;
    rawGlobalCorrupt = null;
    globalCorruptMessage = null;
    snapshotCache = new Map();
  };

  const ensureBucket = (scopeKey: string): InternalScopeBucket => {
    let bucket = buckets.get(scopeKey);
    if (!bucket) {
      bucket = defaultBucket();
      buckets.set(scopeKey, bucket);
    }
    return bucket;
  };

  const persistBuckets = (nextBuckets: Map<string, InternalScopeBucket>): boolean => {
    const storage = getStorage();
    if (!storage) return true;
    const serializedScopes = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of nextBuckets.entries()) {
      if (FORBIDDEN_KEYS.has(k) || poisonedKeyCache.has(k)) continue;
      if (v.quarantined && v.corrupted) {
        serializedScopes[k] = {
          __quarantined: true,
          raw: v.rawQuarantinedValue ?? null,
        };
      } else {
        serializedScopes[k] = {
          state: v.state,
          updatedAtIso: new Date().toISOString(),
        };
      }
    }
    try {
      const payload = JSON.stringify({
        schema: ROTO_MATTE_STORAGE_SCHEMA,
        version: ROTO_MATTE_STORAGE_VERSION,
        scopes: serializedScopes,
      });
      storage.setItem(ROTO_MATTE_STORAGE_KEY, payload);
      return true;
    } catch {
      return false;
    }
  };

  const commitMutation = (
    rawProjectId: string | null | undefined,
    rawClipId: string | null | undefined,
    mutator: (bucket: InternalScopeBucket) => {
      next?: InternalScopeBucket;
      changed: boolean;
      error?: string;
    },
    successMessage: string,
    options?: { skipPersistIfVolatile?: boolean },
  ): RotoMutationResult => {
    // Always complete hydration BEFORE capturing rollback state
    hydrateFromStorage();
    const { scopeKey } = normalizeScopeIds(rawProjectId, rawClipId);
    const prevBuckets = cloneBucketsMap(buckets);
    const capturedReadOk = prevReadOk;
    const prevGlobalMsg = globalCorruptMessage;
    const prevRawGlobal = rawGlobalCorrupt;

    // Never silently overwrite unreadable or globally corrupted storage
    if (!capturedReadOk && !options?.skipPersistIfVolatile) {
      return {
        ok: false,
        message:
          prevGlobalMsg ??
          "保存データが破損しているため変更を保存できません。隔離解除で初期化してください。",
      };
    }

    const current = cloneBucket(ensureBucket(scopeKey));
    // Protect single-scope quarantined raw data from silent overwrite until explicit releaseQuarantine
    if (current.quarantined && !options?.skipPersistIfVolatile) {
      return {
        ok: false,
        message:
          "このクリップの保存データは隔離中です。編集を再開するには隔離解除を実行してください。",
      };
    }
    const outcome = mutator(current);
    if (outcome.error) {
      return { ok: false, message: outcome.error };
    }
    if (!outcome.changed || !outcome.next) {
      return { ok: true, message: "変更はありませんでした。" };
    }

    buckets.set(scopeKey, outcome.next);
    if (!options?.skipPersistIfVolatile) {
      const saved = persistBuckets(buckets);
      if (!saved) {
        // 3-point rollback: in-memory buckets, history, snapshot cache
        buckets = prevBuckets;
        prevReadOk = capturedReadOk;
        globalCorruptMessage = prevGlobalMsg;
        rawGlobalCorrupt = prevRawGlobal;
        const rollbackBucket = ensureBucket(scopeKey);
        rollbackBucket.errorMessage = "設定の保存に失敗したため変更を取り消しました。";
        emit();
        return { ok: false, message: "設定の保存に失敗したため変更を取り消しました。" };
      }
    }

    emit();
    return { ok: true, message: successMessage };
  };

  const pushHistory = (
    bucket: InternalScopeBucket,
    nextState: RotoMatteState,
  ): { next: InternalScopeBucket; changed: boolean } => {
    if (areRotoStatesEqual(bucket.state, nextState)) {
      return { next: bucket, changed: false };
    }
    const nextPast = [...bucket.past, cloneRotoState(bucket.state)];
    if (nextPast.length > ROTO_MATTE_LIMITS.maxHistorySteps) {
      nextPast.splice(0, nextPast.length - ROTO_MATTE_LIMITS.maxHistorySteps);
    }
    return {
      changed: true,
      next: {
        ...bucket,
        state: cloneRotoState(nextState),
        past: nextPast,
        future: [],
        corrupted: false,
        quarantined: false,
        rawQuarantinedValue: undefined,
        errorMessage: null,
      },
    };
  };

  const getState = (rawProjectId?: string | null, rawClipId?: string | null): RotoScopeSnapshot => {
    hydrateFromStorage();
    const { projectId, clipId, scopeKey } = normalizeScopeIds(rawProjectId, rawClipId);
    const cached = snapshotCache.get(scopeKey);
    if (cached) return cached;

    const bucket = buckets.get(scopeKey);
    const snap: RotoScopeSnapshot = bucket
      ? {
          scopeKey,
          projectId,
          clipId,
          state: bucket.state,
          past: bucket.past,
          future: bucket.future,
          corrupted: bucket.corrupted || !prevReadOk,
          quarantined: bucket.quarantined,
          globalCorrupted: !prevReadOk,
          errorMessage: bucket.errorMessage ?? globalCorruptMessage,
        }
      : {
          scopeKey,
          projectId,
          clipId,
          state: createDefaultRotoMatteState(),
          past: [],
          future: [],
          corrupted: !prevReadOk,
          quarantined: false,
          globalCorrupted: !prevReadOk,
          errorMessage: globalCorruptMessage,
        };
    snapshotCache.set(scopeKey, snap);
    return snap;
  };

  const findLayerIndex = (state: RotoMatteState, layerId: string): number =>
    state.layers.findIndex((l) => l.id === layerId);

  return {
    getState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrateFromStorage,
    isHydrated: () => hydrated,

    addLayer(projectId, clipId, kind, customName) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          if (bucket.state.layers.length >= ROTO_MATTE_LIMITS.maxLayers) {
            return {
              changed: false,
              error: `マスク層は最大 ${ROTO_MATTE_LIMITS.maxLayers} 層までです。`,
            };
          }
          const idx = bucket.state.layers.length + 1;
          const layerId = generateId(kind === "garbage" ? "garbage" : "holdout", idCounter++);
          const defaultName =
            kind === "garbage" ? `ガベージ除外 ${idx}` : `ホールドアウト保護 ${idx}`;
          const newLayer: RotoMatteLayer = {
            id: layerId,
            name: sanitizeLayerName(customName, defaultName),
            kind,
            enabled: true,
            locked: false,
            inverted: false,
            featherPx: kind === "garbage" ? 6 : 4,
            expansionPx: 0,
            opacity: 100,
            keyframes: [
              {
                id: generateId("kf", idCounter++),
                timeMs: Math.round(bucket.state.playheadMs),
                easing: "linear",
                points: createDefaultPolygonForKind(kind, idx - 1),
              },
            ],
          };
          const nextState: RotoMatteState = {
            ...bucket.state,
            selectedLayerId: layerId,
            activePresetId: null,
            layers: [...bucket.state.layers, newLayer],
          };
          return pushHistory(bucket, nextState);
        },
        kind === "garbage"
          ? "ガベージマット層を追加しました。"
          : "ホールドアウト保護層を追加しました。",
      );
    },

    duplicateLayer(projectId, clipId, layerId) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          if (bucket.state.layers.length >= ROTO_MATTE_LIMITS.maxLayers) {
            return {
              changed: false,
              error: `マスク層は最大 ${ROTO_MATTE_LIMITS.maxLayers} 層までです。`,
            };
          }
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          const src = bucket.state.layers[idx];
          const copyId = generateId(src.kind, idCounter++);
          const copy: RotoMatteLayer = {
            ...cloneLayer(src),
            id: copyId,
            locked: false,
            name: sanitizeLayerName(`${src.name} コピー`, "マスク層 コピー"),
            keyframes: src.keyframes.map((kf) => ({
              ...kf,
              id: generateId("kf", idCounter++),
              points: clonePoints(kf.points),
            })),
          };
          const nextLayers = bucket.state.layers.slice();
          nextLayers.splice(idx + 1, 0, copy);
          return pushHistory(bucket, {
            ...bucket.state,
            selectedLayerId: copyId,
            activePresetId: null,
            layers: nextLayers,
          });
        },
        "マスク層を複製しました。",
      );
    },

    moveLayer(projectId, clipId, layerId, direction) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          const targetIdx = direction === "up" ? idx - 1 : idx + 1;
          if (targetIdx < 0 || targetIdx >= bucket.state.layers.length) {
            return { changed: false };
          }
          const nextLayers = bucket.state.layers.slice();
          const [item] = nextLayers.splice(idx, 1);
          nextLayers.splice(targetIdx, 0, item);
          return pushHistory(bucket, {
            ...bucket.state,
            layers: nextLayers,
          });
        },
        "マスク層の並び順を変更しました。",
      );
    },

    deleteLayer(projectId, clipId, layerId) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          if (bucket.state.layers[idx].locked) {
            return { changed: false, error: "ロック中のマスク層は削除できません。" };
          }
          const nextLayers = bucket.state.layers.filter((l) => l.id !== layerId);
          const nextSelected =
            bucket.state.selectedLayerId === layerId
              ? (nextLayers[0]?.id ?? null)
              : bucket.state.selectedLayerId;
          return pushHistory(bucket, {
            ...bucket.state,
            selectedLayerId: nextSelected,
            activePresetId: null,
            layers: nextLayers,
          });
        },
        "マスク層を削除しました。",
      );
    },

    toggleLayerLock(projectId, clipId, layerId) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          const nextLayers = bucket.state.layers.slice();
          const cur = nextLayers[idx];
          nextLayers[idx] = { ...cur, locked: !cur.locked };
          return pushHistory(bucket, { ...bucket.state, layers: nextLayers });
        },
        "マスク層のロック状態を切り替えました。",
      );
    },

    updateLayerProps(projectId, clipId, layerId, patch) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          const cur = bucket.state.layers[idx];
          if (cur.locked) {
            return { changed: false, error: "ロック中のマスク層は編集できません。" };
          }
          const nextFeather = patch.featherPx !== undefined ? patch.featherPx : cur.featherPx;
          const nextExpansion =
            patch.expansionPx !== undefined ? patch.expansionPx : cur.expansionPx;
          const nextOpacity = patch.opacity !== undefined ? patch.opacity : cur.opacity;
          if (
            !Number.isFinite(nextFeather) ||
            nextFeather < ROTO_MATTE_LIMITS.minFeatherPx ||
            nextFeather > ROTO_MATTE_LIMITS.maxFeatherPx
          ) {
            return { changed: false, error: "境界ぼかしは 0〜64 px の範囲で入力してください。" };
          }
          if (
            !Number.isFinite(nextExpansion) ||
            nextExpansion < ROTO_MATTE_LIMITS.minExpansionPx ||
            nextExpansion > ROTO_MATTE_LIMITS.maxExpansionPx
          ) {
            return { changed: false, error: "収縮拡張は -32〜32 px の範囲で入力してください。" };
          }
          if (
            !Number.isFinite(nextOpacity) ||
            nextOpacity < ROTO_MATTE_LIMITS.minOpacity ||
            nextOpacity > ROTO_MATTE_LIMITS.maxOpacity
          ) {
            return { changed: false, error: "不透明度は 0〜100% の範囲で入力してください。" };
          }
          const nextLayers = bucket.state.layers.slice();
          nextLayers[idx] = {
            ...cur,
            name: patch.name !== undefined ? sanitizeLayerName(patch.name, cur.name) : cur.name,
            enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
            inverted: patch.inverted !== undefined ? Boolean(patch.inverted) : cur.inverted,
            featherPx: nextFeather,
            expansionPx: nextExpansion,
            opacity: nextOpacity,
          };
          return pushHistory(bucket, { ...bucket.state, layers: nextLayers });
        },
        "マスク層の設定を更新しました。",
      );
    },

    updateLayerPointsAtTime(projectId, clipId, layerId, timeMs, points, easing) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          const cur = bucket.state.layers[idx];
          if (cur.locked) {
            return { changed: false, error: "ロック中のマスク層は頂点編集できません。" };
          }
          const polyCheck = validateRotoPolygon(points);
          if (!polyCheck.ok) {
            return { changed: false, error: polyCheck.error ?? "頂点形状が不正です。" };
          }
          const safeTime = Math.round(timeMs);
          // Match tail keyframe for right-continuous duplicate-timestamp consistency
          let existing: (typeof cur.keyframes)[number] | undefined;
          for (let k = cur.keyframes.length - 1; k >= 0; k -= 1) {
            if (cur.keyframes[k].timeMs === safeTime) {
              existing = cur.keyframes[k];
              break;
            }
          }
          const res = upsertKeyframeAtTime(cur.keyframes, {
            id: existing?.id ?? generateId("kf", idCounter++),
            timeMs: safeTime,
            easing: easing ?? existing?.easing ?? "linear",
            points,
          });
          if (!res.ok) return { changed: false, error: res.error };
          const nextLayers = bucket.state.layers.slice();
          nextLayers[idx] = { ...cur, keyframes: res.keyframes };
          return pushHistory(bucket, { ...bucket.state, layers: nextLayers });
        },
        "マスク頂点を更新しました。",
      );
    },

    upsertLayerKeyframe(projectId, clipId, layerId, timeMs, easing, points) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          const cur = bucket.state.layers[idx];
          if (cur.locked) {
            return {
              changed: false,
              error: "ロック中のマスク層にはキーフレームを追加できません。",
            };
          }
          const res = upsertKeyframeAtTime(cur.keyframes, {
            id: generateId("kf", idCounter++),
            timeMs: Math.round(timeMs),
            easing,
            points,
          });
          if (!res.ok) return { changed: false, error: res.error };
          const nextLayers = bucket.state.layers.slice();
          nextLayers[idx] = { ...cur, keyframes: res.keyframes };
          return pushHistory(bucket, { ...bucket.state, layers: nextLayers });
        },
        "キーフレームを保存しました。",
      );
    },

    deleteLayerKeyframe(projectId, clipId, layerId, keyframeId) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const idx = findLayerIndex(bucket.state, layerId);
          if (idx < 0) return { changed: false, error: "対象のマスク層が見つかりません。" };
          const cur = bucket.state.layers[idx];
          if (cur.locked) {
            return { changed: false, error: "ロック中のマスク層のキーフレームは削除できません。" };
          }
          if (cur.keyframes.length <= ROTO_MATTE_LIMITS.minKeyframesPerLayer) {
            return { changed: false, error: "各マスク層には最低 1 点のキーフレームが必要です。" };
          }
          const nextKfs = cur.keyframes.filter((kf) => kf.id !== keyframeId);
          if (nextKfs.length === cur.keyframes.length) return { changed: false };
          const nextLayers = bucket.state.layers.slice();
          nextLayers[idx] = { ...cur, keyframes: nextKfs };
          return pushHistory(bucket, { ...bucket.state, layers: nextLayers });
        },
        "キーフレームを削除しました。",
      );
    },

    setViewMode(projectId, clipId, viewMode) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          if (bucket.state.viewMode === viewMode) return { changed: false };
          return {
            changed: true,
            next: { ...bucket, state: { ...bucket.state, viewMode } },
          };
        },
        "プレビュー表示モードを切り替えました。",
        { skipPersistIfVolatile: true },
      );
    },

    setPlayheadMs(projectId, clipId, timeMs) {
      const safeT = Number.isFinite(timeMs)
        ? Math.max(0, Math.min(ROTO_MATTE_LIMITS.maxTimeMs, Math.round(timeMs)))
        : 0;
      commitMutation(
        projectId,
        clipId,
        (bucket) => {
          if (bucket.state.playheadMs === safeT) return { changed: false };
          return {
            changed: true,
            next: { ...bucket, state: { ...bucket.state, playheadMs: safeT } },
          };
        },
        "",
        { skipPersistIfVolatile: true },
      );
    },

    selectLayer(projectId, clipId, layerId) {
      commitMutation(
        projectId,
        clipId,
        (bucket) => {
          if (bucket.state.selectedLayerId === layerId) return { changed: false };
          return {
            changed: true,
            next: { ...bucket, state: { ...bucket.state, selectedLayerId: layerId } },
          };
        },
        "",
        { skipPersistIfVolatile: true },
      );
    },

    applyPreset(projectId, clipId, presetId) {
      const preset = getRotoMattePreset(presetId);
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          const nextState: RotoMatteState = {
            ...bucket.state,
            playheadMs: 0,
            activePresetId: preset.id,
            selectedLayerId: preset.layers[0]?.id ?? null,
            layers: preset.layers.map(cloneLayer),
          };
          return pushHistory(bucket, nextState);
        },
        `プリセット「${preset.label}」を適用しました。`,
      );
    },

    replaceState(projectId, clipId, nextState) {
      const validated = validateRotoMatteStateObject(nextState);
      if (!validated) {
        return { ok: false, message: "読み込むマスク設定が不正なため適用できませんでした。" };
      }
      return commitMutation(
        projectId,
        clipId,
        (bucket) => pushHistory(bucket, validated),
        "マスク設定を読み込みました。",
      );
    },

    undo(projectId, clipId) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          if (bucket.past.length === 0) return { changed: false };
          const prev = bucket.past[bucket.past.length - 1];
          const nextPast = bucket.past.slice(0, -1);
          const nextFuture = [cloneRotoState(bucket.state), ...bucket.future].slice(
            0,
            ROTO_MATTE_LIMITS.maxHistorySteps,
          );
          return {
            changed: true,
            next: {
              ...bucket,
              state: cloneRotoState(prev),
              past: nextPast,
              future: nextFuture,
              errorMessage: null,
            },
          };
        },
        "マスク操作を 1 つ戻しました。",
      );
    },

    redo(projectId, clipId) {
      return commitMutation(
        projectId,
        clipId,
        (bucket) => {
          if (bucket.future.length === 0) return { changed: false };
          const nxt = bucket.future[0];
          const nextFuture = bucket.future.slice(1);
          const nextPast = [...bucket.past, cloneRotoState(bucket.state)].slice(
            -ROTO_MATTE_LIMITS.maxHistorySteps,
          );
          return {
            changed: true,
            next: {
              ...bucket,
              state: cloneRotoState(nxt),
              past: nextPast,
              future: nextFuture,
              errorMessage: null,
            },
          };
        },
        "マスク操作をやり直しました。",
      );
    },

    releaseQuarantine(projectId, clipId, resetGlobal = false) {
      hydrateFromStorage();
      const { scopeKey } = normalizeScopeIds(projectId, clipId);
      const prevBuckets = cloneBucketsMap(buckets);
      const prevReadOkState = prevReadOk;
      const prevMsg = globalCorruptMessage;
      const prevRaw = rawGlobalCorrupt;

      if (resetGlobal && !prevReadOk) {
        buckets = new Map();
        buckets.set(scopeKey, defaultBucket());
        poisonedKeyCache = new Set();
        prevReadOk = true;
        globalCorruptMessage = null;
        rawGlobalCorrupt = null;
        if (!persistBuckets(buckets)) {
          buckets = prevBuckets;
          prevReadOk = prevReadOkState;
          globalCorruptMessage = prevMsg;
          rawGlobalCorrupt = prevRaw;
          emit();
          return { ok: false, message: "隔離解除の保存に失敗しました。" };
        }
        emit();
        return { ok: true, message: "保存領域を初期化して復旧しました。" };
      }

      if (!prevReadOk) {
        return {
          ok: false,
          message: "保存領域全体が破損しているため、全体初期化で復旧してください。",
        };
      }
      buckets.set(scopeKey, defaultBucket());
      if (!persistBuckets(buckets)) {
        buckets = prevBuckets;
        emit();
        return { ok: false, message: "隔離解除の保存に失敗しました。" };
      }
      emit();
      return { ok: true, message: "このクリップの隔離を解除し、既定値へ復旧しました。" };
    },

    clearError(projectId, clipId) {
      const { scopeKey } = normalizeScopeIds(projectId, clipId);
      const bucket = buckets.get(scopeKey);
      if (bucket?.errorMessage) {
        bucket.errorMessage = null;
        emit();
      }
    },
  };
}

export const defaultRotoMatteStore = createRotoMatteStore();

export function useRotoMatteStore(
  projectId?: string | null,
  clipId?: string | null,
  store: RotoMatteStore = defaultRotoMatteStore,
): RotoScopeSnapshot {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const getSnapshot = useCallback(
    () => store.getState(projectId, clipId),
    [store, projectId, clipId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
