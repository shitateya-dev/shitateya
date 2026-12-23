import { useSyncExternalStore } from "react";
import {
  DEFAULT_SHAPE_REPEATER_CONFIG,
  normalizeShapeRepeaterConfig,
  type ShapeRepeaterConfig,
  type ShapeRepeaterPreset,
  stripLocalPaths,
  validateStrictShapeRepeaterConfig,
} from "./shapeRepeaterEngine";

export const SHAPE_REPEATER_STORAGE_PREFIX = "shitateya.timeline.shapeRepeater.v1";
export const SHAPE_REPEATER_PACK_SCHEMA = "shitateya.shape-repeater-pack";
export const SHAPE_REPEATER_PACK_VERSION = 1;
export const MAX_CUSTOM_SHAPE_PRESETS = 64;
export const MAX_SHAPE_REPEATER_HISTORY = 50;
export const MAX_SHAPE_REPEATER_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_SHAPE_REPEATER_JSON_DEPTH = 16;
export const MAX_SHAPE_REPEATER_JSON_NODES = 10_000;
export const MAX_PRESET_NAME_LENGTH = 48;
export const MAX_PRESET_NOTE_LENGTH = 160;

export interface CustomShapeRepeaterPreset extends ShapeRepeaterPreset {
  readonly builtIn: false;
  readonly updatedAtMs: number;
}

export interface ProjectShapeRepeaterSnapshot {
  readonly config: ShapeRepeaterConfig;
  readonly activePresetId: string | null;
  readonly customPresets: readonly CustomShapeRepeaterPreset[];
}

interface HistoryBucket {
  undoStack: ProjectShapeRepeaterSnapshot[];
  redoStack: ProjectShapeRepeaterSnapshot[];
}

export interface ShapeRepeaterStoreView {
  readonly snapshot: ProjectShapeRepeaterSnapshot;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly storageError: string | null;
}

export interface StoreMutationResult {
  readonly ok: boolean;
  readonly message: string;
}

export interface PresetSaveResult {
  readonly ok: boolean;
  readonly preset?: CustomShapeRepeaterPreset;
  readonly message: string;
}

export interface PackImportResult {
  readonly ok: boolean;
  readonly added: number;
  readonly overwritten: number;
  readonly message: string;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters in preset text and JSON keys
const CTRL_CHAR_RE = /[\x00-\x1F\x7F]/;
const JSON_NUMBER_STICKY_RE = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
let customPresetIdSeq = 0;

const snapshotsByProject = new Map<string, ProjectShapeRepeaterSnapshot>();
const historiesByProject = new Map<string, HistoryBucket>();
const viewsByProject = new Map<string, ShapeRepeaterStoreView>();
const errorsByProject = new Map<string, string | null>();
const hydratedProjects = new Set<string>();
const listenersByProject = new Map<string, Set<() => void>>();

function createEmptySnapshot(): ProjectShapeRepeaterSnapshot {
  return {
    config: { ...DEFAULT_SHAPE_REPEATER_CONFIG },
    activePresetId: null,
    customPresets: [],
  };
}

function cloneSnapshot(snap: ProjectShapeRepeaterSnapshot): ProjectShapeRepeaterSnapshot {
  return {
    config: { ...snap.config },
    activePresetId: snap.activePresetId,
    customPresets: snap.customPresets.map((p) => ({ ...p, config: { ...p.config } })),
  };
}

function normalizeProjectKey(projectId: string | null | undefined): string {
  const cleaned = typeof projectId === "string" ? projectId.trim() : "";
  return cleaned.length > 0 ? cleaned : "default";
}

export function getShapeRepeaterStorageKey(projectId: string | null | undefined): string {
  return `${SHAPE_REPEATER_STORAGE_PREFIX}:${encodeURIComponent(normalizeProjectKey(projectId))}`;
}

function getStorageSafe(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function notify(projKey: string): void {
  const bucket = getHistory(projKey);
  const snap = snapshotsByProject.get(projKey) ?? createEmptySnapshot();
  viewsByProject.set(projKey, {
    snapshot: snap,
    canUndo: bucket.undoStack.length > 0,
    canRedo: bucket.redoStack.length > 0,
    storageError: errorsByProject.get(projKey) ?? null,
  });
  const set = listenersByProject.get(projKey);
  if (set) {
    for (const listener of set) {
      listener();
    }
  }
}

function getHistory(projKey: string): HistoryBucket {
  let bucket = historiesByProject.get(projKey);
  if (!bucket) {
    bucket = { undoStack: [], redoStack: [] };
    historiesByProject.set(projKey, bucket);
  }
  return bucket;
}

export function validateStrictJsonText(
  raw: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, reason: "JSON テキストが空です。" };
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    return { ok: false, reason: "先頭に BOM が付いた JSON は受け入れません。" };
  }
  const byteLength = new TextEncoder().encode(raw).byteLength;
  if (byteLength > MAX_SHAPE_REPEATER_PACK_BYTES) {
    return {
      ok: false,
      reason: `JSON サイズが上限（1 MiB）を超えています（${byteLength} bytes）。`,
    };
  }

  let i = 0;
  const n = raw.length;
  let nodes = 0;

  const fail = (reason: string) => ({ ok: false as const, reason });
  const bumpNode = (): boolean => {
    nodes += 1;
    return nodes <= MAX_SHAPE_REPEATER_JSON_NODES;
  };
  const skipWs = () => {
    while (i < n) {
      const c = raw.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
        i += 1;
      } else {
        break;
      }
    }
  };

  const readHex4 = (): number | null => {
    if (i + 4 > n) return null;
    const hex = raw.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
    i += 4;
    return Number.parseInt(hex, 16);
  };

  const parseStringToken = (
    isObjectKey: boolean,
  ):
    | { readonly ok: true; readonly value: string }
    | { readonly ok: false; readonly reason: string } => {
    if (raw[i] !== '"') return fail("文字列リテラルが必要です。");
    i += 1;
    let out = "";
    while (i < n) {
      const ch = raw[i];
      const code = raw.charCodeAt(i);
      if (ch === '"') {
        i += 1;
        if (isObjectKey) {
          if (FORBIDDEN_KEYS.has(out)) {
            return fail(`危険なオブジェクトキー "${out}" を検出したため拒否しました。`);
          }
          if (CTRL_CHAR_RE.test(out)) {
            return fail("制御文字を含むオブジェクトキーは許可されません。");
          }
        }
        return { ok: true, value: out };
      }
      if (code < 0x20) {
        return fail("JSON 文字列内に生の制御文字が含まれています。");
      }
      if (ch === "\\") {
        i += 1;
        if (i >= n) return fail("不完全なエスケープシーケンスです。");
        const esc = raw[i];
        i += 1;
        switch (esc) {
          case '"':
            out += '"';
            break;
          case "\\":
            out += "\\";
            break;
          case "/":
            out += "/";
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u": {
            const cp = readHex4();
            if (cp === null) return fail("不正な \\uXXXX エスケープです。");
            if (isObjectKey && (cp < 0x20 || cp === 0x7f)) {
              return fail("制御文字エスケープを含むオブジェクトキーは許可されません。");
            }
            out += String.fromCharCode(cp);
            break;
          }
          default:
            return fail("不正な JSON エスケープ文字です。");
        }
      } else {
        out += ch;
        i += 1;
      }
    }
    return fail("閉じられていない JSON 文字列です。");
  };

  const parseValue = (
    depth: number,
  ): { readonly ok: true } | { readonly ok: false; readonly reason: string } => {
    skipWs();
    if (i >= n) return fail("予期しない JSON 終端です。");
    if (!bumpNode()) {
      return fail(`JSON ノード数が上限（${MAX_SHAPE_REPEATER_JSON_NODES}）を超えています。`);
    }
    const ch = raw[i];
    if (ch === "{") {
      if (depth > MAX_SHAPE_REPEATER_JSON_DEPTH) {
        return fail(`JSON ネスト深さが上限（${MAX_SHAPE_REPEATER_JSON_DEPTH}）を超えています。`);
      }
      i += 1;
      skipWs();
      if (raw[i] === "}") {
        i += 1;
        return { ok: true };
      }
      const seenKeys = new Set<string>();
      while (i < n) {
        skipWs();
        const keyRes = parseStringToken(true);
        if (!keyRes.ok) return keyRes;
        if (seenKeys.has(keyRes.value)) {
          return fail(`重複したオブジェクトキー "${keyRes.value}" を検出したため拒否しました。`);
        }
        seenKeys.add(keyRes.value);
        if (!bumpNode()) {
          return fail(`JSON ノード数が上限（${MAX_SHAPE_REPEATER_JSON_NODES}）を超えています。`);
        }
        skipWs();
        if (raw[i] !== ":") return fail("オブジェクトのコロンが欠落しています。");
        i += 1;
        const valRes = parseValue(depth + 1);
        if (!valRes.ok) return valRes;
        skipWs();
        if (raw[i] === ",") {
          i += 1;
          continue;
        }
        if (raw[i] === "}") {
          i += 1;
          return { ok: true };
        }
        return fail("オブジェクト構文が不正です。");
      }
      return fail("閉じられていない JSON オブジェクトです。");
    }
    if (ch === "[") {
      if (depth > MAX_SHAPE_REPEATER_JSON_DEPTH) {
        return fail(`JSON ネスト深さが上限（${MAX_SHAPE_REPEATER_JSON_DEPTH}）を超えています。`);
      }
      i += 1;
      skipWs();
      if (raw[i] === "]") {
        i += 1;
        return { ok: true };
      }
      while (i < n) {
        const valRes = parseValue(depth + 1);
        if (!valRes.ok) return valRes;
        skipWs();
        if (raw[i] === ",") {
          i += 1;
          continue;
        }
        if (raw[i] === "]") {
          i += 1;
          return { ok: true };
        }
        return fail("配列構文が不正です。");
      }
      return fail("閉じられていない JSON 配列です。");
    }
    if (ch === '"') {
      const strRes = parseStringToken(false);
      return strRes.ok ? { ok: true } : strRes;
    }
    if (ch === "t") {
      if (raw.slice(i, i + 4) === "true") {
        i += 4;
        return { ok: true };
      }
      return fail("不正なリテラルです。");
    }
    if (ch === "f") {
      if (raw.slice(i, i + 5) === "false") {
        i += 5;
        return { ok: true };
      }
      return fail("不正なリテラルです。");
    }
    if (ch === "n") {
      if (raw.slice(i, i + 4) === "null") {
        i += 4;
        return { ok: true };
      }
      return fail("不正なリテラルです。");
    }
    JSON_NUMBER_STICKY_RE.lastIndex = i;
    const numMatch = JSON_NUMBER_STICKY_RE.exec(raw);
    if (numMatch) {
      i += numMatch[0].length;
      return { ok: true };
    }
    return fail("不正な JSON 値です。");
  };

  const rootRes = parseValue(1);
  if (!rootRes.ok) return rootRes;
  skipWs();
  if (i !== n) {
    return fail("JSON 末尾に不要な文字が含まれています。");
  }
  return { ok: true };
}

function hasForbiddenOwnPropertyRecursive(value: unknown, depth = 1): boolean {
  if (depth > MAX_SHAPE_REPEATER_JSON_DEPTH + 1) return true;
  if (!value || typeof value !== "object") return false;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key) || CTRL_CHAR_RE.test(key)) {
      return true;
    }
    const child = (value as Record<string, unknown>)[key];
    if (child && typeof child === "object" && hasForbiddenOwnPropertyRecursive(child, depth + 1)) {
      return true;
    }
  }
  return false;
}

function sanitizePresetId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim();
  if (cleaned.length < 1 || cleaned.length > 64) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(cleaned)) return null;
  if (FORBIDDEN_KEYS.has(cleaned)) return null;
  return cleaned;
}

function validatePresetNameNote(
  nameRaw: unknown,
  noteRaw: unknown,
):
  | { readonly ok: true; readonly name: string; readonly note: string }
  | { readonly ok: false; readonly message: string } {
  if (typeof nameRaw !== "string") {
    return { ok: false, message: "プリセット名を入力してください。" };
  }
  if (CTRL_CHAR_RE.test(nameRaw)) {
    return { ok: false, message: "プリセット名に制御文字は使用できません。" };
  }
  const name = stripLocalPaths(nameRaw).trim();
  if (name.length < 1 || name.length > MAX_PRESET_NAME_LENGTH) {
    return {
      ok: false,
      message: `プリセット名は 1〜${MAX_PRESET_NAME_LENGTH} 文字で入力してください。`,
    };
  }
  const noteStr = typeof noteRaw === "string" ? noteRaw : "";
  if (CTRL_CHAR_RE.test(noteStr)) {
    return { ok: false, message: "メモに制御文字は使用できません。" };
  }
  const note = stripLocalPaths(noteStr).trim();
  if (note.length > MAX_PRESET_NOTE_LENGTH) {
    return { ok: false, message: `メモは ${MAX_PRESET_NOTE_LENGTH} 文字以内で入力してください。` };
  }
  return { ok: true, name, note };
}

function parseSnapshotFromObject(raw: unknown): ProjectShapeRepeaterSnapshot | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (hasForbiddenOwnPropertyRecursive(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const configRes = validateStrictShapeRepeaterConfig(obj.config);
  if (!configRes.ok) return null;

  const activePresetId =
    obj.activePresetId === null || obj.activePresetId === undefined
      ? null
      : typeof obj.activePresetId === "string" && obj.activePresetId.length <= 64
        ? obj.activePresetId
        : null;

  const presetsRaw = obj.customPresets;
  if (!Array.isArray(presetsRaw) || presetsRaw.length > MAX_CUSTOM_SHAPE_PRESETS) {
    return null;
  }
  const customPresets: CustomShapeRepeaterPreset[] = [];
  const seenIds = new Set<string>();
  for (const item of presetsRaw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const p = item as Record<string, unknown>;
    const id = sanitizePresetId(p.id);
    if (!id || seenIds.has(id)) return null;
    const textRes = validatePresetNameNote(p.name, p.note ?? "");
    if (!textRes.ok) return null;
    const cfgRes = validateStrictShapeRepeaterConfig(p.config);
    if (!cfgRes.ok) return null;
    const updatedAtMs =
      typeof p.updatedAtMs === "number" && Number.isFinite(p.updatedAtMs) && p.updatedAtMs >= 0
        ? Math.round(p.updatedAtMs)
        : 0;
    seenIds.add(id);
    customPresets.push({
      id,
      name: textRes.name,
      note: textRes.note,
      builtIn: false,
      config: cfgRes.config,
      updatedAtMs,
    });
  }
  return { config: configRes.config, activePresetId, customPresets };
}

function hydrateProjectIfNeeded(projKey: string): void {
  if (hydratedProjects.has(projKey)) return;
  hydratedProjects.add(projKey);
  const storage = getStorageSafe();
  if (!storage) {
    snapshotsByProject.set(projKey, createEmptySnapshot());
    notify(projKey);
    return;
  }
  const key = getShapeRepeaterStorageKey(projKey);
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    snapshotsByProject.set(projKey, createEmptySnapshot());
    errorsByProject.set(projKey, "保存データの読み込みに失敗したため初期状態で開始しました。");
    notify(projKey);
    return;
  }
  if (!raw) {
    snapshotsByProject.set(projKey, createEmptySnapshot());
    notify(projKey);
    return;
  }
  const scan = validateStrictJsonText(raw);
  if (!scan.ok) {
    snapshotsByProject.set(projKey, createEmptySnapshot());
    errorsByProject.set(projKey, "保存データが破損していたため初期状態へ復旧しました。");
    notify(projKey);
    return;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    const snap = parseSnapshotFromObject(parsed);
    if (!snap) {
      snapshotsByProject.set(projKey, createEmptySnapshot());
      errorsByProject.set(projKey, "保存データの形式が不正だったため初期状態へ復旧しました。");
    } else {
      snapshotsByProject.set(projKey, snap);
      errorsByProject.set(projKey, null);
    }
  } catch {
    snapshotsByProject.set(projKey, createEmptySnapshot());
    errorsByProject.set(projKey, "保存データの解析に失敗したため初期状態へ復旧しました。");
  }
  notify(projKey);
}

function rollbackAll(
  projKey: string,
  prevSnapshot: ProjectShapeRepeaterSnapshot,
  prevUndo: ProjectShapeRepeaterSnapshot[],
  prevRedo: ProjectShapeRepeaterSnapshot[],
  prevRawStorage: string | null,
  storageKey: string,
  errorMessage: string,
): void {
  snapshotsByProject.set(projKey, prevSnapshot);
  historiesByProject.set(projKey, { undoStack: prevUndo, redoStack: prevRedo });
  const storage = getStorageSafe();
  if (storage) {
    try {
      if (prevRawStorage === null) {
        storage.removeItem(storageKey);
      } else {
        storage.setItem(storageKey, prevRawStorage);
      }
    } catch {
      // Secondary rollback failure must not crash the UI
    }
  }
  errorsByProject.set(projKey, errorMessage);
  notify(projKey);
}

function commitSnapshotWithReadback(
  projKey: string,
  nextSnapshot: ProjectShapeRepeaterSnapshot,
  historyMode: "push" | "undo" | "redo",
): StoreMutationResult {
  hydrateProjectIfNeeded(projKey);
  const prevSnapshot = cloneSnapshot(snapshotsByProject.get(projKey) ?? createEmptySnapshot());
  const bucket = getHistory(projKey);
  const prevUndo = bucket.undoStack.map(cloneSnapshot);
  const prevRedo = bucket.redoStack.map(cloneSnapshot);

  const storage = getStorageSafe();
  const storageKey = getShapeRepeaterStorageKey(projKey);
  let prevRawStorage: string | null = null;
  if (storage) {
    try {
      prevRawStorage = storage.getItem(storageKey);
    } catch {
      prevRawStorage = null;
    }
  }

  let nextUndo = prevUndo;
  let nextRedo = prevRedo;
  if (historyMode === "push") {
    nextUndo = [...prevUndo, prevSnapshot];
    if (nextUndo.length > MAX_SHAPE_REPEATER_HISTORY) {
      nextUndo = nextUndo.slice(nextUndo.length - MAX_SHAPE_REPEATER_HISTORY);
    }
    nextRedo = [];
  } else if (historyMode === "undo") {
    if (prevUndo.length === 0) {
      return { ok: false, message: "取り消せる操作はありません。" };
    }
    nextUndo = prevUndo.slice(0, prevUndo.length - 1);
    nextRedo = [...prevRedo, prevSnapshot];
  } else {
    if (prevRedo.length === 0) {
      return { ok: false, message: "やり直せる操作はありません。" };
    }
    nextRedo = prevRedo.slice(0, prevRedo.length - 1);
    nextUndo = [...prevUndo, prevSnapshot];
  }

  snapshotsByProject.set(projKey, cloneSnapshot(nextSnapshot));
  historiesByProject.set(projKey, { undoStack: nextUndo, redoStack: nextRedo });

  if (storage) {
    const serialized = JSON.stringify(nextSnapshot);
    try {
      storage.setItem(storageKey, serialized);
      const readback = storage.getItem(storageKey);
      if (readback !== serialized) {
        rollbackAll(
          projKey,
          prevSnapshot,
          prevUndo,
          prevRedo,
          prevRawStorage,
          storageKey,
          "保存データの読み戻し検証に失敗したため変更をロールバックしました。",
        );
        return {
          ok: false,
          message: "保存データの読み戻し検証に失敗したため変更をロールバックしました。",
        };
      }
    } catch {
      rollbackAll(
        projKey,
        prevSnapshot,
        prevUndo,
        prevRedo,
        prevRawStorage,
        storageKey,
        "保存先への書き込みに失敗したため変更をロールバックしました。",
      );
      return {
        ok: false,
        message: "保存先への書き込みに失敗したため変更をロールバックしました。",
      };
    }
  }

  errorsByProject.set(projKey, null);
  notify(projKey);
  return { ok: true, message: "保存しました。" };
}

export function getShapeRepeaterStoreView(
  projectId: string | null | undefined,
): ShapeRepeaterStoreView {
  const projKey = normalizeProjectKey(projectId);
  hydrateProjectIfNeeded(projKey);
  let cached = viewsByProject.get(projKey);
  if (!cached) {
    const bucket = getHistory(projKey);
    cached = {
      snapshot: snapshotsByProject.get(projKey) ?? createEmptySnapshot(),
      canUndo: bucket.undoStack.length > 0,
      canRedo: bucket.redoStack.length > 0,
      storageError: errorsByProject.get(projKey) ?? null,
    };
    viewsByProject.set(projKey, cached);
  }
  return cached;
}

export function subscribeShapeRepeaterStore(
  projectId: string | null | undefined,
  listener: () => void,
): () => void {
  const projKey = normalizeProjectKey(projectId);
  let set = listenersByProject.get(projKey);
  if (!set) {
    set = new Set();
    listenersByProject.set(projKey, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      listenersByProject.delete(projKey);
    }
  };
}

export function useShapeRepeaterStore(
  projectId: string | null | undefined,
): ShapeRepeaterStoreView {
  return useSyncExternalStore(
    (listener) => subscribeShapeRepeaterStore(projectId, listener),
    () => getShapeRepeaterStoreView(projectId),
    () => getShapeRepeaterStoreView(projectId),
  );
}

export const shapeRepeaterStoreActions = {
  updateConfig(
    projectId: string | null | undefined,
    patch: Partial<ShapeRepeaterConfig>,
    activePresetId: string | null = null,
  ): StoreMutationResult & { readonly clamped: boolean; readonly warnings: readonly string[] } {
    const projKey = normalizeProjectKey(projectId);
    const current = getShapeRepeaterStoreView(projKey).snapshot;
    const normalized = normalizeShapeRepeaterConfig({ ...current.config, ...patch });
    const next: ProjectShapeRepeaterSnapshot = {
      ...current,
      config: normalized.config,
      activePresetId,
    };
    const res = commitSnapshotWithReadback(projKey, next, "push");
    return { ...res, clamped: normalized.clamped, warnings: normalized.warnings };
  },

  applyPreset(
    projectId: string | null | undefined,
    preset: ShapeRepeaterPreset,
  ): StoreMutationResult {
    const projKey = normalizeProjectKey(projectId);
    const current = getShapeRepeaterStoreView(projKey).snapshot;
    const normalized = normalizeShapeRepeaterConfig(preset.config);
    const next: ProjectShapeRepeaterSnapshot = {
      ...current,
      config: normalized.config,
      activePresetId: preset.id,
    };
    return commitSnapshotWithReadback(projKey, next, "push");
  },

  saveCustomPreset(
    projectId: string | null | undefined,
    nameRaw: string,
    noteRaw: string,
    overwriteId?: string | null,
  ): PresetSaveResult {
    const projKey = normalizeProjectKey(projectId);
    const current = getShapeRepeaterStoreView(projKey).snapshot;
    const textRes = validatePresetNameNote(nameRaw, noteRaw);
    if (!textRes.ok) {
      return { ok: false, message: textRes.message };
    }

    const existingIdx = overwriteId
      ? current.customPresets.findIndex((p) => p.id === overwriteId)
      : current.customPresets.findIndex((p) => p.name === textRes.name);

    const nowMs = Date.now();
    if (existingIdx >= 0) {
      const existing = current.customPresets[existingIdx];
      const updated: CustomShapeRepeaterPreset = {
        id: existing.id,
        name: textRes.name,
        note: textRes.note,
        builtIn: false,
        config: { ...current.config },
        updatedAtMs: nowMs,
      };
      const nextPresets = current.customPresets.map((p, idx) =>
        idx === existingIdx ? updated : p,
      );
      const res = commitSnapshotWithReadback(
        projKey,
        {
          ...current,
          activePresetId: updated.id,
          customPresets: nextPresets,
        },
        "push",
      );
      return res.ok
        ? {
            ok: true,
            preset: updated,
            message: `プリセット「${updated.name}」を上書き保存しました。`,
          }
        : { ok: false, message: res.message };
    }

    if (current.customPresets.length >= MAX_CUSTOM_SHAPE_PRESETS) {
      return {
        ok: false,
        message: `カスタムプリセット上限（${MAX_CUSTOM_SHAPE_PRESETS} 件）に達しています。不要なプリセットを削除するか既存を上書きしてください。`,
      };
    }

    const existingIds = new Set(current.customPresets.map((p) => p.id));
    let id = "";
    do {
      customPresetIdSeq += 1;
      id = `custom_${nowMs.toString(36)}_${customPresetIdSeq.toString(36)}`;
    } while (existingIds.has(id));
    const created: CustomShapeRepeaterPreset = {
      id,
      name: textRes.name,
      note: textRes.note,
      builtIn: false,
      config: { ...current.config },
      updatedAtMs: nowMs,
    };
    const res = commitSnapshotWithReadback(
      projKey,
      {
        ...current,
        activePresetId: created.id,
        customPresets: [...current.customPresets, created],
      },
      "push",
    );
    return res.ok
      ? { ok: true, preset: created, message: `プリセット「${created.name}」を保存しました。` }
      : { ok: false, message: res.message };
  },

  deleteCustomPreset(projectId: string | null | undefined, presetId: string): StoreMutationResult {
    const projKey = normalizeProjectKey(projectId);
    const current = getShapeRepeaterStoreView(projKey).snapshot;
    const exists = current.customPresets.some((p) => p.id === presetId);
    if (!exists) {
      return { ok: false, message: "対象のカスタムプリセットが見つかりません。" };
    }
    const nextPresets = current.customPresets.filter((p) => p.id !== presetId);
    const nextActive = current.activePresetId === presetId ? null : current.activePresetId;
    const res = commitSnapshotWithReadback(
      projKey,
      { ...current, activePresetId: nextActive, customPresets: nextPresets },
      "push",
    );
    return res.ok ? { ok: true, message: "プリセットを削除しました。" } : res;
  },

  undo(projectId: string | null | undefined): StoreMutationResult {
    const projKey = normalizeProjectKey(projectId);
    const bucket = getHistory(projKey);
    if (bucket.undoStack.length === 0) {
      return { ok: false, message: "取り消せる操作はありません。" };
    }
    const target = cloneSnapshot(bucket.undoStack[bucket.undoStack.length - 1]);
    return commitSnapshotWithReadback(projKey, target, "undo");
  },

  redo(projectId: string | null | undefined): StoreMutationResult {
    const projKey = normalizeProjectKey(projectId);
    const bucket = getHistory(projKey);
    if (bucket.redoStack.length === 0) {
      return { ok: false, message: "やり直せる操作はありません。" };
    }
    const target = cloneSnapshot(bucket.redoStack[bucket.redoStack.length - 1]);
    return commitSnapshotWithReadback(projKey, target, "redo");
  },

  exportPackJson(projectId: string | null | undefined): string {
    const current = getShapeRepeaterStoreView(projectId).snapshot;
    return JSON.stringify(
      {
        schema: SHAPE_REPEATER_PACK_SCHEMA,
        version: SHAPE_REPEATER_PACK_VERSION,
        config: current.config,
        customPresets: current.customPresets,
      },
      null,
      2,
    );
  },

  importPackJson(projectId: string | null | undefined, rawJson: string): PackImportResult {
    const projKey = normalizeProjectKey(projectId);
    const scan = validateStrictJsonText(rawJson);
    if (!scan.ok) {
      return { ok: false, added: 0, overwritten: 0, message: scan.reason };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return { ok: false, added: 0, overwritten: 0, message: "JSON の構文解析に失敗しました。" };
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        message: "パックのルートはオブジェクトである必要があります。",
      };
    }
    if (hasForbiddenOwnPropertyRecursive(parsed)) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        message: "危険なプロパティキーを検出したため拒否しました。",
      };
    }

    const root = parsed as Record<string, unknown>;
    if (root.schema !== SHAPE_REPEATER_PACK_SCHEMA) {
      return { ok: false, added: 0, overwritten: 0, message: "パックのスキーマ名が一致しません。" };
    }
    if (root.version !== SHAPE_REPEATER_PACK_VERSION) {
      return { ok: false, added: 0, overwritten: 0, message: "パックのバージョンが未対応です。" };
    }

    const configRes = validateStrictShapeRepeaterConfig(root.config);
    if (!configRes.ok) {
      return { ok: false, added: 0, overwritten: 0, message: configRes.reason };
    }

    if (!Array.isArray(root.customPresets)) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        message: "customPresets 配列が欠落しています。",
      };
    }

    const incomingPresets: CustomShapeRepeaterPreset[] = [];
    const seenIncoming = new Set<string>();
    for (const item of root.customPresets) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return {
          ok: false,
          added: 0,
          overwritten: 0,
          message: "不正なプリセット要素が含まれています。",
        };
      }
      const p = item as Record<string, unknown>;
      const id = sanitizePresetId(p.id);
      if (!id || seenIncoming.has(id)) {
        return {
          ok: false,
          added: 0,
          overwritten: 0,
          message: "プリセット ID が不正または重複しています。",
        };
      }
      const textRes = validatePresetNameNote(p.name, p.note ?? "");
      if (!textRes.ok) {
        return { ok: false, added: 0, overwritten: 0, message: textRes.message };
      }
      const pCfgRes = validateStrictShapeRepeaterConfig(p.config);
      if (!pCfgRes.ok) {
        return {
          ok: false,
          added: 0,
          overwritten: 0,
          message: `プリセット「${textRes.name}」: ${pCfgRes.reason}`,
        };
      }
      const updatedAtMs =
        typeof p.updatedAtMs === "number" && Number.isFinite(p.updatedAtMs) && p.updatedAtMs >= 0
          ? Math.round(p.updatedAtMs)
          : Date.now();
      seenIncoming.add(id);
      incomingPresets.push({
        id,
        name: textRes.name,
        note: textRes.note,
        builtIn: false,
        config: pCfgRes.config,
        updatedAtMs,
      });
    }

    const current = getShapeRepeaterStoreView(projKey).snapshot;
    const mergedMap = new Map<string, CustomShapeRepeaterPreset>();
    for (const existing of current.customPresets) {
      mergedMap.set(existing.id, existing);
    }
    let added = 0;
    let overwritten = 0;
    for (const inc of incomingPresets) {
      if (mergedMap.has(inc.id)) {
        overwritten += 1;
      } else {
        added += 1;
      }
      mergedMap.set(inc.id, inc);
    }

    if (mergedMap.size > MAX_CUSTOM_SHAPE_PRESETS) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        message: `取り込み後の合計件数（${mergedMap.size} 件）が上限 ${MAX_CUSTOM_SHAPE_PRESETS} 件を超えるため中止しました。`,
      };
    }

    const nextSnapshot: ProjectShapeRepeaterSnapshot = {
      config: configRes.config,
      activePresetId: null,
      customPresets: Array.from(mergedMap.values()),
    };
    const commitRes = commitSnapshotWithReadback(projKey, nextSnapshot, "push");
    if (!commitRes.ok) {
      return { ok: false, added: 0, overwritten: 0, message: commitRes.message };
    }
    return {
      ok: true,
      added,
      overwritten,
      message: `パックを取り込みました（追加 ${added} 件・上書き ${overwritten} 件）。`,
    };
  },

  clearError(projectId: string | null | undefined): void {
    const projKey = normalizeProjectKey(projectId);
    errorsByProject.set(projKey, null);
    notify(projKey);
  },

  resetProjectForTest(projectId: string | null | undefined): void {
    const projKey = normalizeProjectKey(projectId);
    snapshotsByProject.delete(projKey);
    historiesByProject.delete(projKey);
    viewsByProject.delete(projKey);
    errorsByProject.delete(projKey);
    hydratedProjects.delete(projKey);
    notify(projKey);
  },

  resetAllForTest(): void {
    snapshotsByProject.clear();
    historiesByProject.clear();
    viewsByProject.clear();
    errorsByProject.clear();
    hydratedProjects.clear();
    listenersByProject.clear();
  },
};
