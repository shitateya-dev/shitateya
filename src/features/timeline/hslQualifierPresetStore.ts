import { useSyncExternalStore } from "react";
import {
  cloneHslQualifierConfig,
  HSL_QUALIFIER_PRESETS,
  type HslQualifierConfig,
  sanitizeHslQualifierConfigWithStats,
} from "./hslQualifierEngine";

export const HSL_QUALIFIER_PRESET_STORAGE_KEY = "shitateya.timeline.hslQualifierPresets.v1";
export const HSL_QUALIFIER_PRESET_PACK_SCHEMA = "shitateya.hsl-qualifier-presets";
export const HSL_QUALIFIER_PRESET_PACK_VERSION = 1;
export const HSL_QUALIFIER_PRESET_NAME_MAX = 48;
export const HSL_QUALIFIER_PRESET_NOTE_MAX = 120;
export const MAX_HSL_QUALIFIER_PRESETS = 100;

export type HslQualifierConflictPolicy = "skip" | "overwrite" | "rename";

export interface HslQualifierCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly config: HslQualifierConfig;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HslQualifierPresetStoreSnapshot {
  readonly presets: readonly HslQualifierCustomPreset[];
  readonly favoriteIds: readonly string[];
  readonly clipboard: HslQualifierConfig | null;
}

export interface SaveHslQualifierPresetInput {
  readonly name: string;
  readonly note?: string;
  readonly config: HslQualifierConfig;
  readonly favorite?: boolean;
}

export interface SaveHslQualifierPresetResult {
  readonly ok: boolean;
  readonly preset?: HslQualifierCustomPreset;
  readonly error?: string;
}

export interface ExportHslQualifierPackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly count: number;
  readonly error?: string;
}

export interface ImportHslQualifierPackResult {
  readonly ok: boolean;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly clamped: number;
  readonly invalid: number;
  readonly summary: string;
  readonly error?: string;
}

const RESERVED_PRESET_NAMES = new Set(
  HSL_QUALIFIER_PRESETS.map((preset) => preset.label.trim().toLowerCase()),
);

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 31) || code === 127) continue;
    out += raw[i];
  }
  return out;
}

function sanitizeLabel(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).trim().slice(0, maxLen);
}

function stripMatteOverlay(config: HslQualifierConfig): HslQualifierConfig {
  const cloned = cloneHslQualifierConfig(config);
  return {
    ...cloned,
    showMatteOverlay: false,
  };
}

function generatePresetId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `hq-${Date.now().toString(36)}-${rand}`;
}

function makeUniqueName(base: string, existingLower: ReadonlySet<string>): string {
  const trimmed = base.slice(0, HSL_QUALIFIER_PRESET_NAME_MAX).trim() || "名称未設定";
  if (
    !existingLower.has(trimmed.toLowerCase()) &&
    !RESERVED_PRESET_NAMES.has(trimmed.toLowerCase())
  ) {
    return trimmed;
  }
  for (let n = 2; n < 500; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${trimmed.slice(0, Math.max(1, HSL_QUALIFIER_PRESET_NAME_MAX - suffix.length))}${suffix}`;
    const lower = candidate.toLowerCase();
    if (!existingLower.has(lower) && !RESERVED_PRESET_NAMES.has(lower)) {
      return candidate;
    }
  }
  return `${trimmed.slice(0, HSL_QUALIFIER_PRESET_NAME_MAX - 6)}-${Date.now().toString(36).slice(-5)}`;
}

function getStorage(): Storage | null {
  try {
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

function sanitizeStoredPreset(raw: unknown): HslQualifierCustomPreset | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeLabel(obj.id, 64);
  const name = sanitizeLabel(obj.name, HSL_QUALIFIER_PRESET_NAME_MAX);
  if (!id || !name || RESERVED_PRESET_NAMES.has(name.toLowerCase())) return null;
  const note = sanitizeLabel(obj.note, HSL_QUALIFIER_PRESET_NOTE_MAX);
  const { config } = sanitizeHslQualifierConfigWithStats(obj.config);
  const nowIso = new Date().toISOString();
  const createdAt = typeof obj.createdAt === "string" && obj.createdAt ? obj.createdAt : nowIso;
  const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : createdAt;
  return {
    id,
    name,
    note,
    config: stripMatteOverlay(config),
    createdAt,
    updatedAt,
  };
}

function readSnapshotFromStorage(): {
  presets: HslQualifierCustomPreset[];
  favoriteIds: string[];
} {
  const storage = getStorage();
  if (!storage) return { presets: [], favoriteIds: [] };
  try {
    const rawText = storage.getItem(HSL_QUALIFIER_PRESET_STORAGE_KEY);
    if (!rawText) return { presets: [], favoriteIds: [] };
    const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { presets: [], favoriteIds: [] };
    }
    const rawPresets = Array.isArray(parsed.presets) ? parsed.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: HslQualifierCustomPreset[] = [];
    for (const item of rawPresets) {
      const clean = sanitizeStoredPreset(item);
      if (!clean) continue;
      if (seenIds.has(clean.id) || seenNames.has(clean.name.toLowerCase())) continue;
      seenIds.add(clean.id);
      seenNames.add(clean.name.toLowerCase());
      presets.push(clean);
      if (presets.length >= MAX_HSL_QUALIFIER_PRESETS) break;
    }
    const rawFavs = Array.isArray(parsed.favoriteIds) ? parsed.favoriteIds : [];
    const favoriteIds: string[] = [];
    const seenFavs = new Set<string>();
    for (const id of rawFavs) {
      if (typeof id !== "string") continue;
      if (!seenIds.has(id) || seenFavs.has(id)) continue;
      seenFavs.add(id);
      favoriteIds.push(id);
    }
    return { presets, favoriteIds };
  } catch {
    return { presets: [], favoriteIds: [] };
  }
}

function persistState(
  presets: readonly HslQualifierCustomPreset[],
  favoriteIds: readonly string[],
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      HSL_QUALIFIER_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: HSL_QUALIFIER_PRESET_PACK_VERSION,
        presets,
        favoriteIds,
      }),
    );
  } catch {
    // Ignore storage quota or restricted mode errors
  }
}

let state: HslQualifierPresetStoreSnapshot = {
  presets: [],
  favoriteIds: [],
  clipboard: null,
};
let hydrated = false;
const listeners = new Set<() => void>();

function ensureHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  const loaded = readSnapshotFromStorage();
  state = {
    presets: loaded.presets,
    favoriteIds: loaded.favoriteIds,
    clipboard: state.clipboard,
  };
}

function emit(next: HslQualifierPresetStoreSnapshot): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

export function getHslQualifierPresetStoreSnapshot(): HslQualifierPresetStoreSnapshot {
  ensureHydrated();
  return state;
}

export function subscribeHslQualifierPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useHslQualifierPresetStore(): HslQualifierPresetStoreSnapshot {
  return useSyncExternalStore(
    subscribeHslQualifierPresetStore,
    getHslQualifierPresetStoreSnapshot,
    getHslQualifierPresetStoreSnapshot,
  );
}

export function filterAndSortHslQualifierPresets(
  presets: readonly HslQualifierCustomPreset[],
  favoriteIds: readonly string[],
  query: string,
  favoritesOnly: boolean,
): HslQualifierCustomPreset[] {
  const favSet = new Set(favoriteIds);
  const q = query.trim().toLowerCase();
  const filtered = presets.filter((preset) => {
    if (favoritesOnly && !favSet.has(preset.id)) return false;
    if (!q) return true;
    return preset.name.toLowerCase().includes(q) || preset.note.toLowerCase().includes(q);
  });
  return [...filtered].sort((a, b) => {
    const aFav = favSet.has(a.id) ? 0 : 1;
    const bFav = favSet.has(b.id) ? 0 : 1;
    if (aFav !== bFav) return aFav - bFav;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

function formatImportSummary(
  added: number,
  overwritten: number,
  skipped: number,
  clamped: number,
  invalid: number,
): string {
  const parts: string[] = [];
  if (added > 0) parts.push(`追加 ${added}件`);
  if (overwritten > 0) parts.push(`上書き ${overwritten}件`);
  if (skipped > 0) parts.push(`スキップ ${skipped}件`);
  if (clamped > 0) parts.push(`範囲補正 ${clamped}件`);
  if (invalid > 0) parts.push(`無効 ${invalid}件`);
  return parts.length > 0
    ? `取り込み完了: ${parts.join("・")}`
    : "取り込み対象がありませんでした。";
}

export function saveHslQualifierPreset(
  input: SaveHslQualifierPresetInput,
): SaveHslQualifierPresetResult {
  ensureHydrated();
  const name = sanitizeLabel(input.name, HSL_QUALIFIER_PRESET_NAME_MAX);
  const note = sanitizeLabel(input.note ?? "", HSL_QUALIFIER_PRESET_NOTE_MAX);
  if (!name) {
    return { ok: false, error: "設定名を入力してください。" };
  }
  const lower = name.toLowerCase();
  if (RESERVED_PRESET_NAMES.has(lower)) {
    return {
      ok: false,
      error: "既定の4種類と同じ名前では保存できません。別名を入力してください。",
    };
  }
  if (state.presets.some((preset) => preset.name.toLowerCase() === lower)) {
    return {
      ok: false,
      error: `「${name}」はすでに登録されています。別名で保存してください。`,
    };
  }
  if (state.presets.length >= MAX_HSL_QUALIFIER_PRESETS) {
    return {
      ok: false,
      error: `自作設定は最大 ${MAX_HSL_QUALIFIER_PRESETS}件まで保存できます。不要な設定を削除してください。`,
    };
  }
  const nowIso = new Date().toISOString();
  const preset: HslQualifierCustomPreset = {
    id: generatePresetId(),
    name,
    note,
    config: stripMatteOverlay(input.config),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const presets = [preset, ...state.presets];
  const favoriteIds = input.favorite ? [preset.id, ...state.favoriteIds] : [...state.favoriteIds];
  persistState(presets, favoriteIds);
  emit({ presets, favoriteIds, clipboard: state.clipboard });
  return { ok: true, preset };
}

export function deleteHslQualifierPreset(id: string): boolean {
  ensureHydrated();
  const nextPresets = state.presets.filter((preset) => preset.id !== id);
  if (nextPresets.length === state.presets.length) return false;
  const nextFavorites = state.favoriteIds.filter((favId) => favId !== id);
  persistState(nextPresets, nextFavorites);
  emit({ presets: nextPresets, favoriteIds: nextFavorites, clipboard: state.clipboard });
  return true;
}

export function toggleHslQualifierPresetFavorite(id: string): boolean {
  ensureHydrated();
  if (!state.presets.some((preset) => preset.id === id)) return false;
  const exists = state.favoriteIds.includes(id);
  const nextFavorites = exists
    ? state.favoriteIds.filter((favId) => favId !== id)
    : [id, ...state.favoriteIds];
  persistState(state.presets, nextFavorites);
  emit({ presets: state.presets, favoriteIds: nextFavorites, clipboard: state.clipboard });
  return !exists;
}

export function copyHslQualifierConfig(config: HslQualifierConfig): void {
  ensureHydrated();
  emit({
    presets: state.presets,
    favoriteIds: state.favoriteIds,
    clipboard: stripMatteOverlay(config),
  });
}

export function pasteHslQualifierConfig(): HslQualifierConfig | null {
  ensureHydrated();
  if (!state.clipboard) return null;
  return stripMatteOverlay(state.clipboard);
}

export function exportHslQualifierPresetsToJson(): ExportHslQualifierPackResult {
  ensureHydrated();
  if (state.presets.length === 0) {
    return {
      ok: false,
      json: "",
      count: 0,
      error: "書き出す自作設定がありません。先に設定を保存してください。",
    };
  }
  const favSet = new Set(state.favoriteIds);
  const payload = {
    schema: HSL_QUALIFIER_PRESET_PACK_SCHEMA,
    version: HSL_QUALIFIER_PRESET_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    presets: state.presets.map((preset) => {
      const { showMatteOverlay: _omitMatte, ...shareConfig } = cloneHslQualifierConfig(
        preset.config,
      );
      return {
        name: preset.name,
        note: preset.note,
        favorite: favSet.has(preset.id),
        config: shareConfig,
      };
    }),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    count: state.presets.length,
  };
}

export function importHslQualifierPresetsFromJson(
  rawText: string,
  policy: HslQualifierConflictPolicy,
): ImportHslQualifierPackResult {
  ensureHydrated();
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "取り込む共有データを貼り付けてください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "共有データの形式が正しくありません。読み込みを中止しました。",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "共有データの構造を解釈できませんでした。",
    };
  }
  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== HSL_QUALIFIER_PRESET_PACK_SCHEMA) {
    return {
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "特定色キー色補正の共有データではありません。",
    };
  }
  if (pack.version !== HSL_QUALIFIER_PRESET_PACK_VERSION || !Array.isArray(pack.presets)) {
    return {
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "非対応の形式または設定一覧が見つかりません。",
    };
  }

  const nextPresets = [...state.presets];
  const nextFavs = new Set(state.favoriteIds);
  const existingNames = new Set(nextPresets.map((p) => p.name.toLowerCase()));
  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let clamped = 0;
  let invalid = 0;

  for (const item of pack.presets) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      invalid += 1;
      continue;
    }
    const obj = item as Record<string, unknown>;
    const rawName = sanitizeLabel(obj.name, HSL_QUALIFIER_PRESET_NAME_MAX);
    if (!rawName) {
      invalid += 1;
      continue;
    }
    if (!obj.config || typeof obj.config !== "object" || Array.isArray(obj.config)) {
      invalid += 1;
      continue;
    }
    const note = sanitizeLabel(obj.note ?? "", HSL_QUALIFIER_PRESET_NOTE_MAX);
    const { config, clampedCount } = sanitizeHslQualifierConfigWithStats(obj.config);
    const favoriteFlag = obj.favorite === true;
    const nowIso = new Date().toISOString();
    const lowerName = rawName.toLowerCase();

    if (RESERVED_PRESET_NAMES.has(lowerName)) {
      if (policy === "rename") {
        if (nextPresets.length >= MAX_HSL_QUALIFIER_PRESETS) {
          skipped += 1;
          continue;
        }
        const renamed = makeUniqueName(rawName, existingNames);
        const created: HslQualifierCustomPreset = {
          id: generatePresetId(),
          name: renamed,
          note,
          config: stripMatteOverlay(config),
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        nextPresets.unshift(created);
        existingNames.add(renamed.toLowerCase());
        if (favoriteFlag) nextFavs.add(created.id);
        added += 1;
        clamped += clampedCount;
      } else {
        skipped += 1;
      }
      continue;
    }

    const existingIdx = nextPresets.findIndex((p) => p.name.toLowerCase() === lowerName);
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skipped += 1;
        continue;
      }
      if (policy === "overwrite") {
        const current = nextPresets[existingIdx];
        nextPresets[existingIdx] = {
          ...current,
          note,
          config: stripMatteOverlay(config),
          updatedAt: nowIso,
        };
        if (favoriteFlag) nextFavs.add(current.id);
        overwritten += 1;
        clamped += clampedCount;
        continue;
      }
      if (nextPresets.length >= MAX_HSL_QUALIFIER_PRESETS) {
        skipped += 1;
        continue;
      }
      const renamed = makeUniqueName(rawName, existingNames);
      const created: HslQualifierCustomPreset = {
        id: generatePresetId(),
        name: renamed,
        note,
        config: stripMatteOverlay(config),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      nextPresets.unshift(created);
      existingNames.add(renamed.toLowerCase());
      if (favoriteFlag) nextFavs.add(created.id);
      added += 1;
      clamped += clampedCount;
      continue;
    }

    if (nextPresets.length >= MAX_HSL_QUALIFIER_PRESETS) {
      skipped += 1;
      continue;
    }
    const created: HslQualifierCustomPreset = {
      id: generatePresetId(),
      name: rawName,
      note,
      config: stripMatteOverlay(config),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    nextPresets.unshift(created);
    existingNames.add(lowerName);
    if (favoriteFlag) nextFavs.add(created.id);
    added += 1;
    clamped += clampedCount;
  }

  const orderedFavs = [
    ...state.favoriteIds.filter((id) => nextFavs.has(id)),
    ...[...nextFavs].filter((id) => !state.favoriteIds.includes(id)),
  ];
  persistState(nextPresets, orderedFavs);
  emit({ presets: nextPresets, favoriteIds: orderedFavs, clipboard: state.clipboard });

  return {
    ok: true,
    added,
    overwritten,
    skipped,
    clamped,
    invalid,
    summary: formatImportSummary(added, overwritten, skipped, clamped, invalid),
  };
}

export const hslQualifierPresetActions = {
  savePreset: saveHslQualifierPreset,
  deletePreset: deleteHslQualifierPreset,
  toggleFavorite: toggleHslQualifierPresetFavorite,
  copyConfig: copyHslQualifierConfig,
  pasteConfig: pasteHslQualifierConfig,
  exportToJson: exportHslQualifierPresetsToJson,
  importFromJson: importHslQualifierPresetsFromJson,
  reloadFromStorage(): void {
    hydrated = false;
    ensureHydrated();
    emit({ ...state });
  },
  resetAllForTests(): void {
    hydrated = true;
    emit({ presets: [], favoriteIds: [], clipboard: null });
  },
};
