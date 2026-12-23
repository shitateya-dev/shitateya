/**
 * Project-isolated persistent store for Motion Graphics Templates (Issue #1268).
 *
 * - Namespace isolation per `projectId` inside `shitateya.mogrt_templates.v1`
 * - `useSyncExternalStore` compatible snapshot subscription
 * - 50-step Undo / Redo per project
 * - 3-point rollback (memory state, history, prior alert) on storage write failure
 * - Strict separation between single-pack limit (1 MiB / 10k nodes / depth 16)
 *   and combined storage restore limit (4 MiB / 100k nodes / depth 16)
 * - Strict top-level envelope verification (schema, version, no trailing garbage,
 *   no polluted/duplicate top-level keys) BEFORE per-project isolation
 * - Quarantine marker persistence so isolated corrupted projects stay corrupted
 *   across sibling edits and reloads without re-emitting polluted keys
 * - Duplicate-ID rejection & empty name/primaryText invariant enforcement
 * - Non-destructive read snapshots preserving `readOnlyCacheCorrupted` and single alert
 */

import { useSyncExternalStore } from "react";
import {
  cloneTemplate,
  createDefaultTemplates,
  hasControlChars,
  hasLoneSurrogate,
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
  validateTemplateRecord,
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
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const QUARANTINE_KEY = "__quarantined";

let hydrated = false;
let envelopeCorrupted = false;
let envelopeErrorJa: string | null = null;
const buckets = new Map<string, MogrtProjectBucket>();
const cachedSnapshots = new Map<string, MogrtSnapshot>();
const listeners = new Set<() => void>();

function normalizeProjectId(projectId?: string): string {
  if (typeof projectId !== "string") return DEFAULT_PROJECT_ID;
  const trimmed = projectId.trim();
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) {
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

function makeQuarantinedBucket(reasonJa: string): MogrtProjectBucket {
  return {
    templates: [],
    selectedId: null,
    history: { past: [], future: [] },
    readOnlyCacheCorrupted: true,
    corruptionErrorJa: reasonJa,
    actionErrorJa: null,
    knownGoodRaw: null,
  };
}

export function generateUniqueMogrtTemplateId(
  existingIds: Iterable<string>,
  prefix: string,
): string {
  const used = new Set<string>();
  for (const id of existingIds) used.add(id);
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48) || "mogrt_item";
  let seq = 1;
  while (seq < 1_000_000) {
    const candidate = `${safePrefix}_${seq}`;
    if (!used.has(candidate)) return candidate;
    seq += 1;
  }
  return `${safePrefix}_${Date.now()}`;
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
 * Strict top-level envelope parser verifying:
 * - Single root `{ ... }` object with zero trailing characters
 * - Only allowed top-level keys (`schema`, `version`, `projects`), no duplicates, no polluted keys
 * - Exact `schema` & `version` match
 * - No raw/escaped lone surrogates or control chars (0x00-0x1F, 0x7F)
 * - Captures raw slice of every entry in `projects`, flagging duplicate project IDs
 *   instead of silently dropping them
 */
function parseTopLevelEnvelopeStrict(raw: string):
  | {
      ok: true;
      entries: Map<string, { raw: string; duplicate: boolean }>;
      pollutedProjectsKey: boolean;
    }
  | { ok: false; errorJa: string } {
  if (hasLoneSurrogate(raw)) {
    return { ok: false, errorJa: "不正な文字コード（孤立サロゲート）が含まれています。" };
  }
  const n = raw.length;
  let i = 0;

  const skipWs = (): void => {
    while (i < n) {
      const code = raw.charCodeAt(i);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
        i += 1;
        continue;
      }
      break;
    }
  };

  const parseHex4 = (): number => {
    if (i + 4 > n) throw new Error("エスケープ表記が途中で切れています。");
    const hex = raw.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
      throw new Error("不正な Unicode エスケープが含まれています。");
    }
    i += 4;
    return Number.parseInt(hex, 16);
  };

  const parseString = (): string => {
    if (raw[i] !== '"') throw new Error("文字列の開始引用符がありません。");
    i += 1;
    let out = "";
    while (i < n) {
      const ch = raw[i];
      const code = raw.charCodeAt(i);
      if (ch === '"') {
        i += 1;
        return out;
      }
      if (code <= 0x1f || code === 0x7f) {
        throw new Error("文字列内に不正な制御文字が含まれています。");
      }
      if (ch === "\\") {
        i += 1;
        if (i >= n) throw new Error("エスケープが途中で終了しています。");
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
            const u1 = parseHex4();
            if (u1 >= 0xd800 && u1 <= 0xdbff) {
              if (raw[i] !== "\\" || raw[i + 1] !== "u") {
                throw new Error("不正な孤立サロゲートエスケープが含まれています。");
              }
              i += 2;
              const u2 = parseHex4();
              if (!(u2 >= 0xdc00 && u2 <= 0xdfff)) {
                throw new Error("不正な孤立サロゲートエスケープが含まれています。");
              }
              out += String.fromCharCode(u1, u2);
            } else if (u1 >= 0xdc00 && u1 <= 0xdfff) {
              throw new Error("不正な孤立サロゲートエスケープが含まれています。");
            } else {
              out += String.fromCharCode(u1);
            }
            break;
          }
          default:
            throw new Error("不正なエスケープ文字が含まれています。");
        }
        continue;
      }
      out += ch;
      i += 1;
    }
    throw new Error("文字列が閉じていません。");
  };

  const skipRawValue = (): void => {
    skipWs();
    const ch = raw[i];
    if (ch === '"') {
      parseString();
      return;
    }
    if (ch === "{" || ch === "[") {
      const open = ch;
      const close = ch === "{" ? "}" : "]";
      let depth = 0;
      while (i < n) {
        const c = raw[i];
        if (c === '"') {
          parseString();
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
    const start = i;
    while (i < n && raw[i] !== "," && raw[i] !== "}" && raw[i] !== "]") {
      const code = raw.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        throw new Error("値に不正な制御文字が含まれています。");
      }
      i += 1;
    }
    if (i === start) throw new Error("値が空です。");
  };

  try {
    skipWs();
    if (raw[i] !== "{") {
      return { ok: false, errorJa: "保存データのルートは単一オブジェクトである必要があります。" };
    }
    i += 1;
    skipWs();
    const seenTopKeys = new Set<string>();
    let schemaVal: string | null = null;
    let versionVal: number | null = null;
    let hasProjects = false;
    let pollutedProjectsKey = false;
    const entries = new Map<string, { raw: string; duplicate: boolean }>();

    if (raw[i] !== "}") {
      while (true) {
        skipWs();
        const key = parseString();
        if (FORBIDDEN_KEYS.has(key)) {
          return { ok: false, errorJa: `禁止されたキー（${key}）が含まれています。` };
        }
        if (seenTopKeys.has(key)) {
          return { ok: false, errorJa: `保存データのトップレベルキー（${key}）が重複しています。` };
        }
        if (key !== "schema" && key !== "version" && key !== "projects") {
          return {
            ok: false,
            errorJa: `保存データに未対応のトップレベルキー（${key}）があります。`,
          };
        }
        seenTopKeys.add(key);
        skipWs();
        if (raw[i] !== ":") return { ok: false, errorJa: "コロン（:）が不足しています。" };
        i += 1;
        skipWs();

        if (key === "schema") {
          schemaVal = parseString();
        } else if (key === "version") {
          const start = i;
          while (i < n && raw[i] >= "0" && raw[i] <= "9") i += 1;
          if (i === start) return { ok: false, errorJa: "保存データのバージョンが不正です。" };
          versionVal = Number(raw.slice(start, i));
        } else {
          hasProjects = true;
          if (raw[i] !== "{") {
            return { ok: false, errorJa: "保存データの作品マップが不正です。" };
          }
          i += 1;
          skipWs();
          if (raw[i] !== "}") {
            while (true) {
              skipWs();
              const pid = parseString();
              skipWs();
              if (raw[i] !== ":") return { ok: false, errorJa: "作品マップの区切りが不正です。" };
              i += 1;
              skipWs();
              const valStart = i;
              skipRawValue();
              const valSlice = raw.slice(valStart, i);
              if (FORBIDDEN_KEYS.has(pid)) {
                pollutedProjectsKey = true;
              } else {
                const prev = entries.get(pid);
                if (prev) {
                  entries.set(pid, { raw: prev.raw, duplicate: true });
                } else {
                  entries.set(pid, { raw: valSlice, duplicate: false });
                }
              }
              skipWs();
              if (raw[i] === "}") {
                i += 1;
                break;
              }
              if (raw[i] !== ",") return { ok: false, errorJa: "作品マップの区切りが不正です。" };
              i += 1;
            }
          } else {
            i += 1;
          }
        }

        skipWs();
        if (raw[i] === "}") {
          i += 1;
          break;
        }
        if (raw[i] !== ",") return { ok: false, errorJa: "保存データの区切りが不正です。" };
        i += 1;
      }
    } else {
      i += 1;
    }

    skipWs();
    if (i !== n) {
      return { ok: false, errorJa: "保存データ末尾に余計な文字が含まれています。" };
    }
    if (
      schemaVal !== MOGRT_STORAGE_SCHEMA ||
      versionVal !== MOGRT_STORAGE_VERSION ||
      !hasProjects
    ) {
      return { ok: false, errorJa: "保存データの形式識別子またはバージョンが一致しません。" };
    }
    return { ok: true, entries, pollutedProjectsKey };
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
    return makeQuarantinedBucket(
      `この作品の保存データが破損しているため保護モードです（${inspected.errorJa}）。初期状態に戻すか有効な JSON を読み込んでください。`,
    );
  }
  if (inspected.value[QUARANTINE_KEY] === true) {
    const reason =
      typeof inspected.value.reason === "string" && inspected.value.reason.trim().length > 0
        ? inspected.value.reason
        : "この作品の保存データが破損しているため保護モードです。初期状態に戻すか有効な JSON を読み込んでください。";
    return makeQuarantinedBucket(reason);
  }
  const listRes = validateTemplatesList(inspected.value.templates);
  if (!listRes.ok) {
    return makeQuarantinedBucket(
      `この作品の保存データが破損しているため保護モードです（${listRes.errorJa}）。初期状態に戻すか有効な JSON を読み込んでください。`,
    );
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

  // Combined storage restore byte limit guard
  if (utf8ByteLength(raw) > MAX_MOGRT_STORAGE_BYTES) {
    envelopeCorrupted = true;
    envelopeErrorJa =
      "合算保存データが上限（4 MiB）を超えているため保護モードです。上書きを停止しています。";
    return;
  }

  // Check combined storage node/depth limits BEFORE per-project isolation
  const strictAll = inspectStrictJsonObject(raw, {
    maxBytes: MAX_MOGRT_STORAGE_BYTES,
    maxNodes: MAX_MOGRT_STORAGE_NODES,
    maxDepth: MAX_MOGRT_JSON_DEPTH,
  });
  if (
    !strictAll.ok &&
    (strictAll.errorJa.includes("ノード数上限") || strictAll.errorJa.includes("ネスト深さ上限"))
  ) {
    envelopeCorrupted = true;
    envelopeErrorJa = `合算保存データが上限を超えているため保護モードで停止しています（${strictAll.errorJa}）。`;
    return;
  }

  // Strict top-level envelope validation (schema, version, no trailing garbage, no top-level pollution)
  const envelope = parseTopLevelEnvelopeStrict(raw);
  if (!envelope.ok) {
    envelopeCorrupted = true;
    envelopeErrorJa = `保存データが破損しているため保護モードで停止しています（${envelope.errorJa}）。`;
    return;
  }
  if (envelope.pollutedProjectsKey) {
    envelopeCorrupted = true;
    envelopeErrorJa =
      "保存データの作品マップに禁止キーが含まれているため保護モードで停止しています。";
    return;
  }

  for (const [projectId, entry] of envelope.entries.entries()) {
    if (entry.duplicate) {
      buckets.set(
        projectId,
        makeQuarantinedBucket(
          "この作品の識別子が保存データ内で重複しているため保護モードです。初期状態に戻すか有効な JSON を読み込んでください。",
        ),
      );
      continue;
    }
    buckets.set(projectId, hydrateProjectEntry(entry.raw));
  }
}

function serializeEnvelopeFromBuckets(): string {
  const parts: string[] = [];
  for (const [projectId, bucket] of buckets.entries()) {
    if (FORBIDDEN_KEYS.has(projectId)) continue;
    // Quarantined corrupted buckets emit a safe, pollution-free quarantine marker
    // so they remain isolated across sibling writes and reloads without losing alerts.
    const payload = bucket.readOnlyCacheCorrupted
      ? (bucket.knownGoodRaw ??
        JSON.stringify({
          [QUARANTINE_KEY]: true,
          reason:
            bucket.corruptionErrorJa ?? "この作品の保存データが破損しているため保護モードです。",
        }))
      : JSON.stringify({ templates: bucket.templates });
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
        if (cur.templates.some((t) => t.id === template.id)) {
          return {
            ok: false,
            errorJa: "同じ識別子のテンプレートが既に存在します。",
          };
        }
        const checked = validateTemplateRecord(template, cur.templates.length);
        if (!checked.ok) return checked;
        return {
          ok: true,
          templates: [...cur.templates, cloneTemplate(checked.template)],
          selectedId: checked.template.id,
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
        const candidate = {
          ...updater(cloneTemplate(target)),
          id: target.id,
          locked: target.locked,
        };
        if (
          typeof candidate.name !== "string" ||
          candidate.name.trim().length === 0 ||
          hasControlChars(candidate.name) ||
          hasLoneSurrogate(candidate.name)
        ) {
          return { ok: false, errorJa: "テンプレート名は空にできません。" };
        }
        if (
          typeof candidate.primaryText !== "string" ||
          candidate.primaryText.trim().length === 0 ||
          hasControlChars(candidate.primaryText) ||
          hasLoneSurrogate(candidate.primaryText)
        ) {
          return { ok: false, errorJa: "主文言は空にできません。" };
        }
        const checked = validateTemplateRecord(candidate, idx);
        if (!checked.ok) return checked;
        const nextList = cloneList(cur.templates);
        nextList[idx] = checked.template;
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
        if (cur.templates.some((t) => t.id === newId)) {
          return {
            ok: false,
            errorJa: "複製先の識別子が既存テンプレートと重複しています。",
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

    const checked = validateTemplatesList(templates);
    if (!checked.ok) {
      return setActionError(pid, checked.errorJa);
    }

    const current = buckets.get(pid);
    const nextPast =
      current && !current.readOnlyCacheCorrupted
        ? [...current.history.past, cloneList(current.templates)].slice(-MAX_MOGRT_HISTORY)
        : [];
    const cloned = cloneList(checked.templates);
    if (envelopeCorrupted) {
      envelopeCorrupted = false;
      envelopeErrorJa = null;
    }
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
    if (envelopeCorrupted) {
      envelopeCorrupted = false;
      envelopeErrorJa = null;
    }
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
