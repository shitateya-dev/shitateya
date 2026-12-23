/**
 * Project-scoped store for Audio Stems Delivery Studio (Issue #1223).
 *
 * Features:
 * - Per-project state isolation (`projectId`)
 * - Delivery presets (built-in + custom, max 64)
 * - Dedicated Undo/Redo stacks (max 50 steps)
 * - Read-back verified `localStorage` persistence with full rollback (state + history) on failure
 * - Strict atomic JSON pack validation (1 MiB UTF-8, depth <= 16, nodes <= 10,000,
 *   prototype-pollution & control-char key rejection including Unicode escapes, strict types)
 */

import { useSyncExternalStore } from "react";
import {
  AUDIO_STEM_IDS,
  type AudioStemDeliveryPreset,
  type AudioStemId,
  BUILT_IN_STEM_DELIVERY_PRESETS,
  INDIVIDUAL_STEM_IDS,
  type IndividualStemId,
  isValidBitDepth,
  isValidSampleRate,
  MAX_MAX_TP_DBTP,
  MAX_TARGET_LUFS,
  MAX_TOLERANCE_LU,
  MIN_MAX_TP_DBTP,
  MIN_TARGET_LUFS,
  MIN_TOLERANCE_LU,
  type StemBitDepth,
  type StemDuckingMode,
  type StemSoloPolicy,
  validateNamingTemplate,
} from "./audioStemsEngine";

export const AUDIO_STEMS_STORAGE_KEY = "shitateya.audio.stemsStudio.v1";
export const AUDIO_STEMS_PACK_FORMAT = "shitateya-audio-stems-pack";
export const AUDIO_STEMS_PACK_VERSION = 1;
export const MAX_STEMS_HISTORY = 50;
export const MAX_CUSTOM_STEM_PRESETS = 64;
export const MAX_STEMS_JSON_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_STEMS_JSON_DEPTH = 16;
export const MAX_STEMS_JSON_NODES = 10_000;

export interface AudioStemsProjectConfig {
  readonly activePresetId: string;
  readonly manualAssignments: Readonly<Record<string, IndividualStemId>>;
  readonly includeStems: Readonly<Record<AudioStemId, boolean>>;
  readonly bitDepth: StemBitDepth;
  readonly targetLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly toleranceLu: number;
  readonly limiterEnabled: boolean;
  readonly normalizeToTarget: boolean;
  readonly soloPolicy: StemSoloPolicy;
  readonly duckingMode: StemDuckingMode;
  readonly namingTemplate: string;
}

interface ProjectHistoryBucket {
  readonly current: AudioStemsProjectConfig;
  readonly past: readonly AudioStemsProjectConfig[];
  readonly future: readonly AudioStemsProjectConfig[];
}

export interface AudioStemsStoreSnapshot {
  readonly projects: Readonly<Record<string, ProjectHistoryBucket>>;
  readonly customPresets: readonly AudioStemDeliveryPreset[];
}

export interface StemsStoreResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export function createDefaultStemProjectConfig(): AudioStemsProjectConfig {
  const broadcast = BUILT_IN_STEM_DELIVERY_PRESETS[0];
  return {
    activePresetId: broadcast.id,
    manualAssignments: {},
    includeStems: { ...broadcast.includeStems },
    bitDepth: broadcast.bitDepth,
    targetLufs: broadcast.targetLufs,
    maxTruePeakDbtp: broadcast.maxTruePeakDbtp,
    toleranceLu: broadcast.toleranceLu,
    limiterEnabled: broadcast.limiterEnabled,
    normalizeToTarget: broadcast.normalizeToTarget,
    soloPolicy: broadcast.soloPolicy,
    duckingMode: broadcast.duckingMode,
    namingTemplate: broadcast.namingTemplate,
  };
}

const DEFAULT_CONFIG: AudioStemsProjectConfig = Object.freeze(createDefaultStemProjectConfig());
const BUILT_IN_IDS = new Set(BUILT_IN_STEM_DELIVERY_PRESETS.map((p) => p.id));
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
function hasControlChar(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Scans raw JSON text before `JSON.parse`, decoding `\uXXXX` escapes in object key literals
 * so partial-escape prototype pollution (e.g. `"__pr\u006fto__"`) and control-char keys are rejected.
 */
function hasForbiddenOrControlRawJsonKey(rawJson: string): string | null {
  let i = 0;
  const len = rawJson.length;
  while (i < len) {
    if (rawJson[i] !== '"') {
      i += 1;
      continue;
    }
    let decoded = "";
    i += 1;
    while (i < len && rawJson[i] !== '"') {
      if (rawJson[i] === "\\") {
        const next = rawJson[i + 1];
        if (next === "u" && i + 5 < len) {
          const hex = rawJson.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            decoded += String.fromCharCode(Number.parseInt(hex, 16));
            i += 6;
            continue;
          }
        }
        if (next !== undefined) {
          decoded += next;
          i += 2;
          continue;
        }
      }
      decoded += rawJson[i];
      i += 1;
    }
    i += 1;
    let j = i;
    while (
      j < len &&
      (rawJson[j] === " " || rawJson[j] === "\t" || rawJson[j] === "\r" || rawJson[j] === "\n")
    ) {
      j += 1;
    }
    if (rawJson[j] === ":") {
      if (FORBIDDEN_KEYS.has(decoded)) {
        return `危険なキー（${decoded}）が含まれているため拒否しました。`;
      }
      if (hasControlChar(decoded)) {
        return "制御文字を含むキーが存在するため拒否しました。";
      }
    }
  }
  return null;
}

function normalizeProjectId(projectId?: string | null): string {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";
  return trimmed.length > 0 ? trimmed.slice(0, 128) : "__default__";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inspectJsonTree(
  value: unknown,
  depth = 0,
  counter = { nodes: 0 },
): { ok: true } | { ok: false; error: string } {
  if (depth > MAX_STEMS_JSON_DEPTH) {
    return {
      ok: false,
      error: `JSON のネスト深さが上限（${MAX_STEMS_JSON_DEPTH}）を超えています。`,
    };
  }
  counter.nodes += 1;
  if (counter.nodes > MAX_STEMS_JSON_NODES) {
    return { ok: false, error: `JSON の要素数が上限（${MAX_STEMS_JSON_NODES}）を超えています。` };
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const check = inspectJsonTree(item, depth + 1, counter);
      if (!check.ok) return check;
    }
    return { ok: true };
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) {
        return { ok: false, error: `危険なキー（${key}）が含まれているため拒否しました。` };
      }
      if (hasControlChar(key)) {
        return { ok: false, error: "制御文字を含むキーが存在するため拒否しました。" };
      }
      const check = inspectJsonTree(value[key], depth + 1, counter);
      if (!check.ok) return check;
    }
  }
  return { ok: true };
}

function validateStrictIncludeStems(
  raw: unknown,
): { ok: true; value: Record<AudioStemId, boolean> } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "出力ステム選択が不正です。" };
  }
  const out = {} as Record<AudioStemId, boolean>;
  for (const id of AUDIO_STEM_IDS) {
    if (typeof raw[id] !== "boolean") {
      return { ok: false, error: `ステム「${id}」の出力設定は真偽値である必要があります。` };
    }
    out[id] = raw[id];
  }
  return { ok: true, value: out };
}

function validateStrictManualAssignments(
  raw: unknown,
): { ok: true; value: Record<string, IndividualStemId> } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: {} };
  if (!isPlainObject(raw)) return { ok: false, error: "トラック割当データが不正です。" };
  const out: Record<string, IndividualStemId> = {};
  for (const [trackId, role] of Object.entries(raw)) {
    if (!trackId.trim() || hasControlChar(trackId) || FORBIDDEN_KEYS.has(trackId)) {
      return { ok: false, error: "トラック割当のキーが不正です。" };
    }
    if (typeof role !== "string" || !INDIVIDUAL_STEM_IDS.includes(role as IndividualStemId)) {
      return { ok: false, error: `トラック「${trackId}」の割当役割が不正です。` };
    }
    out[trackId] = role as IndividualStemId;
  }
  return { ok: true, value: out };
}

interface SharedDeliveryFields {
  readonly includeStems: Record<AudioStemId, boolean>;
  readonly bitDepth: StemBitDepth;
  readonly targetLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly toleranceLu: number;
  readonly limiterEnabled: boolean;
  readonly normalizeToTarget: boolean;
  readonly soloPolicy: StemSoloPolicy;
  readonly duckingMode: StemDuckingMode;
  readonly namingTemplate: string;
}

function validateStrictDeliveryFields(
  raw: Record<string, unknown>,
  label: string,
): { ok: true; value: SharedDeliveryFields } | { ok: false; error: string } {
  const inc = validateStrictIncludeStems(raw.includeStems);
  if (!inc.ok) return inc;
  if (!isValidBitDepth(raw.bitDepth)) {
    return { ok: false, error: `${label}のビット深度が不正です（数値 16 または 24）。` };
  }
  if (
    raw.sampleRateHz !== undefined &&
    (typeof raw.sampleRateHz !== "number" || !isValidSampleRate(raw.sampleRateHz))
  ) {
    return { ok: false, error: `${label}のサンプルレートが不正です。` };
  }
  if (
    typeof raw.targetLufs !== "number" ||
    !Number.isFinite(raw.targetLufs) ||
    raw.targetLufs < MIN_TARGET_LUFS ||
    raw.targetLufs > MAX_TARGET_LUFS
  ) {
    return { ok: false, error: `${label}の目標 LUFS が範囲外です。` };
  }
  if (
    typeof raw.maxTruePeakDbtp !== "number" ||
    !Number.isFinite(raw.maxTruePeakDbtp) ||
    raw.maxTruePeakDbtp < MIN_MAX_TP_DBTP ||
    raw.maxTruePeakDbtp > MAX_MAX_TP_DBTP
  ) {
    return { ok: false, error: `${label}のトゥルーピーク天井値が範囲外です。` };
  }
  if (
    typeof raw.toleranceLu !== "number" ||
    !Number.isFinite(raw.toleranceLu) ||
    raw.toleranceLu < MIN_TOLERANCE_LU ||
    raw.toleranceLu > MAX_TOLERANCE_LU
  ) {
    return { ok: false, error: `${label}の許容幅 LU が範囲外です。` };
  }
  if (typeof raw.limiterEnabled !== "boolean" || typeof raw.normalizeToTarget !== "boolean") {
    return { ok: false, error: `${label}のリミッター/正規化指定が真偽値ではありません。` };
  }
  if (raw.soloPolicy !== "ignore_solo" && raw.soloPolicy !== "respect_solo") {
    return { ok: false, error: `${label}のソロ方針が不正です。` };
  }
  if (raw.duckingMode !== "post" && raw.duckingMode !== "pre") {
    return { ok: false, error: `${label}のダッキング指定が不正です。` };
  }
  if (
    typeof raw.namingTemplate !== "string" ||
    raw.namingTemplate.length > 80 ||
    hasControlChar(raw.namingTemplate) ||
    !validateNamingTemplate(raw.namingTemplate).valid
  ) {
    return { ok: false, error: `${label}の命名テンプレートが不正です。` };
  }
  return {
    ok: true,
    value: {
      includeStems: inc.value,
      bitDepth: raw.bitDepth,
      targetLufs: raw.targetLufs,
      maxTruePeakDbtp: raw.maxTruePeakDbtp,
      toleranceLu: raw.toleranceLu,
      limiterEnabled: raw.limiterEnabled,
      normalizeToTarget: raw.normalizeToTarget,
      soloPolicy: raw.soloPolicy,
      duckingMode: raw.duckingMode,
      namingTemplate: validateNamingTemplate(raw.namingTemplate).normalized,
    },
  };
}

function validateStrictPreset(
  raw: unknown,
  seenIds: Set<string>,
): { ok: true; value: AudioStemDeliveryPreset } | { ok: false; error: string } {
  if (!isPlainObject(raw))
    return { ok: false, error: "プリセット要素がオブジェクトではありません。" };
  if (
    typeof raw.id !== "string" ||
    !raw.id.trim() ||
    raw.id.length > 64 ||
    hasControlChar(raw.id)
  ) {
    return { ok: false, error: "プリセット ID が不正です。" };
  }
  const id = raw.id.trim();
  if (seenIds.has(id)) {
    return { ok: false, error: `プリセット ID「${id}」が重複しています。` };
  }
  seenIds.add(id);
  if (
    typeof raw.name !== "string" ||
    !raw.name.trim() ||
    raw.name.length > 64 ||
    hasControlChar(raw.name)
  ) {
    return { ok: false, error: `プリセット「${id}」の名前が不正です。` };
  }
  const fields = validateStrictDeliveryFields(raw, `プリセット「${raw.name}」`);
  if (!fields.ok) return fields;
  return {
    ok: true,
    value: {
      id,
      name: raw.name.trim(),
      shortLabel:
        typeof raw.shortLabel === "string" && raw.shortLabel.trim()
          ? raw.shortLabel.trim().slice(0, 20)
          : raw.name.trim().slice(0, 12),
      description: typeof raw.description === "string" ? raw.description.trim().slice(0, 120) : "",
      builtIn: false,
      ...fields.value,
    },
  };
}

function validateStrictConfig(
  raw: unknown,
): { ok: true; value: AudioStemsProjectConfig } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: "作品設定がオブジェクトではありません。" };
  if (
    typeof raw.activePresetId !== "string" ||
    !raw.activePresetId.trim() ||
    raw.activePresetId.length > 64 ||
    hasControlChar(raw.activePresetId)
  ) {
    return { ok: false, error: "activePresetId が不正です。" };
  }
  const assigns = validateStrictManualAssignments(raw.manualAssignments);
  if (!assigns.ok) return assigns;
  const fields = validateStrictDeliveryFields(raw, "作品設定");
  if (!fields.ok) return fields;
  return {
    ok: true,
    value: {
      activePresetId: raw.activePresetId.trim(),
      manualAssignments: assigns.value,
      ...fields.value,
    },
  };
}

function getUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 3;
}

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage environment
  }
  return null;
}

interface PersistedEnvelope {
  readonly version: 1;
  readonly projects: Readonly<Record<string, AudioStemsProjectConfig>>;
  readonly customPresets: readonly AudioStemDeliveryPreset[];
}

function serializeSnapshot(snapshot: AudioStemsStoreSnapshot): string {
  const projects: Record<string, AudioStemsProjectConfig> = {};
  for (const [id, bucket] of Object.entries(snapshot.projects)) {
    projects[id] = bucket.current;
  }
  const env: PersistedEnvelope = {
    version: 1,
    projects,
    customPresets: snapshot.customPresets,
  };
  return JSON.stringify(env);
}

function parsePersistedSnapshot(raw: string | null): AudioStemsStoreSnapshot {
  if (
    !raw ||
    getUtf8ByteLength(raw) > MAX_STEMS_JSON_BYTES ||
    hasForbiddenOrControlRawJsonKey(raw) !== null
  ) {
    return { projects: {}, customPresets: [] };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!inspectJsonTree(parsed).ok || !isPlainObject(parsed) || parsed.version !== 1) {
      return { projects: {}, customPresets: [] };
    }
    const projects: Record<string, ProjectHistoryBucket> = {};
    if (isPlainObject(parsed.projects)) {
      for (const [projectId, cfg] of Object.entries(parsed.projects)) {
        const valid = validateStrictConfig(cfg);
        if (valid.ok) {
          projects[normalizeProjectId(projectId)] = {
            current: valid.value,
            past: [],
            future: [],
          };
        }
      }
    }
    const customPresets: AudioStemDeliveryPreset[] = [];
    const seenIds = new Set<string>(BUILT_IN_IDS);
    if (Array.isArray(parsed.customPresets)) {
      for (const item of parsed.customPresets.slice(0, MAX_CUSTOM_STEM_PRESETS)) {
        const valid = validateStrictPreset(item, seenIds);
        if (valid.ok) customPresets.push(valid.value);
      }
    }
    return { projects, customPresets };
  } catch {
    return { projects: {}, customPresets: [] };
  }
}

let customStorageOverride: Storage | null | undefined;
let storeSnapshot: AudioStemsStoreSnapshot = parsePersistedSnapshot(
  (() => {
    try {
      return resolveStorage()?.getItem(AUDIO_STEMS_STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  })(),
);
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function persistWithVerify(next: AudioStemsStoreSnapshot): StemsStoreResult {
  const storage = resolveStorage(customStorageOverride);
  if (!storage) return { ok: true, error: null };
  const serialized = serializeSnapshot(next);
  try {
    storage.setItem(AUDIO_STEMS_STORAGE_KEY, serialized);
    const readBack = storage.getItem(AUDIO_STEMS_STORAGE_KEY);
    if (readBack !== serialized) {
      return {
        ok: false,
        error: "設定の保存確認（読み戻し検証）に失敗したため、直前の状態に戻しました。",
      };
    }
    return { ok: true, error: null };
  } catch {
    return {
      ok: false,
      error: "ローカル保存に失敗しました（容量上限または保存拒否）。直前の状態に戻しました。",
    };
  }
}

function commitSnapshot(next: AudioStemsStoreSnapshot): StemsStoreResult {
  const prev = storeSnapshot;
  const saved = persistWithVerify(next);
  if (!saved.ok) {
    // Full rollback: neither state nor undo/redo stacks change on persistence failure.
    storeSnapshot = prev;
    return saved;
  }
  storeSnapshot = next;
  notifyListeners();
  return { ok: true, error: null };
}

function getBucket(
  snapshot: AudioStemsStoreSnapshot,
  projectId?: string | null,
): ProjectHistoryBucket {
  const key = normalizeProjectId(projectId);
  return snapshot.projects[key] ?? { current: DEFAULT_CONFIG, past: [], future: [] };
}

function updateProjectConfig(
  projectId: string | null | undefined,
  updater: (prev: AudioStemsProjectConfig) => AudioStemsProjectConfig,
  recordHistory = true,
): StemsStoreResult {
  const key = normalizeProjectId(projectId);
  const bucket = getBucket(storeSnapshot, key);
  const nextCfg = updater(bucket.current);
  const nextPast = recordHistory
    ? [...bucket.past.slice(-(MAX_STEMS_HISTORY - 1)), bucket.current]
    : bucket.past;
  const nextSnapshot: AudioStemsStoreSnapshot = {
    ...storeSnapshot,
    projects: {
      ...storeSnapshot.projects,
      [key]: {
        current: nextCfg,
        past: nextPast,
        future: recordHistory ? [] : bucket.future,
      },
    },
  };
  return commitSnapshot(nextSnapshot);
}

export function exportAudioStemsPackJson(projectId?: string | null): string {
  const bucket = getBucket(storeSnapshot, projectId);
  return JSON.stringify(
    {
      format: AUDIO_STEMS_PACK_FORMAT,
      version: AUDIO_STEMS_PACK_VERSION,
      exportedAtIso: new Date().toISOString(),
      config: bucket.current,
      customPresets: storeSnapshot.customPresets,
    },
    null,
    2,
  );
}

/**
 * Atomically validates and imports a JSON settings pack. Any single violation rejects
 * the entire pack without mutating in-memory state, history, or localStorage.
 */
export function importAudioStemsPackJson(
  rawJson: string,
  projectId?: string | null,
): StemsStoreResult {
  if (typeof rawJson !== "string" || !rawJson.trim()) {
    return { ok: false, error: "取り込む JSON が空です。" };
  }
  if (getUtf8ByteLength(rawJson) > MAX_STEMS_JSON_BYTES) {
    return { ok: false, error: "JSON サイズが上限（1 MiB）を超えています。" };
  }
  const rawKeyError = hasForbiddenOrControlRawJsonKey(rawJson);
  if (rawKeyError !== null) {
    return { ok: false, error: rawKeyError };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の形式が破損しているため読み込めませんでした。" };
  }
  const treeCheck = inspectJsonTree(parsed);
  if (!treeCheck.ok) return { ok: false, error: treeCheck.error };
  if (!isPlainObject(parsed)) {
    return { ok: false, error: "JSON パックのルートがオブジェクトではありません。" };
  }
  if (parsed.format !== AUDIO_STEMS_PACK_FORMAT || parsed.version !== AUDIO_STEMS_PACK_VERSION) {
    return { ok: false, error: "非対応の JSON パック形式またはバージョンです。" };
  }
  const configRes = validateStrictConfig(parsed.config);
  if (!configRes.ok) return { ok: false, error: configRes.error };

  const seenIds = new Set<string>(BUILT_IN_IDS);
  const nextCustomPresets: AudioStemDeliveryPreset[] = [];
  if (parsed.customPresets !== undefined) {
    if (!Array.isArray(parsed.customPresets)) {
      return { ok: false, error: "カスタムプリセット一覧は配列である必要があります。" };
    }
    if (parsed.customPresets.length > MAX_CUSTOM_STEM_PRESETS) {
      return {
        ok: false,
        error: `カスタムプリセット件数が上限（${MAX_CUSTOM_STEM_PRESETS} 件）を超えています。`,
      };
    }
    for (const item of parsed.customPresets) {
      const presetRes = validateStrictPreset(item, seenIds);
      if (!presetRes.ok) return { ok: false, error: presetRes.error };
      nextCustomPresets.push(presetRes.value);
    }
  }

  const key = normalizeProjectId(projectId);
  const bucket = getBucket(storeSnapshot, key);
  const nextSnapshot: AudioStemsStoreSnapshot = {
    projects: {
      ...storeSnapshot.projects,
      [key]: {
        current: configRes.value,
        past: [...bucket.past.slice(-(MAX_STEMS_HISTORY - 1)), bucket.current],
        future: [],
      },
    },
    customPresets: nextCustomPresets,
  };
  return commitSnapshot(nextSnapshot);
}

export const audioStemsActions = {
  setStorageForTesting(storage: Storage | null | undefined): void {
    customStorageOverride = storage;
    try {
      const raw = resolveStorage(storage)?.getItem(AUDIO_STEMS_STORAGE_KEY) ?? null;
      storeSnapshot = parsePersistedSnapshot(raw);
    } catch {
      storeSnapshot = { projects: {}, customPresets: [] };
    }
    notifyListeners();
  },
  swapStoragePreservingStateForTesting(storage: Storage | null | undefined): void {
    customStorageOverride = storage;
  },
  resetAllForTesting(): void {
    storeSnapshot = { projects: {}, customPresets: [] };
    notifyListeners();
  },
  applyPreset(
    projectId: string | null | undefined,
    preset: AudioStemDeliveryPreset,
  ): StemsStoreResult {
    return updateProjectConfig(projectId, (prev) => ({
      ...prev,
      activePresetId: preset.id,
      includeStems: { ...preset.includeStems },
      bitDepth: preset.bitDepth,
      targetLufs: preset.targetLufs,
      maxTruePeakDbtp: preset.maxTruePeakDbtp,
      toleranceLu: preset.toleranceLu,
      limiterEnabled: preset.limiterEnabled,
      normalizeToTarget: preset.normalizeToTarget,
      soloPolicy: preset.soloPolicy,
      duckingMode: preset.duckingMode,
      namingTemplate: preset.namingTemplate,
    }));
  },
  toggleStem(projectId: string | null | undefined, stemId: AudioStemId): StemsStoreResult {
    return updateProjectConfig(projectId, (prev) => ({
      ...prev,
      activePresetId: "custom",
      includeStems: {
        ...prev.includeStems,
        [stemId]: !prev.includeStems[stemId],
      },
    }));
  },
  assignTrackStem(
    projectId: string | null | undefined,
    trackId: string,
    stemId: IndividualStemId,
  ): StemsStoreResult {
    return updateProjectConfig(projectId, (prev) => ({
      ...prev,
      manualAssignments: {
        ...prev.manualAssignments,
        [trackId]: stemId,
      },
    }));
  },
  resetTrackAssignments(projectId: string | null | undefined): StemsStoreResult {
    return updateProjectConfig(projectId, (prev) => ({
      ...prev,
      manualAssignments: {},
    }));
  },
  patchConfig(
    projectId: string | null | undefined,
    patch: Partial<AudioStemsProjectConfig>,
  ): StemsStoreResult {
    return updateProjectConfig(projectId, (prev) => ({
      ...prev,
      ...patch,
    }));
  },
  saveCustomPreset(projectId: string | null | undefined, name: string): StemsStoreResult {
    const trimmed = name.trim().slice(0, 64);
    if (!trimmed) {
      return { ok: false, error: "プリセット名を入力してください。" };
    }
    if (storeSnapshot.customPresets.length >= MAX_CUSTOM_STEM_PRESETS) {
      return {
        ok: false,
        error: `独自プリセットは最大 ${MAX_CUSTOM_STEM_PRESETS} 件まで保存できます。`,
      };
    }
    const bucket = getBucket(storeSnapshot, projectId);
    const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nextPreset: AudioStemDeliveryPreset = {
      id,
      name: trimmed,
      shortLabel: trimmed.slice(0, 12),
      description: `${bucket.current.bitDepth}-bit / ${bucket.current.targetLufs.toFixed(1)} LUFS`,
      builtIn: false,
      includeStems: { ...bucket.current.includeStems },
      bitDepth: bucket.current.bitDepth,
      targetLufs: bucket.current.targetLufs,
      maxTruePeakDbtp: bucket.current.maxTruePeakDbtp,
      toleranceLu: bucket.current.toleranceLu,
      limiterEnabled: bucket.current.limiterEnabled,
      normalizeToTarget: bucket.current.normalizeToTarget,
      soloPolicy: bucket.current.soloPolicy,
      duckingMode: bucket.current.duckingMode,
      namingTemplate: bucket.current.namingTemplate,
    };
    const nextSnapshot: AudioStemsStoreSnapshot = {
      ...storeSnapshot,
      projects: {
        ...storeSnapshot.projects,
        [normalizeProjectId(projectId)]: {
          ...bucket,
          current: { ...bucket.current, activePresetId: id },
        },
      },
      customPresets: [...storeSnapshot.customPresets, nextPreset],
    };
    return commitSnapshot(nextSnapshot);
  },
  deleteCustomPreset(presetId: string): StemsStoreResult {
    if (BUILT_IN_IDS.has(presetId)) {
      return { ok: false, error: "既定プリセットは削除できません。" };
    }
    const nextProjects: Record<string, ProjectHistoryBucket> = {};
    for (const [key, bucket] of Object.entries(storeSnapshot.projects)) {
      nextProjects[key] =
        bucket.current.activePresetId === presetId
          ? { ...bucket, current: { ...bucket.current, activePresetId: "custom" } }
          : bucket;
    }
    return commitSnapshot({
      projects: nextProjects,
      customPresets: storeSnapshot.customPresets.filter((p) => p.id !== presetId),
    });
  },
  undo(projectId: string | null | undefined): StemsStoreResult {
    const key = normalizeProjectId(projectId);
    const bucket = getBucket(storeSnapshot, key);
    if (bucket.past.length === 0) return { ok: false, error: null };
    const previous = bucket.past[bucket.past.length - 1];
    return commitSnapshot({
      ...storeSnapshot,
      projects: {
        ...storeSnapshot.projects,
        [key]: {
          current: previous,
          past: bucket.past.slice(0, -1),
          future: [bucket.current, ...bucket.future.slice(0, MAX_STEMS_HISTORY - 1)],
        },
      },
    });
  },
  redo(projectId: string | null | undefined): StemsStoreResult {
    const key = normalizeProjectId(projectId);
    const bucket = getBucket(storeSnapshot, key);
    if (bucket.future.length === 0) return { ok: false, error: null };
    const next = bucket.future[0];
    return commitSnapshot({
      ...storeSnapshot,
      projects: {
        ...storeSnapshot.projects,
        [key]: {
          current: next,
          past: [...bucket.past.slice(-(MAX_STEMS_HISTORY - 1)), bucket.current],
          future: bucket.future.slice(1),
        },
      },
    });
  },
};

export function getAudioStemsStoreSnapshot(): AudioStemsStoreSnapshot {
  return storeSnapshot;
}

export function subscribeAudioStemsStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAudioStemsProjectState(projectId?: string | null) {
  const snapshot = useSyncExternalStore(
    subscribeAudioStemsStore,
    getAudioStemsStoreSnapshot,
    getAudioStemsStoreSnapshot,
  );
  const bucket = getBucket(snapshot, projectId);
  return {
    config: bucket.current,
    canUndo: bucket.past.length > 0,
    canRedo: bucket.future.length > 0,
    customPresets: snapshot.customPresets,
  };
}
