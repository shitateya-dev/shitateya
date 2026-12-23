/**
 * Project-isolated persistent store for Motion Graphics Templates (Issue #1268).
 *
 * - Namespace isolation per `projectId` inside `shitateya.mogrt_templates.v1`
 * - `useSyncExternalStore` compatible snapshot subscription
 * - 50-step Undo / Redo per project
 * - 3-point rollback (memory state, history, prior alert) on storage write failure
 * - Strict separation between single-pack limit (1 MiB / 10k nodes / depth 16)
 *   and combined storage restore limit (4 MiB / 100k nodes / depth 16)
 * - Per-project corruption isolation keeping healthy projects' `knownGoodRaw` intact
 * - Non-destructive read snapshots preserving `readOnlyCacheCorrupted` and single alert
 */

import { useSyncExternalStore } from "react";
import {
  cloneTemplate,
  createDefaultTemplates,
  inspectStrictJsonObject,
  MAX_MOGRT_HISTORY,
  MAX_MOGRT_JSON_DEPTH,
  MAX_MOGRT_STORAGE_BYTES,
  MAX_MOGRT_STORAGE_NODES,
  MAX_MOGRT_TEMPLATES,
  MOGRT_STORAGE_KEY,
  MOGRT_STORAGE_SCHEMA,
  MOGRT_STORAGE_VERSION,
  type MotionGraphicsTemplate,
  utf8ByteLength,
  validateTemplatesList,
} from "./motionGraphicsTemplateEngine";

export interface MogrtHistoryStack {
  readonly past: readonly (readonly MotionGraphicsTemplate[])[];
  readonly future: readonly (readonly MotionGraphicsTemplate[])[];
}

export interface MogrtProjectBucket {
  readonly templates: readonly MotionGraphicsTemplate[];
  readonly selectedId: string | null;
  readonly history: MogrtHistoryStack;
  readonly readOnlyCacheCorrupted: boolean;
  readonly corruptionErrorJa: string | null;
  readonly actionErrorJa: string | null;
  readonly knownGoodRaw: string | null;
}

export interface MogrtSnapshot {
  readonly projectId: string;
  readonly templates: readonly MotionGraphicsTemplate[];
  readonly selectedId: string | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly readOnlyCacheCorrupted: boolean;
  readonly activeAlertJa: string | null;
}

export interface MogrtMutationResult {
  readonly ok: boolean;
  readonly errorJa?: string;
}

const DEFAULT_PROJECT_ID = "default";

let hydrated = false;
let envelopeCorrupted = false;
let envelopeErrorJa: string | null = null;
const buckets = new Map<string, MogrtProjectBucket>();
const cachedSnapshots = new Map<string, MogrtSnapshot>();
const listeners = new Set<() => void>();

function normalizeProjectId(projectId?: string): string {
  if (typeof projectId !== "string") return DEFAULT_PROJECT_ID;
  const trimmed = projectId.trim();
  if (!trimmed || trimmed === "__proto__" || trimmed === "constructor" || trimmed === "prototype") {
    return DEFAULT_PROJECT_ID;
  }
  return trimmed.slice(0, 80);
}

function defaultStorage(): Storage | null {
  try {
    return typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage ?? null)
      : null;
  } catch {
    return null;
  }
}

function cloneList(list: readonly MotionGraphicsTemplate[]): MotionGraphicsTemplate[] {
  return list.map((tpl) => cloneTemplate(tpl));
}

function makeFreshBucket(
  templates: readonly MotionGraphicsTemplate[] = createDefaultTemplates(),
  knownGoodRaw: string | null = null,
): MogrtProjectBucket {
  const cloned = cloneList(templates);
  return {
    templates: cloned,
    selectedId: cloned[0]?.id ?? null,
    history: { past: [], future: [] },
    readOnlyCacheCorrupted: false,
    corruptionErrorJa: null,
    actionErrorJa: null,
    knownGoodRaw,
  };
}

function buildSnapshot(projectId: string, bucket: MogrtProjectBucket): MogrtSnapshot {
  const isCorrupted = envelopeCorrupted || bucket.readOnlyCacheCorrupted;
  const activeAlertJa = envelopeCorrupted
    ? envelopeErrorJa
    : bucket.readOnlyCacheCorrupted
      ? bucket.corruptionErrorJa
      : bucket.actionErrorJa;
  return {
    projectId,
    templates: bucket.templates,
    selectedId: bucket.selectedId,
    canUndo: !isCorrupted && bucket.history.past.length > 0,
    canRedo: !isCorrupted && bucket.history.future.length > 0,
    undoCount: bucket.history.past.length,
    redoCount: bucket.history.future.length,
    readOnlyCacheCorrupted: isCorrupted,
    activeAlertJa,
  };
}

function notifyListeners(): void {
  cachedSnapshots.clear();
  for (const listener of listeners) {
    listener();
  }
}

function snapshotBucketsMap(): Map<string, MogrtProjectBucket> {
  const copy = new Map<string, MogrtProjectBucket>();
  for (const [k, v] of buckets.entries()) {
    copy.set(k, v);
  }
  return copy;
}

function restoreBucketsMap(prev: Map<string, MogrtProjectBucket>): void {
  buckets.clear();
  for (const [k, v] of prev.entries()) {
    buckets.set(k, v);
  }
}

/**
 * Shallow-tolerant scanner for the combined storage envelope's `projects` map.
 * Ensures a single corrupted/polluted project bucket only isolates THAT project,
 * preserving every healthy sibling project's `knownGoodRaw` slice.
 */
function scanProjectsMapSlices(
  rawProjects: string,
):
  | { ok: true; entries: Map<string, { raw: string; polluted: boolean }> }
  | { ok: false; errorJa: string } {
  const n = rawProjects.length;
  let i = 0;
  const skipWs = (): void => {
    while (
      i < n &&
      (rawProjects[i] === " " ||
        rawProjects[i] === "\t" ||
        rawProjects[i] === "\n" ||
        rawProjects[i] === "\r")
    ) {
      i += 1;
    }
  };
  const skipString = (): string => {
    if (rawProjects[i] !== '"') throw new Error("プロジェクトキーが不正です。");
    i += 1;
    let out = "";
    while (i < n) {
      const ch = rawProjects[i];
      if (ch === "\\") {
        if (i + 1 >= n) throw new Error("文字列が途中で終了しています。");
        out += rawProjects.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '"') {
        i += 1;
        return out;
      }
      out += ch;
      i += 1;
    }
    throw new Error("文字列が閉じていません。");
  };
  const skipValue = (): void => {
    skipWs();
    const ch = rawProjects[i];
    if (ch === '"') {
      skipString();
      return;
    }
    if (ch === "{" || ch === "[") {
      const open = ch;
      const close = ch === "{" ? "}" : "]";
      let depth = 0;
      while (i < n) {
        const c = rawProjects[i];
        if (c === '"') {
          skipString();
          continue;
        }
        if (c === open) depth += 1;
        else if (c === close) {
          depth -= 1;
          i += 1;
          if (depth === 0) return;
          continue;
        }
        i += 1;
      }
      throw new Error("括弧が閉じていません。");
    }
    while (i < n && rawProjects[i] !== "," && rawProjects[i] !== "}" && rawProjects[i] !== "]") {
      i += 1;
    }
  };

  try {
    skipWs();
    if (rawProjects[i] !== "{") {
      return { ok: false, errorJa: "保存データの作品マップが不正です。" };
    }
    i += 1;
    skipWs();
    const entries = new Map<string, { raw: string; polluted: boolean }>();
    if (rawProjects[i] === "}") {
      return { ok: true, entries };
    }
    while (true) {
      skipWs();
      const rawKey = skipString();
      let decodedKey = rawKey;
      try {
        decodedKey = JSON.parse(`"${rawKey}"`) as string;
      } catch {
        return { ok: false, errorJa: "保存データの作品識別子が破損しています。" };
      }
      skipWs();
      if (rawProjects[i] !== ":") return { ok: false, errorJa: "保存データの区切りが不正です。" };
      i += 1;
      skipWs();
      const valStart = i;
      skipValue();
      const valRaw = rawProjects.slice(valStart, i);
      const polluted =
        decodedKey === "__proto__" || decodedKey === "constructor" || decodedKey === "prototype";
      entries.set(decodedKey, { raw: valRaw, polluted: polluted || entries.has(decodedKey) });
      skipWs();
      if (rawProjects[i] === "}") return { ok: true, entries };
      if (rawProjects[i] !== ",") return { ok: false, errorJa: "保存データの区切りが不正です。" };
      i += 1;
    }
  } catch (err) {
    return {
      ok: false,
      errorJa: err instanceof Error ? err.message : "保存データが破損しています。",
    };
  }
}

function hydrateProjectEntry(rawSlice: string): MogrtProjectBucket {
  const inspected = inspectStrictJsonObject(rawSlice, {
    maxBytes: MAX_MOGRT_STORAGE_BYTES,
    maxNodes: MAX_MOGRT_STORAGE_NODES,
    maxDepth: MAX_MOGRT_JSON_DEPTH,
  });
  if (!inspected.ok) {
    return {
      templates: [],
      selectedId: null,
      history: { past: [], future: [] },
      readOnlyCacheCorrupted: true,
      corruptionErrorJa: `この作品の保存データが破損しているため保護モードです（${inspected.errorJa}）。初期状態に戻すか有効な JSON を読み込んでください。`,
      actionErrorJa: null,
      knownGoodRaw: null,
    };
  }
  const listRes = validateTemplatesList(inspected.value.templates);
  if (!listRes.ok) {
    return {
      templates: [],
      selectedId: null,
      history: { past: [], future: [] },
      readOnlyCacheCorrupted: true,
      corruptionErrorJa: `この作品の保存データが破損しているため保護モードです（${listRes.errorJa}）。初期状態に戻すか有効な JSON を読み込んでください。`,
      actionErrorJa: null,
      knownGoodRaw: null,
    };
  }
  return {
    templates: listRes.templates,
    selectedId: listRes.templates[0]?.id ?? null,
    history: { past: [], future: [] },
    readOnlyCacheCorrupted: false,
    corruptionErrorJa: null,
    actionErrorJa: null,
    knownGoodRaw: JSON.stringify({ templates: listRes.templates }),
  };
}

function extractTopLevelProjectsSlice(raw: string): string | null {
  // Fast reliable slice extraction for top-level `"projects": { ... }`
  const keyMatch = /"projects"\s*:/.exec(raw);
  if (!keyMatch) return null;
  let i = keyMatch.index + keyMatch[0].length;
  while (
    i < raw.length &&
    (raw[i] === " " || raw[i] === "\t" || raw[i] === "\n" || raw[i] === "\r")
  ) {
    i += 1;
  }
  if (raw[i] !== "{") return null;
  const start = i;
  let depth = 0;
  let inStr = false;
  while (i < raw.length) {
    const c = raw[i];
    if (inStr) {
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i += 1;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth += 1;
    else if (c === "}") {
      depth -= 1;
      if (depth === 0) return raw.slice(start, i + 1);
    }
    i += 1;
  }
  return null;
}

export function hydrateFromStorage(storage: Storage | null = defaultStorage()): void {
  if (hydrated) return;
  hydrated = true;
  envelopeCorrupted = false;
  envelopeErrorJa = null;
  buckets.clear();
  cachedSnapshots.clear();

  if (!storage) return;
  let raw: string | null = null;
  try {
    raw = storage.getItem(MOGRT_STORAGE_KEY);
  } catch {
    envelopeCorrupted = true;
    envelopeErrorJa = "保存領域を読み取れないため保護モードで起動しました。";
    return;
  }
  if (raw === null || raw.trim().length === 0) {
    return;
  }

  // Combined storage restore limit guard
  const totalBytes = utf8ByteLength(raw);
  if (totalBytes > MAX_MOGRT_STORAGE_BYTES) {
    envelopeCorrupted = true;
    envelopeErrorJa =
      "合算保存データが上限（4 MiB）を超えているため保護モードです。上書きを停止しています。";
    return;
  }

  // Strict top-level check first
  const strictAll = inspectStrictJsonObject(raw, {
    maxBytes: MAX_MOGRT_STORAGE_BYTES,
    maxNodes: MAX_MOGRT_STORAGE_NODES,
    maxDepth: MAX_MOGRT_JSON_DEPTH,
  });

  if (strictAll.ok) {
    if (
      strictAll.value.schema !== MOGRT_STORAGE_SCHEMA ||
      strictAll.value.version !== MOGRT_STORAGE_VERSION
    ) {
      envelopeCorrupted = true;
      envelopeErrorJa = "保存データの形式識別子が一致しないため保護モードで停止しています。";
      return;
    }
    const projectsSlice = strictAll.topLevelSlices.get("projects");
    if (!projectsSlice) {
      envelopeCorrupted = true;
      envelopeErrorJa = "保存データに作品領域が存在しないため保護モードで停止しています。";
      return;
    }
    const scanned = scanProjectsMapSlices(projectsSlice);
    if (!scanned.ok) {
      envelopeCorrupted = true;
      envelopeErrorJa = `保存データが破損しているため保護モードで停止しています（${scanned.errorJa}）。`;
      return;
    }
    for (const [projectId, entry] of scanned.entries.entries()) {
      if (entry.polluted) continue;
      buckets.set(projectId, hydrateProjectEntry(entry.raw));
    }
    return;
  }

  // Do not bypass combined storage node/depth limits via per-project fallback
  if (strictAll.errorJa.includes("ノード数上限") || strictAll.errorJa.includes("ネスト深さ上限")) {
    envelopeCorrupted = true;
    envelopeErrorJa = `合算保存データが上限を超えているため保護モードで停止しています（${strictAll.errorJa}）。`;
    return;
  }

  // Per-project isolation fallback: if only one project bucket contains corruption
  // or a polluted key (__proto__/constructor/prototype), keep healthy siblings intact.
  const projectsSlice = extractTopLevelProjectsSlice(raw);
  if (!projectsSlice) {
    envelopeCorrupted = true;
    envelopeErrorJa = `保存データが破損しているため保護モードで停止しています（${strictAll.errorJa}）。`;
    return;
  }
  if (!raw.includes(`"${MOGRT_STORAGE_SCHEMA}"`)) {
    envelopeCorrupted = true;
    envelopeErrorJa = "保存データの形式識別子が一致しないため保護モードで停止しています。";
    return;
  }
  const scanned = scanProjectsMapSlices(projectsSlice);
  if (!scanned.ok || scanned.entries.size === 0) {
    envelopeCorrupted = true;
    envelopeErrorJa = `保存データが破損しているため保護モードで停止しています（${strictAll.errorJa}）。`;
    return;
  }
  let validCount = 0;
  for (const [projectId, entry] of scanned.entries.entries()) {
    if (entry.polluted) {
      continue;
    }
    const hydratedBucket = hydrateProjectEntry(entry.raw);
    if (!hydratedBucket.readOnlyCacheCorrupted) validCount += 1;
    buckets.set(projectId, hydratedBucket);
  }
  if (validCount === 0 && !Array.from(buckets.values()).some((b) => b.readOnlyCacheCorrupted)) {
    envelopeCorrupted = true;
    envelopeErrorJa = `保存データが破損しているため保護モードで停止しています（${strictAll.errorJa}）。`;
  }
}

function serializeEnvelopeFromBuckets(): string {
  const parts: string[] = [];
  for (const [projectId, bucket] of buckets.entries()) {
    if (projectId === "__proto__" || projectId === "constructor" || projectId === "prototype") {
      continue;
    }
    // Preserve knownGoodRaw for isolated corrupted buckets so we never wipe siblings
    const payload = bucket.readOnlyCacheCorrupted
      ? bucket.knownGoodRaw
      : JSON.stringify({ templates: bucket.templates });
    if (payload === null) continue;
    parts.push(`${JSON.stringify(projectId)}:${payload}`);
  }
  return `{"schema":${JSON.stringify(MOGRT_STORAGE_SCHEMA)},"version":${MOGRT_STORAGE_VERSION},"projects":{${parts.join(",")}}}`;
}

function persistEnvelope(storage: Storage | null): { ok: true } | { ok: false; errorJa: string } {
  if (!storage) return { ok: true };
  const serialized = serializeEnvelopeFromBuckets();
  if (utf8ByteLength(serialized) > MAX_MOGRT_STORAGE_BYTES) {
    return {
      ok: false,
      errorJa: "合算保存容量の上限（4 MiB）を超えるため保存を取り消しました。",
    };
  }
  try {
    storage.setItem(MOGRT_STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    return {
      ok: false,
      errorJa: "ブラウザ保存領域への書き込みに失敗したため直前の状態へ戻しました。",
    };
  }
}

/**
 * Non-destructive read-only bucket getter.
 * Never mutates `buckets` during read so `readOnlyCacheCorrupted` and alerts remain intact
 * across repeated reads and React StrictMode double renders.
 */
function readBucketReadOnly(projectId: string): MogrtProjectBucket {
  const existing = buckets.get(projectId);
  if (existing) return existing;
  return makeFreshBucket();
}

export function getMogrtSnapshot(projectId?: string): MogrtSnapshot {
  hydrateFromStorage();
  const pid = normalizeProjectId(projectId);
  const cached = cachedSnapshots.get(pid);
  if (cached) return cached;
  const snap = buildSnapshot(pid, readBucketReadOnly(pid));
  cachedSnapshots.set(pid, snap);
  return snap;
}

export function subscribeMogrtStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMogrtStore(projectId?: string): MogrtSnapshot {
  const pid = normalizeProjectId(projectId);
  return useSyncExternalStore(
    subscribeMogrtStore,
    () => getMogrtSnapshot(pid),
    () => getMogrtSnapshot(pid),
  );
}

export function resetMogrtStoreForTesting(storage: Storage | null = defaultStorage()): void {
  hydrated = false;
  envelopeCorrupted = false;
  envelopeErrorJa = null;
  buckets.clear();
  cachedSnapshots.clear();
  if (storage) {
    hydrateFromStorage(storage);
  }
}

export function getKnownGoodRawForProject(projectId: string): string | null {
  hydrateFromStorage();
  return buckets.get(normalizeProjectId(projectId))?.knownGoodRaw ?? null;
}

export function clearMogrtActionError(projectId?: string): void {
  hydrateFromStorage();
  const pid = normalizeProjectId(projectId);
  const current = buckets.get(pid);
  if (!current || current.actionErrorJa === null) return;
  buckets.set(pid, { ...current, actionErrorJa: null });
  notifyListeners();
}

export function selectMogrtTemplate(projectId: string | undefined, id: string | null): void {
  hydrateFromStorage();
  const pid = normalizeProjectId(projectId);
  const current = buckets.get(pid) ?? makeFreshBucket();
  if (current.selectedId === id) return;
  buckets.set(pid, { ...current, selectedId: id });
  notifyListeners();
}

function setActionError(projectId: string, errorJa: string): MogrtMutationResult {
  const current = buckets.get(projectId) ?? makeFreshBucket();
  buckets.set(projectId, { ...current, actionErrorJa: errorJa });
  notifyListeners();
  return { ok: false, errorJa };
}

function commitMutation(
  projectId: string | undefined,
  mutator: (current: MogrtProjectBucket) =>
    | {
        ok: true;
        templates: MotionGraphicsTemplate[];
        selectedId: string | null;
        pushHistory?: boolean;
      }
    | { ok: false; errorJa: string },
  storage: Storage | null = defaultStorage(),
): MogrtMutationResult {
  // Always complete hydration BEFORE capturing prevBuckets
  hydrateFromStorage(storage);
  const pid = normalizeProjectId(projectId);
  const prevBuckets = snapshotBucketsMap();
  const prevEnvelopeCorrupted = envelopeCorrupted;
  const prevEnvelopeError = envelopeErrorJa;

  const current = buckets.get(pid) ?? makeFreshBucket();
  if (envelopeCorrupted || current.readOnlyCacheCorrupted) {
    return setActionError(
      pid,
      envelopeCorrupted
        ? (envelopeErrorJa ?? "保存データが破損しているため編集できません。")
        : (current.corruptionErrorJa ?? "この作品の保存データが破損しているため編集できません。"),
    );
  }

  const next = mutator(current);
  if (!next.ok) {
    return setActionError(pid, next.errorJa);
  }
  if (next.templates.length > MAX_MOGRT_TEMPLATES) {
    return setActionError(
      pid,
      `テンプレート上限（最大 ${MAX_MOGRT_TEMPLATES} 件）を超えるため追加できません。`,
    );
  }

  const pushHistory = next.pushHistory !== false;
  const nextPast = pushHistory
    ? [...current.history.past, cloneList(current.templates)].slice(-MAX_MOGRT_HISTORY)
    : current.history.past;
  const nextBucket: MogrtProjectBucket = {
    templates: cloneList(next.templates),
    selectedId: next.selectedId,
    history: {
      past: nextPast,
      future: pushHistory ? [] : current.history.future,
    },
    readOnlyCacheCorrupted: false,
    corruptionErrorJa: null,
    actionErrorJa: null,
    knownGoodRaw: JSON.stringify({ templates: next.templates }),
  };

  buckets.set(pid, nextBucket);
  const persisted = persistEnvelope(storage);
  if (!persisted.ok) {
    // 3-point rollback: memory state, history, and prior alert state
    restoreBucketsMap(prevBuckets);
    envelopeCorrupted = prevEnvelopeCorrupted;
    envelopeErrorJa = prevEnvelopeError;
    const rollbackTarget = buckets.get(pid) ?? makeFreshBucket();
    buckets.set(pid, { ...rollbackTarget, actionErrorJa: persisted.errorJa });
    notifyListeners();
    return { ok: false, errorJa: persisted.errorJa };
  }

  notifyListeners();
  return { ok: true };
}

export const mogrtStoreActions = {
  addTemplate(
    projectId: string | undefined,
    template: MotionGraphicsTemplate,
    storage?: Storage | null,
  ): MogrtMutationResult {
    return commitMutation(
      projectId,
      (cur) => {
        if (cur.templates.length >= MAX_MOGRT_TEMPLATES) {
          return {
            ok: false,
            errorJa: `テンプレートは最大 ${MAX_MOGRT_TEMPLATES} 件までです。不要な項目を削除してください。`,
          };
        }
        return {
          ok: true,
          templates: [...cur.templates, cloneTemplate(template)],
          selectedId: template.id,
        };
      },
      storage,
    );
  },

  updateTemplate(
    projectId: string | undefined,
    id: string,
    updater: (tpl: MotionGraphicsTemplate) => MotionGraphicsTemplate,
    storage?: Storage | null,
  ): MogrtMutationResult {
    return commitMutation(
      projectId,
      (cur) => {
        const idx = cur.templates.findIndex((t) => t.id === id);
        if (idx < 0) return { ok: false, errorJa: "対象のテンプレートが見つかりません。" };
        const target = cur.templates[idx];
        if (target.locked) {
          return { ok: false, errorJa: "ロック中のテンプレートは編集できません。" };
        }
        const updated = updater(cloneTemplate(target));
        const nextList = cloneList(cur.templates);
        nextList[idx] = { ...updated, id: target.id, locked: target.locked };
        return { ok: true, templates: nextList, selectedId: cur.selectedId };
      },
      storage,
    );
  },

  toggleLock(
    projectId: string | undefined,
    id: string,
    storage?: Storage | null,
  ): MogrtMutationResult {
    return commitMutation(
      projectId,
      (cur) => {
        const idx = cur.templates.findIndex((t) => t.id === id);
        if (idx < 0) return { ok: false, errorJa: "対象のテンプレートが見つかりません。" };
        const nextList = cloneList(cur.templates);
        nextList[idx] = { ...nextList[idx], locked: !nextList[idx].locked };
        return { ok: true, templates: nextList, selectedId: cur.selectedId };
      },
      storage,
    );
  },

  duplicateTemplate(
    projectId: string | undefined,
    id: string,
    newId: string,
    storage?: Storage | null,
  ): MogrtMutationResult {
    return commitMutation(
      projectId,
      (cur) => {
        if (cur.templates.length >= MAX_MOGRT_TEMPLATES) {
          return {
            ok: false,
            errorJa: `テンプレートは最大 ${MAX_MOGRT_TEMPLATES} 件までです。複製できません。`,
          };
        }
        const idx = cur.templates.findIndex((t) => t.id === id);
        if (idx < 0) return { ok: false, errorJa: "複製元のテンプレートが見つかりません。" };
        const src = cur.templates[idx];
        const copy: MotionGraphicsTemplate = {
          ...cloneTemplate(src),
          id: newId,
          name: `${src.name} の複製`.slice(0, 60),
          locked: false,
        };
        const nextList = cloneList(cur.templates);
        nextList.splice(idx + 1, 0, copy);
        return { ok: true, templates: nextList, selectedId: newId };
      },
      storage,
    );
  },

  moveTemplate(
    projectId: string | undefined,
    id: string,
    direction: "up" | "down",
    storage?: Storage | null,
  ): MogrtMutationResult {
    return commitMutation(
      projectId,
      (cur) => {
        const idx = cur.templates.findIndex((t) => t.id === id);
        if (idx < 0) return { ok: false, errorJa: "対象のテンプレートが見つかりません。" };
        const targetIdx = direction === "up" ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= cur.templates.length) {
          return {
            ok: true,
            templates: cloneList(cur.templates),
            selectedId: cur.selectedId,
            pushHistory: false,
          };
        }
        const nextList = cloneList(cur.templates);
        const [moved] = nextList.splice(idx, 1);
        nextList.splice(targetIdx, 0, moved);
        return { ok: true, templates: nextList, selectedId: cur.selectedId };
      },
      storage,
    );
  },

  deleteTemplate(
    projectId: string | undefined,
    id: string,
    storage?: Storage | null,
  ): MogrtMutationResult {
    return commitMutation(
      projectId,
      (cur) => {
        const idx = cur.templates.findIndex((t) => t.id === id);
        if (idx < 0) return { ok: false, errorJa: "削除対象のテンプレートが見つかりません。" };
        if (cur.templates[idx].locked) {
          return { ok: false, errorJa: "ロック中のテンプレートは削除できません。" };
        }
        const nextList = cur.templates.filter((t) => t.id !== id).map((t) => cloneTemplate(t));
        const nextSelected =
          cur.selectedId === id
            ? (nextList[Math.min(idx, nextList.length - 1)]?.id ?? null)
            : cur.selectedId;
        return { ok: true, templates: nextList, selectedId: nextSelected };
      },
      storage,
    );
  },

  replaceTemplatesFromImport(
    projectId: string | undefined,
    templates: readonly MotionGraphicsTemplate[],
    storage: Storage | null = defaultStorage(),
  ): MogrtMutationResult {
    hydrateFromStorage(storage);
    const pid = normalizeProjectId(projectId);
    const prevBuckets = snapshotBucketsMap();
    const prevEnvelopeCorrupted = envelopeCorrupted;
    const prevEnvelopeError = envelopeErrorJa;

    if (templates.length > MAX_MOGRT_TEMPLATES) {
      return setActionError(
        pid,
        `テンプレートは最大 ${MAX_MOGRT_TEMPLATES} 件までです。読み込みを中止しました。`,
      );
    }

    const current = buckets.get(pid);
    const nextPast =
      current && !current.readOnlyCacheCorrupted
        ? [...current.history.past, cloneList(current.templates)].slice(-MAX_MOGRT_HISTORY)
        : [];
    const cloned = cloneList(templates);
    envelopeCorrupted = false;
    envelopeErrorJa = null;
    buckets.set(pid, {
      templates: cloned,
      selectedId: cloned[0]?.id ?? null,
      history: { past: nextPast, future: [] },
      readOnlyCacheCorrupted: false,
      corruptionErrorJa: null,
      actionErrorJa: null,
      knownGoodRaw: JSON.stringify({ templates: cloned }),
    });

    const persisted = persistEnvelope(storage);
    if (!persisted.ok) {
      restoreBucketsMap(prevBuckets);
      envelopeCorrupted = prevEnvelopeCorrupted;
      envelopeErrorJa = prevEnvelopeError;
      const rollbackTarget = buckets.get(pid) ?? makeFreshBucket();
      buckets.set(pid, { ...rollbackTarget, actionErrorJa: persisted.errorJa });
      notifyListeners();
      return { ok: false, errorJa: persisted.errorJa };
    }
    notifyListeners();
    return { ok: true };
  },

  resetCorruptedProject(
    projectId: string | undefined,
    storage: Storage | null = defaultStorage(),
  ): MogrtMutationResult {
    hydrateFromStorage(storage);
    const pid = normalizeProjectId(projectId);
    const prevBuckets = snapshotBucketsMap();
    const prevEnvelopeCorrupted = envelopeCorrupted;
    const prevEnvelopeError = envelopeErrorJa;

    const defaults = createDefaultTemplates();
    envelopeCorrupted = false;
    envelopeErrorJa = null;
    buckets.set(pid, makeFreshBucket(defaults, JSON.stringify({ templates: defaults })));

    const persisted = persistEnvelope(storage);
    if (!persisted.ok) {
      restoreBucketsMap(prevBuckets);
      envelopeCorrupted = prevEnvelopeCorrupted;
      envelopeErrorJa = prevEnvelopeError;
      const rollbackTarget = buckets.get(pid) ?? makeFreshBucket();
      buckets.set(pid, { ...rollbackTarget, actionErrorJa: persisted.errorJa });
      notifyListeners();
      return { ok: false, errorJa: persisted.errorJa };
    }
    notifyListeners();
    return { ok: true };
  },

  undo(
    projectId: string | undefined,
    storage: Storage | null = defaultStorage(),
  ): MogrtMutationResult {
    hydrateFromStorage(storage);
    const pid = normalizeProjectId(projectId);
    const prevBuckets = snapshotBucketsMap();
    const current = buckets.get(pid) ?? makeFreshBucket();
    if (envelopeCorrupted || current.readOnlyCacheCorrupted) {
      return setActionError(
        pid,
        current.corruptionErrorJa ?? envelopeErrorJa ?? "破損保護モード中です。",
      );
    }
    if (current.history.past.length === 0) return { ok: true };
    const previousTemplates = current.history.past[current.history.past.length - 1];
    const nextPast = current.history.past.slice(0, -1);
    const nextFuture = [cloneList(current.templates), ...current.history.future].slice(
      0,
      MAX_MOGRT_HISTORY,
    );
    const nextSelected = previousTemplates.some((t) => t.id === current.selectedId)
      ? current.selectedId
      : (previousTemplates[0]?.id ?? null);
    buckets.set(pid, {
      templates: cloneList(previousTemplates),
      selectedId: nextSelected,
      history: { past: nextPast, future: nextFuture },
      readOnlyCacheCorrupted: false,
      corruptionErrorJa: null,
      actionErrorJa: null,
      knownGoodRaw: JSON.stringify({ templates: previousTemplates }),
    });
    const persisted = persistEnvelope(storage);
    if (!persisted.ok) {
      restoreBucketsMap(prevBuckets);
      const rollbackTarget = buckets.get(pid) ?? makeFreshBucket();
      buckets.set(pid, { ...rollbackTarget, actionErrorJa: persisted.errorJa });
      notifyListeners();
      return { ok: false, errorJa: persisted.errorJa };
    }
    notifyListeners();
    return { ok: true };
  },

  redo(
    projectId: string | undefined,
    storage: Storage | null = defaultStorage(),
  ): MogrtMutationResult {
    hydrateFromStorage(storage);
    const pid = normalizeProjectId(projectId);
    const prevBuckets = snapshotBucketsMap();
    const current = buckets.get(pid) ?? makeFreshBucket();
    if (envelopeCorrupted || current.readOnlyCacheCorrupted) {
      return setActionError(
        pid,
        current.corruptionErrorJa ?? envelopeErrorJa ?? "破損保護モード中です。",
      );
    }
    if (current.history.future.length === 0) return { ok: true };
    const nextTemplates = current.history.future[0];
    const nextFuture = current.history.future.slice(1);
    const nextPast = [...current.history.past, cloneList(current.templates)].slice(
      -MAX_MOGRT_HISTORY,
    );
    const nextSelected = nextTemplates.some((t) => t.id === current.selectedId)
      ? current.selectedId
      : (nextTemplates[0]?.id ?? null);
    buckets.set(pid, {
      templates: cloneList(nextTemplates),
      selectedId: nextSelected,
      history: { past: nextPast, future: nextFuture },
      readOnlyCacheCorrupted: false,
      corruptionErrorJa: null,
      actionErrorJa: null,
      knownGoodRaw: JSON.stringify({ templates: nextTemplates }),
    });
    const persisted = persistEnvelope(storage);
    if (!persisted.ok) {
      restoreBucketsMap(prevBuckets);
      const rollbackTarget = buckets.get(pid) ?? makeFreshBucket();
      buckets.set(pid, { ...rollbackTarget, actionErrorJa: persisted.errorJa });
      notifyListeners();
      return { ok: false, errorJa: persisted.errorJa };
    }
    notifyListeners();
    return { ok: true };
  },
};
