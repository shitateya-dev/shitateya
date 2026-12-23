import { useSyncExternalStore } from "react";
import { KEYFRAME_PROPERTIES } from "../../app/studioTypes";
import type { EasingKindDto, KeyframePropertyDto, KeyframeSpecDto } from "../../generated/bindings";
import {
  clampBezierHandles,
  clampKeyframePropertyValue,
  isCubicBezierEasing,
  type KeyframeBezierHandles,
} from "./keyframeCurveMath";
import {
  DEFAULT_BAKE_FPS,
  type ExpressionBakeFps,
  type ExpressionRule,
  normalizeBakeFps,
  sanitizeExpressionRule,
} from "./proceduralExpressionsEngine";

export const PROCEDURAL_EXPRESSIONS_STORAGE_PREFIX = "shitateya.timeline.proceduralExpressions.v1";
export const PROCEDURAL_EXPRESSIONS_PACK_SCHEMA = "shitateya.procedural-expressions-pack";
export const PROCEDURAL_EXPRESSIONS_PACK_VERSION = 1;
export const MAX_EXPRESSION_PRESETS = 100;
export const MAX_EXPRESSION_HISTORY = 40;
export const MAX_EXPRESSION_PACK_BYTES = 128 * 1024;
export const MAX_EXPRESSION_JSON_DEPTH = 12;
export const MAX_PRESET_NAME_LEN = 48;
export const MAX_PRESET_NOTE_LEN = 120;

export type ExpressionConflictPolicy = "skip" | "overwrite" | "rename";

export interface AppliedExpressionBackup {
  readonly keyframes: KeyframeSpecDto[];
  readonly handlesById: Record<string, KeyframeBezierHandles>;
  readonly appliedAt: number;
}

export interface StoredExpressionRule {
  readonly rule: ExpressionRule;
  readonly bakeFps: ExpressionBakeFps;
  readonly applied: boolean;
}

export interface CustomExpressionPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly property: KeyframePropertyDto;
  readonly rule: ExpressionRule;
  readonly bakeFps: ExpressionBakeFps;
  readonly createdAt: number;
}

export interface ProjectExpressionsSnapshot {
  /** Key: `${clipId}::${property}` */
  readonly rulesByClipProp: Record<string, StoredExpressionRule>;
  /** Key: `${clipId}::${property}` — stores FIRST pre-bake state only. */
  readonly backupsByClipProp: Record<string, AppliedExpressionBackup>;
  readonly customPresets: CustomExpressionPreset[];
  readonly favoritePresetIds: string[];
}

interface ProjectHistoryBucket {
  undoStack: ProjectExpressionsSnapshot[];
  redoStack: ProjectExpressionsSnapshot[];
}

export interface ExpressionsStoreView {
  readonly snapshot: ProjectExpressionsSnapshot;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly storageError: string | null;
}

export type ExpressionPresetMutationResult =
  | { readonly ok: true; readonly preset: CustomExpressionPreset; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type ExpressionPackExportResult =
  | { readonly ok: true; readonly json: string; readonly count: number; readonly message: string }
  | { readonly ok: false; readonly message: string };

export interface ExpressionPackImportResult {
  readonly ok: boolean;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly clamped: number;
  readonly invalid: number;
  readonly message: string;
}

export interface CommitResult {
  readonly ok: boolean;
  readonly error?: string;
}

const VALID_PROPERTIES = new Set<string>(KEYFRAME_PROPERTIES.map((item) => item.id));
const FORBIDDEN_JSON_KEY_RE = /"(?:__proto__|constructor|prototype)"\s*:/;
const EMPTY_SNAPSHOT: ProjectExpressionsSnapshot = {
  rulesByClipProp: {},
  backupsByClipProp: {},
  customPresets: [],
  favoritePresetIds: [],
};

const projectSnapshots = new Map<string, ProjectExpressionsSnapshot>();
const projectHistories = new Map<string, ProjectHistoryBucket>();
const projectViewCache = new Map<string, ExpressionsStoreView>();
const projectStorageErrors = new Map<string, string | null>();
const listenersByProject = new Map<string, Set<() => void>>();

function safeProjectId(projectId: string | null | undefined): string {
  const cleaned = typeof projectId === "string" ? projectId.trim() : "";
  return cleaned.length > 0 ? cleaned : "default";
}

export function getExpressionsStorageKey(projectId: string | null | undefined): string {
  return `${PROCEDURAL_EXPRESSIONS_STORAGE_PREFIX}:${safeProjectId(projectId)}`;
}

export function makeClipPropKey(clipId: string, property: KeyframePropertyDto): string {
  return `${clipId}::${property}`;
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : raw[i];
  }
  return out;
}

function sanitizePresetName(raw: string): string {
  return stripControlChars(raw).replace(/\s+/g, " ").trim().slice(0, MAX_PRESET_NAME_LEN);
}

function sanitizePresetNote(raw: string): string {
  return stripControlChars(raw).trim().slice(0, MAX_PRESET_NOTE_LEN);
}

function isValidProperty(value: unknown): value is KeyframePropertyDto {
  return typeof value === "string" && VALID_PROPERTIES.has(value);
}

function isSafeEasing(easing: unknown): easing is EasingKindDto {
  if (
    easing === "linear" ||
    easing === "ease_in" ||
    easing === "ease_out" ||
    easing === "ease_in_out" ||
    easing === "hold"
  ) {
    return true;
  }
  if (typeof easing === "object" && easing !== null && "cubic_bezier" in easing) {
    const cb = (easing as { cubic_bezier?: unknown }).cubic_bezier;
    if (!cb || typeof cb !== "object" || Array.isArray(cb)) return false;
    const rec = cb as Record<string, unknown>;
    return (
      Number.isFinite(Number(rec.x1)) &&
      Number.isFinite(Number(rec.y1)) &&
      Number.isFinite(Number(rec.x2)) &&
      Number.isFinite(Number(rec.y2))
    );
  }
  return false;
}

function cloneEasing(easing: EasingKindDto): EasingKindDto {
  if (isCubicBezierEasing(easing)) {
    const cb = easing.cubic_bezier;
    if (!cb || typeof cb !== "object") return "linear";
    return {
      cubic_bezier: {
        x1: Number.isFinite(Number(cb.x1)) ? Number(cb.x1) : 0.42,
        y1: Number.isFinite(Number(cb.y1)) ? Number(cb.y1) : 0,
        x2: Number.isFinite(Number(cb.x2)) ? Number(cb.x2) : 0.58,
        y2: Number.isFinite(Number(cb.y2)) ? Number(cb.y2) : 1,
      },
    };
  }
  return easing;
}

function hasForbiddenKeyRecursive(value: unknown, depth = 0): boolean {
  if (depth > MAX_EXPRESSION_JSON_DEPTH || value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeyRecursive(item, depth + 1));
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      return true;
    }
    if (hasForbiddenKeyRecursive((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

let presetIdCounter = 0;
function generateUniquePresetId(
  existing: readonly CustomExpressionPreset[],
  prefix: string,
): string {
  const used = new Set(existing.map((p) => p.id));
  const stamp = Date.now().toString(36);
  for (;;) {
    presetIdCounter += 1;
    const candidate = `${prefix}_${stamp}_${presetIdCounter.toString(36)}`;
    if (!used.has(candidate)) return candidate;
  }
}

function cloneBackup(backup: AppliedExpressionBackup): AppliedExpressionBackup {
  const handlesById: Record<string, KeyframeBezierHandles> = {};
  for (const [id, h] of Object.entries(backup.handlesById)) {
    handlesById[id] = clampBezierHandles(h, 3);
  }
  return {
    keyframes: backup.keyframes.map((kf) => ({
      id: kf.id,
      property: kf.property,
      timeMs: Math.max(0, Math.round(kf.timeMs)),
      value: kf.value === null ? null : clampKeyframePropertyValue(kf.property, kf.value),
      easing: cloneEasing(kf.easing),
    })),
    handlesById,
    appliedAt: backup.appliedAt,
  };
}

function cloneRuleEntry(entry: StoredExpressionRule, clipPropKey: string): StoredExpressionRule {
  const prop = extractPropertyFromClipPropKey(clipPropKey) ?? "zoom";
  return {
    rule: cloneRule(entry.rule, prop),
    bakeFps: normalizeBakeFps(entry.bakeFps),
    applied: Boolean(entry.applied),
  };
}

function cloneRule(rule: ExpressionRule, property: KeyframePropertyDto): ExpressionRule {
  const s = sanitizeExpressionRule(rule, property);
  if (s.kind === "audio_reactive") {
    return { ...s, envelopeSamples: [...s.envelopeSamples] };
  }
  if (s.kind === "beat_pulse" && s.customBeatTimesAbsMs) {
    return { ...s, customBeatTimesAbsMs: [...s.customBeatTimesAbsMs] };
  }
  return { ...s };
}

function cloneSnapshot(snap: ProjectExpressionsSnapshot): ProjectExpressionsSnapshot {
  const rulesByClipProp: Record<string, StoredExpressionRule> = {};
  for (const [k, entry] of Object.entries(snap.rulesByClipProp)) {
    const prop = extractPropertyFromClipPropKey(k) ?? "zoom";
    rulesByClipProp[k] = {
      rule: cloneRule(entry.rule, prop),
      bakeFps: normalizeBakeFps(entry.bakeFps),
      applied: Boolean(entry.applied),
    };
  }
  const backupsByClipProp: Record<string, AppliedExpressionBackup> = {};
  for (const [k, b] of Object.entries(snap.backupsByClipProp)) {
    backupsByClipProp[k] = cloneBackup(b);
  }
  const customPresets = snap.customPresets.map((p) => ({
    ...p,
    rule: cloneRule(p.rule, p.property),
  }));
  return {
    rulesByClipProp,
    backupsByClipProp,
    customPresets,
    favoritePresetIds: [...snap.favoritePresetIds],
  };
}

function extractPropertyFromClipPropKey(key: string): KeyframePropertyDto | null {
  const idx = key.lastIndexOf("::");
  if (idx < 0) return null;
  const candidate = key.slice(idx + 2);
  return isValidProperty(candidate) ? candidate : null;
}

function measureJsonDepth(value: unknown, current = 0): number {
  if (current > MAX_EXPRESSION_JSON_DEPTH) return current;
  if (value === null || typeof value !== "object") return current;
  if (Array.isArray(value)) {
    let maxD = current;
    for (const item of value) {
      const d = measureJsonDepth(item, current + 1);
      if (d > maxD) maxD = d;
      if (maxD > MAX_EXPRESSION_JSON_DEPTH) return maxD;
    }
    return maxD;
  }
  let maxD = current;
  for (const val of Object.values(value as Record<string, unknown>)) {
    const d = measureJsonDepth(val, current + 1);
    if (d > maxD) maxD = d;
    if (maxD > MAX_EXPRESSION_JSON_DEPTH) return maxD;
  }
  return maxD;
}

function parseRawRule(
  raw: unknown,
  property: KeyframePropertyDto,
): { rule: ExpressionRule; clamped: boolean } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  let candidate: ExpressionRule;
  if (kind === "wiggle") {
    candidate = {
      kind: "wiggle",
      freqHz: Number(obj.freqHz),
      amplitude: Number(obj.amplitude),
      octaves: Number(obj.octaves),
      seed: Number(obj.seed),
    };
  } else if (kind === "loop_out") {
    candidate = {
      kind: "loop_out",
      mode: String(obj.mode) as "cycle" | "pingpong" | "offset" | "continue",
      numKeyframes: Number(obj.numKeyframes ?? 0),
    };
  } else if (kind === "beat_pulse") {
    const customRaw = Array.isArray(obj.customBeatTimesAbsMs)
      ? obj.customBeatTimesAbsMs.map((v) => Number(v))
      : undefined;
    candidate = {
      kind: "beat_pulse",
      bpm: Number(obj.bpm),
      phaseMs: Number(obj.phaseMs ?? 0),
      attackMs: Number(obj.attackMs ?? 30),
      decayMs: Number(obj.decayMs ?? 220),
      amplitude: Number(obj.amplitude ?? 0),
      waveform: String(obj.waveform ?? "punch") as "sine" | "triangle" | "exp" | "square" | "punch",
      ...(customRaw ? { customBeatTimesAbsMs: customRaw } : {}),
    };
  } else if (kind === "audio_reactive") {
    const envRaw = Array.isArray(obj.envelopeSamples)
      ? obj.envelopeSamples.map((v) => Number(v))
      : [];
    candidate = {
      kind: "audio_reactive",
      envelopeSamples: envRaw,
      thresholdDb: Number(obj.thresholdDb ?? -32),
      smoothingMs: Number(obj.smoothingMs ?? 60),
      attackMs: Number(obj.attackMs ?? 25),
      releaseMs: Number(obj.releaseMs ?? 180),
      minVal: Number(obj.minVal ?? 0),
      maxVal: Number(obj.maxVal ?? 1),
    };
  } else {
    return null;
  }

  const sanitized = sanitizeExpressionRule(candidate, property);
  const clamped = JSON.stringify(candidate) !== JSON.stringify(sanitized);
  return { rule: sanitized, clamped };
}

function parseSnapshotFromStorage(raw: string | null): ProjectExpressionsSnapshot {
  if (!raw || FORBIDDEN_JSON_KEY_RE.test(raw)) {
    return cloneSnapshot(EMPTY_SNAPSHOT);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return cloneSnapshot(EMPTY_SNAPSHOT);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return cloneSnapshot(EMPTY_SNAPSHOT);
  }
  if (measureJsonDepth(parsed) > MAX_EXPRESSION_JSON_DEPTH || hasForbiddenKeyRecursive(parsed)) {
    return cloneSnapshot(EMPTY_SNAPSHOT);
  }
  const obj = parsed as Record<string, unknown>;

  const rulesByClipProp: Record<string, StoredExpressionRule> = {};
  if (
    obj.rulesByClipProp &&
    typeof obj.rulesByClipProp === "object" &&
    !Array.isArray(obj.rulesByClipProp)
  ) {
    for (const [key, entryRaw] of Object.entries(obj.rulesByClipProp as Record<string, unknown>)) {
      const prop = extractPropertyFromClipPropKey(key);
      if (!prop || !entryRaw || typeof entryRaw !== "object") continue;
      const entryObj = entryRaw as Record<string, unknown>;
      const parsedRule = parseRawRule(entryObj.rule, prop);
      if (!parsedRule) continue;
      rulesByClipProp[key] = {
        rule: parsedRule.rule,
        bakeFps: normalizeBakeFps(Number(entryObj.bakeFps)),
        applied: Boolean(entryObj.applied),
      };
    }
  }

  const backupsByClipProp: Record<string, AppliedExpressionBackup> = {};
  if (
    obj.backupsByClipProp &&
    typeof obj.backupsByClipProp === "object" &&
    !Array.isArray(obj.backupsByClipProp)
  ) {
    for (const [key, bRaw] of Object.entries(obj.backupsByClipProp as Record<string, unknown>)) {
      if (!bRaw || typeof bRaw !== "object") continue;
      const bObj = bRaw as Record<string, unknown>;
      const kfList = Array.isArray(bObj.keyframes) ? bObj.keyframes : [];
      const keyframes: KeyframeSpecDto[] = [];
      for (const item of kfList) {
        if (!item || typeof item !== "object") continue;
        const kfo = item as Record<string, unknown>;
        if (typeof kfo.id !== "string" || !isValidProperty(kfo.property)) continue;
        const timeMs = Number(kfo.timeMs);
        if (!Number.isFinite(timeMs)) continue;
        const val =
          kfo.value === null || kfo.value === undefined
            ? null
            : Number.isFinite(Number(kfo.value))
              ? clampKeyframePropertyValue(kfo.property, Number(kfo.value))
              : null;
        const easing: EasingKindDto = isSafeEasing(kfo.easing) ? kfo.easing : "linear";
        keyframes.push({
          id: kfo.id,
          property: kfo.property,
          timeMs: Math.max(0, Math.round(timeMs)),
          value: val,
          easing: cloneEasing(easing),
        });
      }
      const handlesById: Record<string, KeyframeBezierHandles> = {};
      if (
        bObj.handlesById &&
        typeof bObj.handlesById === "object" &&
        !Array.isArray(bObj.handlesById)
      ) {
        for (const [hid, hVal] of Object.entries(bObj.handlesById as Record<string, unknown>)) {
          if (
            Array.isArray(hVal) &&
            hVal.length === 4 &&
            hVal.every((n) => Number.isFinite(Number(n)))
          ) {
            handlesById[hid] = clampBezierHandles(
              [Number(hVal[0]), Number(hVal[1]), Number(hVal[2]), Number(hVal[3])],
              3,
            );
          }
        }
      }
      backupsByClipProp[key] = {
        keyframes,
        handlesById,
        appliedAt: Number.isFinite(Number(bObj.appliedAt)) ? Number(bObj.appliedAt) : 0,
      };
    }
  }

  const customPresets: CustomExpressionPreset[] = [];
  const validPresetIds = new Set<string>();
  if (Array.isArray(obj.customPresets)) {
    for (const pRaw of obj.customPresets) {
      if (customPresets.length >= MAX_EXPRESSION_PRESETS) break;
      if (!pRaw || typeof pRaw !== "object") continue;
      const pObj = pRaw as Record<string, unknown>;
      const id = typeof pObj.id === "string" ? pObj.id.trim() : "";
      const name = typeof pObj.name === "string" ? sanitizePresetName(pObj.name) : "";
      if (!id || !name || !isValidProperty(pObj.property) || validPresetIds.has(id)) continue;
      const parsedRule = parseRawRule(pObj.rule, pObj.property);
      if (!parsedRule) continue;
      validPresetIds.add(id);
      customPresets.push({
        id,
        name,
        note: typeof pObj.note === "string" ? sanitizePresetNote(pObj.note) : "",
        property: pObj.property,
        rule: parsedRule.rule,
        bakeFps: normalizeBakeFps(Number(pObj.bakeFps)),
        createdAt: Number.isFinite(Number(pObj.createdAt)) ? Number(pObj.createdAt) : 0,
      });
    }
  }

  const favoritePresetIds = Array.isArray(obj.favoritePresetIds)
    ? Array.from(
        new Set(
          obj.favoritePresetIds.filter(
            (id): id is string => typeof id === "string" && validPresetIds.has(id),
          ),
        ),
      )
    : [];

  return { rulesByClipProp, backupsByClipProp, customPresets, favoritePresetIds };
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function loadProjectSnapshot(projectId: string): ProjectExpressionsSnapshot {
  const existing = projectSnapshots.get(projectId);
  if (existing) return existing;
  const storage = getStorage();
  const key = getExpressionsStorageKey(projectId);
  let raw: string | null = null;
  try {
    raw = storage ? storage.getItem(key) : null;
  } catch {
    raw = null;
  }
  const snap = parseSnapshotFromStorage(raw);
  projectSnapshots.set(projectId, snap);
  return snap;
}

function getHistoryBucket(projectId: string): ProjectHistoryBucket {
  let bucket = projectHistories.get(projectId);
  if (!bucket) {
    bucket = { undoStack: [], redoStack: [] };
    projectHistories.set(projectId, bucket);
  }
  return bucket;
}

function rebuildView(projectId: string): ExpressionsStoreView {
  const snapshot = loadProjectSnapshot(projectId);
  const bucket = getHistoryBucket(projectId);
  const view: ExpressionsStoreView = {
    snapshot,
    canUndo: bucket.undoStack.length > 0,
    canRedo: bucket.redoStack.length > 0,
    storageError: projectStorageErrors.get(projectId) ?? null,
  };
  projectViewCache.set(projectId, view);
  return view;
}

function notifyProject(projectId: string): void {
  rebuildView(projectId);
  const listeners = listenersByProject.get(projectId);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

function persistAndVerify(projectId: string, nextSnap: ProjectExpressionsSnapshot): CommitResult {
  const storage = getStorage();
  if (!storage) {
    return { ok: true };
  }
  const key = getExpressionsStorageKey(projectId);
  const serialized = JSON.stringify(nextSnap);
  try {
    storage.setItem(key, serialized);
    const readBack = storage.getItem(key);
    if (readBack !== serialized) {
      return {
        ok: false,
        error: "保存結果の読み戻し検証に失敗したため、変更を元に戻しました。",
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: "ブラウザ保存領域への書き込みに失敗したため、変更を元に戻しました。",
    };
  }
}

function commitProjectChange(
  projectIdRaw: string | null | undefined,
  nextSnap: ProjectExpressionsSnapshot,
  options: {
    pushUndo?: boolean;
    nextUndoStack?: ProjectExpressionsSnapshot[];
    nextRedoStack?: ProjectExpressionsSnapshot[];
  } = {},
): CommitResult {
  const projectId = safeProjectId(projectIdRaw);
  const prevSnap = loadProjectSnapshot(projectId);
  const bucket = getHistoryBucket(projectId);
  const prevUndo = [...bucket.undoStack];
  const prevRedo = [...bucket.redoStack];

  // Prepare candidate history
  if (options.nextUndoStack && options.nextRedoStack) {
    bucket.undoStack = options.nextUndoStack;
    bucket.redoStack = options.nextRedoStack;
  } else if (options.pushUndo) {
    bucket.undoStack = [...prevUndo, cloneSnapshot(prevSnap)].slice(-MAX_EXPRESSION_HISTORY);
    bucket.redoStack = [];
  }

  projectSnapshots.set(projectId, nextSnap);
  const persisted = persistAndVerify(projectId, nextSnap);
  if (!persisted.ok) {
    // Roll back both memory snapshot and Undo/Redo history atomically.
    projectSnapshots.set(projectId, prevSnap);
    bucket.undoStack = prevUndo;
    bucket.redoStack = prevRedo;
    projectStorageErrors.set(projectId, persisted.error ?? "保存に失敗しました。");
    notifyProject(projectId);
    return persisted;
  }

  projectStorageErrors.set(projectId, null);
  notifyProject(projectId);
  return { ok: true };
}

function normalizePresetKey(name: string): string {
  return name.trim().toLowerCase();
}

function makeUniquePresetName(
  existing: readonly CustomExpressionPreset[],
  baseName: string,
): string {
  const used = new Set(existing.map((p) => normalizePresetKey(p.name)));
  if (!used.has(normalizePresetKey(baseName))) return baseName;
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${baseName.slice(0, MAX_PRESET_NAME_LEN - suffix.length)}${suffix}`;
    if (!used.has(normalizePresetKey(candidate))) return candidate;
  }
  return `${baseName.slice(0, MAX_PRESET_NAME_LEN - 4)} (x)`;
}

export function getExpressionsStoreView(
  projectIdRaw: string | null | undefined,
): ExpressionsStoreView {
  const projectId = safeProjectId(projectIdRaw);
  const cached = projectViewCache.get(projectId);
  if (cached) return cached;
  return rebuildView(projectId);
}

export function useProceduralExpressionsState(
  projectIdRaw: string | null | undefined,
): ExpressionsStoreView {
  const projectId = safeProjectId(projectIdRaw);
  return useSyncExternalStore(
    (listener) => {
      let set = listenersByProject.get(projectId);
      if (!set) {
        set = new Set();
        listenersByProject.set(projectId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
    () => getExpressionsStoreView(projectId),
    () => getExpressionsStoreView(projectId),
  );
}

export const proceduralExpressionsStoreActions = {
  /** Drops in-memory cache so subsequent reads reload directly from localStorage. */
  resetMemoryCache(projectIdRaw?: string | null): void {
    if (projectIdRaw !== undefined) {
      const pid = safeProjectId(projectIdRaw);
      projectSnapshots.delete(pid);
      projectHistories.delete(pid);
      projectViewCache.delete(pid);
      projectStorageErrors.delete(pid);
      return;
    }
    projectSnapshots.clear();
    projectHistories.clear();
    projectViewCache.clear();
    projectStorageErrors.clear();
  },

  clearStorageError(projectIdRaw: string | null | undefined): void {
    const pid = safeProjectId(projectIdRaw);
    projectStorageErrors.set(pid, null);
    notifyProject(pid);
  },

  /**
   * Saves draft rule parameters for clip+property. Never overwrites existing backup.
   */
  setRuleDraft(
    projectIdRaw: string | null | undefined,
    clipId: string,
    property: KeyframePropertyDto,
    rule: ExpressionRule,
    bakeFps: ExpressionBakeFps,
    options?: { pushUndo?: boolean },
  ): CommitResult {
    const pid = safeProjectId(projectIdRaw);
    const snap = cloneSnapshot(loadProjectSnapshot(pid));
    const key = makeClipPropKey(clipId, property);
    const existing = snap.rulesByClipProp[key];
    snap.rulesByClipProp[key] = {
      rule: cloneRule(rule, property),
      bakeFps: normalizeBakeFps(bakeFps),
      applied: existing?.applied ?? false,
    };
    return commitProjectChange(pid, snap, { pushUndo: options?.pushUndo ?? false });
  },

  /**
   * Marks rule as applied and captures the FIRST pre-bake backup for this clip+property only.
   * Re-applying updates the rule params WITHOUT overwriting the original backup.
   */
  recordAppliedRule(
    projectIdRaw: string | null | undefined,
    clipId: string,
    property: KeyframePropertyDto,
    rule: ExpressionRule,
    bakeFps: ExpressionBakeFps,
    preBakeKeyframesForProperty: readonly KeyframeSpecDto[],
    preBakeHandlesForProperty: Readonly<Record<string, KeyframeBezierHandles>>,
  ): CommitResult {
    const pid = safeProjectId(projectIdRaw);
    const snap = cloneSnapshot(loadProjectSnapshot(pid));
    const key = makeClipPropKey(clipId, property);

    // CRITICAL: preserve initial pre-bake backup across subsequent re-applies.
    if (!snap.backupsByClipProp[key]) {
      const onlyPropKfs = preBakeKeyframesForProperty.filter((kf) => kf.property === property);
      const propHandles: Record<string, KeyframeBezierHandles> = {};
      for (const kf of onlyPropKfs) {
        if (preBakeHandlesForProperty[kf.id]) {
          propHandles[kf.id] = clampBezierHandles(preBakeHandlesForProperty[kf.id], 3);
        }
      }
      snap.backupsByClipProp[key] = {
        keyframes: onlyPropKfs.map((kf) => ({
          ...kf,
          easing: cloneEasing(kf.easing),
        })),
        handlesById: propHandles,
        appliedAt: Date.now(),
      };
    }

    snap.rulesByClipProp[key] = {
      rule: cloneRule(rule, property),
      bakeFps: normalizeBakeFps(bakeFps),
      applied: true,
    };
    return commitProjectChange(pid, snap, { pushUndo: false });
  },

  /**
   * Clears applied state & removes backup after keyframes have been restored.
   */
  clearAppliedBackup(
    projectIdRaw: string | null | undefined,
    clipId: string,
    property: KeyframePropertyDto,
  ): CommitResult {
    const pid = safeProjectId(projectIdRaw);
    const snap = cloneSnapshot(loadProjectSnapshot(pid));
    const key = makeClipPropKey(clipId, property);
    delete snap.backupsByClipProp[key];
    if (snap.rulesByClipProp[key]) {
      snap.rulesByClipProp[key] = {
        ...snap.rulesByClipProp[key],
        applied: false,
      };
    }
    return commitProjectChange(pid, snap, { pushUndo: false });
  },

  /**
   * Undo rule/preset edits ONLY. Preserves applied backups and applied flags so
   * store Undo never silently desyncs from baked clip keyframes.
   */
  undoRuleEdits(projectIdRaw: string | null | undefined): CommitResult {
    const pid = safeProjectId(projectIdRaw);
    const bucket = getHistoryBucket(pid);
    if (bucket.undoStack.length === 0) return { ok: false, error: "取り消す履歴がありません。" };

    const current = loadProjectSnapshot(pid);
    const baseTarget = cloneSnapshot(bucket.undoStack[bucket.undoStack.length - 1]);
    const nextRules: Record<string, StoredExpressionRule> = { ...baseTarget.rulesByClipProp };
    for (const [k, currEntry] of Object.entries(current.rulesByClipProp)) {
      if (currEntry.applied || current.backupsByClipProp[k]) {
        nextRules[k] = nextRules[k]
          ? { ...nextRules[k], applied: true }
          : { ...cloneRuleEntry(currEntry, k), applied: true };
      }
    }
    const target: ProjectExpressionsSnapshot = {
      ...baseTarget,
      rulesByClipProp: nextRules,
      // Keep current backups & applied flags intact to stay consistent with baked clip keyframes.
      backupsByClipProp: cloneSnapshot(current).backupsByClipProp,
    };

    const nextUndo = bucket.undoStack.slice(0, -1);
    const nextRedo = [...bucket.redoStack, cloneSnapshot(current)].slice(-MAX_EXPRESSION_HISTORY);
    return commitProjectChange(pid, target, {
      nextUndoStack: nextUndo,
      nextRedoStack: nextRedo,
    });
  },

  redoRuleEdits(projectIdRaw: string | null | undefined): CommitResult {
    const pid = safeProjectId(projectIdRaw);
    const bucket = getHistoryBucket(pid);
    if (bucket.redoStack.length === 0) return { ok: false, error: "やり直す履歴がありません。" };

    const current = loadProjectSnapshot(pid);
    const baseTarget = cloneSnapshot(bucket.redoStack[bucket.redoStack.length - 1]);
    const nextRules: Record<string, StoredExpressionRule> = { ...baseTarget.rulesByClipProp };
    for (const [k, currEntry] of Object.entries(current.rulesByClipProp)) {
      if (currEntry.applied || current.backupsByClipProp[k]) {
        nextRules[k] = nextRules[k]
          ? { ...nextRules[k], applied: true }
          : { ...cloneRuleEntry(currEntry, k), applied: true };
      }
    }
    const target: ProjectExpressionsSnapshot = {
      ...baseTarget,
      rulesByClipProp: nextRules,
      backupsByClipProp: cloneSnapshot(current).backupsByClipProp,
    };

    const nextRedo = bucket.redoStack.slice(0, -1);
    const nextUndo = [...bucket.undoStack, cloneSnapshot(current)].slice(-MAX_EXPRESSION_HISTORY);
    return commitProjectChange(pid, target, {
      nextUndoStack: nextUndo,
      nextRedoStack: nextRedo,
    });
  },

  saveCustomPreset(
    projectIdRaw: string | null | undefined,
    nameRaw: string,
    noteRaw: string,
    property: KeyframePropertyDto,
    rule: ExpressionRule,
    bakeFps: ExpressionBakeFps,
  ): ExpressionPresetMutationResult {
    const pid = safeProjectId(projectIdRaw);
    const name = sanitizePresetName(nameRaw);
    if (name.length === 0) {
      return { ok: false, message: "プリセット名を入力してください。" };
    }
    const snap = cloneSnapshot(loadProjectSnapshot(pid));
    if (snap.customPresets.length >= MAX_EXPRESSION_PRESETS) {
      return {
        ok: false,
        message: `プリセット保存上限（${MAX_EXPRESSION_PRESETS} 件）に達しています。`,
      };
    }
    const nameKey = normalizePresetKey(name);
    if (snap.customPresets.some((p) => normalizePresetKey(p.name) === nameKey)) {
      return { ok: false, message: `同名のプリセット「${name}」が既に存在します。` };
    }

    const id = generateUniquePresetId(snap.customPresets, "exp");
    const preset: CustomExpressionPreset = {
      id,
      name,
      note: sanitizePresetNote(noteRaw),
      property,
      rule: cloneRule(rule, property),
      bakeFps: normalizeBakeFps(bakeFps),
      createdAt: Date.now(),
    };
    snap.customPresets.unshift(preset);
    const commit = commitProjectChange(pid, snap, { pushUndo: true });
    if (!commit.ok) {
      return { ok: false, message: commit.error ?? "プリセットの保存に失敗しました。" };
    }
    return { ok: true, preset, message: `プリセット「${name}」を保存しました。` };
  },

  toggleFavoritePreset(projectIdRaw: string | null | undefined, presetId: string): boolean {
    const pid = safeProjectId(projectIdRaw);
    const snap = cloneSnapshot(loadProjectSnapshot(pid));
    const idx = snap.favoritePresetIds.indexOf(presetId);
    let nowFav: boolean;
    if (idx >= 0) {
      snap.favoritePresetIds.splice(idx, 1);
      nowFav = false;
    } else {
      snap.favoritePresetIds.push(presetId);
      nowFav = true;
    }
    const commit = commitProjectChange(pid, snap, { pushUndo: false });
    return commit.ok ? nowFav : !nowFav;
  },

  deleteCustomPreset(
    projectIdRaw: string | null | undefined,
    presetId: string,
  ): { ok: boolean; message: string } {
    const pid = safeProjectId(projectIdRaw);
    const snap = cloneSnapshot(loadProjectSnapshot(pid));
    const target = snap.customPresets.find((p) => p.id === presetId);
    if (!target) {
      return { ok: false, message: "削除対象のプリセットが見つかりません。" };
    }
    const nextSnap: ProjectExpressionsSnapshot = {
      ...snap,
      customPresets: snap.customPresets.filter((p) => p.id !== presetId),
      favoritePresetIds: snap.favoritePresetIds.filter((id) => id !== presetId),
    };
    const commit = commitProjectChange(pid, nextSnap, { pushUndo: true });
    if (!commit.ok) {
      return { ok: false, message: commit.error ?? "削除に失敗しました。" };
    }
    return { ok: true, message: `プリセット「${target.name}」を削除しました。` };
  },

  exportPackJson(projectIdRaw: string | null | undefined): ExpressionPackExportResult {
    const pid = safeProjectId(projectIdRaw);
    const snap = loadProjectSnapshot(pid);
    if (snap.customPresets.length === 0) {
      return {
        ok: false,
        message: "書き出す自作ルールプリセットがありません。先に保存してください。",
      };
    }
    const payload = {
      schema: PROCEDURAL_EXPRESSIONS_PACK_SCHEMA,
      version: PROCEDURAL_EXPRESSIONS_PACK_VERSION,
      presets: snap.customPresets.map((p) => ({
        name: p.name,
        note: p.note,
        property: p.property,
        bakeFps: p.bakeFps,
        rule: cloneRule(p.rule, p.property),
      })),
    };
    const json = JSON.stringify(payload, null, 2);
    return {
      ok: true,
      json,
      count: payload.presets.length,
      message: `${payload.presets.length} 件のルールプリセットを書き出しました。`,
    };
  },

  importPackJson(
    projectIdRaw: string | null | undefined,
    rawJson: string,
    policy: ExpressionConflictPolicy = "skip",
  ): ExpressionPackImportResult {
    const pid = safeProjectId(projectIdRaw);
    const fail = (message: string, invalid = 1): ExpressionPackImportResult => ({
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid,
      message,
    });

    const byteLen = new TextEncoder().encode(rawJson ?? "").length;
    if (byteLen === 0) {
      return fail("共有データを入力してください。", 0);
    }
    if (byteLen > MAX_EXPRESSION_PACK_BYTES) {
      return fail(
        `共有データが上限（${Math.round(MAX_EXPRESSION_PACK_BYTES / 1024)} KB）を超えています。`,
      );
    }
    if (FORBIDDEN_JSON_KEY_RE.test(rawJson)) {
      return fail("安全ではないキーが含まれているため取り込みを拒否しました。");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return fail("JSON 形式が破損しています。内容を確認してください。");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return fail("共有データの形式が正しくありません。");
    }
    if (measureJsonDepth(parsed) > MAX_EXPRESSION_JSON_DEPTH) {
      return fail("データの階層が深すぎるため取り込みを拒否しました。");
    }
    if (hasForbiddenKeyRecursive(parsed)) {
      return fail("安全ではないキーが含まれているため取り込みを拒否しました。");
    }
    const obj = parsed as Record<string, unknown>;
    if (
      obj.schema !== PROCEDURAL_EXPRESSIONS_PACK_SCHEMA ||
      obj.version !== PROCEDURAL_EXPRESSIONS_PACK_VERSION ||
      !Array.isArray(obj.presets)
    ) {
      return fail("対応するプロシージャル式共有パック（v1）ではありません。");
    }
    if (obj.presets.length > MAX_EXPRESSION_PRESETS) {
      return fail(
        `共有パックの件数が上限（${MAX_EXPRESSION_PRESETS} 件）を超えているため取り込みを拒否しました。`,
        obj.presets.length - MAX_EXPRESSION_PRESETS,
      );
    }

    const snap = cloneSnapshot(loadProjectSnapshot(pid));
    let added = 0;
    let overwritten = 0;
    let skipped = 0;
    let clamped = 0;
    let invalid = 0;
    let validCount = 0;

    const candidates = obj.presets.slice(0, MAX_EXPRESSION_PRESETS);
    if (obj.presets.length > MAX_EXPRESSION_PRESETS) {
      invalid += obj.presets.length - MAX_EXPRESSION_PRESETS;
    }

    for (let i = 0; i < candidates.length; i += 1) {
      const item = candidates[i];
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        invalid += 1;
        continue;
      }
      const pObj = item as Record<string, unknown>;
      const name = typeof pObj.name === "string" ? sanitizePresetName(pObj.name) : "";
      if (!name || !isValidProperty(pObj.property)) {
        invalid += 1;
        continue;
      }
      const parsedRule = parseRawRule(pObj.rule, pObj.property);
      if (!parsedRule) {
        invalid += 1;
        continue;
      }
      validCount += 1;
      if (parsedRule.clamped) clamped += 1;

      const note = typeof pObj.note === "string" ? sanitizePresetNote(pObj.note) : "";
      const bakeFps = normalizeBakeFps(
        pObj.bakeFps === undefined ? DEFAULT_BAKE_FPS : Number(pObj.bakeFps),
      );
      const existingIdx = snap.customPresets.findIndex(
        (existing) => normalizePresetKey(existing.name) === normalizePresetKey(name),
      );

      if (existingIdx >= 0) {
        if (policy === "skip") {
          skipped += 1;
          continue;
        }
        if (policy === "overwrite") {
          const prev = snap.customPresets[existingIdx];
          snap.customPresets[existingIdx] = {
            ...prev,
            name,
            note,
            property: pObj.property,
            rule: parsedRule.rule,
            bakeFps,
          };
          overwritten += 1;
          continue;
        }
        // rename
        if (snap.customPresets.length >= MAX_EXPRESSION_PRESETS) {
          skipped += 1;
          continue;
        }
        const uniqueName = makeUniquePresetName(snap.customPresets, name);
        snap.customPresets.push({
          id: generateUniquePresetId(snap.customPresets, "exp_imp"),
          name: uniqueName,
          note,
          property: pObj.property,
          rule: parsedRule.rule,
          bakeFps,
          createdAt: Date.now(),
        });
        added += 1;
        continue;
      }

      if (snap.customPresets.length >= MAX_EXPRESSION_PRESETS) {
        skipped += 1;
        continue;
      }
      snap.customPresets.push({
        id: generateUniquePresetId(snap.customPresets, "exp_imp"),
        name,
        note,
        property: pObj.property,
        rule: parsedRule.rule,
        bakeFps,
        createdAt: Date.now(),
      });
      added += 1;
    }

    if (validCount === 0) {
      return fail(`取り込める有効なプリセットが 0 件でした（無効 ${invalid} 件）。`, invalid);
    }

    if (added > 0 || overwritten > 0) {
      const commit = commitProjectChange(pid, snap, { pushUndo: true });
      if (!commit.ok) {
        return fail(commit.error ?? "取り込み結果の保存に失敗したため元に戻しました。", invalid);
      }
    }

    return {
      ok: true,
      added,
      overwritten,
      skipped,
      clamped,
      invalid,
      message: `取り込み完了：追加 ${added} / 上書き ${overwritten} / スキップ ${skipped} / 範囲補正 ${clamped} / 無効 ${invalid} 件。`,
    };
  },
};
