/**
 * Project-scoped persistence store for ADR Recording Cue Management & Multi-Take Comping (Issue #1255).
 *
 * Features:
 * - Per-project state isolation (`projectId`)
 * - 50-step dedicated Undo/Redo stacks (all cue, take, comping, timebase, and JSON import mutations)
 * - Read-back verified `localStorage` persistence with full rollback (memory + history + storage)
 *   including `removeItem` on initial save failure and exception-safe rollback
 * - Per-project corruption recovery without wiping healthy sibling projects, surfaced via alert notice
 * - Pre-`JSON.parse` O(N) iterative scanner enforcing:
 *   - 1 MiB UTF-8 byte cap
 *   - leading BOM rejection
 *   - nesting depth <= 16 & total nodes <= 10,000 before parsing
 *   - strict JSON syntax check
 *   - prototype-pollution (`__proto__`/`constructor`/`prototype`, incl. `\uXXXX` escapes),
 *     control-char keys (0x00..0x1F, 0x7F), and duplicate keys per object
 * - Full atomic validation on JSON pack import (preserving receiving `projectId`)
 */

import { useSyncExternalStore } from "react";
import {
  ADR_CUE_PRIORITIES,
  ADR_CUE_STATUSES,
  ADR_MAX_ID_LEN,
  ADR_MAX_TEXT_FIELD_LEN,
  type AdrCompSegment,
  type AdrCue,
  type AdrCuePriority,
  type AdrCueStatus,
  type AdrTake,
  type AdrTimebaseConfig,
  buildCompingPlan,
  clampCrossfadeForBoundary,
  createDemoAdrCues,
  cueDurationMs,
  DEFAULT_ADR_TIMEBASE,
  MAX_ADR_CROSSFADE_MS,
  MAX_ADR_CUES,
  MAX_ADR_SEGMENTS_PER_CUE,
  MAX_ADR_TAKES_PER_CUE,
  mergeCompSegmentWithNext,
  moveCompBoundary,
  normalizeCompSegments,
  pickFallbackTakeAfterDelete,
  rescaleCompSegmentsForDuration,
  splitCompSegmentAt,
  stripLocalAbsolutePaths,
  validateCueTiming,
  validateTimebaseConfig,
} from "./adrCompingEngine";

export const ADR_COMPING_STORAGE_KEY = "shitateya.audio.adrComping.v1";
export const ADR_PACK_FORMAT = "shitateya-adr-comping-pack";
export const ADR_PACK_VERSION = 1;
export const MAX_ADR_HISTORY = 50;
export const MAX_ADR_JSON_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_ADR_JSON_DEPTH = 16;
export const MAX_ADR_JSON_NODES = 10_000;

export interface AdrProjectState {
  readonly timebase: AdrTimebaseConfig;
  readonly cues: readonly AdrCue[];
}

interface AdrHistoryBucket {
  readonly current: AdrProjectState;
  readonly past: readonly AdrProjectState[];
  readonly future: readonly AdrProjectState[];
}

export interface AdrStoreResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface AdrProjectSnapshot {
  readonly state: AdrProjectState;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyCount: number;
  readonly recoveryNotice: string | null;
}

const DEFAULT_PROJECT_STATE: AdrProjectState = Object.freeze({
  timebase: DEFAULT_ADR_TIMEBASE,
  cues: Object.freeze([]),
});

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VALID_STATUSES = new Set<string>(ADR_CUE_STATUSES);
const VALID_PRIORITIES = new Set<string>(ADR_CUE_PRIORITIES);

const textEncoder = new TextEncoder();

export function getUtf8ByteLength(text: string): number {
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

function cloneProjectState(state: AdrProjectState): AdrProjectState {
  return {
    timebase: { presetId: state.timebase.presetId, dropFrame: state.timebase.dropFrame },
    cues: state.cues.map((cue) => ({
      ...cue,
      takes: cue.takes.map((t) => ({ ...t })),
      segments: cue.segments.map((s) => ({ ...s })),
    })),
  };
}

/**
 * Iterative O(N) pre-`JSON.parse` validator.
 * Rejects:
 * - UTF-8 size > 1 MiB
 * - leading UTF-8 BOM (\uFEFF)
 * - malformed JSON syntax
 * - nesting depth > 16 (prevents stack overflow before JSON.parse)
 * - total node count > 10,000
 * - forbidden keys (`__proto__`, `constructor`, `prototype`) including `\uXXXX` escapes
 * - control characters (0x00..0x1F, 0x7F) inside object keys
 * - duplicate keys within the same object (after decoding `\uXXXX` escapes)
 */
export function validateRawJsonText(
  rawJson: string,
  limits?: { maxBytes?: number; maxNodes?: number; maxDepth?: number },
): AdrStoreResult {
  const maxBytes = limits?.maxBytes ?? MAX_ADR_JSON_BYTES;
  const maxNodes = limits?.maxNodes ?? MAX_ADR_JSON_NODES;
  const maxDepth = limits?.maxDepth ?? MAX_ADR_JSON_DEPTH;
  if (typeof rawJson !== "string") {
    return { ok: false, error: "JSON テキストを入力してください。" };
  }
  if (rawJson.length === 0) {
    return { ok: false, error: "JSON テキストが空です。" };
  }
  if (rawJson.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "先頭に BOM を含む JSON は受け付けられません。" };
  }
  if (getUtf8ByteLength(rawJson) > maxBytes) {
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

  const readNumber = (): boolean => {
    const start = i;
    if (rawJson[i] === "-") i += 1;
    if (i >= len) return false;
    if (rawJson[i] === "0") {
      i += 1;
    } else if (rawJson[i] >= "1" && rawJson[i] <= "9") {
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    } else {
      return false;
    }
    if (i < len && rawJson[i] === ".") {
      i += 1;
      if (i >= len || rawJson[i] < "0" || rawJson[i] > "9") return false;
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    }
    if (i < len && (rawJson[i] === "e" || rawJson[i] === "E")) {
      i += 1;
      if (i < len && (rawJson[i] === "+" || rawJson[i] === "-")) i += 1;
      if (i >= len || rawJson[i] < "0" || rawJson[i] > "9") return false;
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    }
    return i > start;
  };

  const bumpNode = (): AdrStoreResult | null => {
    nodes += 1;
    if (nodes > maxNodes) {
      return { ok: false, error: `JSON の要素数が上限（${maxNodes}）を超えています。` };
    }
    return null;
  };

  const consumeValue = (): AdrStoreResult | null => {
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
      if (!readNumber()) return { ok: false, error: "不正な JSON 数値です。" };
    } else {
      return { ok: false, error: "不正な JSON 構文です。" };
    }
    // Mark parent container as expecting comma or close
    const top = stack[stack.length - 1];
    if (top) {
      top.state = "comma_or_end";
    }
    return null;
  };

  // Parse root value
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
        // comma_or_end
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
      // array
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

function validateStringField(
  value: unknown,
  fieldLabel: string,
  maxLen: number,
  allowEmpty: boolean,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: `${fieldLabel} は文字列である必要があります。` };
  }
  if (hasControlChar(value.replace(/\r?\n/g, ""))) {
    return { ok: false, error: `${fieldLabel} に制御文字は使用できません。` };
  }
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) {
    return { ok: false, error: `${fieldLabel} を入力してください。` };
  }
  if (value.length > maxLen) {
    return { ok: false, error: `${fieldLabel} は ${maxLen} 文字以内で指定してください。` };
  }
  return { ok: true, value: allowEmpty ? value : trimmed };
}

function validateProjectStatePayload(
  raw: unknown,
): { ok: true; value: AdrProjectState } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "収録データの形式が不正です。" };
  }
  if (!isPlainRecord(raw.timebase)) {
    return { ok: false, error: "timebase 設定が不正です。" };
  }
  const presetId = raw.timebase.presetId;
  const dropFrame = raw.timebase.dropFrame;
  if (typeof presetId !== "string" || typeof dropFrame !== "boolean") {
    return { ok: false, error: "timebase の型が不正です。" };
  }
  const tbCheck = validateTimebaseConfig({
    presetId: presetId as AdrTimebaseConfig["presetId"],
    dropFrame,
  });
  if (!tbCheck.ok || !tbCheck.value) {
    return { ok: false, error: tbCheck.error ?? "timebase 設定が不正です。" };
  }

  if (!Array.isArray(raw.cues)) {
    return { ok: false, error: "cues は配列である必要があります。" };
  }
  if (raw.cues.length > MAX_ADR_CUES) {
    return { ok: false, error: `キュー件数が上限（${MAX_ADR_CUES} 件）を超えています。` };
  }

  const seenCueIds = new Set<string>();
  const globalTakeIds = new Set<string>();
  const validatedCues: AdrCue[] = [];

  for (let ci = 0; ci < raw.cues.length; ci += 1) {
    const item = raw.cues[ci];
    if (!isPlainRecord(item)) {
      return { ok: false, error: `キュー[${ci}] の形式が不正です。` };
    }
    const idCheck = validateStringField(item.id, `キュー[${ci}] ID`, ADR_MAX_ID_LEN, false);
    if (!idCheck.ok) return idCheck;
    if (seenCueIds.has(idCheck.value)) {
      return { ok: false, error: `キュー ID が重複しています: ${idCheck.value}` };
    }
    seenCueIds.add(idCheck.value);

    const charCheck = validateStringField(
      item.character,
      `キュー[${idCheck.value}] キャラクター`,
      ADR_MAX_ID_LEN,
      false,
    );
    if (!charCheck.ok) return charCheck;

    const timingCheck = validateCueTiming(item.startMs as number, item.endMs as number);
    if (!timingCheck.ok || !timingCheck.value) {
      return { ok: false, error: `キュー[${idCheck.value}] ${timingCheck.error}` };
    }

    const dlgCheck = validateStringField(
      item.dialogue,
      `キュー[${idCheck.value}] セリフ`,
      ADR_MAX_TEXT_FIELD_LEN,
      false,
    );
    if (!dlgCheck.ok) return dlgCheck;

    const noteCheck = validateStringField(
      item.directionNote,
      `キュー[${idCheck.value}] 演技メモ`,
      ADR_MAX_TEXT_FIELD_LEN,
      true,
    );
    if (!noteCheck.ok) return noteCheck;

    if (typeof item.priority !== "string" || !VALID_PRIORITIES.has(item.priority)) {
      return { ok: false, error: `キュー[${idCheck.value}] の優先度が不正です。` };
    }
    if (typeof item.status !== "string" || !VALID_STATUSES.has(item.status)) {
      return { ok: false, error: `キュー[${idCheck.value}] の状態が不正です。` };
    }

    if (!Array.isArray(item.takes)) {
      return { ok: false, error: `キュー[${idCheck.value}] の takes は配列である必要があります。` };
    }
    if (item.takes.length > MAX_ADR_TAKES_PER_CUE) {
      return {
        ok: false,
        error: `キュー[${idCheck.value}] のテイク数が上限（${MAX_ADR_TAKES_PER_CUE} 件）を超えています。`,
      };
    }

    const cueTakeIds = new Set<string>();
    const validatedTakes: AdrTake[] = [];
    for (let ti = 0; ti < item.takes.length; ti += 1) {
      const t = item.takes[ti];
      if (!isPlainRecord(t)) {
        return { ok: false, error: `キュー[${idCheck.value}] テイク[${ti}] が不正です。` };
      }
      const tid = validateStringField(t.id, `テイクID`, ADR_MAX_ID_LEN, false);
      if (!tid.ok) return tid;
      if (cueTakeIds.has(tid.value) || globalTakeIds.has(tid.value)) {
        return { ok: false, error: `テイク ID が重複しています: ${tid.value}` };
      }
      cueTakeIds.add(tid.value);
      globalTakeIds.add(tid.value);

      if (typeof t.takeNumber !== "number" || !Number.isInteger(t.takeNumber) || t.takeNumber < 1) {
        return { ok: false, error: `テイク[${tid.value}] の番号が不正です。` };
      }
      const labelCheck = validateStringField(
        t.label,
        `テイク[${tid.value}] ラベル`,
        ADR_MAX_ID_LEN,
        false,
      );
      if (!labelCheck.ok) return labelCheck;
      if (
        typeof t.starRating !== "number" ||
        !Number.isInteger(t.starRating) ||
        t.starRating < 1 ||
        t.starRating > 5
      ) {
        return {
          ok: false,
          error: `テイク[${tid.value}] の星評価は 1〜5 の整数で指定してください。`,
        };
      }
      const memoCheck = validateStringField(
        t.memo,
        `テイク[${tid.value}] メモ`,
        ADR_MAX_TEXT_FIELD_LEN,
        true,
      );
      if (!memoCheck.ok) return memoCheck;
      if (
        typeof t.durationMs !== "number" ||
        !Number.isFinite(t.durationMs) ||
        t.durationMs < 1 ||
        t.durationMs > 86_400_000
      ) {
        return { ok: false, error: `テイク[${tid.value}] の尺が不正です。` };
      }
      if (
        typeof t.pitchHz !== "number" ||
        !Number.isFinite(t.pitchHz) ||
        t.pitchHz < 60 ||
        t.pitchHz > 1200
      ) {
        return { ok: false, error: `テイク[${tid.value}] のピッチが不正です。` };
      }
      if (
        typeof t.energyDb !== "number" ||
        !Number.isFinite(t.energyDb) ||
        t.energyDb < -60 ||
        t.energyDb > 0
      ) {
        return { ok: false, error: `テイク[${tid.value}] の音量が不正です。` };
      }
      if (typeof t.seed !== "number" || !Number.isInteger(t.seed) || t.seed < 0) {
        return { ok: false, error: `テイク[${tid.value}] のシード値が不正です。` };
      }
      validatedTakes.push({
        id: tid.value,
        takeNumber: t.takeNumber,
        label: labelCheck.value,
        starRating: t.starRating,
        memo: memoCheck.value,
        durationMs: Math.round(t.durationMs),
        pitchHz: t.pitchHz,
        energyDb: t.energyDb,
        seed: t.seed,
      });
    }

    if (!Array.isArray(item.segments)) {
      return {
        ok: false,
        error: `キュー[${idCheck.value}] の segments は配列である必要があります。`,
      };
    }
    if (item.segments.length === 0 || item.segments.length > MAX_ADR_SEGMENTS_PER_CUE) {
      return {
        ok: false,
        error: `キュー[${idCheck.value}] のコンピング区間数は 1〜${MAX_ADR_SEGMENTS_PER_CUE} 件である必要があります。`,
      };
    }

    if (validatedTakes.length === 0 && item.segments.length !== 1) {
      return {
        ok: false,
        error: `キュー[${idCheck.value}] はテイク 0 件のため単一未割当区間である必要があります。`,
      };
    }

    const duration = timingCheck.value.durationMs;
    const validatedSegments: AdrCompSegment[] = [];
    const seenSegIds = new Set<string>();
    for (let si = 0; si < item.segments.length; si += 1) {
      const s = item.segments[si];
      if (!isPlainRecord(s)) {
        return { ok: false, error: `キュー[${idCheck.value}] 区間[${si}] が不正です。` };
      }
      const sid = validateStringField(s.id, `区間ID`, ADR_MAX_ID_LEN, false);
      if (!sid.ok) return sid;
      if (seenSegIds.has(sid.value)) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] の区間 ID が重複しています: ${sid.value}`,
        };
      }
      seenSegIds.add(sid.value);

      if (
        typeof s.startMs !== "number" ||
        typeof s.endMs !== "number" ||
        !Number.isInteger(s.startMs) ||
        !Number.isInteger(s.endMs)
      ) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] 区間[${sid.value}] の時刻は整数で指定してください。`,
        };
      }
      if (s.startMs < 0 || s.endMs > duration || s.startMs >= s.endMs) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] 区間[${sid.value}] は正長かつ [0, ${duration}] 内である必要があります。`,
        };
      }
      if (si === 0 && s.startMs !== 0) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] の先頭区間は 0ms から開始する必要があります。`,
        };
      }
      if (si > 0 && validatedSegments[si - 1].endMs !== s.startMs) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] のコンピング区間に隙間または重複があります。`,
        };
      }
      if (si === item.segments.length - 1 && s.endMs !== duration) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] の末尾区間は尺（${duration}ms）で終了する必要があります。`,
        };
      }

      if (s.takeId === null) {
        if (validatedTakes.length > 0) {
          return {
            ok: false,
            error: `キュー[${idCheck.value}] にはテイクが存在するため、区間[${sid.value}] は有効なテイク ID が必須です。`,
          };
        }
      } else if (typeof s.takeId === "string") {
        if (!cueTakeIds.has(s.takeId)) {
          return {
            ok: false,
            error: `キュー[${idCheck.value}] 区間[${sid.value}] が同一キューに存在しないテイクを参照しています。`,
          };
        }
      } else {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] 区間[${sid.value}] の takeId 型が不正です。`,
        };
      }

      if (
        typeof s.crossfadeMs !== "number" ||
        !Number.isFinite(s.crossfadeMs) ||
        s.crossfadeMs < 0 ||
        s.crossfadeMs > MAX_ADR_CROSSFADE_MS
      ) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] 区間[${sid.value}] のクロスフェード時間は 0〜${MAX_ADR_CROSSFADE_MS}ms で指定してください。`,
        };
      }
      if (si === 0 && s.crossfadeMs !== 0) {
        return {
          ok: false,
          error: `キュー[${idCheck.value}] の先頭区間のクロスフェード時間は 0ms である必要があります。`,
        };
      }
      if (si > 0) {
        const prevLen = validatedSegments[si - 1].endMs - validatedSegments[si - 1].startMs;
        const currLen = s.endMs - s.startMs;
        const { clamped } = clampCrossfadeForBoundary(s.crossfadeMs, prevLen, currLen);
        if (clamped) {
          return {
            ok: false,
            error: `キュー[${idCheck.value}] 区間[${sid.value}] のクロスフェードが隣接区間長の半分を超えています。`,
          };
        }
      }

      validatedSegments.push({
        id: sid.value,
        startMs: s.startMs,
        endMs: s.endMs,
        takeId: s.takeId,
        crossfadeMs: s.crossfadeMs,
      });
    }

    const cueObj: AdrCue = {
      id: idCheck.value,
      character: charCheck.value,
      startMs: timingCheck.value.startMs,
      endMs: timingCheck.value.endMs,
      dialogue: dlgCheck.value,
      directionNote: noteCheck.value,
      priority: item.priority as AdrCuePriority,
      status: item.status as AdrCueStatus,
      takes: validatedTakes,
      segments: validatedSegments,
    };

    // Double-check plan invariants
    if (buildCompingPlan(cueObj).hasGapOrOverlap) {
      return { ok: false, error: `キュー[${idCheck.value}] のコンピング計画が不整合です。` };
    }
    validatedCues.push(cueObj);
  }

  return {
    ok: true,
    value: {
      timebase: tbCheck.value,
      cues: validatedCues,
    },
  };
}

function getStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

// Module-level store state
let buckets: Record<string, AdrHistoryBucket> = {};
let recoveryNotices: Record<string, string | null> = {};
let hydrated = false;
let idSeq = 1;
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, AdrProjectSnapshot>();

function generateId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeq}`;
}

function invalidateSnapshot(pid: string): void {
  snapshotCache.delete(pid);
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function hydrateFromStorage(): void {
  if (hydrated) return;
  hydrated = true;
  const storage = getStorageSafe();
  if (!storage) return;

  let raw: string | null = null;
  try {
    raw = storage.getItem(ADR_COMPING_STORAGE_KEY);
  } catch {
    return;
  }
  if (!raw) return;

  const rawCheck = validateRawJsonText(raw, {
    maxBytes: 10_485_760,
    maxNodes: 500_000,
    maxDepth: MAX_ADR_JSON_DEPTH,
  });
  if (!rawCheck.ok) {
    recoveryNotices.__global__ = "保存済みの ADR データが破損していたため初期状態へ復旧しました。";
    return;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isPlainRecord(parsed) ||
      parsed.version !== ADR_PACK_VERSION ||
      !isPlainRecord(parsed.projects)
    ) {
      recoveryNotices.__global__ =
        "保存済みの ADR データ形式が不正だったため初期状態へ復旧しました。";
      return;
    }
    const nextBuckets: Record<string, AdrHistoryBucket> = {};
    for (const [pid, payload] of Object.entries(parsed.projects)) {
      const validated = validateProjectStatePayload(payload);
      if (validated.ok) {
        nextBuckets[pid] = {
          current: validated.value,
          past: [],
          future: [],
        };
      } else {
        // Recover only the corrupted project; preserve all healthy sibling projects.
        nextBuckets[pid] = {
          current: cloneProjectState(DEFAULT_PROJECT_STATE),
          past: [],
          future: [],
        };
        recoveryNotices[pid] =
          `作品データの破損を検知したため初期状態へ復旧しました（${validated.error}）。`;
      }
    }
    buckets = nextBuckets;
  } catch {
    recoveryNotices.__global__ =
      "保存済みの ADR データの読み込みに失敗したため初期状態へ復旧しました。";
  }
}

function serializeAllProjects(targetBuckets: Record<string, AdrHistoryBucket>): string {
  const projects: Record<string, AdrProjectState> = {};
  for (const [pid, bucket] of Object.entries(targetBuckets)) {
    projects[pid] = bucket.current;
  }
  return JSON.stringify({ version: ADR_PACK_VERSION, projects });
}

/**
 * Persists store buckets to `localStorage` with immediate read-back verification.
 * On failure (exception, quota exceeded, or mismatch), fully restores previous
 * storage entry (or `removeItem` when previously absent), catching rollback exceptions.
 */
function persistWithRollback(
  pid: string,
  prevBuckets: Record<string, AdrHistoryBucket>,
  nextBuckets: Record<string, AdrHistoryBucket>,
): AdrStoreResult {
  const storage = getStorageSafe();
  if (!storage) {
    buckets = nextBuckets;
    invalidateSnapshot(pid);
    emit();
    return { ok: true, error: null };
  }

  let hadPrevRaw = false;
  try {
    hadPrevRaw = storage.getItem(ADR_COMPING_STORAGE_KEY) !== null;
  } catch {
    hadPrevRaw = false;
  }
  const hasPrevData = Object.keys(prevBuckets).length > 0;
  const knownGoodPrevRaw = hasPrevData ? serializeAllProjects(prevBuckets) : null;

  const nextRaw = serializeAllProjects(nextBuckets);
  try {
    storage.setItem(ADR_COMPING_STORAGE_KEY, nextRaw);
    const readBack = storage.getItem(ADR_COMPING_STORAGE_KEY);
    if (readBack !== nextRaw) {
      throw new Error("読み戻し検証で保存内容が一致しませんでした。");
    }
  } catch (err) {
    // Full rollback of memory + history + storage using known-good serialized prevBuckets
    buckets = prevBuckets;
    invalidateSnapshot(pid);
    try {
      if (hadPrevRaw && knownGoodPrevRaw !== null) {
        storage.setItem(ADR_COMPING_STORAGE_KEY, knownGoodPrevRaw);
      } else {
        storage.removeItem(ADR_COMPING_STORAGE_KEY);
      }
    } catch {
      // Swallow rollback failure so app never crashes
    }
    emit();
    const detail = err instanceof Error ? err.message : "保存容量超過または書き込みエラー";
    return {
      ok: false,
      error: `ADR データの保存に失敗したため直前の状態へ巻き戻しました（${detail}）。`,
    };
  }

  buckets = nextBuckets;
  invalidateSnapshot(pid);
  emit();
  return { ok: true, error: null };
}

function getOrCreateBucket(pid: string): AdrHistoryBucket {
  hydrateFromStorage();
  return (
    buckets[pid] ?? {
      current: cloneProjectState(DEFAULT_PROJECT_STATE),
      past: [],
      future: [],
    }
  );
}

function commitMutation(pid: string, nextState: AdrProjectState): AdrStoreResult {
  hydrateFromStorage();
  const prevBuckets = buckets;
  const bucket = getOrCreateBucket(pid);
  const nextPast = [...bucket.past, cloneProjectState(bucket.current)].slice(-MAX_ADR_HISTORY);
  const nextBuckets: Record<string, AdrHistoryBucket> = {
    ...prevBuckets,
    [pid]: {
      current: cloneProjectState(nextState),
      past: nextPast,
      future: [],
    },
  };
  return persistWithRollback(pid, prevBuckets, nextBuckets);
}

export function getAdrProjectSnapshot(projectId?: string | null): AdrProjectSnapshot {
  hydrateFromStorage();
  const pid = normalizeProjectId(projectId);
  const cached = snapshotCache.get(pid);
  if (cached) return cached;
  const bucket = buckets[pid] ?? {
    current: DEFAULT_PROJECT_STATE,
    past: [],
    future: [],
  };
  const snap: AdrProjectSnapshot = {
    state: bucket.current,
    canUndo: bucket.past.length > 0,
    canRedo: bucket.future.length > 0,
    historyCount: bucket.past.length,
    recoveryNotice: recoveryNotices[pid] ?? recoveryNotices.__global__ ?? null,
  };
  snapshotCache.set(pid, snap);
  return snap;
}

export function subscribeAdrStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAdrCompingProjectState(projectId?: string | null): AdrProjectSnapshot {
  const pid = normalizeProjectId(projectId);
  return useSyncExternalStore(
    subscribeAdrStore,
    () => getAdrProjectSnapshot(pid),
    () => getAdrProjectSnapshot(pid),
  );
}

function sanitizeCueTextFields(cue: AdrCue): AdrCue {
  return {
    ...cue,
    character: stripLocalAbsolutePaths(cue.character),
    dialogue: stripLocalAbsolutePaths(cue.dialogue),
    directionNote: stripLocalAbsolutePaths(cue.directionNote),
    takes: cue.takes.map((t) => ({
      ...t,
      label: stripLocalAbsolutePaths(t.label),
      memo: stripLocalAbsolutePaths(t.memo),
    })),
  };
}

export function exportAdrPackJson(projectId?: string | null, projectName = "無題作品"): string {
  const snap = getAdrProjectSnapshot(projectId);
  const payload = {
    format: ADR_PACK_FORMAT,
    version: ADR_PACK_VERSION,
    projectName: stripLocalAbsolutePaths(projectName || "無題作品"),
    exportedAt: new Date().toISOString(),
    timebase: snap.state.timebase,
    cues: snap.state.cues.map(sanitizeCueTextFields),
  };
  return JSON.stringify(payload, null, 2);
}

export function importAdrPackJson(
  projectId: string | null | undefined,
  rawJson: string,
): AdrStoreResult {
  const rawCheck = validateRawJsonText(rawJson);
  if (!rawCheck.ok) return rawCheck;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の解析に失敗しました。" };
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "ADR パックのルートはオブジェクトである必要があります。" };
  }
  if (parsed.format !== ADR_PACK_FORMAT) {
    return { ok: false, error: "未対応の ADR パック形式です。" };
  }
  if (parsed.version !== ADR_PACK_VERSION) {
    return { ok: false, error: `未対応のバージョンです（期待: ${ADR_PACK_VERSION}）。` };
  }

  const stateCheck = validateProjectStatePayload({
    timebase: parsed.timebase,
    cues: parsed.cues,
  });
  if (!stateCheck.ok) {
    return { ok: false, error: stateCheck.error };
  }

  const pid = normalizeProjectId(projectId);
  // Always keep receiving projectId; never overwrite with imported metadata.
  return commitMutation(pid, stateCheck.value);
}

export const adrCompingActions = {
  dismissRecoveryNotice(projectId?: string | null): void {
    const pid = normalizeProjectId(projectId);
    let changed = false;
    if (recoveryNotices[pid]) {
      recoveryNotices[pid] = null;
      changed = true;
    }
    if (recoveryNotices.__global__) {
      recoveryNotices.__global__ = null;
      snapshotCache.clear();
      changed = true;
    }
    if (changed) {
      invalidateSnapshot(pid);
      emit();
    }
  },

  resetStoreForTests(): void {
    buckets = {};
    recoveryNotices = {};
    hydrated = false;
    snapshotCache.clear();
    emit();
  },

  rehydrateForTests(): void {
    buckets = {};
    recoveryNotices = {};
    hydrated = false;
    snapshotCache.clear();
    hydrateFromStorage();
    emit();
  },

  setTimebase(projectId: string | null | undefined, next: AdrTimebaseConfig): AdrStoreResult {
    const check = validateTimebaseConfig(next);
    if (!check.ok || !check.value) return { ok: false, error: check.error };
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    return commitMutation(pid, { ...cur, timebase: check.value });
  },

  loadDemoCues(projectId?: string | null): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const demo = createDemoAdrCues();
    return commitMutation(pid, { ...cur, cues: demo });
  },

  addCue(
    projectId: string | null | undefined,
    input: {
      id?: string;
      character: string;
      startMs: number;
      endMs: number;
      dialogue: string;
      directionNote?: string;
      priority: AdrCuePriority;
      status?: AdrCueStatus;
    },
  ): AdrStoreResult & { cueId?: string } {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    if (cur.cues.length >= MAX_ADR_CUES) {
      return { ok: false, error: `キューは最大 ${MAX_ADR_CUES} 件までです。` };
    }
    const existingIds = new Set(cur.cues.map((c) => c.id));
    let autoNum = cur.cues.length + 1;
    let generatedCueId = `ADR-${String(autoNum).padStart(3, "0")}`;
    while (existingIds.has(generatedCueId)) {
      autoNum += 1;
      generatedCueId = `ADR-${String(autoNum).padStart(3, "0")}`;
    }
    const cueId = input.id?.trim() || generatedCueId;
    const idCheck = validateStringField(cueId, "キュー ID", ADR_MAX_ID_LEN, false);
    if (!idCheck.ok) return idCheck;
    if (cur.cues.some((c) => c.id === idCheck.value)) {
      return { ok: false, error: `キュー ID「${idCheck.value}」は既に存在します。` };
    }
    const charCheck = validateStringField(input.character, "キャラクター名", ADR_MAX_ID_LEN, false);
    if (!charCheck.ok) return charCheck;
    const dlgCheck = validateStringField(
      input.dialogue,
      "セリフ本文",
      ADR_MAX_TEXT_FIELD_LEN,
      false,
    );
    if (!dlgCheck.ok) return dlgCheck;
    const noteCheck = validateStringField(
      input.directionNote ?? "",
      "演技メモ",
      ADR_MAX_TEXT_FIELD_LEN,
      true,
    );
    if (!noteCheck.ok) return noteCheck;
    const timing = validateCueTiming(input.startMs, input.endMs);
    if (!timing.ok || !timing.value) return { ok: false, error: timing.error };

    const status: AdrCueStatus =
      input.status && VALID_STATUSES.has(input.status) ? input.status : "pending";
    const priority: AdrCuePriority = VALID_PRIORITIES.has(input.priority)
      ? input.priority
      : "required";

    const newCue: AdrCue = {
      id: idCheck.value,
      character: charCheck.value,
      startMs: timing.value.startMs,
      endMs: timing.value.endMs,
      dialogue: dlgCheck.value,
      directionNote: noteCheck.value,
      priority,
      status,
      takes: [],
      segments: [
        {
          id: generateId("seg"),
          startMs: 0,
          endMs: timing.value.durationMs,
          takeId: null,
          crossfadeMs: 0,
        },
      ],
    };

    const res = commitMutation(pid, { ...cur, cues: [...cur.cues, newCue] });
    return res.ok ? { ...res, cueId: newCue.id } : res;
  },

  updateCue(
    projectId: string | null | undefined,
    cueId: string,
    patch: Partial<{
      character: string;
      startMs: number;
      endMs: number;
      dialogue: string;
      directionNote: string;
      priority: AdrCuePriority;
      status: AdrCueStatus;
    }>,
  ): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const existing = cur.cues[idx];

    const charCheck = validateStringField(
      patch.character ?? existing.character,
      "キャラクター名",
      ADR_MAX_ID_LEN,
      false,
    );
    if (!charCheck.ok) return charCheck;
    const dlgCheck = validateStringField(
      patch.dialogue ?? existing.dialogue,
      "セリフ本文",
      ADR_MAX_TEXT_FIELD_LEN,
      false,
    );
    if (!dlgCheck.ok) return dlgCheck;
    const noteCheck = validateStringField(
      patch.directionNote ?? existing.directionNote,
      "演技メモ",
      ADR_MAX_TEXT_FIELD_LEN,
      true,
    );
    if (!noteCheck.ok) return noteCheck;

    const nextStart = patch.startMs ?? existing.startMs;
    const nextEnd = patch.endMs ?? existing.endMs;
    const timing = validateCueTiming(nextStart, nextEnd);
    if (!timing.ok || !timing.value) return { ok: false, error: timing.error };

    const nextPriority = patch.priority ?? existing.priority;
    const nextStatus = patch.status ?? existing.status;
    if (!VALID_PRIORITIES.has(nextPriority) || !VALID_STATUSES.has(nextStatus)) {
      return { ok: false, error: "優先度または状態が不正です。" };
    }

    const prevDur = cueDurationMs(existing);
    const nextDur = timing.value.durationMs;
    const nextSegments =
      prevDur !== nextDur
        ? rescaleCompSegmentsForDuration(existing.segments, prevDur, nextDur, existing.takes)
        : existing.segments;

    const updated: AdrCue = {
      ...existing,
      character: charCheck.value,
      startMs: timing.value.startMs,
      endMs: timing.value.endMs,
      dialogue: dlgCheck.value,
      directionNote: noteCheck.value,
      priority: nextPriority,
      status: nextStatus,
      segments: nextSegments,
    };

    const cues = [...cur.cues];
    cues[idx] = updated;
    return commitMutation(pid, { ...cur, cues });
  },

  deleteCue(projectId: string | null | undefined, cueId: string): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    if (!cur.cues.some((c) => c.id === cueId)) {
      return { ok: false, error: "対象キューが見つかりません。" };
    }
    return commitMutation(pid, { ...cur, cues: cur.cues.filter((c) => c.id !== cueId) });
  },

  addTake(
    projectId: string | null | undefined,
    cueId: string,
    input?: {
      memo?: string;
      starRating?: number;
      durationMs?: number;
      pitchHz?: number;
      energyDb?: number;
    },
  ): AdrStoreResult & { takeId?: string } {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    if (cue.takes.length >= MAX_ADR_TAKES_PER_CUE) {
      return {
        ok: false,
        error: `1 キューあたりテイクは最大 ${MAX_ADR_TAKES_PER_CUE} 件までです。`,
      };
    }

    const memoCheck = validateStringField(
      input?.memo ?? "",
      "テイクメモ",
      ADR_MAX_TEXT_FIELD_LEN,
      true,
    );
    if (!memoCheck.ok) return memoCheck;
    const rating = input?.starRating ?? 3;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return { ok: false, error: "星評価は 1〜5 の整数で指定してください。" };
    }

    const maxNum = cue.takes.reduce((m, t) => Math.max(m, t.takeNumber), 0);
    const takeNumber = maxNum + 1;
    const cueDur = cueDurationMs(cue);
    const takeDur =
      input?.durationMs !== undefined && Number.isFinite(input.durationMs)
        ? Math.max(100, Math.min(86_400_000, Math.round(input.durationMs)))
        : Math.max(100, cueDur);
    const pitchHz =
      input?.pitchHz !== undefined && Number.isFinite(input.pitchHz)
        ? Math.max(60, Math.min(1200, input.pitchHz))
        : 180 + ((takeNumber * 37) % 140);
    const energyDb =
      input?.energyDb !== undefined && Number.isFinite(input.energyDb)
        ? Math.max(-60, Math.min(0, input.energyDb))
        : -12 + ((takeNumber % 3) - 1);

    const newTake: AdrTake = {
      id: generateId("take"),
      takeNumber,
      label: `Take ${takeNumber}`,
      starRating: rating,
      memo: memoCheck.value,
      durationMs: takeDur,
      pitchHz,
      energyDb,
      seed: takeNumber * 97 + cue.id.length * 13 + Math.floor(cue.startMs % 1000),
    };

    const nextTakes = [...cue.takes, newTake];
    const nextSegments = normalizeCompSegments(
      cue.segments.map((s) => (s.takeId === null ? { ...s, takeId: newTake.id } : s)),
      cueDur,
      nextTakes,
    );
    const nextStatus: AdrCueStatus = cue.status === "pending" ? "recorded" : cue.status;

    const cues = [...cur.cues];
    cues[idx] = { ...cue, takes: nextTakes, segments: nextSegments, status: nextStatus };
    const res = commitMutation(pid, { ...cur, cues });
    return res.ok ? { ...res, takeId: newTake.id } : res;
  },

  updateTake(
    projectId: string | null | undefined,
    cueId: string,
    takeId: string,
    patch: Partial<{ starRating: number; memo: string }>,
  ): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    const tIdx = cue.takes.findIndex((t) => t.id === takeId);
    if (tIdx < 0) return { ok: false, error: "対象テイクが見つかりません。" };
    const existing = cue.takes[tIdx];

    const rating = patch.starRating ?? existing.starRating;
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return { ok: false, error: "星評価は 1〜5 の整数で指定してください。" };
    }
    const memoCheck = validateStringField(
      patch.memo ?? existing.memo,
      "テイクメモ",
      ADR_MAX_TEXT_FIELD_LEN,
      true,
    );
    if (!memoCheck.ok) return memoCheck;

    const takes = [...cue.takes];
    takes[tIdx] = { ...existing, starRating: rating, memo: memoCheck.value };
    const cues = [...cur.cues];
    cues[idx] = { ...cue, takes };
    return commitMutation(pid, { ...cur, cues });
  },

  deleteTake(projectId: string | null | undefined, cueId: string, takeId: string): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    if (!cue.takes.some((t) => t.id === takeId)) {
      return { ok: false, error: "対象テイクが見つかりません。" };
    }
    const remainingTakes = cue.takes.filter((t) => t.id !== takeId);
    const fallback = pickFallbackTakeAfterDelete(remainingTakes);
    const remappedSegments = cue.segments.map((s) =>
      s.takeId === takeId ? { ...s, takeId: fallback ? fallback.id : null } : s,
    );
    const normalized = normalizeCompSegments(remappedSegments, cueDurationMs(cue), remainingTakes);

    const cues = [...cur.cues];
    cues[idx] = { ...cue, takes: remainingTakes, segments: normalized };
    return commitMutation(pid, { ...cur, cues });
  },

  splitSegment(
    projectId: string | null | undefined,
    cueId: string,
    splitMs: number,
  ): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    const res = splitCompSegmentAt(cue.segments, splitMs, cueDurationMs(cue), generateId("seg"));
    if (!res.ok || !res.value) return { ok: false, error: res.error };

    const cues = [...cur.cues];
    cues[idx] = { ...cue, segments: res.value };
    return commitMutation(pid, { ...cur, cues });
  },

  moveSegmentBoundary(
    projectId: string | null | undefined,
    cueId: string,
    boundaryIndex: number,
    nextMs: number,
  ): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    const res = moveCompBoundary(cue.segments, boundaryIndex, nextMs);
    if (!res.ok || !res.value) return { ok: false, error: res.error };

    const cues = [...cur.cues];
    cues[idx] = { ...cue, segments: res.value };
    return commitMutation(pid, { ...cur, cues });
  },

  assignSegmentTake(
    projectId: string | null | undefined,
    cueId: string,
    segmentId: string,
    takeId: string,
  ): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    if (!cue.takes.some((t) => t.id === takeId)) {
      return { ok: false, error: "指定されたテイクはこのキューに存在しません。" };
    }
    const sIdx = cue.segments.findIndex((s) => s.id === segmentId);
    if (sIdx < 0) return { ok: false, error: "指定されたコンピング区間が見つかりません。" };

    const segments = [...cue.segments];
    segments[sIdx] = { ...segments[sIdx], takeId };
    const cues = [...cur.cues];
    cues[idx] = { ...cue, segments };
    return commitMutation(pid, { ...cur, cues });
  },

  setSegmentCrossfade(
    projectId: string | null | undefined,
    cueId: string,
    segmentId: string,
    crossfadeMs: number,
  ): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    const sIdx = cue.segments.findIndex((s) => s.id === segmentId);
    if (sIdx < 0) return { ok: false, error: "指定されたコンピング区間が見つかりません。" };
    if (typeof crossfadeMs !== "number" || !Number.isFinite(crossfadeMs) || crossfadeMs < 0) {
      return { ok: false, error: "クロスフェード時間は 0 以上の有限数値で指定してください。" };
    }

    const segments = [...cue.segments];
    if (sIdx === 0) {
      segments[0] = { ...segments[0], crossfadeMs: 0 };
    } else {
      const prevLen = segments[sIdx - 1].endMs - segments[sIdx - 1].startMs;
      const currLen = segments[sIdx].endMs - segments[sIdx].startMs;
      const { value } = clampCrossfadeForBoundary(crossfadeMs, prevLen, currLen);
      segments[sIdx] = { ...segments[sIdx], crossfadeMs: value };
    }
    const cues = [...cur.cues];
    cues[idx] = { ...cue, segments };
    return commitMutation(pid, { ...cur, cues });
  },

  mergeSegment(
    projectId: string | null | undefined,
    cueId: string,
    segmentIndex: number,
  ): AdrStoreResult {
    const pid = normalizeProjectId(projectId);
    const cur = getOrCreateBucket(pid).current;
    const idx = cur.cues.findIndex((c) => c.id === cueId);
    if (idx < 0) return { ok: false, error: "対象キューが見つかりません。" };
    const cue = cur.cues[idx];
    const res = mergeCompSegmentWithNext(cue.segments, segmentIndex);
    if (!res.ok || !res.value) return { ok: false, error: res.error };

    const cues = [...cur.cues];
    cues[idx] = { ...cue, segments: res.value };
    return commitMutation(pid, { ...cur, cues });
  },

  undo(projectId?: string | null): AdrStoreResult {
    hydrateFromStorage();
    const pid = normalizeProjectId(projectId);
    const prevBuckets = buckets;
    const bucket = getOrCreateBucket(pid);
    if (bucket.past.length === 0) return { ok: false, error: null };
    const previous = bucket.past[bucket.past.length - 1];
    const nextBuckets: Record<string, AdrHistoryBucket> = {
      ...prevBuckets,
      [pid]: {
        current: cloneProjectState(previous),
        past: bucket.past.slice(0, -1),
        future: [cloneProjectState(bucket.current), ...bucket.future].slice(0, MAX_ADR_HISTORY),
      },
    };
    return persistWithRollback(pid, prevBuckets, nextBuckets);
  },

  redo(projectId?: string | null): AdrStoreResult {
    hydrateFromStorage();
    const pid = normalizeProjectId(projectId);
    const prevBuckets = buckets;
    const bucket = getOrCreateBucket(pid);
    if (bucket.future.length === 0) return { ok: false, error: null };
    const next = bucket.future[0];
    const nextBuckets: Record<string, AdrHistoryBucket> = {
      ...prevBuckets,
      [pid]: {
        current: cloneProjectState(next),
        past: [...bucket.past, cloneProjectState(bucket.current)].slice(-MAX_ADR_HISTORY),
        future: bucket.future.slice(1),
      },
    };
    return persistWithRollback(pid, prevBuckets, nextBuckets);
  },
};
