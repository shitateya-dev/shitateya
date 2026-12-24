import {
  DEFAULT_HDR_TONE_MAPPING_SETTINGS,
  HDR_STORAGE_JSON_LIMITS,
  HDR_TARGET_SPECS,
  type HdrScenePresetId,
  type HdrTargetSpecId,
  type HdrToneMappingSettings,
  MAX_HDR_STORAGE_BYTES,
  parseStrictHdrJson,
  utf8ByteLength,
  validateHdrSettingsObject,
} from "./hdrToneMappingEngine";

export const HDR_STORAGE_KEY = "shitateya.hdrToneMapping.v1";
export const HDR_QUARANTINE_STORAGE_KEY = "shitateya.hdrToneMapping.quarantine.v1";
export const HDR_STORAGE_SCHEMA = "shitateya.hdr-tone-mapping-storage";
export const HDR_STORAGE_VERSION = 1;
export const MAX_HDR_HISTORY = 50;

export interface HdrProjectState {
  readonly projectId: string;
  readonly settings: HdrToneMappingSettings;
  readonly past: readonly HdrToneMappingSettings[];
  readonly future: readonly HdrToneMappingSettings[];
  readonly corrupted: boolean;
  readonly quarantined: boolean;
  readonly lastError: string | null;
  readonly errorMessage: string | null;
}

export interface HdrStoreMutationResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface HdrStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
}

interface InternalProjectBucket {
  settings: HdrToneMappingSettings;
  past: HdrToneMappingSettings[];
  future: HdrToneMappingSettings[];
  corrupted: boolean;
  quarantined: boolean;
  rawQuarantinedValue?: unknown;
  lastError: string | null;
}

export function buildHdrProjectNamespaceKey(rawProjectId?: string): string {
  const trimmed = typeof rawProjectId === "string" ? rawProjectId.trim() : "";
  const safeId = trimmed.length > 0 ? trimmed : "default";
  return `p_${encodeURIComponent(safeId)}`;
}

function areSettingsEqual(a: HdrToneMappingSettings, b: HdrToneMappingSettings): boolean {
  return (
    a.sceneId === b.sceneId &&
    a.targetSpec === b.targetSpec &&
    a.masteringPeakNits === b.masteringPeakNits &&
    a.targetPeakNits === b.targetPeakNits &&
    a.applyToneMapping === b.applyToneMapping &&
    a.kneeStartBias === b.kneeStartBias &&
    a.trimLift === b.trimLift &&
    a.trimGamma === b.trimGamma &&
    a.trimGain === b.trimGain &&
    a.trimSaturation === b.trimSaturation &&
    a.chromaPreserve === b.chromaPreserve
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
    lastError: bucket.lastError,
  };
}

function defaultBucket(): InternalProjectBucket {
  return {
    settings: { ...DEFAULT_HDR_TONE_MAPPING_SETTINGS },
    past: [],
    future: [],
    corrupted: false,
    quarantined: false,
    lastError: null,
  };
}

function cloneBucketsMap(
  map: Map<string, InternalProjectBucket>,
): Map<string, InternalProjectBucket> {
  const next = new Map<string, InternalProjectBucket>();
  for (const [k, v] of map.entries()) next.set(k, cloneBucket(v));
  return next;
}

function resolveDefaultStorage(): HdrStorageLike | null {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // ignore storage access restrictions
  }
  return null;
}

export interface HdrToneMappingStore {
  getState: (projectId?: string) => HdrProjectState;
  subscribe: (listener: () => void) => () => void;
  hydrateFromStorage: () => void;
  updateSettings: (
    projectId: string | undefined,
    patch: Partial<HdrToneMappingSettings>,
  ) => HdrStoreMutationResult;
  replaceSettings: (
    projectId: string | undefined,
    nextSettings: HdrToneMappingSettings,
  ) => HdrStoreMutationResult;
  applyScene: (projectId: string | undefined, sceneId: HdrScenePresetId) => HdrStoreMutationResult;
  applyTargetSpec: (
    projectId: string | undefined,
    targetSpec: HdrTargetSpecId,
  ) => HdrStoreMutationResult;
  undo: (projectId?: string) => HdrStoreMutationResult;
  redo: (projectId?: string) => HdrStoreMutationResult;
  clearProjectQuarantine: (projectId?: string) => HdrStoreMutationResult;
  clearTopLevelCorruption: () => HdrStoreMutationResult;
  clearError: (projectId?: string) => void;
}

export function createHdrToneMappingStore(
  storageOverride?: HdrStorageLike | null,
): HdrToneMappingStore {
  let buckets = new Map<string, InternalProjectBucket>();
  let snapshotCache = new Map<string, HdrProjectState>();
  let rawCache: string | null = null;
  let hydrated = false;
  let topLevelCorrupted = false;
  let lastError: string | null = null;
  const listeners = new Set<() => void>();

  const getStorage = (): HdrStorageLike | null =>
    storageOverride !== undefined ? storageOverride : resolveDefaultStorage();

  const emit = () => {
    snapshotCache = new Map();
    for (const listener of [...listeners]) listener();
  };

  // Non-destructive hydration of BOTH normal and quarantine keys (ZERO setItem/removeItem)
  const hydrateFromStorage = () => {
    if (hydrated) return;
    const storage = getStorage();
    if (!storage) return;

    let rawMain: string | null = null;
    let rawQuar: string | null = null;
    try {
      rawMain = storage.getItem(HDR_STORAGE_KEY);
      rawQuar = storage.getItem(HDR_QUARANTINE_STORAGE_KEY);
    } catch {
      hydrated = true;
      topLevelCorrupted = true;
      lastError = "保存領域の読み込みに失敗しました。";
      rawCache = null;
      snapshotCache = new Map();
      return;
    }

    hydrated = true;
    rawCache = rawMain;
    if (rawMain === null && rawQuar === null) return;

    const nextBuckets = new Map<string, InternalProjectBucket>();

    const parseEnvelope = (
      raw: string,
    ): { ok: true; projects: Record<string, unknown> } | { ok: false; error: string } => {
      const parsed = parseStrictHdrJson(raw, HDR_STORAGE_JSON_LIMITS, {
        rejectReservedKeys: false,
      });
      if (
        !parsed.ok ||
        !parsed.value ||
        typeof parsed.value !== "object" ||
        Array.isArray(parsed.value)
      ) {
        return {
          ok: false,
          error: parsed.error ?? "保存データが破損しているため既定値で安全保護中です。",
        };
      }
      const root = parsed.value as Record<string, unknown>;
      const schema = Object.hasOwn(root, "schema") ? root.schema : undefined;
      const version = Object.hasOwn(root, "version") ? root.version : undefined;
      const projectsRaw = Object.hasOwn(root, "projects") ? root.projects : undefined;
      const rootKeys = Object.keys(root);
      const hasUnknownRootKey = rootKeys.some(
        (k) => k !== "schema" && k !== "version" && k !== "projects",
      );
      if (
        hasUnknownRootKey ||
        schema !== HDR_STORAGE_SCHEMA ||
        version !== HDR_STORAGE_VERSION ||
        !projectsRaw ||
        typeof projectsRaw !== "object" ||
        Array.isArray(projectsRaw)
      ) {
        return {
          ok: false,
          error: "保存形式が未知または破損しているため既定値で安全保護中です。",
        };
      }
      return { ok: true, projects: projectsRaw as Record<string, unknown> };
    };

    const loadEntries = (projects: Record<string, unknown>, forceQuarantine: boolean) => {
      for (const key of Object.keys(projects)) {
        const entry = projects[key];
        if (forceQuarantine) {
          const entryRec =
            entry && typeof entry === "object" && !Array.isArray(entry)
              ? (entry as Record<string, unknown>)
              : null;
          nextBuckets.set(key, {
            ...defaultBucket(),
            corrupted: true,
            quarantined: true,
            rawQuarantinedValue:
              entryRec && Object.hasOwn(entryRec, "raw") ? entryRec.raw : (entry ?? null),
            lastError: "この作品の保存データは隔離中です（解除確認後に復旧可）。",
          });
          continue;
        }
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          nextBuckets.set(key, {
            ...defaultBucket(),
            corrupted: true,
            quarantined: true,
            rawQuarantinedValue: entry,
            lastError: "この作品の保存データが破損しているため隔離しました。",
          });
          continue;
        }
        const entryRec = entry as Record<string, unknown>;
        if (Object.hasOwn(entryRec, "__quarantined") && entryRec.__quarantined === true) {
          nextBuckets.set(key, {
            ...defaultBucket(),
            corrupted: true,
            quarantined: true,
            rawQuarantinedValue: Object.hasOwn(entryRec, "raw") ? entryRec.raw : null,
            lastError: "この作品の保存データは隔離中です（解除確認後に復旧可）。",
          });
          continue;
        }
        const settingsRaw = Object.hasOwn(entryRec, "settings") ? entryRec.settings : undefined;
        const validated = validateHdrSettingsObject(settingsRaw);
        if (!validated) {
          nextBuckets.set(key, {
            ...defaultBucket(),
            corrupted: true,
            quarantined: true,
            rawQuarantinedValue: entryRec,
            lastError: "この作品の HDR 設定が不正なため隔離し、既定値で保護しました。",
          });
          continue;
        }
        nextBuckets.set(key, {
          settings: validated,
          past: [],
          future: [],
          corrupted: false,
          quarantined: false,
          lastError: null,
        });
      }
    };

    if (rawMain !== null) {
      const mainEnv = parseEnvelope(rawMain);
      if (!mainEnv.ok) {
        topLevelCorrupted = true;
        lastError = mainEnv.error;
        snapshotCache = new Map();
        return;
      }
      loadEntries(mainEnv.projects, false);
    }

    if (rawQuar !== null) {
      const quarEnv = parseEnvelope(rawQuar);
      if (!quarEnv.ok) {
        topLevelCorrupted = true;
        lastError = quarEnv.error;
        snapshotCache = new Map();
        return;
      }
      loadEntries(quarEnv.projects, true);
    }

    buckets = nextBuckets;
    snapshotCache = new Map();
  };

  const serializeEnvelopes = (
    nextBuckets: Map<string, InternalProjectBucket>,
  ): { mainPayload: string; quarantinePayload: string | null } => {
    const cleanProjects = Object.create(null) as Record<string, unknown>;
    const quarantinedProjects = Object.create(null) as Record<string, unknown>;
    let hasQuarantined = false;

    for (const [k, v] of nextBuckets.entries()) {
      if (v.quarantined && v.corrupted) {
        hasQuarantined = true;
        quarantinedProjects[k] = {
          __quarantined: true,
          raw: v.rawQuarantinedValue ?? null,
        };
      } else {
        cleanProjects[k] = {
          settings: { ...v.settings },
          updatedAtIso: new Date().toISOString(),
        };
      }
    }

    const mainPayload = JSON.stringify({
      schema: HDR_STORAGE_SCHEMA,
      version: HDR_STORAGE_VERSION,
      projects: cleanProjects,
    });
    const quarantinePayload = hasQuarantined
      ? JSON.stringify({
          schema: HDR_STORAGE_SCHEMA,
          version: HDR_STORAGE_VERSION,
          projects: quarantinedProjects,
        })
      : null;

    return { mainPayload, quarantinePayload };
  };

  const writeWithVerify = (
    storage: HdrStorageLike,
    mainPayload: string,
    quarantinePayload: string | null,
  ): { ok: boolean; error?: string } => {
    if (utf8ByteLength(mainPayload) > MAX_HDR_STORAGE_BYTES) {
      return { ok: false, error: "保存容量上限（4 MiB）を超過しているため保存できません。" };
    }
    if (quarantinePayload !== null && utf8ByteLength(quarantinePayload) > MAX_HDR_STORAGE_BYTES) {
      return { ok: false, error: "隔離保存容量上限（4 MiB）を超過しています。" };
    }

    let prevQuarRaw: string | null = null;
    try {
      prevQuarRaw = storage.getItem(HDR_QUARANTINE_STORAGE_KEY);
    } catch {
      return { ok: false, error: "隔離領域の参照に失敗したため保存を取り消しました。" };
    }

    const restoreQuarantineBestEffort = () => {
      try {
        if (prevQuarRaw === null) {
          storage.removeItem?.(HDR_QUARANTINE_STORAGE_KEY);
        } else {
          storage.setItem(HDR_QUARANTINE_STORAGE_KEY, prevQuarRaw);
        }
      } catch {
        // best-effort rollback
      }
    };

    try {
      // Write quarantine key FIRST so a partial write never drops quarantined records
      if (quarantinePayload !== null) {
        storage.setItem(HDR_QUARANTINE_STORAGE_KEY, quarantinePayload);
        if (storage.getItem(HDR_QUARANTINE_STORAGE_KEY) !== quarantinePayload) {
          restoreQuarantineBestEffort();
          return {
            ok: false,
            error: "隔離領域の整合性確認（リードバック）に失敗したため取り消しました。",
          };
        }
      } else if (prevQuarRaw !== null) {
        if (typeof storage.removeItem === "function") {
          storage.removeItem(HDR_QUARANTINE_STORAGE_KEY);
          if (storage.getItem(HDR_QUARANTINE_STORAGE_KEY) !== null) {
            restoreQuarantineBestEffort();
            return {
              ok: false,
              error: "隔離領域のクリア確認に失敗したため取り消しました。",
            };
          }
        } else {
          const emptyQuar = JSON.stringify({
            schema: HDR_STORAGE_SCHEMA,
            version: HDR_STORAGE_VERSION,
            projects: Object.create(null),
          });
          storage.setItem(HDR_QUARANTINE_STORAGE_KEY, emptyQuar);
          if (storage.getItem(HDR_QUARANTINE_STORAGE_KEY) !== emptyQuar) {
            restoreQuarantineBestEffort();
            return {
              ok: false,
              error: "隔離領域のクリア確認に失敗したため取り消しました。",
            };
          }
        }
      }

      storage.setItem(HDR_STORAGE_KEY, mainPayload);
      if (storage.getItem(HDR_STORAGE_KEY) !== mainPayload) {
        restoreQuarantineBestEffort();
        return {
          ok: false,
          error: "保存結果の整合性確認（リードバック）に失敗したため取り消しました。",
        };
      }
      return { ok: true };
    } catch {
      restoreQuarantineBestEffort();
      return { ok: false, error: "設定の保存に失敗したため変更を取り消しました。" };
    }
  };

  const rollback3Points = (
    prevBuckets: Map<string, InternalProjectBucket>,
    prevTopLevelCorrupted: boolean,
    prevLastError: string | null,
    prevRawCache: string | null,
  ) => {
    buckets = prevBuckets;
    topLevelCorrupted = prevTopLevelCorrupted;
    lastError = prevLastError;
    rawCache = prevRawCache;
    snapshotCache = new Map();
    emit();
  };

  const commitMutation = (
    projectId: string | undefined,
    mutator: (bucket: InternalProjectBucket) => { next: InternalProjectBucket; changed: boolean },
    successMessage: string,
  ): HdrStoreMutationResult => {
    hydrateFromStorage();
    const key = buildHdrProjectNamespaceKey(projectId);
    if (topLevelCorrupted) {
      return {
        ok: false,
        message: "保存データ破損のため編集を保護中です。破損解除後に操作してください。",
      };
    }

    const storage = getStorage();
    if (!hydrated && storage) {
      return { ok: false, message: "保存領域の初期化前のため変更を保留しました。" };
    }

    const existing = buckets.get(key);
    if (existing?.quarantined && existing.corrupted) {
      return {
        ok: false,
        message: "この作品は隔離中です。先に隔離解除を確認してください。",
      };
    }

    // Capture full 3-point rollback snapshot
    const prevBuckets = cloneBucketsMap(buckets);
    const prevTopLevelCorrupted = topLevelCorrupted;
    const prevLastError = lastError;
    const prevRawCache = rawCache;

    const current = cloneBucket(buckets.get(key) ?? defaultBucket());
    const { next, changed } = mutator(current);
    if (!changed) {
      return { ok: true, message: "変更はありませんでした。" };
    }

    buckets.set(key, next);
    if (storage) {
      const { mainPayload, quarantinePayload } = serializeEnvelopes(buckets);
      const written = writeWithVerify(storage, mainPayload, quarantinePayload);
      if (!written.ok) {
        rollback3Points(prevBuckets, prevTopLevelCorrupted, prevLastError, prevRawCache);
        return {
          ok: false,
          message: written.error ?? "設定の保存に失敗したため変更を取り消しました。",
        };
      }
      rawCache = mainPayload;
    }

    lastError = null;
    emit();
    return { ok: true, message: successMessage };
  };

  const pushHistorySetting = (
    bucket: InternalProjectBucket,
    nextSettings: HdrToneMappingSettings,
  ): { next: InternalProjectBucket; changed: boolean } => {
    if (areSettingsEqual(bucket.settings, nextSettings)) {
      return { next: bucket, changed: false };
    }
    const nextPast = [...bucket.past, { ...bucket.settings }];
    if (nextPast.length > MAX_HDR_HISTORY) {
      nextPast.splice(0, nextPast.length - MAX_HDR_HISTORY);
    }
    return {
      changed: true,
      next: {
        settings: { ...nextSettings },
        past: nextPast,
        future: [],
        corrupted: false,
        quarantined: false,
        lastError: null,
      },
    };
  };

  const getState = (projectId?: string): HdrProjectState => {
    hydrateFromStorage();
    const key = buildHdrProjectNamespaceKey(projectId);
    const cached = snapshotCache.get(key);
    if (cached) return cached;

    const bucket = buckets.get(key);
    const combinedError = bucket?.lastError ?? lastError;
    const state: HdrProjectState = bucket
      ? {
          projectId: key,
          settings: bucket.settings,
          past: bucket.past,
          future: bucket.future,
          corrupted: bucket.corrupted || topLevelCorrupted,
          quarantined: bucket.quarantined,
          lastError: combinedError,
          errorMessage: combinedError,
        }
      : {
          projectId: key,
          settings: DEFAULT_HDR_TONE_MAPPING_SETTINGS,
          past: [],
          future: [],
          corrupted: topLevelCorrupted,
          quarantined: false,
          lastError,
          errorMessage: lastError,
        };
    snapshotCache.set(key, state);
    return state;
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
          const merged = {
            ...bucket.settings,
            ...patch,
          };
          const validated = validateHdrSettingsObject(merged);
          if (!validated) {
            rejected = true;
            return { next: bucket, changed: false };
          }
          return pushHistorySetting(bucket, validated);
        },
        "HDR トーンマップ設定を更新しました。",
      );
      if (rejected) {
        return { ok: false, message: "HDR 設定値が範囲外または不正なため更新できませんでした。" };
      }
      return result;
    },
    replaceSettings(projectId, nextSettings) {
      const validated = validateHdrSettingsObject(nextSettings);
      if (!validated) {
        return { ok: false, message: "HDR 設定が不正なため適用できませんでした。" };
      }
      return commitMutation(
        projectId,
        (bucket) => pushHistorySetting(bucket, validated),
        "HDR トーンマップ設定を適用しました。",
      );
    },
    applyScene(projectId, sceneId) {
      return commitMutation(
        projectId,
        (bucket) => {
          const nextSettings = validateHdrSettingsObject({ ...bucket.settings, sceneId });
          if (!nextSettings) return { next: bucket, changed: false };
          return pushHistorySetting(bucket, nextSettings);
        },
        "シーン見本を切り替えました。",
      );
    },
    applyTargetSpec(projectId, targetSpec) {
      const spec = Object.hasOwn(HDR_TARGET_SPECS, targetSpec)
        ? HDR_TARGET_SPECS[targetSpec]
        : null;
      if (!spec) {
        return { ok: false, message: "未知の配信規格です。" };
      }
      return commitMutation(
        projectId,
        (bucket) => {
          const nextSettings = validateHdrSettingsObject({
            ...bucket.settings,
            targetSpec,
            targetPeakNits: spec.defaultPeakNits,
          });
          if (!nextSettings) return { next: bucket, changed: false };
          return pushHistorySetting(bucket, nextSettings);
        },
        `配信規格「${spec.label}」を適用しました。`,
      );
    },
    undo(projectId) {
      return commitMutation(
        projectId,
        (bucket) => {
          if (bucket.past.length === 0) return { next: bucket, changed: false };
          const prev = bucket.past[bucket.past.length - 1];
          const nextPast = bucket.past.slice(0, -1);
          const nextFuture = [{ ...bucket.settings }, ...bucket.future].slice(0, MAX_HDR_HISTORY);
          return {
            changed: true,
            next: {
              ...bucket,
              settings: { ...prev },
              past: nextPast,
              future: nextFuture,
              lastError: null,
            },
          };
        },
        "HDR 設定をひとつ戻しました。",
      );
    },
    redo(projectId) {
      return commitMutation(
        projectId,
        (bucket) => {
          if (bucket.future.length === 0) return { next: bucket, changed: false };
          const nxt = bucket.future[0];
          const nextFuture = bucket.future.slice(1);
          const nextPast = [...bucket.past, { ...bucket.settings }].slice(-MAX_HDR_HISTORY);
          return {
            changed: true,
            next: {
              ...bucket,
              settings: { ...nxt },
              past: nextPast,
              future: nextFuture,
              lastError: null,
            },
          };
        },
        "HDR 設定をやり直しました。",
      );
    },
    clearProjectQuarantine(projectId) {
      hydrateFromStorage();
      const key = buildHdrProjectNamespaceKey(projectId);
      const prevBuckets = cloneBucketsMap(buckets);
      const prevTopLevelCorrupted = topLevelCorrupted;
      const prevLastError = lastError;
      const prevRawCache = rawCache;

      buckets.set(key, defaultBucket());
      const storage = getStorage();
      if (storage) {
        const { mainPayload, quarantinePayload } = serializeEnvelopes(buckets);
        const written = writeWithVerify(storage, mainPayload, quarantinePayload);
        if (!written.ok) {
          rollback3Points(prevBuckets, prevTopLevelCorrupted, prevLastError, prevRawCache);
          return {
            ok: false,
            message: written.error ?? "隔離解除の保存に失敗したため元に戻しました。",
          };
        }
        rawCache = mainPayload;
      }

      emit();
      return { ok: true, message: "作品の隔離状態を解除し、既定値で復旧しました。" };
    },
    clearTopLevelCorruption() {
      hydrateFromStorage();
      const prevBuckets = cloneBucketsMap(buckets);
      const prevTopLevelCorrupted = topLevelCorrupted;
      const prevLastError = lastError;
      const prevRawCache = rawCache;

      topLevelCorrupted = false;
      lastError = null;
      const nextBuckets = new Map<string, InternalProjectBucket>();
      for (const [k, v] of buckets.entries()) {
        if (!v.corrupted && !v.quarantined) {
          nextBuckets.set(k, cloneBucket(v));
        }
      }
      buckets = nextBuckets;

      const storage = getStorage();
      if (storage) {
        const { mainPayload, quarantinePayload } = serializeEnvelopes(buckets);
        const written = writeWithVerify(storage, mainPayload, quarantinePayload);
        if (!written.ok) {
          rollback3Points(prevBuckets, prevTopLevelCorrupted, prevLastError, prevRawCache);
          return {
            ok: false,
            message: written.error ?? "破損解除の保存に失敗したため元に戻しました。",
          };
        }
        rawCache = mainPayload;
      }

      emit();
      return { ok: true, message: "破損した保存データを初期化し、安全に復旧しました。" };
    },
    clearError(projectId) {
      const key = buildHdrProjectNamespaceKey(projectId);
      const bucket = buckets.get(key);
      if (bucket?.lastError) {
        bucket.lastError = null;
        emit();
      }
    },
  };
}

export const defaultHdrToneMappingStore = createHdrToneMappingStore();
