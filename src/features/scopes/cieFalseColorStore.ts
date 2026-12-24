import {
  CIE_SCOPE_PRESETS,
  CIE_STORAGE_JSON_LIMITS,
  type CieScopePresetId,
  type CieScopeSettings,
  getCieScopePreset,
  parseStrictCieJson,
  validateCieSettingsObject,
} from "./cieFalseColorEngine";

export const CIE_SCOPE_STORAGE_KEY = "shitateya.cieFalseColorScope.v1";
export const CIE_SCOPE_STORAGE_SCHEMA = "shitateya.cie-falsecolor-storage";
export const CIE_SCOPE_STORAGE_VERSION = 1;
export const MAX_CIE_SCOPE_HISTORY = 50;

export const DEFAULT_CIE_SCOPE_SETTINGS: CieScopeSettings = CIE_SCOPE_PRESETS[0].settings;

export interface CieProjectScopeState {
  readonly projectId: string;
  readonly settings: CieScopeSettings;
  readonly past: readonly CieScopeSettings[];
  readonly future: readonly CieScopeSettings[];
  readonly corrupted: boolean;
  readonly quarantined: boolean;
  readonly errorMessage: string | null;
}

export interface CieStoreMutationResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface CieStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

interface InternalProjectBucket {
  settings: CieScopeSettings;
  past: CieScopeSettings[];
  future: CieScopeSettings[];
  corrupted: boolean;
  quarantined: boolean;
  rawQuarantinedValue?: unknown;
  errorMessage: string | null;
}

export function buildCieProjectNamespaceKey(rawProjectId?: string): string {
  const trimmed = typeof rawProjectId === "string" ? rawProjectId.trim() : "";
  const safeId = trimmed.length > 0 ? trimmed : "default";
  return `p_${encodeURIComponent(safeId)}`;
}

function areSettingsEqual(a: CieScopeSettings, b: CieScopeSettings): boolean {
  return (
    a.presetId === b.presetId &&
    a.sourceColorSpace === b.sourceColorSpace &&
    a.targetGamut === b.targetGamut &&
    a.falseColorEnabled === b.falseColorEnabled &&
    a.zebraHighEnabled === b.zebraHighEnabled &&
    a.zebraHighIre === b.zebraHighIre &&
    a.zebraLowEnabled === b.zebraLowEnabled &&
    a.zebraLowIre === b.zebraLowIre &&
    a.zebraSkinEnabled === b.zebraSkinEnabled &&
    a.zebraSkinLowIre === b.zebraSkinLowIre &&
    a.zebraSkinHighIre === b.zebraSkinHighIre
  );
}

function cloneBucket(bucket: InternalProjectBucket): InternalProjectBucket {
  return {
    settings: { ...bucket.settings },
    past: bucket.past.map((s) => ({ ...s })),
    future: bucket.future.map((s) => ({ ...s })),
    corrupted: bucket.corrupted,
    quarantined: bucket.quarantined,
    rawQuarantinedValue: bucket.rawQuarantinedValue,
    errorMessage: bucket.errorMessage,
  };
}

function defaultBucket(): InternalProjectBucket {
  return {
    settings: { ...DEFAULT_CIE_SCOPE_SETTINGS },
    past: [],
    future: [],
    corrupted: false,
    quarantined: false,
    errorMessage: null,
  };
}

function cloneBucketsMap(
  map: Map<string, InternalProjectBucket>,
): Map<string, InternalProjectBucket> {
  const next = new Map<string, InternalProjectBucket>();
  for (const [k, v] of map.entries()) next.set(k, cloneBucket(v));
  return next;
}

function resolveDefaultStorage(): CieStorageLike | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // ignore storage access restrictions
  }
  return null;
}

export interface CieFalseColorStore {
  getState: (projectId?: string) => CieProjectScopeState;
  subscribe: (listener: () => void) => () => void;
  hydrateFromStorage: () => void;
  updateSettings: (
    projectId: string | undefined,
    patch: Partial<CieScopeSettings>,
  ) => CieStoreMutationResult;
  replaceSettings: (
    projectId: string | undefined,
    nextSettings: CieScopeSettings,
  ) => CieStoreMutationResult;
  applyPreset: (
    projectId: string | undefined,
    presetId: CieScopePresetId,
  ) => CieStoreMutationResult;
  undo: (projectId?: string) => CieStoreMutationResult;
  redo: (projectId?: string) => CieStoreMutationResult;
  clearError: (projectId?: string) => void;
}

export function createCieFalseColorStore(
  storageOverride?: CieStorageLike | null,
): CieFalseColorStore {
  let buckets = new Map<string, InternalProjectBucket>();
  let snapshotCache = new Map<string, CieProjectScopeState>();
  let hydrated = false;
  let readOnlyCacheCorrupted = false;
  let globalCorruptMessage: string | null = null;
  const listeners = new Set<() => void>();

  const getStorage = (): CieStorageLike | null =>
    storageOverride !== undefined ? storageOverride : resolveDefaultStorage();

  const emit = () => {
    snapshotCache = new Map();
    for (const listener of [...listeners]) listener();
  };

  // Non-destructive storage hydration (never calls setItem / removeItem)
  const hydrateFromStorage = () => {
    if (hydrated) return;

    const storage = getStorage();
    if (!storage) return;
    hydrated = true;

    let raw: string | null = null;
    try {
      raw = storage.getItem(CIE_SCOPE_STORAGE_KEY);
    } catch {
      readOnlyCacheCorrupted = true;
      globalCorruptMessage = "保存領域の読み込みに失敗しました。";
      snapshotCache = new Map();
      return;
    }
    if (raw === null) return;

    const parsed = parseStrictCieJson(raw, CIE_STORAGE_JSON_LIMITS);
    if (
      !parsed.ok ||
      !parsed.value ||
      typeof parsed.value !== "object" ||
      Array.isArray(parsed.value)
    ) {
      readOnlyCacheCorrupted = true;
      globalCorruptMessage =
        parsed.error ?? "保存データが破損しているため既定値で安全復旧しました。";
      snapshotCache = new Map();
      return;
    }

    const root = parsed.value as Record<string, unknown>;
    if (
      root.schema !== CIE_SCOPE_STORAGE_SCHEMA ||
      root.version !== CIE_SCOPE_STORAGE_VERSION ||
      !root.projects ||
      typeof root.projects !== "object" ||
      Array.isArray(root.projects)
    ) {
      readOnlyCacheCorrupted = true;
      globalCorruptMessage = "保存形式が一致しないため既定値で安全復旧しました。";
      snapshotCache = new Map();
      return;
    }

    const nextBuckets = new Map<string, InternalProjectBucket>();
    const projects = root.projects as Record<string, unknown>;
    for (const key of Object.keys(projects)) {
      const entry = projects[key];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: entry,
          errorMessage: "この作品の保存データが破損しているため隔離しました。",
        });
        continue;
      }
      const entryRec = entry as Record<string, unknown>;
      if (entryRec.__quarantined === true) {
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: entryRec.raw ?? null,
          errorMessage: "この作品の保存データは隔離中です（既定値で動作中）。",
        });
        continue;
      }
      const validated = validateCieSettingsObject(entryRec.settings);
      if (!validated) {
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: entryRec,
          errorMessage: "この作品の検品設定が不正なため隔離し、既定値で復旧しました。",
        });
        continue;
      }
      nextBuckets.set(key, {
        settings: validated,
        past: [],
        future: [],
        corrupted: false,
        quarantined: false,
        errorMessage: null,
      });
    }
    buckets = nextBuckets;
    snapshotCache = new Map();
  };

  const ensureBucket = (key: string): InternalProjectBucket => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = defaultBucket();
      buckets.set(key, bucket);
    }
    return bucket;
  };

  const persistBuckets = (nextBuckets: Map<string, InternalProjectBucket>): boolean => {
    const storage = getStorage();
    if (!storage) return true;
    const serializedProjects = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of nextBuckets.entries()) {
      if (v.quarantined && v.corrupted) {
        serializedProjects[k] = {
          __quarantined: true,
          raw: v.rawQuarantinedValue ?? null,
        };
      } else {
        serializedProjects[k] = {
          settings: v.settings,
          updatedAtIso: new Date().toISOString(),
        };
      }
    }
    try {
      const payload = JSON.stringify({
        schema: CIE_SCOPE_STORAGE_SCHEMA,
        version: CIE_SCOPE_STORAGE_VERSION,
        projects: serializedProjects,
      });
      storage.setItem(CIE_SCOPE_STORAGE_KEY, payload);
      return true;
    } catch {
      return false;
    }
  };

  const commitMutation = (
    projectId: string | undefined,
    mutator: (bucket: InternalProjectBucket) => { next: InternalProjectBucket; changed: boolean },
    successMessage: string,
  ): CieStoreMutationResult => {
    // Always complete hydrate before capturing rollback snapshot
    hydrateFromStorage();
    const key = buildCieProjectNamespaceKey(projectId);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevGlobalCorrupt = readOnlyCacheCorrupted;
    const prevGlobalMsg = globalCorruptMessage;

    const current = cloneBucket(ensureBucket(key));
    const { next, changed } = mutator(current);
    if (!changed) {
      return { ok: true, message: "変更はありませんでした。" };
    }

    buckets.set(key, next);
    const ok = persistBuckets(buckets);
    if (!ok) {
      // 3-point rollback: in-memory buckets, history, snapshot cache (storage unchanged on throw)
      buckets = prevBuckets;
      readOnlyCacheCorrupted = prevGlobalCorrupt;
      globalCorruptMessage = prevGlobalMsg;
      const errBucket = ensureBucket(key);
      errBucket.errorMessage = "設定の保存に失敗したため変更を取り消しました。";
      emit();
      return { ok: false, message: "設定の保存に失敗したため変更を取り消しました。" };
    }

    // Saving a clean value resolves this project's quarantine flag
    if (readOnlyCacheCorrupted) {
      readOnlyCacheCorrupted = false;
      globalCorruptMessage = null;
    }
    emit();
    return { ok: true, message: successMessage };
  };

  const getState = (projectId?: string): CieProjectScopeState => {
    hydrateFromStorage();
    const key = buildCieProjectNamespaceKey(projectId);
    const cached = snapshotCache.get(key);
    if (cached) return cached;

    const bucket = buckets.get(key);
    const state: CieProjectScopeState = bucket
      ? {
          projectId: key,
          settings: bucket.settings,
          past: bucket.past,
          future: bucket.future,
          corrupted: bucket.corrupted || readOnlyCacheCorrupted,
          quarantined: bucket.quarantined,
          errorMessage: bucket.errorMessage ?? globalCorruptMessage,
        }
      : {
          projectId: key,
          settings: DEFAULT_CIE_SCOPE_SETTINGS,
          past: [],
          future: [],
          corrupted: readOnlyCacheCorrupted,
          quarantined: false,
          errorMessage: globalCorruptMessage,
        };
    snapshotCache.set(key, state);
    return state;
  };

  const pushHistorySetting = (
    bucket: InternalProjectBucket,
    nextSettings: CieScopeSettings,
  ): { next: InternalProjectBucket; changed: boolean } => {
    if (areSettingsEqual(bucket.settings, nextSettings)) {
      return { next: bucket, changed: false };
    }
    const nextPast = [...bucket.past, { ...bucket.settings }];
    if (nextPast.length > MAX_CIE_SCOPE_HISTORY) {
      nextPast.splice(0, nextPast.length - MAX_CIE_SCOPE_HISTORY);
    }
    return {
      changed: true,
      next: {
        settings: { ...nextSettings },
        past: nextPast,
        future: [],
        corrupted: false,
        quarantined: false,
        errorMessage: null,
      },
    };
  };

  return {
    getState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrateFromStorage,
    updateSettings(projectId, patch) {
      let rejected = false;
      const result = commitMutation(
        projectId,
        (bucket) => {
          const merged: CieScopeSettings = {
            ...bucket.settings,
            ...patch,
          };
          const validated = validateCieSettingsObject(merged);
          if (!validated) {
            rejected = true;
            return { next: bucket, changed: false };
          }
          return pushHistorySetting(bucket, validated);
        },
        "検品設定を更新しました。",
      );
      if (rejected) {
        return { ok: false, message: "検品設定が不正なため更新できませんでした。" };
      }
      return result;
    },
    replaceSettings(projectId, nextSettings) {
      const validated = validateCieSettingsObject(nextSettings);
      if (!validated) {
        return { ok: false, message: "検品設定が不正なため適用できませんでした。" };
      }
      return commitMutation(
        projectId,
        (bucket) => pushHistorySetting(bucket, validated),
        "検品設定を適用しました。",
      );
    },
    applyPreset(projectId, presetId) {
      const preset = getCieScopePreset(presetId);
      return commitMutation(
        projectId,
        (bucket) => pushHistorySetting(bucket, preset.settings),
        `プリセット「${preset.label}」を適用しました。`,
      );
    },
    undo(projectId) {
      return commitMutation(
        projectId,
        (bucket) => {
          if (bucket.past.length === 0) return { next: bucket, changed: false };
          const prev = bucket.past[bucket.past.length - 1];
          const nextPast = bucket.past.slice(0, -1);
          const nextFuture = [{ ...bucket.settings }, ...bucket.future].slice(
            0,
            MAX_CIE_SCOPE_HISTORY,
          );
          return {
            changed: true,
            next: {
              ...bucket,
              settings: { ...prev },
              past: nextPast,
              future: nextFuture,
              errorMessage: null,
            },
          };
        },
        "検品設定をひとつ戻しました。",
      );
    },
    redo(projectId) {
      return commitMutation(
        projectId,
        (bucket) => {
          if (bucket.future.length === 0) return { next: bucket, changed: false };
          const nxt = bucket.future[0];
          const nextFuture = bucket.future.slice(1);
          const nextPast = [...bucket.past, { ...bucket.settings }].slice(-MAX_CIE_SCOPE_HISTORY);
          return {
            changed: true,
            next: {
              ...bucket,
              settings: { ...nxt },
              past: nextPast,
              future: nextFuture,
              errorMessage: null,
            },
          };
        },
        "検品設定をやり直しました。",
      );
    },
    clearError(projectId) {
      const key = buildCieProjectNamespaceKey(projectId);
      const bucket = buckets.get(key);
      if (bucket?.errorMessage) {
        bucket.errorMessage = null;
        emit();
      }
    },
  };
}

export const defaultCieFalseColorStore = createCieFalseColorStore();
