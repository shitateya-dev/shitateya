import { useSyncExternalStore } from "react";
import {
  CEL_LIGHTTABLE_STORAGE_KEY,
  CEL_LIGHTTABLE_STORE_SCHEMA,
  CEL_LIGHTTABLE_STORE_VERSION,
  computeArcSnap,
  createDefaultLightTableProjectData,
  createDefaultOnionSkinSettings,
  hasControlChars,
  hasLoneSurrogate,
  importLightTablePackJson,
  type LightTablePin,
  type LightTableProjectData,
  MAX_LT_FLIPBOOK_FPS,
  MAX_LT_LABEL_LEN,
  MAX_LT_OFFSET,
  MAX_LT_ONION_RANGE,
  MAX_LT_OPACITY,
  MAX_LT_PIN_OPACITY,
  MAX_LT_PINS,
  MAX_LT_ROTATION,
  MAX_LT_SCALE,
  MIN_LT_FLIPBOOK_FPS,
  MIN_LT_OFFSET,
  MIN_LT_ONION_RANGE,
  MIN_LT_OPACITY,
  MIN_LT_PIN_OPACITY,
  MIN_LT_ROTATION,
  MIN_LT_SCALE,
  normalizeLightTableProjectId,
  type OnionSkinSettings,
  type PinTintRole,
  STORAGE_SCAN_LIMITS,
  scanStorageEnvelopeSafety,
  utf8ByteLength,
} from "./celLightTableEngine";

export const MAX_LT_HISTORY = 50;

export interface LightTableStoreSnapshot {
  readonly projectId: string;
  readonly settings: OnionSkinSettings;
  readonly pins: readonly LightTablePin[];
  readonly selectedPinId: string | null;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly loadCorrupted: boolean;
  readonly envelopeCorrupted: boolean;
  readonly corruptionNotice: string | null;
}

export interface LightTableActionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly summary?: string;
  readonly pinId?: string;
  readonly protectedCount?: number;
  readonly changedCount?: number;
}

interface ProjectHistoryEntry {
  readonly settings: OnionSkinSettings;
  readonly pins: LightTablePin[];
  readonly selectedPinId: string | null;
}

interface ProjectBucket {
  data: LightTableProjectData;
  undoStack: ProjectHistoryEntry[];
  redoStack: ProjectHistoryEntry[];
  loadCorrupted: boolean;
  corruptionNotice: string | null;
  knownGoodRaw: string | null;
  idSeq: number;
}

function getStorage(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function clonePin(pin: LightTablePin): LightTablePin {
  return { ...pin };
}

function cloneProjectData(data: LightTableProjectData): LightTableProjectData {
  return {
    settings: { ...data.settings },
    pins: data.pins.map(clonePin),
    selectedPinId: data.selectedPinId,
  };
}

function cloneBucket(b: ProjectBucket): ProjectBucket {
  return {
    data: cloneProjectData(b.data),
    undoStack: b.undoStack.map((e) => ({
      settings: { ...e.settings },
      pins: e.pins.map(clonePin),
      selectedPinId: e.selectedPinId,
    })),
    redoStack: b.redoStack.map((e) => ({
      settings: { ...e.settings },
      pins: e.pins.map(clonePin),
      selectedPinId: e.selectedPinId,
    })),
    loadCorrupted: b.loadCorrupted,
    corruptionNotice: b.corruptionNotice,
    knownGoodRaw: b.knownGoodRaw,
    idSeq: b.idSeq,
  };
}

function createEmptyBucket(): ProjectBucket {
  return {
    data: createDefaultLightTableProjectData(),
    undoStack: [],
    redoStack: [],
    loadCorrupted: false,
    corruptionNotice: null,
    knownGoodRaw: null,
    idSeq: 1,
  };
}

function makeSnapshot(projectId: string, bucket: ProjectBucket): LightTableStoreSnapshot {
  const effectiveCorrupted = envelopeCorrupted || bucket.loadCorrupted;
  const effectiveNotice = envelopeCorrupted
    ? envelopeNotice
    : bucket.loadCorrupted
      ? bucket.corruptionNotice
      : null;
  return {
    projectId,
    settings: bucket.data.settings,
    pins: bucket.data.pins,
    selectedPinId: bucket.data.selectedPinId,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    loadCorrupted: effectiveCorrupted,
    envelopeCorrupted,
    corruptionNotice: effectiveNotice,
  };
}

let hydrated = false;
let envelopeCorrupted = false;
let envelopeNotice: string | null = null;
let buckets = new Map<string, ProjectBucket>();
let readOnlyCacheCorrupted: {
  raw: string | null;
  envelopeCorrupted: boolean;
  envelopeNotice: string | null;
  corruptedProjects: Map<string, string>;
} | null = null;
const snapshotCache = new Map<string, LightTableStoreSnapshot>();
const listeners = new Set<() => void>();

function emit(): void {
  snapshotCache.clear();
  for (const listener of listeners) {
    listener();
  }
}

function hydrateFromStorage(): void {
  if (hydrated) return;
  hydrated = true;
  const storage = getStorage();
  if (!storage) return;

  let raw: string | null = null;
  try {
    raw = storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY);
  } catch {
    envelopeCorrupted = true;
    envelopeNotice =
      "ライトテーブル保存領域の読み取りに失敗しました。初期状態に戻すか有効な JSON を読み込んでください。";
    readOnlyCacheCorrupted = {
      raw: null,
      envelopeCorrupted: true,
      envelopeNotice,
      corruptedProjects: new Map(),
    };
    return;
  }

  if (raw === null) return;

  const scan = scanStorageEnvelopeSafety(raw);
  if (!scan.envelopeOk) {
    envelopeCorrupted = true;
    envelopeNotice =
      "保存されたライトテーブルデータが破損しています。元データ保護のため編集をロックしています。「初期状態に戻す」または有効な JSON 読込で復旧してください。";
    readOnlyCacheCorrupted = {
      raw,
      envelopeCorrupted: true,
      envelopeNotice,
      corruptedProjects: new Map(),
    };
    return;
  }

  const corruptedProjects = new Map<string, string>();
  const nextBuckets = new Map<string, ProjectBucket>();
  for (const [pKey, info] of scan.projects.entries()) {
    const b = createEmptyBucket();
    if (info.valid && info.data) {
      b.data = cloneProjectData(info.data);
      b.knownGoodRaw = info.rawSlice;
    } else {
      b.loadCorrupted = true;
      b.corruptionNotice =
        "この作品のライトテーブル保存データが破損しています。他作品保護のためこの作品のみ隔離しました。「初期状態に戻す」または有効な JSON 読込で復旧してください。";
      corruptedProjects.set(pKey, b.corruptionNotice);
    }
    nextBuckets.set(pKey, b);
  }
  buckets = nextBuckets;
  if (corruptedProjects.size > 0) {
    readOnlyCacheCorrupted = {
      raw,
      envelopeCorrupted: false,
      envelopeNotice: null,
      corruptedProjects,
    };
  } else {
    readOnlyCacheCorrupted = null;
  }
}

function serializeEnvelopeFromMap(map: Map<string, ProjectBucket>): string {
  const projectsObj: Record<string, unknown> = Object.create(null);
  for (const [pKey, bucket] of map.entries()) {
    if (bucket.loadCorrupted) {
      // Keep clean siblings only; never silently overwrite corrupted slots during sibling writes.
      continue;
    }
    if (bucket.knownGoodRaw !== null && bucket.data === undefined) continue;
    projectsObj[pKey] = {
      settings: bucket.data.settings,
      pins: bucket.data.pins,
      selectedPinId: bucket.data.selectedPinId,
    };
  }
  return JSON.stringify({
    schema: CEL_LIGHTTABLE_STORE_SCHEMA,
    version: CEL_LIGHTTABLE_STORE_VERSION,
    projects: projectsObj,
  });
}

function ensureCleanRawEnvelopeForSiblingWrite(
  targetProjectId: string,
  prevRaw: string | null,
  map: Map<string, ProjectBucket>,
): string {
  // If no sibling is corrupted, serialize cleanly from memory buckets.
  let hasOtherCorrupted = false;
  for (const [k, b] of map.entries()) {
    if (k !== targetProjectId && b.loadCorrupted) {
      hasOtherCorrupted = true;
      break;
    }
  }
  if (!hasOtherCorrupted || !prevRaw) {
    return serializeEnvelopeFromMap(map);
  }
  // Preserve raw JSON slice of sibling corrupted entries verbatim when possible.
  try {
    const parsed = JSON.parse(prevRaw) as {
      schema?: unknown;
      version?: unknown;
      projects?: Record<string, unknown>;
    };
    const nextProjects: Record<string, unknown> = Object.create(null);
    if (parsed.projects && typeof parsed.projects === "object") {
      for (const k of Object.keys(parsed.projects)) {
        const b = map.get(k);
        if (b?.loadCorrupted && k !== targetProjectId) {
          nextProjects[k] = parsed.projects[k];
        }
      }
    }
    for (const [k, b] of map.entries()) {
      if (!b.loadCorrupted) {
        nextProjects[k] = {
          settings: b.data.settings,
          pins: b.data.pins,
          selectedPinId: b.data.selectedPinId,
        };
      }
    }
    return JSON.stringify({
      schema: CEL_LIGHTTABLE_STORE_SCHEMA,
      version: CEL_LIGHTTABLE_STORE_VERSION,
      projects: nextProjects,
    });
  } catch {
    return serializeEnvelopeFromMap(map);
  }
}

function restoreRawStorage(storage: Storage | null, prevRaw: string | null): void {
  if (!storage) return;
  try {
    if (prevRaw === null) {
      storage.removeItem(CEL_LIGHTTABLE_STORAGE_KEY);
    } else {
      storage.setItem(CEL_LIGHTTABLE_STORAGE_KEY, prevRaw);
    }
  } catch {
    // Best-effort rollback; memory rollback already restored.
  }
}

function commitWithRollback(
  rawProjectId: string | null | undefined,
  options: {
    readonly allowWhenCorrupted?: boolean;
    readonly recordUndo: boolean;
    readonly isUndoRedo?: boolean;
    readonly clearAllEnvelope?: boolean;
  },
  applyFn: (draft: ProjectBucket) => LightTableActionResult,
): LightTableActionResult {
  // Always hydrate BEFORE capturing prevBuckets so unhydrated writes never clobber stored data.
  hydrateFromStorage();
  const projectId = normalizeLightTableProjectId(rawProjectId);
  const existing = buckets.get(projectId);

  if (!options.allowWhenCorrupted && (envelopeCorrupted || existing?.loadCorrupted)) {
    return {
      ok: false,
      error:
        "保存データが破損しているため変更を停止しました。「初期状態に戻す」または有効な JSON 読込で復旧してください。",
    };
  }

  const prevBuckets = new Map<string, ProjectBucket>();
  for (const [k, v] of buckets.entries()) prevBuckets.set(k, cloneBucket(v));
  const prevEnvelopeCorrupted = envelopeCorrupted;
  const prevEnvelopeNotice = envelopeNotice;
  const prevReadOnlyCache = readOnlyCacheCorrupted;

  const storage = getStorage();
  let prevRaw: string | null = null;
  if (storage) {
    try {
      prevRaw = storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY);
    } catch {
      return {
        ok: false,
        error: "保存領域の読み取りに失敗したため変更を中止しました。",
      };
    }
  }

  const workingBucket = existing ? cloneBucket(existing) : createEmptyBucket();
  const prevSnapshot: ProjectHistoryEntry = {
    settings: { ...workingBucket.data.settings },
    pins: workingBucket.data.pins.map(clonePin),
    selectedPinId: workingBucket.data.selectedPinId,
  };

  const result = applyFn(workingBucket);
  if (!result.ok) return result;

  if (options.recordUndo) {
    workingBucket.undoStack.push(prevSnapshot);
    if (workingBucket.undoStack.length > MAX_LT_HISTORY) {
      workingBucket.undoStack = workingBucket.undoStack.slice(
        workingBucket.undoStack.length - MAX_LT_HISTORY,
      );
    }
    workingBucket.redoStack = [];
  }

  if (options.allowWhenCorrupted) {
    workingBucket.loadCorrupted = false;
    workingBucket.corruptionNotice = null;
  }
  workingBucket.knownGoodRaw = JSON.stringify({
    settings: workingBucket.data.settings,
    pins: workingBucket.data.pins,
    selectedPinId: workingBucket.data.selectedPinId,
  });

  const nextBuckets = options.clearAllEnvelope
    ? new Map<string, ProjectBucket>()
    : new Map(buckets);
  nextBuckets.set(projectId, workingBucket);

  const payload = options.clearAllEnvelope
    ? serializeEnvelopeFromMap(nextBuckets)
    : ensureCleanRawEnvelopeForSiblingWrite(projectId, prevRaw, nextBuckets);

  if (utf8ByteLength(payload) > STORAGE_SCAN_LIMITS.maxBytes) {
    return {
      ok: false,
      error: "保存データの合算サイズが上限（4 MiB）を超えるため変更を中止しました。",
    };
  }

  const rollback = (msg: string): LightTableActionResult => {
    buckets = prevBuckets;
    envelopeCorrupted = prevEnvelopeCorrupted;
    envelopeNotice = prevEnvelopeNotice;
    readOnlyCacheCorrupted = prevReadOnlyCache;
    restoreRawStorage(storage, prevRaw);
    snapshotCache.clear();
    return { ok: false, error: msg };
  };

  if (storage) {
    try {
      storage.setItem(CEL_LIGHTTABLE_STORAGE_KEY, payload);
      const readBack = storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY);
      if (readBack !== payload) {
        return rollback("保存データの読み戻し照合に失敗したため、変更をロールバックしました。");
      }
    } catch {
      return rollback("保存領域への書き込みに失敗したため、変更をロールバックしました。");
    }
  }

  buckets = nextBuckets;
  if (options.clearAllEnvelope) {
    envelopeCorrupted = false;
    envelopeNotice = null;
    readOnlyCacheCorrupted = null;
  } else if (options.allowWhenCorrupted) {
    if (envelopeCorrupted) {
      envelopeCorrupted = false;
      envelopeNotice = null;
    }
    if (readOnlyCacheCorrupted) {
      const nextCorrupted = new Map(readOnlyCacheCorrupted.corruptedProjects);
      nextCorrupted.delete(projectId);
      readOnlyCacheCorrupted =
        nextCorrupted.size > 0
          ? {
              raw: payload,
              envelopeCorrupted: false,
              envelopeNotice: null,
              corruptedProjects: nextCorrupted,
            }
          : null;
    }
  }

  emit();
  return result;
}

function nextPinId(bucket: ProjectBucket): string {
  const used = new Set(bucket.data.pins.map((p) => p.pinId));
  let candidate = `pin_${bucket.idSeq}`;
  bucket.idSeq += 1;
  while (used.has(candidate)) {
    candidate = `pin_${bucket.idSeq}`;
    bucket.idSeq += 1;
  }
  return candidate;
}

export function subscribeCelLightTable(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * 読み取り専用スナップショット取得。内部 `buckets` を破壊変更しない。
 * 破損時も `readOnlyCacheCorrupted` により連続読取・StrictMode で安定して `loadCorrupted: true` を返す。
 */
export function getCelLightTableSnapshot(rawProjectId?: string | null): LightTableStoreSnapshot {
  const projectId = normalizeLightTableProjectId(rawProjectId);
  const cached = snapshotCache.get(projectId);
  if (cached) return cached;

  if (!hydrated) {
    const storage = getStorage();
    if (!storage) {
      const snap = makeSnapshot(projectId, createEmptyBucket());
      snapshotCache.set(projectId, snap);
      return snap;
    }
    let raw: string | null = null;
    try {
      raw = storage.getItem(CEL_LIGHTTABLE_STORAGE_KEY);
    } catch {
      const snap: LightTableStoreSnapshot = {
        projectId,
        settings: createDefaultOnionSkinSettings(),
        pins: [],
        selectedPinId: null,
        undoCount: 0,
        redoCount: 0,
        loadCorrupted: true,
        envelopeCorrupted: true,
        corruptionNotice:
          "ライトテーブル保存領域の読み取りに失敗しました。初期状態に戻すか有効な JSON を読み込んでください。",
      };
      snapshotCache.set(projectId, snap);
      return snap;
    }
    if (raw === null) {
      const snap = makeSnapshot(projectId, createEmptyBucket());
      snapshotCache.set(projectId, snap);
      return snap;
    }
    if (readOnlyCacheCorrupted && readOnlyCacheCorrupted.raw === raw) {
      const corrMsg = readOnlyCacheCorrupted.envelopeCorrupted
        ? readOnlyCacheCorrupted.envelopeNotice
        : (readOnlyCacheCorrupted.corruptedProjects.get(projectId) ?? null);
      if (readOnlyCacheCorrupted.envelopeCorrupted || corrMsg) {
        const snap: LightTableStoreSnapshot = {
          projectId,
          settings: createDefaultOnionSkinSettings(),
          pins: [],
          selectedPinId: null,
          undoCount: 0,
          redoCount: 0,
          loadCorrupted: true,
          envelopeCorrupted: readOnlyCacheCorrupted.envelopeCorrupted,
          corruptionNotice: corrMsg,
        };
        snapshotCache.set(projectId, snap);
        return snap;
      }
    }
    const scan = scanStorageEnvelopeSafety(raw);
    if (!scan.envelopeOk) {
      const notice =
        "保存されたライトテーブルデータが破損しています。元データ保護のため編集をロックしています。「初期状態に戻す」または有効な JSON 読込で復旧してください。";
      readOnlyCacheCorrupted = {
        raw,
        envelopeCorrupted: true,
        envelopeNotice: notice,
        corruptedProjects: new Map(),
      };
      const snap: LightTableStoreSnapshot = {
        projectId,
        settings: createDefaultOnionSkinSettings(),
        pins: [],
        selectedPinId: null,
        undoCount: 0,
        redoCount: 0,
        loadCorrupted: true,
        envelopeCorrupted: true,
        corruptionNotice: notice,
      };
      snapshotCache.set(projectId, snap);
      return snap;
    }
    const corruptedProjects = new Map<string, string>();
    for (const [k, info] of scan.projects.entries()) {
      if (!info.valid) {
        corruptedProjects.set(
          k,
          "この作品のライトテーブル保存データが破損しています。他作品保護のためこの作品のみ隔離しました。「初期状態に戻す」または有効な JSON 読込で復旧してください。",
        );
      }
    }
    if (corruptedProjects.size > 0) {
      readOnlyCacheCorrupted = {
        raw,
        envelopeCorrupted: false,
        envelopeNotice: null,
        corruptedProjects,
      };
    }
    const pScan = scan.projects.get(projectId);
    if (!pScan) {
      const snap = makeSnapshot(projectId, createEmptyBucket());
      snapshotCache.set(projectId, snap);
      return snap;
    }
    if (!pScan.valid || !pScan.data) {
      const snap: LightTableStoreSnapshot = {
        projectId,
        settings: createDefaultOnionSkinSettings(),
        pins: [],
        selectedPinId: null,
        undoCount: 0,
        redoCount: 0,
        loadCorrupted: true,
        envelopeCorrupted: false,
        corruptionNotice:
          corruptedProjects.get(projectId) ??
          "この作品のライトテーブル保存データが破損しています。",
      };
      snapshotCache.set(projectId, snap);
      return snap;
    }
    const snap: LightTableStoreSnapshot = {
      projectId,
      settings: pScan.data.settings,
      pins: pScan.data.pins,
      selectedPinId: pScan.data.selectedPinId,
      undoCount: 0,
      redoCount: 0,
      loadCorrupted: false,
      envelopeCorrupted: false,
      corruptionNotice: null,
    };
    snapshotCache.set(projectId, snap);
    return snap;
  }

  const bucket = buckets.get(projectId) ?? createEmptyBucket();
  const snap = makeSnapshot(projectId, bucket);
  snapshotCache.set(projectId, snap);
  return snap;
}

export function useCelLightTableState(rawProjectId?: string | null): LightTableStoreSnapshot {
  const projectId = normalizeLightTableProjectId(rawProjectId);
  return useSyncExternalStore(
    subscribeCelLightTable,
    () => getCelLightTableSnapshot(projectId),
    () => getCelLightTableSnapshot(projectId),
  );
}

function clampRound(v: number, min: number, max: number, digits = 1): number {
  const f = 10 ** digits;
  const clamped = Math.max(min, Math.min(max, v));
  const out = Math.round(clamped * f) / f;
  return Object.is(out, -0) ? 0 : out;
}

export const celLightTableActions = {
  resetForTest(): void {
    hydrated = false;
    envelopeCorrupted = false;
    envelopeNotice = null;
    buckets = new Map();
    readOnlyCacheCorrupted = null;
    snapshotCache.clear();
    try {
      getStorage()?.removeItem(CEL_LIGHTTABLE_STORAGE_KEY);
    } catch {
      // ignore
    }
    emit();
  },

  updateSettings(
    rawProjectId: string | null | undefined,
    patch: Partial<OnionSkinSettings>,
  ): LightTableActionResult {
    return commitWithRollback(rawProjectId, { recordUndo: true }, (draft) => {
      const next: OnionSkinSettings = { ...draft.data.settings };
      let changed = false;

      if (patch.enabled !== undefined && patch.enabled !== next.enabled) {
        (next as { enabled: boolean }).enabled = Boolean(patch.enabled);
        changed = true;
      }
      if (patch.loopWrap !== undefined && patch.loopWrap !== next.loopWrap) {
        (next as { loopWrap: boolean }).loopWrap = Boolean(patch.loopWrap);
        changed = true;
      }
      if (patch.tintEnabled !== undefined && patch.tintEnabled !== next.tintEnabled) {
        (next as { tintEnabled: boolean }).tintEnabled = Boolean(patch.tintEnabled);
        changed = true;
      }
      if (patch.decayCurve !== undefined) {
        if (patch.decayCurve !== "linear" && patch.decayCurve !== "exponential") {
          return { ok: false, error: "減衰カーブの指定が不正です。" };
        }
        if (patch.decayCurve !== next.decayCurve) {
          (next as { decayCurve: OnionSkinSettings["decayCurve"] }).decayCurve = patch.decayCurve;
          changed = true;
        }
      }
      if (patch.filterMode !== undefined) {
        if (patch.filterMode !== "all" && patch.filterMode !== "keyframes") {
          return { ok: false, error: "抽出モードの指定が不正です。" };
        }
        if (patch.filterMode !== next.filterMode) {
          (next as { filterMode: OnionSkinSettings["filterMode"] }).filterMode = patch.filterMode;
          changed = true;
        }
      }
      if (patch.flipbookMode !== undefined) {
        if (patch.flipbookMode !== "pingpong" && patch.flipbookMode !== "roll") {
          return { ok: false, error: "パラパラ再生方式の指定が不正です。" };
        }
        if (patch.flipbookMode !== next.flipbookMode) {
          (next as { flipbookMode: OnionSkinSettings["flipbookMode"] }).flipbookMode =
            patch.flipbookMode;
          changed = true;
        }
      }
      if (patch.beforeCount !== undefined) {
        if (
          !Number.isFinite(patch.beforeCount) ||
          !Number.isInteger(patch.beforeCount) ||
          patch.beforeCount < MIN_LT_ONION_RANGE ||
          patch.beforeCount > MAX_LT_ONION_RANGE
        ) {
          return {
            ok: false,
            error: `前コマ数は ${MIN_LT_ONION_RANGE}〜${MAX_LT_ONION_RANGE} の整数で指定してください。`,
          };
        }
        if (patch.beforeCount !== next.beforeCount) {
          (next as { beforeCount: number }).beforeCount = patch.beforeCount;
          changed = true;
        }
      }
      if (patch.afterCount !== undefined) {
        if (
          !Number.isFinite(patch.afterCount) ||
          !Number.isInteger(patch.afterCount) ||
          patch.afterCount < MIN_LT_ONION_RANGE ||
          patch.afterCount > MAX_LT_ONION_RANGE
        ) {
          return {
            ok: false,
            error: `後コマ数は ${MIN_LT_ONION_RANGE}〜${MAX_LT_ONION_RANGE} の整数で指定してください。`,
          };
        }
        if (patch.afterCount !== next.afterCount) {
          (next as { afterCount: number }).afterCount = patch.afterCount;
          changed = true;
        }
      }
      if (patch.baseOpacityPct !== undefined) {
        if (
          !Number.isFinite(patch.baseOpacityPct) ||
          patch.baseOpacityPct < MIN_LT_OPACITY ||
          patch.baseOpacityPct > MAX_LT_OPACITY
        ) {
          return {
            ok: false,
            error: `基本透過率は ${MIN_LT_OPACITY}〜${MAX_LT_OPACITY}% で指定してください。`,
          };
        }
        const rounded = clampRound(patch.baseOpacityPct, MIN_LT_OPACITY, MAX_LT_OPACITY, 1);
        if (rounded !== next.baseOpacityPct) {
          (next as { baseOpacityPct: number }).baseOpacityPct = rounded;
          changed = true;
        }
      }
      if (patch.flipbookFps !== undefined) {
        if (
          !Number.isFinite(patch.flipbookFps) ||
          !Number.isInteger(patch.flipbookFps) ||
          patch.flipbookFps < MIN_LT_FLIPBOOK_FPS ||
          patch.flipbookFps > MAX_LT_FLIPBOOK_FPS
        ) {
          return {
            ok: false,
            error: `パラパラ FPS は ${MIN_LT_FLIPBOOK_FPS}〜${MAX_LT_FLIPBOOK_FPS} の整数で指定してください。`,
          };
        }
        if (patch.flipbookFps !== next.flipbookFps) {
          (next as { flipbookFps: number }).flipbookFps = patch.flipbookFps;
          changed = true;
        }
      }

      if (!changed) return { ok: true, changedCount: 0 };
      draft.data = { ...draft.data, settings: next };
      return { ok: true, changedCount: 1, summary: "オニオンスキン設定を更新しました" };
    });
  },

  addPin(
    rawProjectId: string | null | undefined,
    input: {
      readonly sourceFrame: number;
      readonly label?: string;
      readonly tintRole?: PinTintRole;
      readonly totalFrames: number;
      readonly centerSourceFrame?: number;
    },
  ): LightTableActionResult {
    return commitWithRollback(rawProjectId, { recordUndo: true }, (draft) => {
      if (draft.data.pins.length >= MAX_LT_PINS) {
        return {
          ok: false,
          error: `ライトテーブルへのピン留めは最大 ${MAX_LT_PINS} 件までです。`,
        };
      }
      if (
        !Number.isFinite(input.sourceFrame) ||
        !Number.isInteger(input.sourceFrame) ||
        input.sourceFrame < 0 ||
        input.sourceFrame >= input.totalFrames
      ) {
        return {
          ok: false,
          error: `コマ番号は 1〜${Math.max(1, input.totalFrames)} の整数で指定してください。`,
        };
      }
      const rawLabel = (input.label ?? `原画 コマ ${input.sourceFrame + 1}`).trim();
      if (rawLabel.length === 0 || rawLabel.length > MAX_LT_LABEL_LEN) {
        return { ok: false, error: `ラベルは 1〜${MAX_LT_LABEL_LEN} 文字で入力してください。` };
      }
      if (hasControlChars(rawLabel) || hasLoneSurrogate(rawLabel)) {
        return { ok: false, error: "ラベルに使用できない制御文字が含まれています。" };
      }
      const defaultRole: PinTintRole =
        input.tintRole ??
        (input.centerSourceFrame !== undefined
          ? input.sourceFrame < input.centerSourceFrame
            ? "prev"
            : input.sourceFrame > input.centerSourceFrame
              ? "next"
              : "neutral"
          : "prev");
      const pinId = nextPinId(draft);
      const pin: LightTablePin = {
        pinId,
        sourceFrame: input.sourceFrame,
        label: rawLabel,
        offsetX: 0,
        offsetY: 0,
        rotationDeg: 0,
        scalePct: 100,
        opacityPct: 70,
        tintRole: defaultRole,
        visible: true,
        locked: false,
      };
      draft.data = {
        ...draft.data,
        pins: [...draft.data.pins, pin],
        selectedPinId: pinId,
      };
      return {
        ok: true,
        pinId,
        changedCount: 1,
        summary: `コマ ${input.sourceFrame + 1} をピン留めしました`,
      };
    });
  },

  selectPin(rawProjectId: string | null | undefined, pinId: string | null): void {
    hydrateFromStorage();
    const projectId = normalizeLightTableProjectId(rawProjectId);
    const existing = buckets.get(projectId);
    if (!existing) return;
    if (pinId !== null && !existing.data.pins.some((p) => p.pinId === pinId)) return;
    if (existing.data.selectedPinId === pinId) return;
    existing.data = { ...existing.data, selectedPinId: pinId };
    emit();
  },

  updatePin(
    rawProjectId: string | null | undefined,
    pinId: string,
    patch: Partial<
      Pick<
        LightTablePin,
        | "label"
        | "offsetX"
        | "offsetY"
        | "rotationDeg"
        | "scalePct"
        | "opacityPct"
        | "tintRole"
        | "visible"
        | "locked"
      >
    >,
  ): LightTableActionResult {
    return commitWithRollback(rawProjectId, { recordUndo: true }, (draft) => {
      const idx = draft.data.pins.findIndex((p) => p.pinId === pinId);
      if (idx < 0) {
        return { ok: false, error: "対象のピンが見つかりません。" };
      }
      const target = draft.data.pins[idx];
      const touchesProtected =
        patch.label !== undefined ||
        patch.offsetX !== undefined ||
        patch.offsetY !== undefined ||
        patch.rotationDeg !== undefined ||
        patch.scalePct !== undefined ||
        patch.opacityPct !== undefined ||
        patch.tintRole !== undefined;
      if (target.locked && touchesProtected) {
        return {
          ok: false,
          error: "ロック中のピンは編集できません。先にロックを解除してください。",
        };
      }

      const next: {
        pinId: string;
        sourceFrame: number;
        label: string;
        offsetX: number;
        offsetY: number;
        rotationDeg: number;
        scalePct: number;
        opacityPct: number;
        tintRole: PinTintRole;
        visible: boolean;
        locked: boolean;
      } = { ...target };
      let changed = false;

      if (patch.locked !== undefined && patch.locked !== next.locked) {
        (next as { locked: boolean }).locked = Boolean(patch.locked);
        changed = true;
      }
      if (patch.visible !== undefined && patch.visible !== next.visible) {
        (next as { visible: boolean }).visible = Boolean(patch.visible);
        changed = true;
      }
      if (patch.label !== undefined) {
        const trimmed = patch.label.trim();
        if (trimmed.length === 0 || trimmed.length > MAX_LT_LABEL_LEN) {
          return { ok: false, error: `ラベルは 1〜${MAX_LT_LABEL_LEN} 文字で入力してください。` };
        }
        if (hasControlChars(trimmed) || hasLoneSurrogate(trimmed)) {
          return { ok: false, error: "ラベルに使用できない制御文字が含まれています。" };
        }
        if (trimmed !== next.label) {
          (next as { label: string }).label = trimmed;
          changed = true;
        }
      }
      if (patch.tintRole !== undefined) {
        if (
          patch.tintRole !== "prev" &&
          patch.tintRole !== "next" &&
          patch.tintRole !== "neutral"
        ) {
          return { ok: false, error: "色分け役割が不正です。" };
        }
        if (patch.tintRole !== next.tintRole) {
          (next as { tintRole: PinTintRole }).tintRole = patch.tintRole;
          changed = true;
        }
      }
      const numChecks: Array<{
        key: "offsetX" | "offsetY" | "rotationDeg" | "scalePct" | "opacityPct";
        min: number;
        max: number;
        label: string;
      }> = [
        { key: "offsetX", min: MIN_LT_OFFSET, max: MAX_LT_OFFSET, label: "X オフセット" },
        { key: "offsetY", min: MIN_LT_OFFSET, max: MAX_LT_OFFSET, label: "Y オフセット" },
        { key: "rotationDeg", min: MIN_LT_ROTATION, max: MAX_LT_ROTATION, label: "回転角" },
        { key: "scalePct", min: MIN_LT_SCALE, max: MAX_LT_SCALE, label: "拡縮率" },
        { key: "opacityPct", min: MIN_LT_PIN_OPACITY, max: MAX_LT_PIN_OPACITY, label: "不透明度" },
      ];
      for (const spec of numChecks) {
        const v = patch[spec.key];
        if (v !== undefined) {
          if (!Number.isFinite(v) || v < spec.min || v > spec.max) {
            return {
              ok: false,
              error: `${spec.label}は ${spec.min}〜${spec.max} の有限値で指定してください。`,
            };
          }
          const rounded = clampRound(v, spec.min, spec.max, 1);
          if (rounded !== next[spec.key]) {
            next[spec.key] = rounded;
            changed = true;
          }
        }
      }

      if (!changed) return { ok: true, changedCount: 0 };
      const pins = draft.data.pins.slice();
      pins[idx] = next;
      draft.data = { ...draft.data, pins };
      return { ok: true, pinId, changedCount: 1 };
    });
  },

  createArcSnapPin(
    rawProjectId: string | null | undefined,
    input: {
      readonly pinAId: string;
      readonly pinBId: string;
      readonly ratio: number;
      readonly totalFrames: number;
      readonly label?: string;
    },
  ): LightTableActionResult {
    return commitWithRollback(rawProjectId, { recordUndo: true }, (draft) => {
      if (draft.data.pins.length >= MAX_LT_PINS) {
        return {
          ok: false,
          error: `ライトテーブルへのピン留めは最大 ${MAX_LT_PINS} 件までです。`,
        };
      }
      const pinA = draft.data.pins.find((p) => p.pinId === input.pinAId);
      const pinB = draft.data.pins.find((p) => p.pinId === input.pinBId);
      if (!pinA || !pinB) {
        return { ok: false, error: "中間軌跡の始点または終点ピンが見つかりません。" };
      }
      const snapRes = computeArcSnap(pinA, pinB, input.ratio, input.totalFrames);
      if (!snapRes.ok) return snapRes;
      const snap = snapRes.data;
      const ratioTag =
        Math.abs(input.ratio - 1 / 3) < 0.02
          ? "1/3"
          : Math.abs(input.ratio - 2 / 3) < 0.02
            ? "2/3"
            : "1/2";
      const label = (input.label ?? `中割り ${ratioTag} (コマ ${snap.sourceFrame + 1})`).trim();
      if (label.length === 0 || label.length > MAX_LT_LABEL_LEN || hasControlChars(label)) {
        return { ok: false, error: "中割りピンラベルが不正です。" };
      }
      const pinId = nextPinId(draft);
      const pin: LightTablePin = {
        pinId,
        sourceFrame: snap.sourceFrame,
        label,
        offsetX: snap.offsetX,
        offsetY: snap.offsetY,
        rotationDeg: snap.rotationDeg,
        scalePct: snap.scalePct,
        opacityPct: snap.opacityPct,
        tintRole: "neutral",
        visible: true,
        locked: false,
      };
      draft.data = {
        ...draft.data,
        pins: [...draft.data.pins, pin],
        selectedPinId: pinId,
      };
      return {
        ok: true,
        pinId,
        changedCount: 1,
        summary: `中間軌跡（${ratioTag}）の位置に新規ピンを作成しました`,
      };
    });
  },

  deletePin(rawProjectId: string | null | undefined, pinId: string): LightTableActionResult {
    return commitWithRollback(rawProjectId, { recordUndo: true }, (draft) => {
      const target = draft.data.pins.find((p) => p.pinId === pinId);
      if (!target) {
        return { ok: false, error: "削除対象のピンが見つかりません。" };
      }
      if (target.locked) {
        return {
          ok: false,
          error: "ロック中のピンは削除できません。先にロックを解除してください。",
        };
      }
      const nextPins = draft.data.pins.filter((p) => p.pinId !== pinId);
      const nextSelected =
        draft.data.selectedPinId === pinId
          ? (nextPins[0]?.pinId ?? null)
          : draft.data.selectedPinId;
      draft.data = {
        ...draft.data,
        pins: nextPins,
        selectedPinId: nextSelected,
      };
      return {
        ok: true,
        changedCount: 1,
        summary: `ピン「${target.label}」を削除しました`,
      };
    });
  },

  resetAllTransforms(rawProjectId: string | null | undefined): LightTableActionResult {
    hydrateFromStorage();
    const projectId = normalizeLightTableProjectId(rawProjectId);
    const existing = buckets.get(projectId);
    if (envelopeCorrupted || existing?.loadCorrupted) {
      return {
        ok: false,
        error:
          "保存データが破損しているため変更を停止しました。「初期状態に戻す」または有効な JSON 読込で復旧してください。",
      };
    }
    const currentPins = existing?.data.pins ?? [];
    let protectedCount = 0;
    let wouldChange = 0;
    for (const pin of currentPins) {
      if (pin.locked) {
        protectedCount += 1;
        continue;
      }
      if (pin.offsetX !== 0 || pin.offsetY !== 0 || pin.rotationDeg !== 0 || pin.scalePct !== 100) {
        wouldChange += 1;
      }
    }
    // Skip pushing an empty Undo entry when nothing changes!
    if (wouldChange === 0) {
      return {
        ok: true,
        changedCount: 0,
        protectedCount,
        summary:
          protectedCount > 0
            ? `リセット対象はありません（ロック保護 ${protectedCount} 件）`
            : "すでに基準位置です",
      };
    }

    return commitWithRollback(rawProjectId, { recordUndo: true }, (draft) => {
      let locked = 0;
      let changed = 0;
      const nextPins = draft.data.pins.map((pin) => {
        if (pin.locked) {
          locked += 1;
          return pin;
        }
        if (
          pin.offsetX !== 0 ||
          pin.offsetY !== 0 ||
          pin.rotationDeg !== 0 ||
          pin.scalePct !== 100
        ) {
          changed += 1;
          return { ...pin, offsetX: 0, offsetY: 0, rotationDeg: 0, scalePct: 100 };
        }
        return pin;
      });
      draft.data = { ...draft.data, pins: nextPins };
      return {
        ok: true,
        changedCount: changed,
        protectedCount: locked,
        summary:
          locked > 0
            ? `${changed} 件のずらし変換をリセットしました（ロック保護 ${locked} 件）`
            : `${changed} 件のずらし変換をリセットしました`,
      };
    });
  },

  importPackJson(rawProjectId: string | null | undefined, rawJson: string): LightTableActionResult {
    const parsed = importLightTablePackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitWithRollback(
      rawProjectId,
      { recordUndo: true, allowWhenCorrupted: true },
      (draft) => {
        draft.data = cloneProjectData(parsed.data);
        return {
          ok: true,
          changedCount: parsed.data.pins.length,
          summary: `JSON パックを読み込みました（ピン ${parsed.data.pins.length} 件）`,
        };
      },
    );
  },

  undo(rawProjectId: string | null | undefined): LightTableActionResult {
    hydrateFromStorage();
    const projectId = normalizeLightTableProjectId(rawProjectId);
    const existing = buckets.get(projectId);
    if (envelopeCorrupted || existing?.loadCorrupted) {
      return {
        ok: false,
        error: "保存データが破損しているため元に戻せません。",
      };
    }
    if (!existing || existing.undoStack.length === 0) {
      return { ok: false, error: "これ以上元に戻せません" };
    }
    return commitWithRollback(rawProjectId, { recordUndo: false, isUndoRedo: true }, (draft) => {
      const prev = draft.undoStack.pop();
      if (!prev) return { ok: false, error: "これ以上元に戻せません" };
      draft.redoStack.push({
        settings: { ...draft.data.settings },
        pins: draft.data.pins.map(clonePin),
        selectedPinId: draft.data.selectedPinId,
      });
      draft.data = {
        settings: { ...prev.settings },
        pins: prev.pins.map(clonePin),
        selectedPinId: prev.selectedPinId,
      };
      return { ok: true, summary: "ライトテーブル操作を元に戻しました" };
    });
  },

  redo(rawProjectId: string | null | undefined): LightTableActionResult {
    hydrateFromStorage();
    const projectId = normalizeLightTableProjectId(rawProjectId);
    const existing = buckets.get(projectId);
    if (envelopeCorrupted || existing?.loadCorrupted) {
      return {
        ok: false,
        error: "保存データが破損しているためやり直せません。",
      };
    }
    if (!existing || existing.redoStack.length === 0) {
      return { ok: false, error: "やり直す操作がありません" };
    }
    return commitWithRollback(rawProjectId, { recordUndo: false, isUndoRedo: true }, (draft) => {
      const next = draft.redoStack.pop();
      if (!next) return { ok: false, error: "やり直す操作がありません" };
      draft.undoStack.push({
        settings: { ...draft.data.settings },
        pins: draft.data.pins.map(clonePin),
        selectedPinId: draft.data.selectedPinId,
      });
      draft.data = {
        settings: { ...next.settings },
        pins: next.pins.map(clonePin),
        selectedPinId: next.selectedPinId,
      };
      return { ok: true, summary: "ライトテーブル操作をやり直しました" };
    });
  },

  resetProject(rawProjectId: string | null | undefined): LightTableActionResult {
    hydrateFromStorage();
    const clearAll = envelopeCorrupted;
    return commitWithRollback(
      rawProjectId,
      { recordUndo: !clearAll, allowWhenCorrupted: true, clearAllEnvelope: clearAll },
      (draft) => {
        draft.data = createDefaultLightTableProjectData();
        return {
          ok: true,
          summary: clearAll
            ? "破損していたライトテーブル保存領域を初期化しました"
            : "現在の作品のライトテーブルを初期状態に戻しました",
        };
      },
    );
  },
};
