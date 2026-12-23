import { useSyncExternalStore } from "react";
import {
  COLOR_CURVES_PRESETS,
  type ColorCurveKind,
  type ColorCurvePoint,
  type ColorCurvesPresetId,
  type ColorCurvesSpec,
  createDefaultColorCurvesSpec,
  isPeriodicHueCurve,
  wrapHueUnit,
} from "./colorCurvesEngine";

export const COLOR_CURVES_PRESET_STORAGE_KEY = "shitateya.timeline.colorCurvesPresets.v1";
export const COLOR_CURVES_PRESET_PACK_SCHEMA = "shitateya.color-curves-presets";
export const COLOR_CURVES_PRESET_PACK_VERSION = 1;
export const COLOR_CURVES_PRESET_NAME_MAX = 48;
export const COLOR_CURVES_PRESET_NOTE_MAX = 120;
export const MAX_COLOR_CURVES_PRESETS = 100;
export const MAX_COLOR_CURVE_POINTS_PER_CHANNEL = 24;

export type ColorCurvesConflictPolicy = "skip" | "overwrite" | "rename";

export interface ColorCurvesCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly spec: ColorCurvesSpec;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ColorCurvesPresetStoreSnapshot {
  readonly presets: readonly ColorCurvesCustomPreset[];
  readonly favoriteIds: readonly string[];
  readonly clipboard: ColorCurvesSpec | null;
}

export interface SaveColorCurvesPresetInput {
  readonly name: string;
  readonly note?: string;
  readonly spec: ColorCurvesSpec;
  readonly favorite?: boolean;
}

export interface SaveColorCurvesPresetResult {
  readonly ok: boolean;
  readonly preset?: ColorCurvesCustomPreset;
  readonly error?: string;
}

export interface ExportColorCurvesPackResult {
  readonly ok: boolean;
  readonly json: string;
  readonly count: number;
  readonly error?: string;
}

export interface ImportColorCurvesPackResult {
  readonly ok: boolean;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly clamped: number;
  readonly invalid: number;
  readonly summary: string;
  readonly error?: string;
}

export const ALL_COLOR_CURVE_KINDS: readonly ColorCurveKind[] = [
  "hue_vs_hue",
  "hue_vs_sat",
  "hue_vs_lum",
  "lum_vs_sat",
];

const RESERVED_PRESET_NAMES = new Set(
  COLOR_CURVES_PRESETS.map((preset) => preset.label.trim().toLowerCase()),
);

const VALID_PRESET_IDS = new Set<ColorCurvesPresetId>(
  COLOR_CURVES_PRESETS.map((preset) => preset.id),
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

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function cloneColorCurvesSpec(spec: ColorCurvesSpec): ColorCurvesSpec {
  return {
    enabled: spec.enabled,
    presetId: spec.presetId,
    hue_vs_hue: spec.hue_vs_hue.map((pt) => ({ x: pt.x, y: pt.y })),
    hue_vs_sat: spec.hue_vs_sat.map((pt) => ({ x: pt.x, y: pt.y })),
    hue_vs_lum: spec.hue_vs_lum.map((pt) => ({ x: pt.x, y: pt.y })),
    lum_vs_sat: spec.lum_vs_sat.map((pt) => ({ x: pt.x, y: pt.y })),
  };
}

function arePointListsEqual(a: readonly ColorCurvePoint[], b: readonly ColorCurvePoint[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (Math.abs(a[i].x - b[i].x) > 1e-4 || Math.abs(a[i].y - b[i].y) > 1e-3) {
      return false;
    }
  }
  return true;
}

export function diffColorCurveChannels(a: ColorCurvesSpec, b: ColorCurvesSpec): ColorCurveKind[] {
  const diffs: ColorCurveKind[] = [];
  for (const kind of ALL_COLOR_CURVE_KINDS) {
    if (!arePointListsEqual(a[kind], b[kind])) {
      diffs.push(kind);
    }
  }
  return diffs;
}

export function areColorCurvesSpecsEqual(a: ColorCurvesSpec, b: ColorCurvesSpec): boolean {
  return a.enabled === b.enabled && diffColorCurveChannels(a, b).length === 0;
}

export function matchColorCurvesPresetId(spec: ColorCurvesSpec): ColorCurvesPresetId | null {
  if (!spec.enabled) return null;
  for (const preset of COLOR_CURVES_PRESETS) {
    if (diffColorCurveChannels(spec, preset.spec).length === 0) {
      return preset.id;
    }
  }
  return null;
}

export function sanitizeColorCurvePointsWithStats(
  kind: ColorCurveKind,
  raw: unknown,
): { readonly points: ColorCurvePoint[]; readonly clampedCount: number } {
  if (!Array.isArray(raw)) {
    return { points: [], clampedCount: raw === undefined ? 0 : 1 };
  }
  const periodic = isPeriodicHueCurve(kind);
  let clampedCount = 0;
  const collected: ColorCurvePoint[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      clampedCount += 1;
      continue;
    }
    const pt = item as Record<string, unknown>;
    if (
      typeof pt.x !== "number" ||
      !Number.isFinite(pt.x) ||
      typeof pt.y !== "number" ||
      !Number.isFinite(pt.y)
    ) {
      clampedCount += 1;
      continue;
    }
    let nextX = pt.x;
    if (periodic) {
      if (nextX < 0 || nextX >= 1) {
        clampedCount += 1;
      }
      nextX = wrapHueUnit(nextX);
    } else if (nextX < 0) {
      nextX = 0;
      clampedCount += 1;
    } else if (nextX > 1) {
      nextX = 1;
      clampedCount += 1;
    }
    let nextY = pt.y;
    if (nextY < -1) {
      nextY = -1;
      clampedCount += 1;
    } else if (nextY > 1) {
      nextY = 1;
      clampedCount += 1;
    }
    collected.push({ x: roundTo(nextX, 4), y: roundTo(nextY, 3) });
  }

  collected.sort((a, b) => a.x - b.x);
  const deduped: ColorCurvePoint[] = [];
  for (const pt of collected) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.x - pt.x) < 0.002) {
      deduped[deduped.length - 1] = pt;
      clampedCount += 1;
    } else {
      deduped.push(pt);
    }
  }
  if (deduped.length > MAX_COLOR_CURVE_POINTS_PER_CHANNEL) {
    clampedCount += deduped.length - MAX_COLOR_CURVE_POINTS_PER_CHANNEL;
    return {
      points: deduped.slice(0, MAX_COLOR_CURVE_POINTS_PER_CHANNEL),
      clampedCount,
    };
  }
  return { points: deduped, clampedCount };
}

export function sanitizeColorCurvesSpecWithStats(raw: unknown): {
  readonly spec: ColorCurvesSpec;
  readonly clampedCount: number;
} {
  const defaults = createDefaultColorCurvesSpec();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { spec: defaults, clampedCount: 1 };
  }
  const obj = raw as Record<string, unknown>;
  const hueVsHue = sanitizeColorCurvePointsWithStats("hue_vs_hue", obj.hue_vs_hue);
  const hueVsSat = sanitizeColorCurvePointsWithStats("hue_vs_sat", obj.hue_vs_sat);
  const hueVsLum = sanitizeColorCurvePointsWithStats("hue_vs_lum", obj.hue_vs_lum);
  const lumVsSat = sanitizeColorCurvePointsWithStats("lum_vs_sat", obj.lum_vs_sat);
  const clampedCount =
    hueVsHue.clampedCount + hueVsSat.clampedCount + hueVsLum.clampedCount + lumVsSat.clampedCount;

  const presetId =
    typeof obj.presetId === "string" && VALID_PRESET_IDS.has(obj.presetId as ColorCurvesPresetId)
      ? (obj.presetId as ColorCurvesPresetId)
      : null;
  const spec: ColorCurvesSpec = {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : true,
    presetId,
    hue_vs_hue: hueVsHue.points,
    hue_vs_sat: hueVsSat.points,
    hue_vs_lum: hueVsLum.points,
    lum_vs_sat: lumVsSat.points,
  };
  return {
    spec: {
      ...spec,
      presetId: matchColorCurvesPresetId(spec),
    },
    clampedCount,
  };
}

function generatePresetId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `cc-${Date.now().toString(36)}-${rand}`;
}

function makeUniqueName(base: string, existingLower: ReadonlySet<string>): string {
  const trimmed = base.slice(0, COLOR_CURVES_PRESET_NAME_MAX).trim() || "名称未設定";
  if (
    !existingLower.has(trimmed.toLowerCase()) &&
    !RESERVED_PRESET_NAMES.has(trimmed.toLowerCase())
  ) {
    return trimmed;
  }
  for (let n = 2; n < 500; n += 1) {
    const suffix = ` (${n})`;
    const candidate = `${trimmed.slice(0, Math.max(1, COLOR_CURVES_PRESET_NAME_MAX - suffix.length))}${suffix}`;
    const lower = candidate.toLowerCase();
    if (!existingLower.has(lower) && !RESERVED_PRESET_NAMES.has(lower)) {
      return candidate;
    }
  }
  return `${trimmed.slice(0, COLOR_CURVES_PRESET_NAME_MAX - 6)}-${Date.now().toString(36).slice(-5)}`;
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

function sanitizeStoredPreset(raw: unknown): ColorCurvesCustomPreset | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = sanitizeLabel(obj.id, 64);
  const name = sanitizeLabel(obj.name, COLOR_CURVES_PRESET_NAME_MAX);
  if (!id || !name || RESERVED_PRESET_NAMES.has(name.toLowerCase())) return null;
  const note = sanitizeLabel(obj.note, COLOR_CURVES_PRESET_NOTE_MAX);
  const { spec } = sanitizeColorCurvesSpecWithStats(obj.spec);
  const nowIso = new Date().toISOString();
  const createdAt = typeof obj.createdAt === "string" && obj.createdAt ? obj.createdAt : nowIso;
  const updatedAt = typeof obj.updatedAt === "string" && obj.updatedAt ? obj.updatedAt : createdAt;
  return { id, name, note, spec, createdAt, updatedAt };
}

function readSnapshotFromStorage(): {
  presets: ColorCurvesCustomPreset[];
  favoriteIds: string[];
} {
  const storage = getStorage();
  if (!storage) return { presets: [], favoriteIds: [] };
  try {
    const rawText = storage.getItem(COLOR_CURVES_PRESET_STORAGE_KEY);
    if (!rawText) return { presets: [], favoriteIds: [] };
    const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { presets: [], favoriteIds: [] };
    }
    const rawPresets = Array.isArray(parsed.presets) ? parsed.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: ColorCurvesCustomPreset[] = [];
    for (const item of rawPresets) {
      const clean = sanitizeStoredPreset(item);
      if (!clean) continue;
      if (seenIds.has(clean.id) || seenNames.has(clean.name.toLowerCase())) continue;
      seenIds.add(clean.id);
      seenNames.add(clean.name.toLowerCase());
      presets.push(clean);
      if (presets.length >= MAX_COLOR_CURVES_PRESETS) break;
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
  presets: readonly ColorCurvesCustomPreset[],
  favoriteIds: readonly string[],
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      COLOR_CURVES_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: COLOR_CURVES_PRESET_PACK_VERSION,
        presets,
        favoriteIds,
      }),
    );
  } catch {
    // Ignore restricted/quota storage errors
  }
}

let state: ColorCurvesPresetStoreSnapshot = {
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

function emit(next: ColorCurvesPresetStoreSnapshot): void {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

export function getColorCurvesPresetStoreSnapshot(): ColorCurvesPresetStoreSnapshot {
  ensureHydrated();
  return state;
}

export function subscribeColorCurvesPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useColorCurvesPresetStore(): ColorCurvesPresetStoreSnapshot {
  return useSyncExternalStore(
    subscribeColorCurvesPresetStore,
    getColorCurvesPresetStoreSnapshot,
    getColorCurvesPresetStoreSnapshot,
  );
}

export function filterAndSortColorCurvesPresets(
  presets: readonly ColorCurvesCustomPreset[],
  favoriteIds: readonly string[],
  query: string,
  favoritesOnly: boolean,
): ColorCurvesCustomPreset[] {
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

export function saveColorCurvesPreset(
  input: SaveColorCurvesPresetInput,
): SaveColorCurvesPresetResult {
  ensureHydrated();
  const name = sanitizeLabel(input.name, COLOR_CURVES_PRESET_NAME_MAX);
  const note = sanitizeLabel(input.note ?? "", COLOR_CURVES_PRESET_NOTE_MAX);
  if (!name) {
    return { ok: false, error: "ルック名を入力してください。" };
  }
  const lower = name.toLowerCase();
  if (RESERVED_PRESET_NAMES.has(lower)) {
    return {
      ok: false,
      error: "標準の5種類と同じ名前では保存できません。別名を入力してください。",
    };
  }
  if (state.presets.some((preset) => preset.name.toLowerCase() === lower)) {
    return {
      ok: false,
      error: `「${name}」はすでに登録されています。別名で保存してください。`,
    };
  }
  if (state.presets.length >= MAX_COLOR_CURVES_PRESETS) {
    return {
      ok: false,
      error: `自作ルックは最大 ${MAX_COLOR_CURVES_PRESETS}件まで保存できます。不要なルックを削除してください。`,
    };
  }
  const nowIso = new Date().toISOString();
  const cloned = cloneColorCurvesSpec(input.spec);
  const preset: ColorCurvesCustomPreset = {
    id: generatePresetId(),
    name,
    note,
    spec: {
      ...cloned,
      presetId: null,
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  const presets = [preset, ...state.presets];
  const favoriteIds = input.favorite ? [preset.id, ...state.favoriteIds] : [...state.favoriteIds];
  persistState(presets, favoriteIds);
  emit({ presets, favoriteIds, clipboard: state.clipboard });
  return { ok: true, preset };
}

export function deleteColorCurvesPreset(id: string): boolean {
  ensureHydrated();
  const nextPresets = state.presets.filter((preset) => preset.id !== id);
  if (nextPresets.length === state.presets.length) return false;
  const nextFavorites = state.favoriteIds.filter((favId) => favId !== id);
  persistState(nextPresets, nextFavorites);
  emit({ presets: nextPresets, favoriteIds: nextFavorites, clipboard: state.clipboard });
  return true;
}

export function toggleColorCurvesPresetFavorite(id: string): boolean {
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

export function copyColorCurvesSpec(spec: ColorCurvesSpec): void {
  ensureHydrated();
  emit({
    presets: state.presets,
    favoriteIds: state.favoriteIds,
    clipboard: cloneColorCurvesSpec(spec),
  });
}

export function pasteColorCurvesSpec(): ColorCurvesSpec | null {
  ensureHydrated();
  if (!state.clipboard) return null;
  return cloneColorCurvesSpec(state.clipboard);
}

export function exportColorCurvesPresetsToJson(): ExportColorCurvesPackResult {
  ensureHydrated();
  if (state.presets.length === 0) {
    return {
      ok: false,
      json: "",
      count: 0,
      error: "書き出す自作ルックがありません。先にルックを保存してください。",
    };
  }
  const favSet = new Set(state.favoriteIds);
  const payload = {
    schema: COLOR_CURVES_PRESET_PACK_SCHEMA,
    version: COLOR_CURVES_PRESET_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    presets: state.presets.map((preset) => ({
      name: preset.name,
      note: preset.note,
      favorite: favSet.has(preset.id),
      spec: {
        enabled: preset.spec.enabled,
        hue_vs_hue: preset.spec.hue_vs_hue.map((pt) => ({ x: pt.x, y: pt.y })),
        hue_vs_sat: preset.spec.hue_vs_sat.map((pt) => ({ x: pt.x, y: pt.y })),
        hue_vs_lum: preset.spec.hue_vs_lum.map((pt) => ({ x: pt.x, y: pt.y })),
        lum_vs_sat: preset.spec.lum_vs_sat.map((pt) => ({ x: pt.x, y: pt.y })),
      },
    })),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    count: state.presets.length,
  };
}

export function importColorCurvesPresetsFromJson(
  rawText: string,
  policy: ColorCurvesConflictPolicy,
): ImportColorCurvesPackResult {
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
  if (pack.schema !== COLOR_CURVES_PRESET_PACK_SCHEMA) {
    return {
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "色相・彩度・輝度カーブの共有データではありません。",
    };
  }
  if (pack.version !== COLOR_CURVES_PRESET_PACK_VERSION || !Array.isArray(pack.presets)) {
    return {
      ok: false,
      added: 0,
      overwritten: 0,
      skipped: 0,
      clamped: 0,
      invalid: 0,
      summary: "",
      error: "非対応の形式またはルック一覧が見つかりません。",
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
    const rawName = sanitizeLabel(obj.name, COLOR_CURVES_PRESET_NAME_MAX);
    if (!rawName || !obj.spec || typeof obj.spec !== "object" || Array.isArray(obj.spec)) {
      invalid += 1;
      continue;
    }
    const note = sanitizeLabel(obj.note ?? "", COLOR_CURVES_PRESET_NOTE_MAX);
    const { spec, clampedCount } = sanitizeColorCurvesSpecWithStats(obj.spec);
    const favoriteFlag = obj.favorite === true;
    const nowIso = new Date().toISOString();
    const lowerName = rawName.toLowerCase();

    if (RESERVED_PRESET_NAMES.has(lowerName)) {
      if (policy === "rename") {
        if (nextPresets.length >= MAX_COLOR_CURVES_PRESETS) {
          skipped += 1;
          continue;
        }
        const renamed = makeUniqueName(rawName, existingNames);
        const created: ColorCurvesCustomPreset = {
          id: generatePresetId(),
          name: renamed,
          note,
          spec: { ...spec, presetId: null },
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
          spec: { ...spec, presetId: null },
          updatedAt: nowIso,
        };
        if (favoriteFlag) nextFavs.add(current.id);
        overwritten += 1;
        clamped += clampedCount;
        continue;
      }
      if (nextPresets.length >= MAX_COLOR_CURVES_PRESETS) {
        skipped += 1;
        continue;
      }
      const renamed = makeUniqueName(rawName, existingNames);
      const created: ColorCurvesCustomPreset = {
        id: generatePresetId(),
        name: renamed,
        note,
        spec: { ...spec, presetId: null },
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

    if (nextPresets.length >= MAX_COLOR_CURVES_PRESETS) {
      skipped += 1;
      continue;
    }
    const created: ColorCurvesCustomPreset = {
      id: generatePresetId(),
      name: rawName,
      note,
      spec: { ...spec, presetId: null },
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

export const colorCurvesPresetActions = {
  savePreset: saveColorCurvesPreset,
  deletePreset: deleteColorCurvesPreset,
  toggleFavorite: toggleColorCurvesPresetFavorite,
  copySpec: copyColorCurvesSpec,
  pasteSpec: pasteColorCurvesSpec,
  exportToJson: exportColorCurvesPresetsToJson,
  importFromJson: importColorCurvesPresetsFromJson,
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
