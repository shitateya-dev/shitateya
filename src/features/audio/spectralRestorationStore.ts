/**
 * Project-scoped persistence store for Real-Time Spectral Restoration Studio (Issue #1279).
 *
 * Contracts:
 * - `projectId` namespace isolation (default `"__default__"`) with null-prototype maps
 *   (`Object.create(null)` + `Object.hasOwn`) to prevent prototype pollution.
 * - `useSyncExternalStore` with consistent snapshot cache invalidation.
 * - 50-step in-memory Undo/Redo (reload restores current state only).
 * - Unhydrated / SSR / SecurityError safety (`if (!storage) return;` BEFORE `hydrated = true`).
 * - Strict separation between:
 *   - Single pack JSON limits: 1,048,576 B UTF-8 / 10,000 nodes / depth 16
 *   - Combined storage limits: 4,194,304 B (4 MiB) UTF-8 / 100,000 nodes / depth 16
 *     (enforced on BOTH load AND pre-write!)
 * - Top-level corruption (`readOnlyCacheCorrupted`) preserves raw bytes non-destructively.
 * - Per-project corruption isolates ONLY the broken bucket under `__quarantined` while
 *   preserving healthy sibling projects (and preserving `__quarantined` across sibling saves).
 * - 3-point rollback (memory + history + storage) distinguishing absent key (`removeItem`),
 *   valid previous snapshot, and corrupted raw bytes.
 */

import { useSyncExternalStore } from "react";
import {
  createDefaultSpectralParams,
  getSpectralPreset,
  paramsEqual,
  SPECTRAL_DURATION_SEC,
  type SpectralPresetId,
  type SpectralRestorationParams,
  stripLocalAbsolutePaths,
  validateSpectralParams,
} from "./spectralRestorationEngine";

export const SPECTRAL_STORAGE_KEY = "shitateya.audio.spectralRestoration.v1";
export const SPECTRAL_PACK_FORMAT = "shitateya-spectral-rx-pack";
export const SPECTRAL_PACK_VERSION = 1;
export const MAX_SPECTRAL_HISTORY = 50;

export const MAX_SPECTRAL_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_SPECTRAL_PACK_NODES = 10_000;
export const MAX_SPECTRAL_JSON_DEPTH = 16;

export const MAX_SPECTRAL_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const MAX_SPECTRAL_STORAGE_NODES = 100_000;
export const MAX_SPECTRAL_STORAGE_DEPTH = 16;

export interface SpectralStoreResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface SpectralHistoryBucket {
  readonly current: SpectralRestorationParams;
  readonly past: readonly SpectralRestorationParams[];
  readonly future: readonly SpectralRestorationParams[];
}

export interface SpectralProjectSnapshot {
  readonly params: SpectralRestorationParams;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyCount: number;
  readonly recoveryNotice: string | null;
  readonly readOnlyCacheCorrupted: boolean;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_PARAM_KEYS = new Set([
  "presetId",
  "learnMode",
  "learnStartSec",
  "learnEndSec",
  "reductionDb",
  "sensitivity",
  "spectralFloorPct",
  "smoothingPct",
  "stereoLink",
  "humMode",
  "humHarmonics",
  "dePlosiveThresholdDb",
  "dePlosiveMaxReductionDb",
  "deEsserThresholdDb",
  "deEsserMaxReductionDb",
]);
const ALLOWED_PACK_KEYS = new Set(["format", "version", "projectName", "exportedAt", "params"]);
const ALLOWED_STORAGE_KEYS = new Set(["version", "projects", "__quarantined"]);

const textEncoder = new TextEncoder();

export function getSpectralUtf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

function normalizeProjectId(projectId?: string | null): string {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";
  return trimmed.length > 0 ? trimmed.slice(0, 128) : "__default__";
}

function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= value.length) return true;
      const next = value.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * Iterative O(N) pre-`JSON.parse` validator.
 * Rejects:
 * - empty text / leading BOM (\uFEFF)
 * - UTF-8 byte length > maxBytes (via TextEncoder)
 * - malformed JSON syntax / trailing tokens / trailing commas
 * - nesting depth > maxDepth (`stack.length + 1 > maxDepth` on `{`/`[`)
 * - total node count > maxNodes (each object, array, string, number, bool, null = 1)
 * - raw AND `\uXXXX`-escaped lone surrogates
 * - forbidden keys (`__proto__`, `constructor`, `prototype`) incl. `\uXXXX` escapes
 * - control chars (0x00..0x1F, 0x7F) in keys
 * - duplicate decoded keys within the same object scope
 * - strict numeric syntax (no leading zero, no leading `+`, reject non-finite overflow)
 */
export function validateSpectralRawJson(
  rawJson: string,
  limits?: { maxBytes?: number; maxNodes?: number; maxDepth?: number },
): SpectralStoreResult {
  const maxBytes = limits?.maxBytes ?? MAX_SPECTRAL_PACK_BYTES;
  const maxNodes = limits?.maxNodes ?? MAX_SPECTRAL_PACK_NODES;
  const maxDepth = limits?.maxDepth ?? MAX_SPECTRAL_JSON_DEPTH;

  if (typeof rawJson !== "string") {
    return { ok: false, error: "JSON テキストを入力してください。" };
  }
  if (rawJson.length === 0) {
    return { ok: false, error: "JSON テキストが空です。" };
  }
  if (rawJson.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "先頭に BOM を含む JSON は受け付けられません。" };
  }
  if (getSpectralUtf8ByteLength(rawJson) > maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${maxBytes.toLocaleString("en-US")} bytes）を超えています。`,
    };
  }

  const len = rawJson.length;
  let i = 0;
  let nodes = 0;

  type Frame =
    | {
        kind: "object";
        state: "key_or_end" | "colon" | "value" | "comma_or_end";
        keys: Set<string>;
      }
    | { kind: "array"; state: "value_or_end" | "comma_or_end" };

  const stack: Frame[] = [];

  const skipWs = () => {
    while (i < len) {
      const c = rawJson.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i += 1;
      else break;
    }
  };

  const readString = (): { ok: true; value: string } | { ok: false; error: string } => {
    if (rawJson.charCodeAt(i) !== 0x22) {
      return { ok: false, error: "不正な JSON 文字列です。" };
    }
    i += 1;
    let out = "";
    while (i < len) {
      const c = rawJson.charCodeAt(i);
      if (c === 0x22) {
        i += 1;
        if (hasLoneSurrogate(out)) {
          return { ok: false, error: "孤立サロゲートを含む文字列は受け付けられません。" };
        }
        return { ok: true, value: out };
      }
      if (c < 0x20) {
        return { ok: false, error: "JSON 文字列内に生制御文字が含まれています。" };
      }
      if (c === 0x5c) {
        i += 1;
        if (i >= len) return { ok: false, error: "不完全なエスケープシーケンスです。" };
        const esc = rawJson[i];
        i += 1;
        if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "/") out += "/";
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "u") {
          const hex = rawJson.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return { ok: false, error: "不正な Unicode エスケープです。" };
          }
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        } else {
          return { ok: false, error: `不正なエスケープ文字です: \\${esc}` };
        }
      } else {
        out += rawJson[i];
        i += 1;
      }
    }
    return { ok: false, error: "JSON 文字列が閉じられていません。" };
  };

  const readLiteral = (lit: string): boolean => {
    if (rawJson.startsWith(lit, i)) {
      i += lit.length;
      return true;
    }
    return false;
  };

  const readNumber = (): SpectralStoreResult | null => {
    const start = i;
    if (rawJson[i] === "-") i += 1;
    if (i >= len) return { ok: false, error: "不正な JSON 数値です。" };
    if (rawJson[i] === "0") {
      i += 1;
      // Reject leading zeros like 01
      if (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") {
        return { ok: false, error: "先頭ゼロの JSON 数値は不正です。" };
      }
    } else if (rawJson[i] >= "1" && rawJson[i] <= "9") {
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    } else {
      return { ok: false, error: "不正な JSON 数値です。" };
    }
    if (i < len && rawJson[i] === ".") {
      i += 1;
      if (i >= len || rawJson[i] < "0" || rawJson[i] > "9") {
        return { ok: false, error: "不正な小数数値です。" };
      }
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    }
    if (i < len && (rawJson[i] === "e" || rawJson[i] === "E")) {
      i += 1;
      if (i < len && (rawJson[i] === "+" || rawJson[i] === "-")) i += 1;
      if (i >= len || rawJson[i] < "0" || rawJson[i] > "9") {
        return { ok: false, error: "不正な指数数値です。" };
      }
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    }
    const token = rawJson.slice(start, i);
    const parsedNum = Number(token);
    if (!Number.isFinite(parsedNum)) {
      return { ok: false, error: "非有限数（オーバーフロー数値）は受け付けられません。" };
    }
    return null;
  };

  const bumpNode = (): SpectralStoreResult | null => {
    nodes += 1;
    if (nodes > maxNodes) {
      return { ok: false, error: `JSON の要素数が上限（${maxNodes}）を超えています。` };
    }
    return null;
  };

  const consumeValue = (): SpectralStoreResult | null => {
    skipWs();
    if (i >= len) return { ok: false, error: "JSON の値が途中で終了しています。" };
    const ch = rawJson[i];
    if (ch === "{") {
      const nodeErr = bumpNode();
      if (nodeErr) return nodeErr;
      if (stack.length + 1 > maxDepth) {
        return {
          ok: false,
          error: `JSON のネスト深さが上限（${maxDepth}）を超えています。`,
        };
      }
      stack.push({ kind: "object", state: "key_or_end", keys: new Set() });
      i += 1;
      return null;
    }
    if (ch === "[") {
      const nodeErr = bumpNode();
      if (nodeErr) return nodeErr;
      if (stack.length + 1 > maxDepth) {
        return {
          ok: false,
          error: `JSON のネスト深さが上限（${maxDepth}）を超えています。`,
        };
      }
      stack.push({ kind: "array", state: "value_or_end" });
      i += 1;
      return null;
    }
    const nodeErr = bumpNode();
    if (nodeErr) return nodeErr;
    if (ch === '"') {
      const res = readString();
      if (!res.ok) return { ok: false, error: res.error };
    } else if (ch === "t") {
      if (!readLiteral("true")) return { ok: false, error: "不正な JSON リテラルです。" };
    } else if (ch === "f") {
      if (!readLiteral("false")) return { ok: false, error: "不正な JSON リテラルです。" };
    } else if (ch === "n") {
      if (!readLiteral("null")) return { ok: false, error: "不正な JSON リテラルです。" };
    } else if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const numErr = readNumber();
      if (numErr) return numErr;
    } else {
      return { ok: false, error: "不正な JSON 構文です。" };
    }
    const top = stack[stack.length - 1];
    if (top) top.state = "comma_or_end";
    return null;
  };

  const rootErr = consumeValue();
  if (rootErr) return rootErr;

  while (stack.length > 0) {
    skipWs();
    if (i >= len) return { ok: false, error: "JSON の括弧が閉じられていません。" };
    const top = stack[stack.length - 1];

    if (top.kind === "object") {
      if (top.state === "key_or_end") {
        if (rawJson[i] === "}") {
          if (top.keys.size > 0) {
            return { ok: false, error: "JSON オブジェクトに末尾カンマがあります。" };
          }
          stack.pop();
          i += 1;
          const parent = stack[stack.length - 1];
          if (parent) parent.state = "comma_or_end";
          continue;
        }
        if (rawJson[i] !== '"') {
          return { ok: false, error: "JSON オブジェクトのキーは文字列である必要があります。" };
        }
        const keyRes = readString();
        if (!keyRes.ok) return { ok: false, error: keyRes.error };
        const decodedKey = keyRes.value;
        if (FORBIDDEN_KEYS.has(decodedKey)) {
          return {
            ok: false,
            error: `危険なキー（${decodedKey}）が含まれているため拒否しました。`,
          };
        }
        if (hasControlChar(decodedKey)) {
          return { ok: false, error: "制御文字を含むキーが存在するため拒否しました。" };
        }
        if (top.keys.has(decodedKey)) {
          return { ok: false, error: `重複キー（${decodedKey}）が含まれているため拒否しました。` };
        }
        top.keys.add(decodedKey);
        top.state = "colon";
      } else if (top.state === "colon") {
        if (rawJson[i] !== ":") {
          return { ok: false, error: "JSON オブジェクトにコロンがありません。" };
        }
        i += 1;
        top.state = "value";
      } else if (top.state === "value") {
        const valErr = consumeValue();
        if (valErr) return valErr;
      } else {
        if (rawJson[i] === ",") {
          i += 1;
          top.state = "key_or_end";
        } else if (rawJson[i] === "}") {
          stack.pop();
          i += 1;
          const parent = stack[stack.length - 1];
          if (parent) parent.state = "comma_or_end";
        } else {
          return { ok: false, error: "JSON オブジェクト構文が不正です。" };
        }
      }
    } else {
      if (top.state === "value_or_end") {
        if (rawJson[i] === "]") {
          stack.pop();
          i += 1;
          const parent = stack[stack.length - 1];
          if (parent) parent.state = "comma_or_end";
          continue;
        }
        const valErr = consumeValue();
        if (valErr) return valErr;
      } else {
        if (rawJson[i] === ",") {
          i += 1;
          top.state = "value_or_end";
          skipWs();
          if (i < len && rawJson[i] === "]") {
            return { ok: false, error: "JSON 配列に末尾カンマがあります。" };
          }
        } else if (rawJson[i] === "]") {
          stack.pop();
          i += 1;
          const parent = stack[stack.length - 1];
          if (parent) parent.state = "comma_or_end";
        } else {
          return { ok: false, error: "JSON 配列構文が不正です。" };
        }
      }
    }
  }

  skipWs();
  if (i !== len) {
    return { ok: false, error: "JSON の末尾に不正な余分データがあります。" };
  }
  return { ok: true, error: null };
}

function validateStrictParamsObject(
  raw: unknown,
): { ok: true; value: SpectralRestorationParams } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "params はオブジェクトである必要があります。" };
  }
  const keys = Object.keys(raw);
  for (const key of keys) {
    if (!ALLOWED_PARAM_KEYS.has(key)) {
      return { ok: false, error: `未知のパラメータキーが含まれています: ${key}` };
    }
  }
  for (const reqKey of ALLOWED_PARAM_KEYS) {
    if (!Object.hasOwn(raw, reqKey)) {
      return { ok: false, error: `必須パラメータが欠落しています: ${reqKey}` };
    }
  }
  const checked = validateSpectralParams(raw, SPECTRAL_DURATION_SEC);
  if (!checked.ok || !checked.value) {
    return { ok: false, error: checked.error ?? "パラメータ検証に失敗しました。" };
  }
  return { ok: true, value: checked.value };
}

function createNullRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

function getStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    const storage = window.localStorage;
    if (!storage) return null;
    return storage;
  } catch {
    return null;
  }
}

// Module-level store state (null-prototype maps prevent prototype pollution)
let buckets: Record<string, SpectralHistoryBucket> = createNullRecord();
let quarantinedRaw: Record<string, unknown> = createNullRecord();
let recoveryNotices: Record<string, string | null> = createNullRecord();
let globalRecoveryNotice: string | null = null;
let readOnlyCacheCorrupted = false;
let corruptedRawSnapshot: string | null = null;
let hydrated = false;

const listeners = new Set<() => void>();
const snapshotCache = new Map<string, SpectralProjectSnapshot>();

function invalidateSnapshot(pid?: string): void {
  if (pid === undefined) {
    snapshotCache.clear();
  } else {
    snapshotCache.delete(pid);
  }
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function cloneBuckets(
  source: Record<string, SpectralHistoryBucket>,
): Record<string, SpectralHistoryBucket> {
  const out = createNullRecord<SpectralHistoryBucket>();
  for (const pid of Object.keys(source)) {
    const b = source[pid];
    out[pid] = {
      current: { ...b.current },
      past: b.past.map((p) => ({ ...p })),
      future: b.future.map((p) => ({ ...p })),
    };
  }
  return out;
}

function cloneQuarantined(source: Record<string, unknown>): Record<string, unknown> {
  const out = createNullRecord<unknown>();
  for (const pid of Object.keys(source)) {
    out[pid] = source[pid];
  }
  return out;
}

function hydrateFromStorage(): void {
  if (hydrated) return;
  const storage = getStorageSafe();
  if (!storage) return;

  let raw: string | null = null;
  try {
    raw = storage.getItem(SPECTRAL_STORAGE_KEY);
  } catch {
    // SecurityError / inaccessible storage: keep unhydrated so next call can retry safely.
    return;
  }
  hydrated = true;

  if (raw === null || raw.length === 0) return;

  const rawCheck = validateSpectralRawJson(raw, {
    maxBytes: MAX_SPECTRAL_STORAGE_BYTES,
    maxNodes: MAX_SPECTRAL_STORAGE_NODES,
    maxDepth: MAX_SPECTRAL_STORAGE_DEPTH,
  });
  if (!rawCheck.ok) {
    readOnlyCacheCorrupted = true;
    corruptedRawSnapshot = raw;
    globalRecoveryNotice =
      "保存済みのスペクトル修復データ全体が破損していたため読取専用保護モードで起動しました（元データは保持されます）。";
    invalidateSnapshot();
    return;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isPlainRecord(parsed) ||
      parsed.version !== SPECTRAL_PACK_VERSION ||
      !isPlainRecord(parsed.projects)
    ) {
      readOnlyCacheCorrupted = true;
      corruptedRawSnapshot = raw;
      globalRecoveryNotice =
        "保存済みのスペクトル修復データ形式が不正だったため読取専用保護モードで起動しました（元データは保持されます）。";
      invalidateSnapshot();
      return;
    }
    for (const k of Object.keys(parsed)) {
      if (!ALLOWED_STORAGE_KEYS.has(k)) {
        readOnlyCacheCorrupted = true;
        corruptedRawSnapshot = raw;
        globalRecoveryNotice =
          "保存済みデータに未知のトップレベル項目が含まれるため読取専用保護モードで起動しました。";
        invalidateSnapshot();
        return;
      }
    }
    if (Object.hasOwn(parsed, "__quarantined") && !isPlainRecord(parsed.__quarantined)) {
      readOnlyCacheCorrupted = true;
      corruptedRawSnapshot = raw;
      globalRecoveryNotice =
        "保存済み隔離マーカー形式が不正なため読取専用保護モードで起動しました。";
      invalidateSnapshot();
      return;
    }

    const nextBuckets = createNullRecord<SpectralHistoryBucket>();
    const nextQuarantined = createNullRecord<unknown>();
    const nextNotices = createNullRecord<string | null>();

    if (isPlainRecord(parsed.__quarantined)) {
      for (const pid of Object.keys(parsed.__quarantined)) {
        if (!FORBIDDEN_KEYS.has(pid)) {
          nextQuarantined[pid] = parsed.__quarantined[pid];
          nextNotices[pid] =
            "この作品の保存データは以前破損が検知され隔離されています。設定を保存すると正常データへ更新されます。";
        }
      }
    }

    for (const pid of Object.keys(parsed.projects)) {
      if (FORBIDDEN_KEYS.has(pid)) continue;
      const payload = parsed.projects[pid];
      const validated = validateStrictParamsObject(payload);
      if (validated.ok) {
        nextBuckets[pid] = {
          current: validated.value,
          past: [],
          future: [],
        };
      } else {
        // Isolate ONLY the broken project; preserve healthy sibling projects
        nextQuarantined[pid] = payload;
        nextBuckets[pid] = {
          current: createDefaultSpectralParams(),
          past: [],
          future: [],
        };
        nextNotices[pid] =
          `この作品の保存データが破損していたため隔離し初期値へ復旧しました（${validated.error}）。`;
      }
    }

    buckets = nextBuckets;
    quarantinedRaw = nextQuarantined;
    recoveryNotices = nextNotices;
    invalidateSnapshot();
  } catch {
    readOnlyCacheCorrupted = true;
    corruptedRawSnapshot = raw;
    globalRecoveryNotice =
      "保存済みのスペクトル修復データの読み込みに失敗したため読取専用保護モードで起動しました。";
    invalidateSnapshot();
  }
}

function serializeStorage(
  targetBuckets: Record<string, SpectralHistoryBucket>,
  targetQuarantined: Record<string, unknown>,
): string {
  const projects = createNullRecord<SpectralRestorationParams>();
  for (const pid of Object.keys(targetBuckets)) {
    if (!FORBIDDEN_KEYS.has(pid)) {
      projects[pid] = targetBuckets[pid].current;
    }
  }
  const qKeys = Object.keys(targetQuarantined).filter((k) => !FORBIDDEN_KEYS.has(k));
  if (qKeys.length > 0) {
    const qObj = createNullRecord<unknown>();
    for (const k of qKeys) qObj[k] = targetQuarantined[k];
    return JSON.stringify({
      version: SPECTRAL_PACK_VERSION,
      projects,
      __quarantined: qObj,
    });
  }
  return JSON.stringify({ version: SPECTRAL_PACK_VERSION, projects });
}

function persistWithRollback(
  pid: string,
  prevBuckets: Record<string, SpectralHistoryBucket>,
  nextBuckets: Record<string, SpectralHistoryBucket>,
  prevQuarantined: Record<string, unknown>,
  nextQuarantined: Record<string, unknown>,
  prevNotice: string | null,
  nextNotice: string | null,
): SpectralStoreResult {
  if (readOnlyCacheCorrupted) {
    return {
      ok: false,
      error:
        "保存データ全体が破損しているため読取専用保護中です。元データを保護し変更を保存できません。",
    };
  }

  const nextRaw = serializeStorage(nextBuckets, nextQuarantined);
  // Pre-write combined storage limit enforcement
  const preWriteCheck = validateSpectralRawJson(nextRaw, {
    maxBytes: MAX_SPECTRAL_STORAGE_BYTES,
    maxNodes: MAX_SPECTRAL_STORAGE_NODES,
    maxDepth: MAX_SPECTRAL_STORAGE_DEPTH,
  });
  if (!preWriteCheck.ok) {
    return {
      ok: false,
      error: `合算ストレージ上限を超過したため保存を中止し直前の状態を維持しました（${preWriteCheck.error}）。`,
    };
  }

  const storage = getStorageSafe();
  if (!storage) {
    buckets = nextBuckets;
    quarantinedRaw = nextQuarantined;
    if (nextNotice === null) delete recoveryNotices[pid];
    else recoveryNotices[pid] = nextNotice;
    invalidateSnapshot(pid);
    emit();
    return { ok: true, error: null };
  }

  let prevReadOk = false;
  let hadPrevRaw = false;
  let prevRawFromStorage: string | null = null;
  try {
    prevRawFromStorage = storage.getItem(SPECTRAL_STORAGE_KEY);
    hadPrevRaw = prevRawFromStorage !== null;
    prevReadOk = true;
  } catch {
    prevReadOk = false;
    hadPrevRaw = false;
    prevRawFromStorage = null;
  }

  const hasPrevData =
    Object.keys(prevBuckets).length > 0 || Object.keys(prevQuarantined).length > 0;
  const knownGoodPrevRaw = hasPrevData ? serializeStorage(prevBuckets, prevQuarantined) : null;

  try {
    storage.setItem(SPECTRAL_STORAGE_KEY, nextRaw);
    const readBack = storage.getItem(SPECTRAL_STORAGE_KEY);
    if (readBack !== nextRaw) {
      throw new Error("読み戻し検証で保存内容が一致しませんでした。");
    }
  } catch (err) {
    // 3-point rollback: memory + history + storage
    buckets = prevBuckets;
    quarantinedRaw = prevQuarantined;
    if (prevNotice === null) delete recoveryNotices[pid];
    else recoveryNotices[pid] = prevNotice;
    invalidateSnapshot(pid);
    try {
      if (prevReadOk) {
        if (!hadPrevRaw) {
          storage.removeItem(SPECTRAL_STORAGE_KEY);
        } else if (
          prevRawFromStorage !== null &&
          !validateSpectralRawJson(prevRawFromStorage, {
            maxBytes: MAX_SPECTRAL_STORAGE_BYTES,
            maxNodes: MAX_SPECTRAL_STORAGE_NODES,
            maxDepth: MAX_SPECTRAL_STORAGE_DEPTH,
          }).ok
        ) {
          // Preserve corrupted raw bytes over serialized defaults
          storage.setItem(SPECTRAL_STORAGE_KEY, prevRawFromStorage);
        } else if (corruptedRawSnapshot !== null) {
          storage.setItem(SPECTRAL_STORAGE_KEY, corruptedRawSnapshot);
        } else if (knownGoodPrevRaw !== null) {
          storage.setItem(SPECTRAL_STORAGE_KEY, knownGoodPrevRaw);
        } else if (prevRawFromStorage !== null) {
          storage.setItem(SPECTRAL_STORAGE_KEY, prevRawFromStorage);
        }
      }
    } catch {
      // Swallow rollback failure so app never crashes
    }
    emit();
    const detail = err instanceof Error ? err.message : "保存容量超過または書き込みエラー";
    return {
      ok: false,
      error: `設定の保存に失敗したため直前の状態へ巻き戻しました（${detail}）。`,
    };
  }

  buckets = nextBuckets;
  quarantinedRaw = nextQuarantined;
  if (nextNotice === null) delete recoveryNotices[pid];
  else recoveryNotices[pid] = nextNotice;
  invalidateSnapshot(pid);
  emit();
  return { ok: true, error: null };
}

function getBucket(pid: string): SpectralHistoryBucket {
  if (Object.hasOwn(buckets, pid)) {
    return buckets[pid];
  }
  return {
    current: createDefaultSpectralParams(),
    past: [],
    future: [],
  };
}

function commitMutation(pid: string, nextParams: SpectralRestorationParams): SpectralStoreResult {
  hydrateFromStorage();
  if (FORBIDDEN_KEYS.has(pid)) {
    return { ok: false, error: "不正な作品 ID のため保存できません。" };
  }
  if (readOnlyCacheCorrupted) {
    return {
      ok: false,
      error:
        "保存データ全体が破損しているため読取専用保護中です。元データを保護し変更を保存できません。",
    };
  }
  const validated = validateSpectralParams(nextParams, SPECTRAL_DURATION_SEC);
  if (!validated.ok || !validated.value) {
    return { ok: false, error: validated.error ?? "パラメータが不正です。" };
  }
  const prevBuckets = cloneBuckets(buckets);
  const bucket = getBucket(pid);
  if (paramsEqual(bucket.current, validated.value)) {
    return { ok: true, error: null }; // No-op: do not consume Undo/Redo history
  }

  const prevQuarantined = cloneQuarantined(quarantinedRaw);
  const nextQuarantined = cloneQuarantined(quarantinedRaw);
  const prevNotice = Object.hasOwn(recoveryNotices, pid) ? recoveryNotices[pid] : null;
  let nextNotice = prevNotice;
  if (Object.hasOwn(nextQuarantined, pid)) {
    // Explicit valid save on a quarantined project clears its own quarantine marker
    delete nextQuarantined[pid];
    nextNotice = null;
  }

  const nextPast = [...bucket.past, { ...bucket.current }].slice(-MAX_SPECTRAL_HISTORY);
  const nextBuckets = cloneBuckets(prevBuckets);
  nextBuckets[pid] = {
    current: { ...validated.value },
    past: nextPast,
    future: [],
  };

  return persistWithRollback(
    pid,
    prevBuckets,
    nextBuckets,
    prevQuarantined,
    nextQuarantined,
    prevNotice,
    nextNotice,
  );
}

const FORBIDDEN_SNAPSHOT_OK: SpectralProjectSnapshot = Object.freeze({
  params: Object.freeze(createDefaultSpectralParams()),
  canUndo: false,
  canRedo: false,
  historyCount: 0,
  recoveryNotice: "不正な作品 ID が指定されたため初期値を表示しています。",
  readOnlyCacheCorrupted: false,
});

const FORBIDDEN_SNAPSHOT_RO: SpectralProjectSnapshot = Object.freeze({
  params: Object.freeze(createDefaultSpectralParams()),
  canUndo: false,
  canRedo: false,
  historyCount: 0,
  recoveryNotice: "不正な作品 ID が指定されたため初期値を表示しています。",
  readOnlyCacheCorrupted: true,
});

export function getSpectralProjectSnapshot(projectId?: string | null): SpectralProjectSnapshot {
  hydrateFromStorage();
  const pid = normalizeProjectId(projectId);
  if (FORBIDDEN_KEYS.has(pid)) {
    return readOnlyCacheCorrupted ? FORBIDDEN_SNAPSHOT_RO : FORBIDDEN_SNAPSHOT_OK;
  }
  const cached = snapshotCache.get(pid);
  if (cached) return cached;

  const bucket = getBucket(pid);
  const projectNotice = Object.hasOwn(recoveryNotices, pid) ? recoveryNotices[pid] : null;
  const snap: SpectralProjectSnapshot = {
    params: bucket.current,
    canUndo: bucket.past.length > 0,
    canRedo: bucket.future.length > 0,
    historyCount: bucket.past.length,
    recoveryNotice: globalRecoveryNotice ?? projectNotice ?? null,
    readOnlyCacheCorrupted,
  };
  snapshotCache.set(pid, snap);
  return snap;
}

export function subscribeSpectralStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSpectralRestorationState(projectId?: string | null): SpectralProjectSnapshot {
  const pid = normalizeProjectId(projectId);
  return useSyncExternalStore(
    subscribeSpectralStore,
    () => getSpectralProjectSnapshot(pid),
    () => getSpectralProjectSnapshot(pid),
  );
}

export const spectralRestorationActions = {
  updateParams(
    projectId: string | null | undefined,
    patch: Partial<SpectralRestorationParams>,
    options?: { keepPresetId?: boolean },
  ): SpectralStoreResult {
    hydrateFromStorage();
    const pid = normalizeProjectId(projectId);
    const current = getBucket(pid).current;
    const nextPreset: SpectralPresetId = options?.keepPresetId
      ? (patch.presetId ?? current.presetId)
      : (patch.presetId ?? "custom");
    const nextParams: SpectralRestorationParams = {
      ...current,
      ...patch,
      presetId: nextPreset,
    };
    return commitMutation(pid, nextParams);
  },

  applyPreset(
    projectId: string | null | undefined,
    presetId: Exclude<SpectralPresetId, "custom">,
  ): SpectralStoreResult {
    hydrateFromStorage();
    const preset = getSpectralPreset(presetId);
    if (!preset) {
      return { ok: false, error: `未知のプリセットです: ${presetId}` };
    }
    const pid = normalizeProjectId(projectId);
    return commitMutation(pid, preset.params);
  },

  undo(projectId: string | null | undefined): SpectralStoreResult {
    hydrateFromStorage();
    const pid = normalizeProjectId(projectId);
    if (readOnlyCacheCorrupted) {
      return { ok: false, error: "読取専用保護中のため取り消しできません。" };
    }
    if (!Object.hasOwn(buckets, pid)) return { ok: true, error: null };
    const prevBuckets = cloneBuckets(buckets);
    const bucket = buckets[pid];
    if (bucket.past.length === 0) return { ok: true, error: null };
    const previous = bucket.past[bucket.past.length - 1];
    const nextBuckets = cloneBuckets(prevBuckets);
    nextBuckets[pid] = {
      current: { ...previous },
      past: bucket.past.slice(0, -1),
      future: [{ ...bucket.current }, ...bucket.future].slice(0, MAX_SPECTRAL_HISTORY),
    };
    const prevQuarantined = cloneQuarantined(quarantinedRaw);
    const prevNotice = Object.hasOwn(recoveryNotices, pid) ? recoveryNotices[pid] : null;
    return persistWithRollback(
      pid,
      prevBuckets,
      nextBuckets,
      prevQuarantined,
      prevQuarantined,
      prevNotice,
      prevNotice,
    );
  },

  redo(projectId: string | null | undefined): SpectralStoreResult {
    hydrateFromStorage();
    const pid = normalizeProjectId(projectId);
    if (readOnlyCacheCorrupted) {
      return { ok: false, error: "読取専用保護中のためやり直しできません。" };
    }
    if (!Object.hasOwn(buckets, pid)) return { ok: true, error: null };
    const prevBuckets = cloneBuckets(buckets);
    const bucket = buckets[pid];
    if (bucket.future.length === 0) return { ok: true, error: null };
    const nextState = bucket.future[0];
    const nextBuckets = cloneBuckets(prevBuckets);
    nextBuckets[pid] = {
      current: { ...nextState },
      past: [...bucket.past, { ...bucket.current }].slice(-MAX_SPECTRAL_HISTORY),
      future: bucket.future.slice(1),
    };
    const prevQuarantined = cloneQuarantined(quarantinedRaw);
    const prevNotice = Object.hasOwn(recoveryNotices, pid) ? recoveryNotices[pid] : null;
    return persistWithRollback(
      pid,
      prevBuckets,
      nextBuckets,
      prevQuarantined,
      prevQuarantined,
      prevNotice,
      prevNotice,
    );
  },
};

export function exportSpectralPackJson(
  projectId?: string | null,
  projectName = "無題作品",
): string {
  const snap = getSpectralProjectSnapshot(projectId);
  const payload = {
    format: SPECTRAL_PACK_FORMAT,
    version: SPECTRAL_PACK_VERSION,
    projectName: stripLocalAbsolutePaths(projectName || "無題作品"),
    exportedAt: new Date().toISOString(),
    params: snap.params,
  };
  return JSON.stringify(payload, null, 2);
}

export function validateSpectralPackJson(
  rawJson: string,
): { ok: true; value: SpectralRestorationParams } | { ok: false; error: string } {
  const rawCheck = validateSpectralRawJson(rawJson, {
    maxBytes: MAX_SPECTRAL_PACK_BYTES,
    maxNodes: MAX_SPECTRAL_PACK_NODES,
    maxDepth: MAX_SPECTRAL_JSON_DEPTH,
  });
  if (!rawCheck.ok) return { ok: false, error: rawCheck.error ?? "JSON 検証に失敗しました。" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の構文解析に失敗しました。" };
  }
  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "レシピ JSON はオブジェクトである必要があります。" };
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知のトップレベルキーが含まれています: ${key}` };
    }
  }
  if (parsed.format !== SPECTRAL_PACK_FORMAT) {
    return { ok: false, error: "レシピ形式（format）が一致しません。" };
  }
  if (parsed.version !== SPECTRAL_PACK_VERSION) {
    return { ok: false, error: "レシピバージョン（version）がサポート対象外です。" };
  }
  if (Object.hasOwn(parsed, "projectName") && typeof parsed.projectName !== "string") {
    return { ok: false, error: "projectName は文字列である必要があります。" };
  }
  if (Object.hasOwn(parsed, "exportedAt") && typeof parsed.exportedAt !== "string") {
    return { ok: false, error: "exportedAt は文字列である必要があります。" };
  }
  if (!Object.hasOwn(parsed, "params")) {
    return { ok: false, error: "必須項目 params が欠落しています。" };
  }
  return validateStrictParamsObject(parsed.params);
}

export function importSpectralPackJson(
  projectId: string | null | undefined,
  rawJson: string,
): SpectralStoreResult {
  const checked = validateSpectralPackJson(rawJson);
  if (!checked.ok) return { ok: false, error: checked.error };
  const pid = normalizeProjectId(projectId);
  return commitMutation(pid, checked.value);
}

/**
 * Resets in-memory cache/hydration state for test isolation (cold storage / SSR / corruption tests).
 */
export function resetSpectralRestorationStoreForTesting(): void {
  buckets = createNullRecord();
  quarantinedRaw = createNullRecord();
  recoveryNotices = createNullRecord();
  globalRecoveryNotice = null;
  readOnlyCacheCorrupted = false;
  corruptedRawSnapshot = null;
  hydrated = false;
  snapshotCache.clear();
  emit();
}
