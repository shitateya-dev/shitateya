import {
  type AnimaticCameraMotion,
  type AnimaticCameraMotionSpec,
  type AnimaticCameraPreset,
  BUILTIN_ANIMATIC_CAMERA_PRESETS,
  BUILTIN_CAMERA_PRESET_IDS,
  cloneAnimaticCameraMotion,
  cloneAnimaticCameraMotionSpec,
  createDefaultAnimaticCameraMotion,
  summarizeCameraMotion,
  validateAnimaticCameraMotion,
  validateAnimaticCameraMotionSpec,
} from "./animaticCameraEngine";
import type { StoryboardCut } from "./storyboardEngine";

export const ANIMATIC_CAMERA_PACK_SCHEMA = "shitateya.storyboard-animatic-camera-pack" as const;
export const ANIMATIC_CAMERA_PACK_VERSION = 1 as const;
export const MAX_CAMERA_HISTORY = 50;
export const MAX_CUSTOM_CAMERA_PRESETS = 64;
export const MAX_CAMERA_PRESET_NAME_LENGTH = 48;
export const MAX_CAMERA_PRESET_MEMO_LENGTH = 160;
export const MAX_CAMERA_JSON_BYTES = 1_048_576; // UTF-8 1 MiB
export const MAX_CAMERA_JSON_DEPTH = 16;
export const MAX_CAMERA_JSON_NODES = 10_000;
export const ANIMATIC_CAMERA_STORAGE_KEY_PREFIX = "shitateya.storyboard.animaticCamera.v1:";

export type AnimaticCameraDuplicatePolicy = "skip" | "overwrite" | "rename";

const POLLUTION_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export interface AnimaticCameraHistory {
  readonly past: readonly Record<string, AnimaticCameraMotion>[];
  readonly present: Record<string, AnimaticCameraMotion>;
  readonly future: readonly Record<string, AnimaticCameraMotion>[];
}

export interface AnimaticCameraProjectData {
  readonly cutsById: Record<string, AnimaticCameraMotion>;
  readonly customPresets: AnimaticCameraPreset[];
}

export interface AnimaticCameraStoragePayloadV1 {
  readonly schema: typeof ANIMATIC_CAMERA_PACK_SCHEMA;
  readonly version: typeof ANIMATIC_CAMERA_PACK_VERSION;
  readonly updatedAt: string;
  readonly cuts: Record<string, AnimaticCameraMotion>;
  readonly customPresets: readonly {
    readonly id: string;
    readonly name: string;
    readonly memo: string;
    readonly favorite: boolean;
    readonly motion: AnimaticCameraMotionSpec;
    readonly updatedAt: string;
  }[];
}

export interface AnimaticCameraPackV1 {
  readonly schema: typeof ANIMATIC_CAMERA_PACK_SCHEMA;
  readonly version: typeof ANIMATIC_CAMERA_PACK_VERSION;
  readonly exportedAt: string;
  readonly cuts: Record<string, AnimaticCameraMotion>;
  readonly customPresets: readonly {
    readonly name: string;
    readonly memo: string;
    readonly favorite: boolean;
    readonly motion: AnimaticCameraMotionSpec;
  }[];
}

export interface RawJsonSecurityResult {
  readonly ok: true;
  readonly nodeCount: number;
  readonly maxDepth: number;
}

export interface RawJsonSecurityError {
  readonly ok: false;
  readonly error: string;
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return unescape(encodeURIComponent(text)).length;
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function stripControlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += text[i];
  }
  return out;
}

export function sanitizeCameraText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).trim().slice(0, maxLength);
}

/** Masks local absolute paths (macOS / Linux / Windows / file://) in exported specs. */
export function sanitizeLocalAbsolutePaths(text: string): string {
  return text
    .replace(/file:\/\/[^\s,"'<>|]+/gi, "[ローカルパス除去]")
    .replace(
      /\/(?:Users|home|var|tmp|opt|etc|mnt|media|private)\/[^\s,"'<>|]+/g,
      "[ローカルパス除去]",
    )
    .replace(/[A-Za-z]:\\[^\s,"'<>|]+/g, "[ローカルパス除去]")
    .replace(/\\\\[^\s,"'<>|]+/g, "[ローカルパス除去]");
}

/**
 * Strict O(N) pre-JSON.parse scanner (zero regex backtracking).
 * Enforces UTF-8 1 MiB limit, nesting depth <= 16, node count <= 10,000,
 * rejects decoded \uXXXX pollution keys (__proto__/constructor/prototype),
 * decoded control-character keys, and duplicate keys within the same object
 * (while permitting identical key names across different objects).
 */
export function scanRawJsonSecurity(rawText: string): RawJsonSecurityResult | RawJsonSecurityError {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "取り込む JSON データを入力してください。" };
  }
  if (utf8ByteLength(rawText) > MAX_CAMERA_JSON_BYTES) {
    return { ok: false, error: "共有データが上限（UTF-8 1 MiB）を超えています。" };
  }

  const len = rawText.length;
  let pos = 0;
  let nodeCount = 0;
  let maxDepth = 0;

  const isWs = (ch: number) => ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d;
  const skipWs = () => {
    while (pos < len && isWs(rawText.charCodeAt(pos))) pos += 1;
  };
  const isHex = (ch: number) =>
    (ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66);
  const isDigit = (ch: number) => ch >= 0x30 && ch <= 0x39;

  const fail = (error: string): RawJsonSecurityError => ({ ok: false, error });

  function parseStringDecoded(): { ok: true; value: string } | RawJsonSecurityError {
    if (rawText.charCodeAt(pos) !== 0x22) return fail("JSON の文字列形式が不正です。");
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = rawText.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        return { ok: true, value: out };
      }
      if (ch < 0x20) {
        return fail("JSON 文字列に未エスケープの制御文字が含まれています。");
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) return fail("JSON のエスケープシーケンスが未完結です。");
        const esc = rawText.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22:
            out += '"';
            break;
          case 0x5c:
            out += "\\";
            break;
          case 0x2f:
            out += "/";
            break;
          case 0x62:
            out += "\b";
            break;
          case 0x66:
            out += "\f";
            break;
          case 0x6e:
            out += "\n";
            break;
          case 0x72:
            out += "\r";
            break;
          case 0x74:
            out += "\t";
            break;
          case 0x75: {
            if (pos + 4 > len) return fail("JSON の \\uXXXX エスケープが不正です。");
            let code = 0;
            for (let i = 0; i < 4; i += 1) {
              const hc = rawText.charCodeAt(pos + i);
              if (!isHex(hc)) return fail("JSON の \\uXXXX エスケープが不正です。");
              code = (code << 4) | (hc >= 0x61 ? hc - 87 : hc >= 0x41 ? hc - 55 : hc - 48);
            }
            pos += 4;
            out += String.fromCharCode(code);
            break;
          }
          default:
            return fail("JSON に不正なエスケープ文字が含まれています。");
        }
      } else {
        out += rawText[pos];
        pos += 1;
      }
    }
    return fail("JSON の文字列が閉じられていません。");
  }

  function parseNumber(): true | RawJsonSecurityError {
    if (rawText.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) return fail("JSON の数値形式が不正です。");
    const first = rawText.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      pos += 1;
      while (pos < len && isDigit(rawText.charCodeAt(pos))) pos += 1;
    } else {
      return fail("JSON に不正な数値表現（NaN/Infinity 等）が含まれています。");
    }
    if (pos < len && rawText.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || !isDigit(rawText.charCodeAt(pos))) {
        return fail("JSON の小数表記が不正です。");
      }
      while (pos < len && isDigit(rawText.charCodeAt(pos))) pos += 1;
    }
    if (pos < len) {
      const e = rawText.charCodeAt(pos);
      if (e === 0x65 || e === 0x45) {
        pos += 1;
        if (pos < len) {
          const sign = rawText.charCodeAt(pos);
          if (sign === 0x2b || sign === 0x2d) pos += 1;
        }
        if (pos >= len || !isDigit(rawText.charCodeAt(pos))) {
          return fail("JSON の指数表記が不正です。");
        }
        while (pos < len && isDigit(rawText.charCodeAt(pos))) pos += 1;
      }
    }
    return true;
  }

  // Iterative container stack to avoid JS call-stack overflow
  type Frame =
    | { kind: "object"; phase: "keyOrEnd" | "colon" | "value" | "commaOrEnd"; keys: Set<string> }
    | { kind: "array"; phase: "valueOrEnd" | "commaOrEnd" };

  const stack: Frame[] = [];

  const registerNode = (): true | RawJsonSecurityError => {
    nodeCount += 1;
    if (nodeCount > MAX_CAMERA_JSON_NODES) {
      return fail(`共有データの項目数が上限（${MAX_CAMERA_JSON_NODES}）を超えています。`);
    }
    return true;
  };

  const enterContainer = (frame: Frame): true | RawJsonSecurityError => {
    const nextDepth = stack.length + 1;
    if (nextDepth > MAX_CAMERA_JSON_DEPTH) {
      return fail(`共有データの入れ子深さが上限（${MAX_CAMERA_JSON_DEPTH}）を超えています。`);
    }
    if (nextDepth > maxDepth) maxDepth = nextDepth;
    stack.push(frame);
    return true;
  };

  const parseValueStart = (): "container" | "primitive" | RawJsonSecurityError => {
    skipWs();
    if (pos >= len) return fail("JSON の値が不足しています。");
    const nodeRes = registerNode();
    if (nodeRes !== true) return nodeRes;
    const ch = rawText.charCodeAt(pos);
    if (ch === 0x7b) {
      pos += 1;
      const enterRes = enterContainer({
        kind: "object",
        phase: "keyOrEnd",
        keys: new Set<string>(),
      });
      if (enterRes !== true) return enterRes;
      return "container";
    }
    if (ch === 0x5b) {
      pos += 1;
      const enterRes = enterContainer({ kind: "array", phase: "valueOrEnd" });
      if (enterRes !== true) return enterRes;
      return "container";
    }
    if (ch === 0x22) {
      const strRes = parseStringDecoded();
      if (!strRes.ok) return strRes;
      return "primitive";
    }
    if (ch === 0x2d || isDigit(ch)) {
      const numRes = parseNumber();
      if (numRes !== true) return numRes;
      return "primitive";
    }
    if (rawText.startsWith("true", pos)) {
      pos += 4;
      return "primitive";
    }
    if (rawText.startsWith("false", pos)) {
      pos += 5;
      return "primitive";
    }
    if (rawText.startsWith("null", pos)) {
      pos += 4;
      return "primitive";
    }
    return fail("JSON の形式が正しくありません。");
  };

  const rootRes = parseValueStart();
  if (typeof rootRes !== "string") return rootRes;

  while (stack.length > 0) {
    skipWs();
    if (pos >= len) return fail("JSON が途中で終了しています。");
    const top = stack[stack.length - 1];
    const ch = rawText.charCodeAt(pos);

    if (top.kind === "object") {
      if (top.phase === "keyOrEnd") {
        if (ch === 0x7d) {
          if (top.keys.size > 0) return fail("JSON に末尾カンマが含まれています。");
          pos += 1;
          stack.pop();
          continue;
        }
        if (ch !== 0x22) return fail("JSON オブジェクトのキーは文字列である必要があります。");
        const keyRes = parseStringDecoded();
        if (!keyRes.ok) return keyRes;
        const key = keyRes.value;
        if (POLLUTION_KEYS.has(key)) {
          return fail(`安全でないキー「${key}」が含まれているため取り込みを拒否しました。`);
        }
        if (hasControlChars(key)) {
          return fail("共有データのキーに制御文字が含まれているため取り込みを拒否しました。");
        }
        if (top.keys.has(key)) {
          return fail(`共有データの同一オブジェクト内に重複キー「${key}」が存在します。`);
        }
        top.keys.add(key);
        top.phase = "colon";
      } else if (top.phase === "colon") {
        if (ch !== 0x3a) return fail("JSON オブジェクトのコロンが不足しています。");
        pos += 1;
        top.phase = "commaOrEnd";
        const valRes = parseValueStart();
        if (typeof valRes !== "string") return valRes;
      } else if (top.phase === "commaOrEnd") {
        if (ch === 0x2c) {
          pos += 1;
          skipWs();
          if (pos >= len || rawText.charCodeAt(pos) !== 0x22) {
            return fail("JSON オブジェクトのカンマ後にキーがありません。");
          }
          top.phase = "keyOrEnd";
        } else if (ch === 0x7d) {
          pos += 1;
          stack.pop();
        } else {
          return fail("JSON オブジェクトの区切りが不正です。");
        }
      }
    } else {
      if (top.phase === "valueOrEnd") {
        if (ch === 0x5d) {
          pos += 1;
          stack.pop();
          continue;
        }
        top.phase = "commaOrEnd";
        const valRes = parseValueStart();
        if (typeof valRes !== "string") return valRes;
      } else if (top.phase === "commaOrEnd") {
        if (ch === 0x2c) {
          pos += 1;
          top.phase = "valueOrEnd";
          skipWs();
          if (pos < len && rawText.charCodeAt(pos) === 0x5d) {
            return fail("JSON 配列に末尾カンマが含まれています。");
          }
        } else if (ch === 0x5d) {
          pos += 1;
          stack.pop();
        } else {
          return fail("JSON 配列の区切りが不正です。");
        }
      }
    }
  }

  skipWs();
  if (pos !== len) {
    return fail("JSON の末尾に余分なデータが含まれています。");
  }
  return { ok: true, nodeCount, maxDepth };
}

export function resolveAnimaticCameraStorageKey(projectId?: string | null): string {
  const raw = typeof projectId === "string" && projectId.trim() ? projectId.trim() : "default";
  return `${ANIMATIC_CAMERA_STORAGE_KEY_PREFIX}${encodeURIComponent(raw)}`;
}

export function cloneCutsMotionMap(
  cutsById: Readonly<Record<string, AnimaticCameraMotion>>,
): Record<string, AnimaticCameraMotion> {
  const out: Record<string, AnimaticCameraMotion> = {};
  for (const [cutId, motion] of Object.entries(cutsById)) {
    if (POLLUTION_KEYS.has(cutId) || hasControlChars(cutId)) continue;
    out[cutId] = cloneAnimaticCameraMotion(motion);
  }
  return out;
}

export function createCameraHistory(
  initial: Readonly<Record<string, AnimaticCameraMotion>> = {},
): AnimaticCameraHistory {
  return {
    past: [],
    present: cloneCutsMotionMap(initial),
    future: [],
  };
}

export function pushCameraHistory(
  history: AnimaticCameraHistory,
  nextPresent: Readonly<Record<string, AnimaticCameraMotion>>,
): AnimaticCameraHistory {
  const clonedNext = cloneCutsMotionMap(nextPresent);
  const past = [...history.past, cloneCutsMotionMap(history.present)];
  const trimmedPast =
    past.length > MAX_CAMERA_HISTORY ? past.slice(past.length - MAX_CAMERA_HISTORY) : past;
  return {
    past: trimmedPast,
    present: clonedNext,
    future: [],
  };
}

export function undoCameraHistory(history: AnimaticCameraHistory): AnimaticCameraHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: cloneCutsMotionMap(previous),
    future: [cloneCutsMotionMap(history.present), ...history.future].slice(0, MAX_CAMERA_HISTORY),
  };
}

export function redoCameraHistory(history: AnimaticCameraHistory): AnimaticCameraHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0];
  return {
    past: [...history.past, cloneCutsMotionMap(history.present)].slice(-MAX_CAMERA_HISTORY),
    present: cloneCutsMotionMap(next),
    future: history.future.slice(1),
  };
}

export function getCutCameraMotion(
  cutsById: Readonly<Record<string, AnimaticCameraMotion>>,
  cutId: string,
): AnimaticCameraMotion {
  const found = cutsById[cutId];
  return found ? cloneAnimaticCameraMotion(found) : createDefaultAnimaticCameraMotion();
}

export function getAllCameraPresets(
  customPresets: readonly AnimaticCameraPreset[],
): AnimaticCameraPreset[] {
  return [...BUILTIN_ANIMATIC_CAMERA_PRESETS, ...customPresets];
}

export function filterAndSortCameraPresets(
  presets: readonly AnimaticCameraPreset[],
  query: string,
): AnimaticCameraPreset[] {
  const norm = query
    .replace(/\u3000/g, " ")
    .trim()
    .toLowerCase();
  const filtered = norm
    ? presets.filter(
        (p) => p.name.toLowerCase().includes(norm) || p.memo.toLowerCase().includes(norm),
      )
    : [...presets];
  return filtered.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    return a.name.localeCompare(b.name, "ja");
  });
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export interface LoadCameraProjectResult {
  readonly data: AnimaticCameraProjectData;
  readonly warning: string | null;
}

export function loadAnimaticCameraProject(
  projectId?: string | null,
  storage: Storage | null = getDefaultStorage(),
): LoadCameraProjectResult {
  const empty: AnimaticCameraProjectData = { cutsById: {}, customPresets: [] };
  if (!storage) return { data: empty, warning: null };
  const key = resolveAnimaticCameraStorageKey(projectId);
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return {
      data: empty,
      warning: "保存済みカメラワークの読み込みに失敗したため初期状態で開始しました。",
    };
  }
  if (!raw) return { data: empty, warning: null };

  const scan = scanRawJsonSecurity(raw);
  if (!scan.ok) {
    return {
      data: empty,
      warning: `保存済みカメラワークが破損していたため初期状態へ復旧しました（${scan.error}）`,
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      data: empty,
      warning: "保存済みカメラワークの JSON 解析に失敗したため初期状態へ復旧しました。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      data: empty,
      warning: "保存済みカメラワークの形式が不正なため初期状態へ復旧しました。",
    };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== ANIMATIC_CAMERA_PACK_SCHEMA || obj.version !== ANIMATIC_CAMERA_PACK_VERSION) {
    return {
      data: empty,
      warning: "保存済みカメラワークの版が非対応のため初期状態へ復旧しました。",
    };
  }

  const cutsById: Record<string, AnimaticCameraMotion> = {};
  if (obj.cuts !== undefined) {
    if (!obj.cuts || typeof obj.cuts !== "object" || Array.isArray(obj.cuts)) {
      return {
        data: empty,
        warning: "保存済みカメラワークのカット一覧形式が不正なため初期状態へ復旧しました。",
      };
    }
    for (const [cutId, rawMotion] of Object.entries(obj.cuts as Record<string, unknown>)) {
      if (POLLUTION_KEYS.has(cutId) || hasControlChars(cutId) || cutId.length === 0) {
        return {
          data: empty,
          warning: "保存済みカメラワークのカット ID が不正なため初期状態へ復旧しました。",
        };
      }
      const res = validateAnimaticCameraMotion(rawMotion);
      if (!res.ok) {
        return {
          data: empty,
          warning: `保存済みカメラワークの一部が不正なため初期状態へ復旧しました（${res.error}）`,
        };
      }
      cutsById[cutId] = res.motion;
    }
  }

  const customPresets: AnimaticCameraPreset[] = [];
  let droppedPresetCount = 0;
  if (obj.customPresets !== undefined) {
    if (!Array.isArray(obj.customPresets)) {
      return {
        data: empty,
        warning: "保存済みカメラワークの独自プリセット一覧形式が不正なため初期状態へ復旧しました。",
      };
    }
    const usedNames = new Set<string>(
      BUILTIN_ANIMATIC_CAMERA_PRESETS.map((p) => p.name.toLowerCase()),
    );
    const usedIds = new Set<string>(BUILTIN_CAMERA_PRESET_IDS);
    for (const item of obj.customPresets) {
      if (customPresets.length >= MAX_CUSTOM_CAMERA_PRESETS) {
        droppedPresetCount += 1;
        continue;
      }
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        droppedPresetCount += 1;
        continue;
      }
      const rec = item as Record<string, unknown>;
      const name = sanitizeCameraText(rec.name, MAX_CAMERA_PRESET_NAME_LENGTH);
      if (!name || usedNames.has(name.toLowerCase())) {
        droppedPresetCount += 1;
        continue;
      }
      const specRes = validateAnimaticCameraMotionSpec(rec.motion);
      if (!specRes.ok) {
        droppedPresetCount += 1;
        continue;
      }
      const idRaw = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim().slice(0, 64) : "";
      const id =
        idRaw && !usedIds.has(idRaw)
          ? idRaw
          : `cam-custom-${customPresets.length + 1}-${Date.now().toString(36)}`;
      usedIds.add(id);
      usedNames.add(name.toLowerCase());
      customPresets.push({
        id,
        name,
        memo: sanitizeCameraText(rec.memo, MAX_CAMERA_PRESET_MEMO_LENGTH),
        favorite: Boolean(rec.favorite),
        builtin: false,
        motion: specRes.spec,
        updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : new Date().toISOString(),
      });
    }
  }

  return {
    data: { cutsById, customPresets },
    warning:
      droppedPresetCount > 0
        ? `保存済みカメラワークの独自プリセット ${droppedPresetCount} 件が不正または上限超過のため除外して復旧しました。`
        : null,
  };
}

export interface PersistCameraResult {
  readonly ok: boolean;
  readonly error?: string;
}

/**
 * Persists camera project data with immediate read-back verification.
 * On any exception or read-back mismatch, restores previous storage state atomically.
 */
export function persistAnimaticCameraProject(
  projectId: string | null | undefined,
  data: AnimaticCameraProjectData,
  storage: Storage | null = getDefaultStorage(),
): PersistCameraResult {
  if (!storage) return { ok: true };
  const key = resolveAnimaticCameraStorageKey(projectId);
  const payload: AnimaticCameraStoragePayloadV1 = {
    schema: ANIMATIC_CAMERA_PACK_SCHEMA,
    version: ANIMATIC_CAMERA_PACK_VERSION,
    updatedAt: new Date().toISOString(),
    cuts: cloneCutsMotionMap(data.cutsById),
    customPresets: data.customPresets.slice(0, MAX_CUSTOM_CAMERA_PRESETS).map((p) => ({
      id: p.id,
      name: sanitizeCameraText(p.name, MAX_CAMERA_PRESET_NAME_LENGTH),
      memo: sanitizeCameraText(p.memo, MAX_CAMERA_PRESET_MEMO_LENGTH),
      favorite: Boolean(p.favorite),
      motion: cloneAnimaticCameraMotionSpec(p.motion),
      updatedAt: p.updatedAt,
    })),
  };
  const serialized = JSON.stringify(payload);
  if (utf8ByteLength(serialized) > MAX_CAMERA_JSON_BYTES) {
    return {
      ok: false,
      error: "カメラワークデータが保存上限（1 MiB）を超えるため保存できませんでした。",
    };
  }

  let hadPrev = false;
  let prevRaw: string | null = null;
  try {
    prevRaw = storage.getItem(key);
    hadPrev = prevRaw !== null;
  } catch {
    return { ok: false, error: "ローカルストレージの読み取りに失敗しました。" };
  }

  const restorePrev = () => {
    try {
      if (hadPrev && prevRaw !== null) storage.setItem(key, prevRaw);
      else storage.removeItem(key);
    } catch {
      // ignore secondary rollback failure
    }
  };

  try {
    storage.setItem(key, serialized);
    const readBack = storage.getItem(key);
    if (readBack !== serialized) {
      restorePrev();
      return {
        ok: false,
        error: "保存結果の読み戻し検証に失敗したため変更前へロールバックしました。",
      };
    }
    return { ok: true };
  } catch {
    restorePrev();
    return {
      ok: false,
      error: "ローカルストレージへの保存に失敗したため変更前へロールバックしました。",
    };
  }
}

export function createCustomCameraPreset(
  existingCustom: readonly AnimaticCameraPreset[],
  input: {
    readonly name: string;
    readonly memo?: string;
    readonly motion: AnimaticCameraMotionSpec;
  },
):
  | {
      readonly ok: true;
      readonly preset: AnimaticCameraPreset;
      readonly customPresets: AnimaticCameraPreset[];
    }
  | { readonly ok: false; readonly error: string } {
  const name = sanitizeCameraText(input.name, MAX_CAMERA_PRESET_NAME_LENGTH);
  if (!name) {
    return { ok: false, error: "プリセット名を入力してください。" };
  }
  if (existingCustom.length >= MAX_CUSTOM_CAMERA_PRESETS) {
    return {
      ok: false,
      error: `独自カメラプリセットは最大 ${MAX_CUSTOM_CAMERA_PRESETS} 件まで保存できます。`,
    };
  }
  const lower = name.toLowerCase();
  const isDuplicateBuiltin = BUILTIN_ANIMATIC_CAMERA_PRESETS.some(
    (p) => p.name.toLowerCase() === lower,
  );
  const isDuplicateCustom = existingCustom.some((p) => p.name.toLowerCase() === lower);
  if (isDuplicateBuiltin || isDuplicateCustom) {
    return { ok: false, error: `同じ名前のカメラプリセット「${name}」が既に存在します。` };
  }
  const specRes = validateAnimaticCameraMotionSpec(input.motion);
  if (!specRes.ok) return specRes;
  const preset: AnimaticCameraPreset = {
    id: `cam-custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    memo: sanitizeCameraText(input.memo ?? "", MAX_CAMERA_PRESET_MEMO_LENGTH),
    favorite: false,
    builtin: false,
    motion: specRes.spec,
    updatedAt: new Date().toISOString(),
  };
  return {
    ok: true,
    preset,
    customPresets: [...existingCustom, preset],
  };
}

export function deleteCustomCameraPreset(
  existingCustom: readonly AnimaticCameraPreset[],
  presetId: string,
):
  | { readonly ok: true; readonly customPresets: AnimaticCameraPreset[] }
  | { readonly ok: false; readonly error: string } {
  if (BUILTIN_CAMERA_PRESET_IDS.has(presetId)) {
    return { ok: false, error: "既定のカメラプリセットは削除できません。" };
  }
  const next = existingCustom.filter((p) => p.id !== presetId);
  if (next.length === existingCustom.length) {
    return { ok: false, error: "削除対象のプリセットが見つかりません。" };
  }
  return { ok: true, customPresets: next };
}

export function toggleCustomCameraPresetFavorite(
  existingCustom: readonly AnimaticCameraPreset[],
  presetId: string,
): AnimaticCameraPreset[] {
  return existingCustom.map((p) => (p.id === presetId ? { ...p, favorite: !p.favorite } : p));
}

export function sanitizeCsvFormulaCell(raw: string): string {
  const sanitized = sanitizeLocalAbsolutePaths(raw);
  if (/^[\s]*[=+\-@\t\r]/.test(sanitized)) return `'${sanitized}`;
  return sanitized;
}

function escapeCsvCell(raw: string | number): string {
  const safe = sanitizeCsvFormulaCell(String(raw));
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

function escapeMdCell(raw: string | number): string {
  const clean = sanitizeLocalAbsolutePaths(sanitizeCameraText(String(raw), 160));
  return clean.replaceAll("|", "\\|");
}

/**
 * Exports camera work cue sheet CSV with **exact single** UTF-8 BOM,
 * RFC-4180 quoting, formula injection defense, and local absolute path masking.
 */
export function exportAnimaticCameraCsv(
  cuts: readonly StoryboardCut[],
  cutsById: Readonly<Record<string, AnimaticCameraMotion>>,
  fps: number,
): string {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const rows: (string | number)[][] = [
    [
      "順序",
      "カット番号",
      "見出し",
      "尺(秒)",
      "フレーム数",
      "動き要約",
      "開始CX",
      "開始CY",
      "開始Zoom",
      "開始Roll(°)",
      "終了CX",
      "終了CY",
      "終了Zoom",
      "終了Roll(°)",
      "前タメ(%)",
      "後タメ(%)",
      "イージング",
      "ロック",
      "演出メモ",
    ],
  ];

  cuts.forEach((cut, idx) => {
    const motion = getCutCameraMotion(cutsById, cut.cutId);
    const durSec = cut.durationMs / 1000;
    rows.push([
      idx + 1,
      sanitizeCameraText(cut.cutCode, 32),
      sanitizeCameraText(cut.title, 80),
      durSec.toFixed(2),
      Math.max(1, Math.round(durSec * safeFps)),
      summarizeCameraMotion(motion),
      motion.start.cx.toFixed(3),
      motion.start.cy.toFixed(3),
      motion.start.zoom.toFixed(3),
      motion.start.rotationDeg.toFixed(1),
      motion.end.cx.toFixed(3),
      motion.end.cy.toFixed(3),
      motion.end.zoom.toFixed(3),
      motion.end.rotationDeg.toFixed(1),
      (motion.holdInRatio * 100).toFixed(1),
      (motion.holdOutRatio * 100).toFixed(1),
      motion.easing,
      motion.locked ? "ON" : "OFF",
      sanitizeCameraText(cut.directionNotes, 160),
    ]);
  });

  const body = rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n");
  return `\uFEFF${body}`;
}

export function exportAnimaticCameraMarkdown(
  cuts: readonly StoryboardCut[],
  cutsById: Readonly<Record<string, AnimaticCameraMotion>>,
  fps: number,
): string {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const lines = [
    "# アニマティック カメラワーク仕様書",
    "",
    `- 対象カット数: ${cuts.length} カット`,
    `- 基準 FPS: ${safeFps} fps`,
    "",
    "| 順序 | カット | 尺(秒) | 動き要約 | 開始(cx,cy,z,r) | 終了(cx,cy,z,r) | タメ(前/後) | イージング | 演出メモ |",
    "| ---: | --- | ---: | --- | --- | --- | --- | --- | --- |",
  ];

  cuts.forEach((cut, idx) => {
    const m = getCutCameraMotion(cutsById, cut.cutId);
    const startStr = `(${m.start.cx.toFixed(2)}, ${m.start.cy.toFixed(2)}, ${m.start.zoom.toFixed(2)}×, ${m.start.rotationDeg.toFixed(1)}°)`;
    const endStr = `(${m.end.cx.toFixed(2)}, ${m.end.cy.toFixed(2)}, ${m.end.zoom.toFixed(2)}×, ${m.end.rotationDeg.toFixed(1)}°)`;
    const holdStr = `${(m.holdInRatio * 100).toFixed(0)}% / ${(m.holdOutRatio * 100).toFixed(0)}%`;
    lines.push(
      `| ${idx + 1} | ${escapeMdCell(cut.cutCode)} | ${(cut.durationMs / 1000).toFixed(2)} | ${escapeMdCell(summarizeCameraMotion(m))} | ${startStr} | ${endStr} | ${holdStr} | ${m.easing} | ${escapeMdCell(cut.directionNotes || "-")} |`,
    );
  });

  return lines.join("\n");
}

export function exportAnimaticCameraPackJson(
  cutsById: Readonly<Record<string, AnimaticCameraMotion>>,
  customPresets: readonly AnimaticCameraPreset[],
): string {
  const pack: AnimaticCameraPackV1 = {
    schema: ANIMATIC_CAMERA_PACK_SCHEMA,
    version: ANIMATIC_CAMERA_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    cuts: cloneCutsMotionMap(cutsById),
    customPresets: customPresets.slice(0, MAX_CUSTOM_CAMERA_PRESETS).map((p) => ({
      name: sanitizeCameraText(p.name, MAX_CAMERA_PRESET_NAME_LENGTH),
      memo: sanitizeCameraText(p.memo, MAX_CAMERA_PRESET_MEMO_LENGTH),
      favorite: Boolean(p.favorite),
      motion: cloneAnimaticCameraMotionSpec(p.motion),
    })),
  };
  return JSON.stringify(pack, null, 2);
}

export interface ImportCameraPackSuccess {
  readonly ok: true;
  readonly cutsById: Record<string, AnimaticCameraMotion>;
  readonly customPresets: AnimaticCameraPreset[];
  readonly importedCutCount: number;
  readonly importedPresetCount: number;
  readonly overwrittenPresetCount: number;
  readonly renamedPresetCount: number;
  readonly skippedPresetCount: number;
}

export interface ImportCameraPackError {
  readonly ok: false;
  readonly error: string;
}

function makeUniquePresetName(base: string, usedLower: ReadonlySet<string>): string {
  for (let i = 2; i <= 999; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${base.slice(0, Math.max(1, MAX_CAMERA_PRESET_NAME_LENGTH - suffix.length))}${suffix}`;
    if (!usedLower.has(candidate.toLowerCase())) return candidate;
  }
  return `${base.slice(0, Math.max(1, MAX_CAMERA_PRESET_NAME_LENGTH - 5))} (取込)`;
}

/**
 * Atomic JSON pack importer.
 * Validates raw text (O(N) security scan), schema, every cut motion, and every preset
 * before returning next state; never mutates inputs on failure.
 */
export function importAnimaticCameraPackJson(
  rawJson: string,
  existingCutsById: Readonly<Record<string, AnimaticCameraMotion>>,
  existingCustomPresets: readonly AnimaticCameraPreset[],
  policy: AnimaticCameraDuplicatePolicy = "skip",
): ImportCameraPackSuccess | ImportCameraPackError {
  const scan = scanRawJsonSecurity(rawJson);
  if (!scan.ok) return { ok: false, error: scan.error };

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の形式が正しくありません。" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "カメラワーク共有パックの構造が不正です。" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== ANIMATIC_CAMERA_PACK_SCHEMA) {
    return { ok: false, error: "対応していないカメラワーク共有パック形式です。" };
  }
  if (obj.version !== ANIMATIC_CAMERA_PACK_VERSION) {
    return { ok: false, error: "対応していないカメラワーク共有パックのバージョンです。" };
  }
  if (!obj.cuts || typeof obj.cuts !== "object" || Array.isArray(obj.cuts)) {
    return { ok: false, error: "カット別カメラ設定一覧が不正です。" };
  }

  const nextCuts = cloneCutsMotionMap(existingCutsById);
  let importedCutCount = 0;
  for (const [cutId, rawMotion] of Object.entries(obj.cuts as Record<string, unknown>)) {
    if (!cutId.trim() || POLLUTION_KEYS.has(cutId) || hasControlChars(cutId)) {
      return { ok: false, error: "共有パックに不正なカット ID が含まれています。" };
    }
    const motionRes = validateAnimaticCameraMotion(rawMotion);
    if (!motionRes.ok) {
      return { ok: false, error: `カット「${cutId}」の設定が不正です（${motionRes.error}）` };
    }
    nextCuts[cutId] = motionRes.motion;
    importedCutCount += 1;
  }

  if (obj.customPresets !== undefined && !Array.isArray(obj.customPresets)) {
    return { ok: false, error: "独自プリセット一覧が配列ではありません。" };
  }

  const rawPresets = (obj.customPresets ?? []) as unknown[];
  const nextPresets = existingCustomPresets.map((p) => ({
    ...p,
    motion: cloneAnimaticCameraMotionSpec(p.motion),
  }));
  const builtinLower = new Set(BUILTIN_ANIMATIC_CAMERA_PRESETS.map((p) => p.name.toLowerCase()));
  const usedLower = new Set([...builtinLower, ...nextPresets.map((p) => p.name.toLowerCase())]);

  let importedPresetCount = 0;
  let overwrittenPresetCount = 0;
  let renamedPresetCount = 0;
  let skippedPresetCount = 0;

  for (let i = 0; i < rawPresets.length; i += 1) {
    const entry = rawPresets[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { ok: false, error: `独自プリセット #${i + 1} の形式が不正です。` };
    }
    const rec = entry as Record<string, unknown>;
    const name = sanitizeCameraText(rec.name, MAX_CAMERA_PRESET_NAME_LENGTH);
    if (!name) {
      return { ok: false, error: `独自プリセット #${i + 1} の名前が空です。` };
    }
    const specRes = validateAnimaticCameraMotionSpec(rec.motion);
    if (!specRes.ok) {
      return { ok: false, error: `独自プリセット「${name}」が不正です（${specRes.error}）` };
    }
    const memo = sanitizeCameraText(rec.memo ?? "", MAX_CAMERA_PRESET_MEMO_LENGTH);
    const favorite = Boolean(rec.favorite);
    const lower = name.toLowerCase();

    if (builtinLower.has(lower)) {
      if (policy === "rename") {
        if (nextPresets.length >= MAX_CUSTOM_CAMERA_PRESETS) {
          return {
            ok: false,
            error: `独自プリセット上限（${MAX_CUSTOM_CAMERA_PRESETS} 件）を超えるため取り込みを拒否しました。`,
          };
        }
        const renamed = makeUniquePresetName(name, usedLower);
        usedLower.add(renamed.toLowerCase());
        nextPresets.push({
          id: `cam-custom-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          name: renamed,
          memo,
          favorite,
          builtin: false,
          motion: specRes.spec,
          updatedAt: new Date().toISOString(),
        });
        renamedPresetCount += 1;
      } else {
        skippedPresetCount += 1;
      }
      continue;
    }

    const existingIdx = nextPresets.findIndex((p) => p.name.toLowerCase() === lower);
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedPresetCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        nextPresets[existingIdx] = {
          ...nextPresets[existingIdx],
          memo,
          favorite,
          motion: specRes.spec,
          updatedAt: new Date().toISOString(),
        };
        overwrittenPresetCount += 1;
        continue;
      }
      if (nextPresets.length >= MAX_CUSTOM_CAMERA_PRESETS) {
        return {
          ok: false,
          error: `独自プリセット上限（${MAX_CUSTOM_CAMERA_PRESETS} 件）を超えるため取り込みを拒否しました。`,
        };
      }
      const renamed = makeUniquePresetName(name, usedLower);
      usedLower.add(renamed.toLowerCase());
      nextPresets.push({
        id: `cam-custom-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`,
        name: renamed,
        memo,
        favorite,
        builtin: false,
        motion: specRes.spec,
        updatedAt: new Date().toISOString(),
      });
      renamedPresetCount += 1;
      continue;
    }

    if (nextPresets.length >= MAX_CUSTOM_CAMERA_PRESETS) {
      return {
        ok: false,
        error: `独自プリセット上限（${MAX_CUSTOM_CAMERA_PRESETS} 件）を超えるため取り込みを拒否しました。`,
      };
    }
    usedLower.add(lower);
    nextPresets.push({
      id: `cam-custom-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      memo,
      favorite,
      builtin: false,
      motion: specRes.spec,
      updatedAt: new Date().toISOString(),
    });
    importedPresetCount += 1;
  }

  return {
    ok: true,
    cutsById: nextCuts,
    customPresets: nextPresets,
    importedCutCount,
    importedPresetCount,
    overwrittenPresetCount,
    renamedPresetCount,
    skippedPresetCount,
  };
}
