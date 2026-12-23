import { useSyncExternalStore } from "react";
import {
  createDefaultGroundReflectionConfig,
  DEFAULT_GROUND_SHADOW_COLOR_HEX,
  GROUND_CONTACT_TIGHTNESS_MAX,
  GROUND_CONTACT_TIGHTNESS_MIN,
  GROUND_OFFSET_PX_MAX,
  GROUND_OFFSET_PX_MIN,
  GROUND_REFLECTION_BLUR_MAX,
  GROUND_REFLECTION_BLUR_MIN,
  GROUND_REFLECTION_FADE_CURVE_MAX,
  GROUND_REFLECTION_FADE_CURVE_MIN,
  GROUND_REFLECTION_GAP_MAX,
  GROUND_REFLECTION_GAP_MIN,
  GROUND_REFLECTION_HEIGHT_RATIO_MAX,
  GROUND_REFLECTION_HEIGHT_RATIO_MIN,
  GROUND_REFLECTION_OPACITY_MAX,
  GROUND_REFLECTION_OPACITY_MIN,
  GROUND_REFLECTION_PRESETS,
  GROUND_SHADOW_BLUR_MAX,
  GROUND_SHADOW_BLUR_MIN,
  GROUND_SHADOW_OPACITY_MAX,
  GROUND_SHADOW_OPACITY_MIN,
  GROUND_SHADOW_SCALE_Y_MAX,
  GROUND_SHADOW_SCALE_Y_MIN,
  GROUND_SHADOW_SKEW_MAX,
  GROUND_SHADOW_SKEW_MIN,
  type GroundReflectionConfig,
  type GroundReflectionPresetId,
  normalizeGroundReflectionConfig,
  normalizeHexColor,
} from "./groundReflectionEngine";

export const GROUND_REFLECTION_PRESETS_STORAGE_KEY = "shitateya.photo.groundReflectionPresets.v1";
export const GROUND_REFLECTION_PACK_SCHEMA = "shitateya.ground-reflection-presets";
export const GROUND_REFLECTION_PACK_VERSION = 1;
export const MAX_GROUND_REFLECTION_PRESETS = 100;
export const MAX_GROUND_REFLECTION_NAME_LEN = 48;
export const MAX_GROUND_REFLECTION_NOTE_LEN = 120;
export const MAX_GROUND_REFLECTION_UNDO_HISTORY = 50;

export type GroundReflectionConflictPolicy = "skip" | "overwrite" | "rename";

export type GroundReflectionValues = Omit<
  GroundReflectionConfig,
  "enabled" | "bypassed" | "presetId"
>;

export interface GroundReflectionCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly values: GroundReflectionValues;
  readonly createdAt: number;
}

export interface GroundReflectionPresetState {
  readonly presets: readonly GroundReflectionCustomPreset[];
  readonly favoriteIds: readonly string[];
}

export interface GroundReflectionClipboard {
  readonly values: GroundReflectionValues;
  readonly copiedAt: number;
}

export type GroundReflectionPresetMutationResult =
  | { readonly ok: true; readonly preset: GroundReflectionCustomPreset; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type GroundReflectionPackExportResult =
  | { readonly ok: true; readonly json: string; readonly count: number; readonly message: string }
  | { readonly ok: false; readonly message: string };

export interface GroundReflectionPackImportResult {
  readonly ok: boolean;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly clamped: number;
  readonly invalid: number;
  readonly message: string;
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : raw[i];
  }
  return out;
}

function sanitizeName(raw: string): string {
  return stripControlChars(raw)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_GROUND_REFLECTION_NAME_LEN);
}

function sanitizeNote(raw: string): string {
  return stripControlChars(raw).trim().slice(0, MAX_GROUND_REFLECTION_NOTE_LEN);
}

function normalizeKey(name: string): string {
  return name.trim().toLowerCase();
}

export function isReservedGroundReflectionPresetName(rawName: string): boolean {
  const key = normalizeKey(rawName);
  return GROUND_REFLECTION_PRESETS.some(
    (preset) => normalizeKey(preset.id) === key || normalizeKey(preset.label) === key,
  );
}

function clampRound(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  decimals: number,
): { value: number; clamped: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: fallback, clamped: true };
  }
  const bounded = Math.max(min, Math.min(max, raw));
  const factor = 10 ** decimals;
  const rounded = Math.round(bounded * factor) / factor;
  const clamped = Math.abs(rounded - raw) > 1e-6;
  return { value: rounded, clamped };
}

export function extractGroundReflectionValues(
  config: GroundReflectionConfig,
): GroundReflectionValues {
  const n = normalizeGroundReflectionConfig(config);
  return {
    shadowEnabled: n.shadowEnabled,
    shadowOpacity: n.shadowOpacity,
    shadowSkewDeg: n.shadowSkewDeg,
    shadowScaleY: n.shadowScaleY,
    shadowBlurPx: n.shadowBlurPx,
    contactTightness: n.contactTightness,
    shadowColorHex: n.shadowColorHex,
    groundOffsetPx: n.groundOffsetPx,
    reflectionEnabled: n.reflectionEnabled,
    reflectionOpacity: n.reflectionOpacity,
    reflectionHeightRatio: n.reflectionHeightRatio,
    reflectionFadeCurve: n.reflectionFadeCurve,
    reflectionBlurPx: n.reflectionBlurPx,
    reflectionGapPx: n.reflectionGapPx,
  };
}

export function cloneGroundReflectionValues(
  values: GroundReflectionValues,
): GroundReflectionValues {
  return { ...values };
}

export function groundReflectionValuesEqual(
  a: GroundReflectionValues,
  b: GroundReflectionValues,
): boolean {
  return (
    a.shadowEnabled === b.shadowEnabled &&
    Math.abs(a.shadowOpacity - b.shadowOpacity) < 1e-4 &&
    Math.abs(a.shadowSkewDeg - b.shadowSkewDeg) < 1e-4 &&
    Math.abs(a.shadowScaleY - b.shadowScaleY) < 1e-4 &&
    Math.abs(a.shadowBlurPx - b.shadowBlurPx) < 1e-4 &&
    Math.abs(a.contactTightness - b.contactTightness) < 1e-4 &&
    a.shadowColorHex.toLowerCase() === b.shadowColorHex.toLowerCase() &&
    a.groundOffsetPx === b.groundOffsetPx &&
    a.reflectionEnabled === b.reflectionEnabled &&
    Math.abs(a.reflectionOpacity - b.reflectionOpacity) < 1e-4 &&
    Math.abs(a.reflectionHeightRatio - b.reflectionHeightRatio) < 1e-4 &&
    Math.abs(a.reflectionFadeCurve - b.reflectionFadeCurve) < 1e-4 &&
    Math.abs(a.reflectionBlurPx - b.reflectionBlurPx) < 1e-4 &&
    a.reflectionGapPx === b.reflectionGapPx
  );
}

export function countGroundReflectionDiffs(
  a: GroundReflectionValues,
  b: GroundReflectionValues,
): number {
  let diff = 0;
  if (a.shadowEnabled !== b.shadowEnabled) diff += 1;
  if (Math.abs(a.shadowOpacity - b.shadowOpacity) >= 1e-4) diff += 1;
  if (Math.abs(a.shadowSkewDeg - b.shadowSkewDeg) >= 1e-4) diff += 1;
  if (Math.abs(a.shadowScaleY - b.shadowScaleY) >= 1e-4) diff += 1;
  if (Math.abs(a.shadowBlurPx - b.shadowBlurPx) >= 1e-4) diff += 1;
  if (Math.abs(a.contactTightness - b.contactTightness) >= 1e-4) diff += 1;
  if (a.shadowColorHex.toLowerCase() !== b.shadowColorHex.toLowerCase()) diff += 1;
  if (a.groundOffsetPx !== b.groundOffsetPx) diff += 1;
  if (a.reflectionEnabled !== b.reflectionEnabled) diff += 1;
  if (Math.abs(a.reflectionOpacity - b.reflectionOpacity) >= 1e-4) diff += 1;
  if (Math.abs(a.reflectionHeightRatio - b.reflectionHeightRatio) >= 1e-4) diff += 1;
  if (Math.abs(a.reflectionFadeCurve - b.reflectionFadeCurve) >= 1e-4) diff += 1;
  if (Math.abs(a.reflectionBlurPx - b.reflectionBlurPx) >= 1e-4) diff += 1;
  if (a.reflectionGapPx !== b.reflectionGapPx) diff += 1;
  return diff;
}

export function detectActiveGroundReflectionPresetId(
  config: GroundReflectionConfig,
): GroundReflectionPresetId | null {
  const values = extractGroundReflectionValues(config);
  const matched = GROUND_REFLECTION_PRESETS.find((preset) =>
    groundReflectionValuesEqual(values, preset.values),
  );
  return matched ? matched.id : null;
}

export function applyGroundReflectionValues(
  baseConfig: GroundReflectionConfig,
  values: GroundReflectionValues,
  options: { preserveBypassed?: boolean; forceEnable?: boolean } = {},
): GroundReflectionConfig {
  const nextBase = {
    ...baseConfig,
    ...values,
    enabled: options.forceEnable ? true : baseConfig.enabled,
    bypassed: options.preserveBypassed ? baseConfig.bypassed : false,
  };
  const normalized = normalizeGroundReflectionConfig(nextBase);
  const detectedPresetId = detectActiveGroundReflectionPresetId(normalized);
  return {
    ...normalized,
    presetId: detectedPresetId,
  };
}

export function computeGroundReflectionValuesSignature(values: GroundReflectionValues): string {
  return [
    values.shadowEnabled ? 1 : 0,
    values.shadowOpacity.toFixed(3),
    values.shadowSkewDeg.toFixed(1),
    values.shadowScaleY.toFixed(3),
    values.shadowBlurPx.toFixed(1),
    values.contactTightness.toFixed(3),
    values.shadowColorHex.toLowerCase(),
    values.groundOffsetPx,
    values.reflectionEnabled ? 1 : 0,
    values.reflectionOpacity.toFixed(3),
    values.reflectionHeightRatio.toFixed(3),
    values.reflectionFadeCurve.toFixed(2),
    values.reflectionBlurPx.toFixed(1),
    values.reflectionGapPx,
  ].join("|");
}

export function sanitizeGroundReflectionValues(raw: unknown): {
  values: GroundReflectionValues;
  clampedCount: number;
} | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const def = createDefaultGroundReflectionConfig();
  let clampedCount = 0;

  const shadowEnabled =
    typeof obj.shadowEnabled === "boolean" ? obj.shadowEnabled : def.shadowEnabled;
  if (typeof obj.shadowEnabled !== "boolean") clampedCount += 1;

  const shadowOpacity = clampRound(
    obj.shadowOpacity,
    def.shadowOpacity,
    GROUND_SHADOW_OPACITY_MIN,
    GROUND_SHADOW_OPACITY_MAX,
    3,
  );
  if (shadowOpacity.clamped) clampedCount += 1;

  const shadowSkewDeg = clampRound(
    obj.shadowSkewDeg,
    def.shadowSkewDeg,
    GROUND_SHADOW_SKEW_MIN,
    GROUND_SHADOW_SKEW_MAX,
    1,
  );
  if (shadowSkewDeg.clamped) clampedCount += 1;

  const shadowScaleY = clampRound(
    obj.shadowScaleY,
    def.shadowScaleY,
    GROUND_SHADOW_SCALE_Y_MIN,
    GROUND_SHADOW_SCALE_Y_MAX,
    3,
  );
  if (shadowScaleY.clamped) clampedCount += 1;

  const shadowBlurPx = clampRound(
    obj.shadowBlurPx,
    def.shadowBlurPx,
    GROUND_SHADOW_BLUR_MIN,
    GROUND_SHADOW_BLUR_MAX,
    1,
  );
  if (shadowBlurPx.clamped) clampedCount += 1;

  const contactTightness = clampRound(
    obj.contactTightness,
    def.contactTightness,
    GROUND_CONTACT_TIGHTNESS_MIN,
    GROUND_CONTACT_TIGHTNESS_MAX,
    3,
  );
  if (contactTightness.clamped) clampedCount += 1;

  const normalizedHex = normalizeHexColor(obj.shadowColorHex, DEFAULT_GROUND_SHADOW_COLOR_HEX);
  if (
    typeof obj.shadowColorHex !== "string" ||
    obj.shadowColorHex.trim().toLowerCase() !== normalizedHex
  ) {
    clampedCount += 1;
  }

  const groundOffsetPx = clampRound(
    obj.groundOffsetPx,
    def.groundOffsetPx,
    GROUND_OFFSET_PX_MIN,
    GROUND_OFFSET_PX_MAX,
    0,
  );
  if (groundOffsetPx.clamped) clampedCount += 1;

  const reflectionEnabled =
    typeof obj.reflectionEnabled === "boolean" ? obj.reflectionEnabled : def.reflectionEnabled;
  if (typeof obj.reflectionEnabled !== "boolean") clampedCount += 1;

  const reflectionOpacity = clampRound(
    obj.reflectionOpacity,
    def.reflectionOpacity,
    GROUND_REFLECTION_OPACITY_MIN,
    GROUND_REFLECTION_OPACITY_MAX,
    3,
  );
  if (reflectionOpacity.clamped) clampedCount += 1;

  const reflectionHeightRatio = clampRound(
    obj.reflectionHeightRatio,
    def.reflectionHeightRatio,
    GROUND_REFLECTION_HEIGHT_RATIO_MIN,
    GROUND_REFLECTION_HEIGHT_RATIO_MAX,
    3,
  );
  if (reflectionHeightRatio.clamped) clampedCount += 1;

  const reflectionFadeCurve = clampRound(
    obj.reflectionFadeCurve,
    def.reflectionFadeCurve,
    GROUND_REFLECTION_FADE_CURVE_MIN,
    GROUND_REFLECTION_FADE_CURVE_MAX,
    2,
  );
  if (reflectionFadeCurve.clamped) clampedCount += 1;

  const reflectionBlurPx = clampRound(
    obj.reflectionBlurPx,
    def.reflectionBlurPx,
    GROUND_REFLECTION_BLUR_MIN,
    GROUND_REFLECTION_BLUR_MAX,
    1,
  );
  if (reflectionBlurPx.clamped) clampedCount += 1;

  const reflectionGapPx = clampRound(
    obj.reflectionGapPx,
    def.reflectionGapPx,
    GROUND_REFLECTION_GAP_MIN,
    GROUND_REFLECTION_GAP_MAX,
    0,
  );
  if (reflectionGapPx.clamped) clampedCount += 1;

  return {
    values: {
      shadowEnabled,
      shadowOpacity: shadowOpacity.value,
      shadowSkewDeg: shadowSkewDeg.value,
      shadowScaleY: shadowScaleY.value,
      shadowBlurPx: shadowBlurPx.value,
      contactTightness: contactTightness.value,
      shadowColorHex: normalizedHex,
      groundOffsetPx: groundOffsetPx.value,
      reflectionEnabled,
      reflectionOpacity: reflectionOpacity.value,
      reflectionHeightRatio: reflectionHeightRatio.value,
      reflectionFadeCurve: reflectionFadeCurve.value,
      reflectionBlurPx: reflectionBlurPx.value,
      reflectionGapPx: reflectionGapPx.value,
    },
    clampedCount,
  };
}

function emptyState(): GroundReflectionPresetState {
  return { presets: [], favoriteIds: [] };
}

let presetSeq = 0;

function generatePresetId(): string {
  presetSeq += 1;
  return `grp-${Date.now().toString(36)}-${presetSeq.toString(36)}`;
}

function sanitizeStoredPreset(raw: unknown): GroundReflectionCustomPreset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.trim().length === 0) return null;
  if (typeof obj.name !== "string") return null;
  const name = sanitizeName(obj.name);
  if (name.length === 0 || isReservedGroundReflectionPresetName(name)) return null;
  const sanitized = sanitizeGroundReflectionValues(obj.values);
  if (!sanitized) return null;
  const note = typeof obj.note === "string" ? sanitizeNote(obj.note) : "";
  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : 0;
  return {
    id: obj.id,
    name,
    note,
    values: sanitized.values,
    createdAt,
  };
}

function loadStateFromStorage(): GroundReflectionPresetState {
  if (typeof localStorage === "undefined") return emptyState();
  try {
    const raw = localStorage.getItem(GROUND_REFLECTION_PRESETS_STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return emptyState();
    const obj = parsed as Record<string, unknown>;
    const rawPresets = Array.isArray(obj.presets) ? obj.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: GroundReflectionCustomPreset[] = [];
    for (const candidate of rawPresets) {
      if (presets.length >= MAX_GROUND_REFLECTION_PRESETS) break;
      const sanitized = sanitizeStoredPreset(candidate);
      if (!sanitized) continue;
      const key = normalizeKey(sanitized.name);
      if (seenIds.has(sanitized.id) || seenNames.has(key)) continue;
      seenIds.add(sanitized.id);
      seenNames.add(key);
      presets.push(sanitized);
    }
    const rawFavs = Array.isArray(obj.favoriteIds) ? obj.favoriteIds : [];
    const favoriteIds: string[] = [];
    const seenFavs = new Set<string>();
    for (const favId of rawFavs) {
      if (typeof favId === "string" && seenIds.has(favId) && !seenFavs.has(favId)) {
        seenFavs.add(favId);
        favoriteIds.push(favId);
      }
    }
    return { presets, favoriteIds };
  } catch {
    return emptyState();
  }
}

function persistState(state: GroundReflectionPresetState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(GROUND_REFLECTION_PRESETS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / security errors in restricted environments
  }
}

let storeState: GroundReflectionPresetState = loadStateFromStorage();
let clipboardState: GroundReflectionClipboard | null = null;
const storeListeners = new Set<() => void>();
const clipboardListeners = new Set<() => void>();

function emitStoreChange(): void {
  for (const listener of storeListeners) {
    listener();
  }
}

function emitClipboardChange(): void {
  for (const listener of clipboardListeners) {
    listener();
  }
}

function buildUniqueRename(baseName: string, existingKeys: ReadonlySet<string>): string {
  for (let i = 2; i < 1000; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${baseName.slice(0, Math.max(1, MAX_GROUND_REFLECTION_NAME_LEN - suffix.length))}${suffix}`;
    if (
      !isReservedGroundReflectionPresetName(candidate) &&
      !existingKeys.has(normalizeKey(candidate))
    ) {
      return candidate;
    }
  }
  return `${baseName.slice(0, MAX_GROUND_REFLECTION_NAME_LEN - 4)} (x)`;
}

export function listFilteredGroundReflectionPresets(
  state: GroundReflectionPresetState,
  query: string,
  favoritesOnly: boolean,
): GroundReflectionCustomPreset[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLowerCase();
  return state.presets
    .filter((preset) => {
      if (favoritesOnly && !favSet.has(preset.id)) return false;
      if (q.length === 0) return true;
      return preset.name.toLowerCase().includes(q) || preset.note.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const aFav = favSet.has(a.id) ? 0 : 1;
      const bFav = favSet.has(b.id) ? 0 : 1;
      if (aFav !== bFav) return aFav - bFav;
      return b.createdAt - a.createdAt;
    });
}

export const groundReflectionPresetActions = {
  getState(): GroundReflectionPresetState {
    return storeState;
  },

  savePreset(
    rawName: string,
    rawNote: string,
    config: GroundReflectionConfig,
  ): GroundReflectionPresetMutationResult {
    const name = sanitizeName(rawName);
    if (name.length === 0) {
      return { ok: false, message: "レシピ名を入力してください。" };
    }
    if (isReservedGroundReflectionPresetName(name)) {
      return {
        ok: false,
        message: `「${name}」は標準見本の予約名のため使用できません。`,
      };
    }
    if (storeState.presets.length >= MAX_GROUND_REFLECTION_PRESETS) {
      return {
        ok: false,
        message: `自作レシピは最大 ${MAX_GROUND_REFLECTION_PRESETS} 件まで保存できます。`,
      };
    }
    const key = normalizeKey(name);
    if (storeState.presets.some((item) => normalizeKey(item.name) === key)) {
      return {
        ok: false,
        message: `「${name}」は既に登録されています。別の名前を指定してください。`,
      };
    }

    const preset: GroundReflectionCustomPreset = {
      id: generatePresetId(),
      name,
      note: sanitizeNote(rawNote),
      values: extractGroundReflectionValues(config),
      createdAt: Date.now(),
    };
    storeState = {
      presets: [preset, ...storeState.presets],
      favoriteIds: storeState.favoriteIds,
    };
    persistState(storeState);
    emitStoreChange();
    return {
      ok: true,
      preset,
      message: `スタジオレシピ「${preset.name}」を保存しました。`,
    };
  },

  toggleFavorite(presetId: string): boolean {
    if (!storeState.presets.some((item) => item.id === presetId)) return false;
    const isFav = storeState.favoriteIds.includes(presetId);
    const favoriteIds = isFav
      ? storeState.favoriteIds.filter((id) => id !== presetId)
      : [...storeState.favoriteIds, presetId];
    storeState = {
      presets: storeState.presets,
      favoriteIds,
    };
    persistState(storeState);
    emitStoreChange();
    return !isFav;
  },

  deletePreset(presetId: string): GroundReflectionPresetMutationResult {
    const target = storeState.presets.find((item) => item.id === presetId);
    if (!target) {
      return { ok: false, message: "指定されたレシピが見つかりません。" };
    }
    storeState = {
      presets: storeState.presets.filter((item) => item.id !== presetId),
      favoriteIds: storeState.favoriteIds.filter((id) => id !== presetId),
    };
    persistState(storeState);
    emitStoreChange();
    return {
      ok: true,
      preset: target,
      message: `スタジオレシピ「${target.name}」を削除しました。`,
    };
  },

  copyToClipboard(config: GroundReflectionConfig): { ok: true; message: string } {
    clipboardState = {
      values: extractGroundReflectionValues(config),
      copiedAt: Date.now(),
    };
    emitClipboardChange();
    return { ok: true, message: "接地影・床反射の全 14 項目をコピーしました。" };
  },

  getClipboard(): GroundReflectionClipboard | null {
    return clipboardState;
  },

  clearClipboard(): void {
    clipboardState = null;
    emitClipboardChange();
  },

  exportJson(): GroundReflectionPackExportResult {
    if (storeState.presets.length === 0) {
      return { ok: false, message: "書き出す自作スタジオレシピがありません。" };
    }
    const favSet = new Set(storeState.favoriteIds);
    const payload = {
      schema: GROUND_REFLECTION_PACK_SCHEMA,
      version: GROUND_REFLECTION_PACK_VERSION,
      presets: storeState.presets.map((preset) => ({
        name: preset.name,
        note: preset.note,
        favorite: favSet.has(preset.id),
        values: {
          shadowEnabled: preset.values.shadowEnabled,
          shadowOpacity: preset.values.shadowOpacity,
          shadowSkewDeg: preset.values.shadowSkewDeg,
          shadowScaleY: preset.values.shadowScaleY,
          shadowBlurPx: preset.values.shadowBlurPx,
          contactTightness: preset.values.contactTightness,
          shadowColorHex: preset.values.shadowColorHex,
          groundOffsetPx: preset.values.groundOffsetPx,
          reflectionEnabled: preset.values.reflectionEnabled,
          reflectionOpacity: preset.values.reflectionOpacity,
          reflectionHeightRatio: preset.values.reflectionHeightRatio,
          reflectionFadeCurve: preset.values.reflectionFadeCurve,
          reflectionBlurPx: preset.values.reflectionBlurPx,
          reflectionGapPx: preset.values.reflectionGapPx,
        },
      })),
    };
    return {
      ok: true,
      json: JSON.stringify(payload, null, 2),
      count: storeState.presets.length,
      message: `自作スタジオレシピ ${storeState.presets.length} 件を書き出しました。`,
    };
  },

  importJson(
    rawText: string,
    policy: GroundReflectionConflictPolicy = "skip",
  ): GroundReflectionPackImportResult {
    const trimmed = rawText.trim();
    if (trimmed.length === 0) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 0,
        message: "取り込む共有データを入力してください。",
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
        invalid: 1,
        message: "共有データの形式を読み取れませんでした。",
      };
    }

    if (typeof parsed !== "object" || parsed === null) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 1,
        message: "共有データの構造が正しくありません。",
      };
    }

    const root = parsed as Record<string, unknown>;
    if (root.schema !== undefined && root.schema !== GROUND_REFLECTION_PACK_SCHEMA) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 1,
        message: "この形式の共有データには対応していません。",
      };
    }

    if (!Array.isArray(root.presets)) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 1,
        message: "レシピ一覧が見つかりませんでした。",
      };
    }

    let nextPresets = storeState.presets.slice();
    const nextFavIds = storeState.favoriteIds.slice();
    const favSet = new Set(nextFavIds);
    const existingKeys = new Set(nextPresets.map((p) => normalizeKey(p.name)));

    let added = 0;
    let overwritten = 0;
    let skipped = 0;
    let clamped = 0;
    let invalid = 0;
    const now = Date.now();

    for (const rawEntry of root.presets) {
      if (typeof rawEntry !== "object" || rawEntry === null) {
        invalid += 1;
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.name !== "string") {
        invalid += 1;
        continue;
      }
      const name = sanitizeName(entry.name);
      if (name.length === 0 || isReservedGroundReflectionPresetName(name)) {
        invalid += 1;
        continue;
      }

      const key = normalizeKey(name);
      const existingIdx = nextPresets.findIndex((p) => normalizeKey(p.name) === key);
      if (existingIdx >= 0 && policy === "skip") {
        skipped += 1;
        continue;
      }

      const sanitized = sanitizeGroundReflectionValues(entry.values);
      if (!sanitized) {
        invalid += 1;
        continue;
      }

      const note = typeof entry.note === "string" ? sanitizeNote(entry.note) : "";
      clamped += sanitized.clampedCount;

      if (existingIdx >= 0 && policy === "overwrite") {
        const current = nextPresets[existingIdx];
        nextPresets[existingIdx] = {
          id: current.id,
          name: current.name,
          note,
          values: sanitized.values,
          createdAt: current.createdAt,
        };
        overwritten += 1;
        continue;
      }

      if (nextPresets.length >= MAX_GROUND_REFLECTION_PRESETS) {
        skipped += 1;
        continue;
      }

      const finalName =
        existingIdx >= 0 && policy === "rename" ? buildUniqueRename(name, existingKeys) : name;
      existingKeys.add(normalizeKey(finalName));
      const newPreset: GroundReflectionCustomPreset = {
        id: generatePresetId(),
        name: finalName,
        note,
        values: sanitized.values,
        createdAt: now + added,
      };
      nextPresets = [newPreset, ...nextPresets];
      if (entry.favorite === true && !favSet.has(newPreset.id)) {
        favSet.add(newPreset.id);
        nextFavIds.push(newPreset.id);
      }
      added += 1;
    }

    if (added > 0 || overwritten > 0) {
      storeState = {
        presets: nextPresets,
        favoriteIds: nextFavIds,
      };
      persistState(storeState);
      emitStoreChange();
    }

    return {
      ok: true,
      added,
      overwritten,
      skipped,
      clamped,
      invalid,
      message: `取り込み完了: 追加 ${added}件・上書き ${overwritten}件・スキップ ${skipped}件・補正 ${clamped}件・無効 ${invalid}件`,
    };
  },

  reloadFromStorageForTesting(): void {
    storeState = loadStateFromStorage();
    emitStoreChange();
  },

  resetForTesting(): void {
    storeState = emptyState();
    clipboardState = null;
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem(GROUND_REFLECTION_PRESETS_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    emitStoreChange();
    emitClipboardChange();
  },
};

export function useGroundReflectionPresetState(): GroundReflectionPresetState {
  return useSyncExternalStore(
    (listener) => {
      storeListeners.add(listener);
      return () => {
        storeListeners.delete(listener);
      };
    },
    () => storeState,
    () => storeState,
  );
}

export function useGroundReflectionClipboard(): GroundReflectionClipboard | null {
  return useSyncExternalStore(
    (listener) => {
      clipboardListeners.add(listener);
      return () => {
        clipboardListeners.delete(listener);
      };
    },
    () => clipboardState,
    () => clipboardState,
  );
}
