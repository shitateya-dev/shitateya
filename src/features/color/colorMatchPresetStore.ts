import type {
  ColorMatchWipeConfig,
  ReferenceShotProfile,
  WhiteBalanceMode,
} from "./ColorMatchWipePanel";
import {
  type ColorStatsLab,
  createNeutralWhiteBalanceSolution,
  type WhiteBalanceSolution,
} from "./colorMatchEngine";

export const COLOR_MATCH_PRESET_STORAGE_KEY = "shitateya.color.matchPresets.v1";
export const COLOR_MATCH_PACK_SCHEMA = "shitateya.colorMatchPresets.v1";
export const COLOR_MATCH_UNDO_LIMIT = 50;

export const BUILTIN_COLOR_MATCH_LABELS: readonly string[] = [
  "昼光ニュートラル",
  "夕景ウォーム",
  "夜景クール",
  "スタジオ硬調",
];

const RESERVED_LABEL_SET = new Set(BUILTIN_COLOR_MATCH_LABELS.map((l) => l.trim().toLowerCase()));
const INTERNAL_ID_PREFIX = "cmp_";
const MAX_PRESET_NAME_LEN = 48;
const MAX_PRESET_NOTE_LEN = 120;
const MAX_REF_LABEL_LEN = 64;
const MIN_CHANNEL_GAIN = 0.2;
const MAX_CHANNEL_GAIN = 6.0;

/** Reference shot metadata persisted without internal ID or raw RGBA frame buffer. */
export interface SavedReferenceShotProfile {
  readonly label: string;
  readonly source: "capture" | "upload" | "preset";
  readonly stats: ColorStatsLab;
}

/**
 * Core color-match parameters excluding split-screen wipe display state
 * (`wipeEnabled`, `wipePositionPct`, `wipeOrientation`, `wipeCompareMode`)
 * and excluding bulky raw pixel buffers (`previewRgba`).
 */
export interface ColorMatchCoreSettings {
  readonly whiteBalance: WhiteBalanceSolution;
  readonly whiteBalanceStrength: number;
  readonly whitePointRgb: readonly [number, number, number];
  readonly whiteBalanceMode: WhiteBalanceMode;
  readonly referenceShot: SavedReferenceShotProfile | null;
  readonly matchStrength: number;
}

export interface ColorMatchPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly settings: ColorMatchCoreSettings;
  readonly updatedAt: string;
}

export interface ColorMatchPresetStoreState {
  readonly presets: readonly ColorMatchPreset[];
  readonly favoriteIds: readonly string[];
}

export type ColorMatchImportDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface ColorMatchImportResult {
  readonly nextState: ColorMatchPresetStoreState;
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly adjustedCount: number;
  readonly summary: string;
  readonly error: string | null;
}

export interface ColorMatchSaveResult {
  readonly nextState: ColorMatchPresetStoreState;
  readonly savedPreset: ColorMatchPreset | null;
  readonly updatedExisting: boolean;
  readonly error: string | null;
}

export interface ColorMatchExportResult {
  readonly json: string | null;
  readonly count: number;
  readonly error: string | null;
}

interface ExportedColorMatchPresetEntry {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
  readonly settings: ColorMatchCoreSettings;
}

interface ColorMatchPackPayload {
  readonly schema: typeof COLOR_MATCH_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly presets: readonly ExportedColorMatchPresetEntry[];
}

let sharedClipboard: ColorMatchCoreSettings | null = null;
let idCounter = 0;

function nextInternalId(): string {
  idCounter += 1;
  return `${INTERNAL_ID_PREFIX}${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

export function stripControlChars(input: unknown, maxLen: number): string {
  if (typeof input !== "string") return "";
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    }
  }
  return out.trim().slice(0, maxLen);
}

function isReservedBuiltinName(name: string): boolean {
  return RESERVED_LABEL_SET.has(name.trim().toLowerCase());
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clampFinite(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  decimals: number,
): { value: number; adjusted: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { value: fallback, adjusted: value !== undefined };
  }
  const clamped = Math.max(min, Math.min(max, value));
  const rounded = roundTo(clamped, decimals);
  return { value: rounded, adjusted: clamped !== value };
}

function normalizeWbMode(raw: unknown): { mode: WhiteBalanceMode; adjusted: boolean } {
  if (raw === "none" || raw === "gray-world" || raw === "white-point") {
    return { mode: raw, adjusted: false };
  }
  return { mode: "none", adjusted: raw !== undefined };
}

function normalizeRefSource(raw: unknown): {
  source: "capture" | "upload" | "preset";
  adjusted: boolean;
} {
  if (raw === "capture" || raw === "upload" || raw === "preset") {
    return { source: raw, adjusted: false };
  }
  return { source: "capture", adjusted: raw !== undefined };
}

export function createDefaultCoreSettings(): ColorMatchCoreSettings {
  return {
    whiteBalance: createNeutralWhiteBalanceSolution(),
    whiteBalanceStrength: 1,
    whitePointRgb: [255, 255, 255],
    whiteBalanceMode: "none",
    referenceShot: null,
    matchStrength: 1,
  };
}

export function cloneCoreSettings(settings: ColorMatchCoreSettings): ColorMatchCoreSettings {
  return {
    whiteBalance: {
      rGain: settings.whiteBalance.rGain,
      gGain: settings.whiteBalance.gGain,
      bGain: settings.whiteBalance.bGain,
      temperatureDelta: settings.whiteBalance.temperatureDelta,
      tintDelta: settings.whiteBalance.tintDelta,
    },
    whiteBalanceStrength: settings.whiteBalanceStrength,
    whitePointRgb: [
      settings.whitePointRgb[0],
      settings.whitePointRgb[1],
      settings.whitePointRgb[2],
    ],
    whiteBalanceMode: settings.whiteBalanceMode,
    referenceShot: settings.referenceShot
      ? {
          label: settings.referenceShot.label,
          source: settings.referenceShot.source,
          stats: {
            meanL: settings.referenceShot.stats.meanL,
            stdL: settings.referenceShot.stats.stdL,
            meanA: settings.referenceShot.stats.meanA,
            stdA: settings.referenceShot.stats.stdA,
            meanB: settings.referenceShot.stats.meanB,
            stdB: settings.referenceShot.stats.stdB,
          },
        }
      : null,
    matchStrength: settings.matchStrength,
  };
}

export function extractCoreSettings(config: ColorMatchWipeConfig): ColorMatchCoreSettings {
  return cloneCoreSettings({
    whiteBalance: config.whiteBalance,
    whiteBalanceStrength: config.whiteBalanceStrength,
    whitePointRgb: config.whitePointRgb,
    whiteBalanceMode: config.whiteBalanceMode,
    referenceShot: config.referenceShot
      ? {
          label: stripControlChars(config.referenceShot.label, MAX_REF_LABEL_LEN) || "基準カット",
          source: config.referenceShot.source,
          stats: config.referenceShot.stats,
        }
      : null,
    matchStrength: config.matchStrength,
  });
}

export function mergeCoreSettingsWithWipe(
  core: ColorMatchCoreSettings,
  currentConfig: ColorMatchWipeConfig,
  builtinReferences: readonly ReferenceShotProfile[] = [],
): ColorMatchWipeConfig {
  let nextReference: ReferenceShotProfile | null = null;
  if (core.referenceShot) {
    const matchedBuiltin =
      core.referenceShot.source === "preset"
        ? builtinReferences.find((b) => b.label === core.referenceShot?.label)
        : undefined;
    if (matchedBuiltin) {
      nextReference = {
        ...matchedBuiltin,
        stats: { ...core.referenceShot.stats },
      };
    } else {
      const keepExistingPreview =
        currentConfig.referenceShot &&
        currentConfig.referenceShot.label === core.referenceShot.label &&
        currentConfig.referenceShot.source === core.referenceShot.source &&
        Math.abs(currentConfig.referenceShot.stats.meanL - core.referenceShot.stats.meanL) < 0.05 &&
        Math.abs(currentConfig.referenceShot.stats.meanA - core.referenceShot.stats.meanA) < 0.05 &&
        Math.abs(currentConfig.referenceShot.stats.meanB - core.referenceShot.stats.meanB) < 0.05;
      nextReference = {
        id:
          keepExistingPreview && currentConfig.referenceShot
            ? currentConfig.referenceShot.id
            : `saved-${core.referenceShot.source}-${Math.round(core.referenceShot.stats.meanL * 10)}`,
        label: core.referenceShot.label,
        source: core.referenceShot.source,
        stats: { ...core.referenceShot.stats },
        previewRgba: keepExistingPreview ? currentConfig.referenceShot?.previewRgba : undefined,
      };
    }
  }

  return {
    whiteBalance: { ...core.whiteBalance },
    whiteBalanceStrength: core.whiteBalanceStrength,
    whitePointRgb: [core.whitePointRgb[0], core.whitePointRgb[1], core.whitePointRgb[2]],
    whiteBalanceMode: core.whiteBalanceMode,
    referenceShot: nextReference,
    matchStrength: core.matchStrength,
    wipeEnabled: currentConfig.wipeEnabled,
    wipePositionPct: currentConfig.wipePositionPct,
    wipeOrientation: currentConfig.wipeOrientation,
    wipeCompareMode:
      currentConfig.wipeCompareMode === "reference-current" && !nextReference
        ? "before-after"
        : currentConfig.wipeCompareMode,
  };
}

export function sanitizeCoreSettingsWithStats(raw: unknown): {
  settings: ColorMatchCoreSettings;
  adjustedCount: number;
} {
  let adjustedCount = 0;
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const wbRaw =
    obj.whiteBalance && typeof obj.whiteBalance === "object" && !Array.isArray(obj.whiteBalance)
      ? (obj.whiteBalance as Record<string, unknown>)
      : {};

  const rGain = clampFinite(wbRaw.rGain, MIN_CHANNEL_GAIN, MAX_CHANNEL_GAIN, 1, 4);
  const gGain = clampFinite(wbRaw.gGain, MIN_CHANNEL_GAIN, MAX_CHANNEL_GAIN, 1, 4);
  const bGain = clampFinite(wbRaw.bGain, MIN_CHANNEL_GAIN, MAX_CHANNEL_GAIN, 1, 4);
  const temp = clampFinite(wbRaw.temperatureDelta, -100, 100, 0, 1);
  const tint = clampFinite(wbRaw.tintDelta, -100, 100, 0, 1);
  const wbStrength = clampFinite(obj.whiteBalanceStrength, 0, 1, 1, 2);
  const matchStrength = clampFinite(obj.matchStrength, 0, 1, 1, 2);
  const wbMode = normalizeWbMode(obj.whiteBalanceMode);

  for (const res of [rGain, gGain, bGain, temp, tint, wbStrength, matchStrength]) {
    if (res.adjusted) adjustedCount += 1;
  }
  if (wbMode.adjusted) adjustedCount += 1;

  const rgbArr = Array.isArray(obj.whitePointRgb) ? obj.whitePointRgb : [];
  const rgb0 = clampFinite(rgbArr[0], 0, 255, 255, 0);
  const rgb1 = clampFinite(rgbArr[1], 0, 255, 255, 0);
  const rgb2 = clampFinite(rgbArr[2], 0, 255, 255, 0);
  for (const res of [rgb0, rgb1, rgb2]) {
    if (res.adjusted) adjustedCount += 1;
  }

  let referenceShot: SavedReferenceShotProfile | null = null;
  if (
    obj.referenceShot &&
    typeof obj.referenceShot === "object" &&
    !Array.isArray(obj.referenceShot)
  ) {
    const refObj = obj.referenceShot as Record<string, unknown>;
    const statsObj =
      refObj.stats && typeof refObj.stats === "object" && !Array.isArray(refObj.stats)
        ? (refObj.stats as Record<string, unknown>)
        : {};
    const meanL = clampFinite(statsObj.meanL, 0, 100, 50, 2);
    const stdL = clampFinite(statsObj.stdL, 0, 100, 15, 2);
    const meanA = clampFinite(statsObj.meanA, -128, 128, 0, 2);
    const stdA = clampFinite(statsObj.stdA, 0, 128, 10, 2);
    const meanB = clampFinite(statsObj.meanB, -128, 128, 0, 2);
    const stdB = clampFinite(statsObj.stdB, 0, 128, 10, 2);
    const src = normalizeRefSource(refObj.source);
    const cleanedLabel = stripControlChars(refObj.label, MAX_REF_LABEL_LEN) || "基準カット";
    if (typeof refObj.label === "string" && cleanedLabel !== refObj.label.trim()) {
      adjustedCount += 1;
    }
    for (const res of [meanL, stdL, meanA, stdA, meanB, stdB]) {
      if (res.adjusted) adjustedCount += 1;
    }
    if (src.adjusted) adjustedCount += 1;

    referenceShot = {
      label: cleanedLabel,
      source: src.source,
      stats: {
        meanL: meanL.value,
        stdL: stdL.value,
        meanA: meanA.value,
        stdA: stdA.value,
        meanB: meanB.value,
        stdB: stdB.value,
      },
    };
  }

  return {
    settings: {
      whiteBalance: {
        rGain: rGain.value,
        gGain: gGain.value,
        bGain: bGain.value,
        temperatureDelta: temp.value,
        tintDelta: tint.value,
      },
      whiteBalanceStrength: wbStrength.value,
      whitePointRgb: [rgb0.value, rgb1.value, rgb2.value],
      whiteBalanceMode: wbMode.mode,
      referenceShot,
      matchStrength: matchStrength.value,
    },
    adjustedCount,
  };
}

function statsEqual(a: ColorStatsLab, b: ColorStatsLab): boolean {
  return (
    Math.abs(a.meanL - b.meanL) < 0.01 &&
    Math.abs(a.stdL - b.stdL) < 0.01 &&
    Math.abs(a.meanA - b.meanA) < 0.01 &&
    Math.abs(a.stdA - b.stdA) < 0.01 &&
    Math.abs(a.meanB - b.meanB) < 0.01 &&
    Math.abs(a.stdB - b.stdB) < 0.01
  );
}

export function areCoreSettingsEqual(
  a: ColorMatchCoreSettings,
  b: ColorMatchCoreSettings,
): boolean {
  return countCoreSettingsDiff(a, b) === 0;
}

export function countCoreSettingsDiff(
  a: ColorMatchCoreSettings,
  b: ColorMatchCoreSettings,
): number {
  let diff = 0;
  if (a.whiteBalanceMode !== b.whiteBalanceMode) diff += 1;
  if (Math.abs(a.whiteBalance.rGain - b.whiteBalance.rGain) >= 0.001) diff += 1;
  if (Math.abs(a.whiteBalance.gGain - b.whiteBalance.gGain) >= 0.001) diff += 1;
  if (Math.abs(a.whiteBalance.bGain - b.whiteBalance.bGain) >= 0.001) diff += 1;
  if (Math.abs(a.whiteBalance.temperatureDelta - b.whiteBalance.temperatureDelta) >= 0.1) {
    diff += 1;
  }
  if (Math.abs(a.whiteBalance.tintDelta - b.whiteBalance.tintDelta) >= 0.1) diff += 1;
  if (Math.abs(a.whiteBalanceStrength - b.whiteBalanceStrength) >= 0.005) diff += 1;
  if (a.whitePointRgb[0] !== b.whitePointRgb[0]) diff += 1;
  if (a.whitePointRgb[1] !== b.whitePointRgb[1]) diff += 1;
  if (a.whitePointRgb[2] !== b.whitePointRgb[2]) diff += 1;
  if (Math.abs(a.matchStrength - b.matchStrength) >= 0.005) diff += 1;

  if ((a.referenceShot === null) !== (b.referenceShot === null)) {
    diff += 1;
  } else if (a.referenceShot && b.referenceShot) {
    if (
      a.referenceShot.label !== b.referenceShot.label ||
      a.referenceShot.source !== b.referenceShot.source ||
      !statsEqual(a.referenceShot.stats, b.referenceShot.stats)
    ) {
      diff += 1;
    }
  }
  return diff;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function createEmptyColorMatchPresetStore(): ColorMatchPresetStoreState {
  return { presets: [], favoriteIds: [] };
}

export function loadColorMatchPresets(): ColorMatchPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return createEmptyColorMatchPresetStore();
  try {
    const rawText = storage.getItem(COLOR_MATCH_PRESET_STORAGE_KEY);
    if (!rawText) return createEmptyColorMatchPresetStore();
    const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.presets)) {
      return createEmptyColorMatchPresetStore();
    }
    const validPresets: ColorMatchPreset[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (const item of parsed.presets) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = stripControlChars(entry.name, MAX_PRESET_NAME_LEN);
      if (!name || isReservedBuiltinName(name)) continue;
      const lowerName = name.toLowerCase();
      if (seenNames.has(lowerName)) continue;
      const rawId =
        typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : nextInternalId();
      const id = seenIds.has(rawId) ? nextInternalId() : rawId;
      seenIds.add(id);
      seenNames.add(lowerName);
      const { settings } = sanitizeCoreSettingsWithStats(entry.settings);
      validPresets.push({
        id,
        name,
        note: stripControlChars(entry.note, MAX_PRESET_NOTE_LEN),
        settings,
        updatedAt:
          typeof entry.updatedAt === "string" && entry.updatedAt
            ? entry.updatedAt
            : new Date().toISOString(),
      });
    }
    const rawFavs = Array.isArray(parsed.favoriteIds) ? parsed.favoriteIds : [];
    const favoriteIds = Array.from(
      new Set(rawFavs.filter((fid): fid is string => typeof fid === "string" && seenIds.has(fid))),
    );
    return { presets: validPresets, favoriteIds };
  } catch {
    return createEmptyColorMatchPresetStore();
  }
}

export function persistColorMatchPresets(state: ColorMatchPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const validIds = new Set(state.presets.map((p) => p.id));
    const cleanState: ColorMatchPresetStoreState = {
      presets: state.presets.map((p) => ({
        id: p.id,
        name: p.name,
        note: p.note,
        settings: cloneCoreSettings(p.settings),
        updatedAt: p.updatedAt,
      })),
      favoriteIds: state.favoriteIds.filter((id) => validIds.has(id)),
    };
    storage.setItem(COLOR_MATCH_PRESET_STORAGE_KEY, JSON.stringify(cleanState));
  } catch {
    // Ignore storage quota / privacy mode write errors gracefully
  }
}

export function saveColorMatchPreset(
  state: ColorMatchPresetStoreState,
  input: { name: string; note: string; settings: ColorMatchCoreSettings },
): ColorMatchSaveResult {
  const name = stripControlChars(input.name, MAX_PRESET_NAME_LEN);
  if (!name) {
    return {
      nextState: state,
      savedPreset: null,
      updatedExisting: false,
      error: "保存する設定名を入力してください。",
    };
  }
  if (isReservedBuiltinName(name)) {
    return {
      nextState: state,
      savedPreset: null,
      updatedExisting: false,
      error: "標準の4種の見本名は予約されているため上書きできません。",
    };
  }
  const note = stripControlChars(input.note, MAX_PRESET_NOTE_LEN);
  const { settings } = sanitizeCoreSettingsWithStats(input.settings);
  const nowIso = new Date().toISOString();
  const existingIdx = state.presets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());

  if (existingIdx >= 0) {
    const existing = state.presets[existingIdx];
    const updated: ColorMatchPreset = {
      ...existing,
      name,
      note,
      settings,
      updatedAt: nowIso,
    };
    const nextPresets = state.presets.slice();
    nextPresets[existingIdx] = updated;
    const nextState: ColorMatchPresetStoreState = {
      presets: nextPresets,
      favoriteIds: state.favoriteIds,
    };
    persistColorMatchPresets(nextState);
    return { nextState, savedPreset: updated, updatedExisting: true, error: null };
  }

  const created: ColorMatchPreset = {
    id: nextInternalId(),
    name,
    note,
    settings,
    updatedAt: nowIso,
  };
  const nextState: ColorMatchPresetStoreState = {
    presets: [created, ...state.presets],
    favoriteIds: state.favoriteIds,
  };
  persistColorMatchPresets(nextState);
  return { nextState, savedPreset: created, updatedExisting: false, error: null };
}

export function toggleColorMatchFavorite(
  state: ColorMatchPresetStoreState,
  presetId: string,
): ColorMatchPresetStoreState {
  const exists = state.presets.some((p) => p.id === presetId);
  if (!exists) return state;
  const isFav = state.favoriteIds.includes(presetId);
  const nextFavs = isFav
    ? state.favoriteIds.filter((id) => id !== presetId)
    : [...state.favoriteIds, presetId];
  const nextState: ColorMatchPresetStoreState = {
    presets: state.presets,
    favoriteIds: nextFavs,
  };
  persistColorMatchPresets(nextState);
  return nextState;
}

export function deleteColorMatchPreset(
  state: ColorMatchPresetStoreState,
  presetId: string,
): ColorMatchPresetStoreState {
  const target = state.presets.find((p) => p.id === presetId);
  if (!target || isReservedBuiltinName(target.name)) return state;
  const nextState: ColorMatchPresetStoreState = {
    presets: state.presets.filter((p) => p.id !== presetId),
    favoriteIds: state.favoriteIds.filter((id) => id !== presetId),
  };
  persistColorMatchPresets(nextState);
  return nextState;
}

export function filterColorMatchPresets(
  state: ColorMatchPresetStoreState,
  query: string,
  favoritesOnly: boolean,
): readonly ColorMatchPreset[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLowerCase();

  const filtered = state.presets.filter((preset) => {
    if (favoritesOnly && !favSet.has(preset.id)) return false;
    if (!q) return true;
    return preset.name.toLowerCase().includes(q) || preset.note.toLowerCase().includes(q);
  });

  return filtered.sort((a, b) => {
    const favA = favSet.has(a.id) ? 0 : 1;
    const favB = favSet.has(b.id) ? 0 : 1;
    if (favA !== favB) return favA - favB;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function copyColorMatchSettingsToClipboard(
  settings: ColorMatchCoreSettings,
): ColorMatchCoreSettings {
  const cloned = cloneCoreSettings(settings);
  sharedClipboard = cloned;
  return cloned;
}

export function readColorMatchSettingsFromClipboard(): ColorMatchCoreSettings | null {
  return sharedClipboard ? cloneCoreSettings(sharedClipboard) : null;
}

export function clearColorMatchClipboard(): void {
  sharedClipboard = null;
}

export function exportColorMatchPackJson(
  state: ColorMatchPresetStoreState,
): ColorMatchExportResult {
  if (state.presets.length === 0) {
    return {
      json: null,
      count: 0,
      error: "書き出せる自作色合わせ設定がありません。",
    };
  }
  const favSet = new Set(state.favoriteIds);
  const payload: ColorMatchPackPayload = {
    schema: COLOR_MATCH_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    presets: state.presets.map((preset) => ({
      name: preset.name,
      note: preset.note,
      favorite: favSet.has(preset.id),
      updatedAt: preset.updatedAt,
      settings: cloneCoreSettings(preset.settings),
    })),
  };
  return {
    json: JSON.stringify(payload, null, 2),
    count: payload.presets.length,
    error: null,
  };
}

function makeUniquePresetName(baseName: string, usedLowerNames: Set<string>): string {
  const cleanBase = baseName.slice(0, MAX_PRESET_NAME_LEN - 6).trim() || "設定";
  let n = 2;
  while (n < 1000) {
    const candidate = `${cleanBase} (${n})`.slice(0, MAX_PRESET_NAME_LEN);
    if (!usedLowerNames.has(candidate.toLowerCase()) && !isReservedBuiltinName(candidate)) {
      return candidate;
    }
    n += 1;
  }
  return `${cleanBase} (${Date.now().toString(36).slice(-3)})`;
}

export function importColorMatchPackJson(
  state: ColorMatchPresetStoreState,
  jsonText: string,
  policy: ColorMatchImportDuplicatePolicy,
): ColorMatchImportResult {
  const trimmed = jsonText.trim();
  if (!trimmed) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "取り込む共有 JSON を入力してください。",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "JSON の形式が壊れているため取り込めませんでした。",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "共有パックの構造が正しくありません。",
    };
  }

  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== COLOR_MATCH_PACK_SCHEMA) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "対応していない共有パック形式です。",
    };
  }

  if (!Array.isArray(pack.presets) || pack.presets.length === 0) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "取り込める色合わせ設定が含まれていません。",
    };
  }

  const nextPresets = state.presets.slice();
  const nextFavoriteSet = new Set(state.favoriteIds);
  const usedLowerNames = new Set(nextPresets.map((p) => p.name.toLowerCase()));

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let adjustedCount = 0;

  for (const rawItem of pack.presets) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = stripControlChars(item.name, MAX_PRESET_NAME_LEN);
    if (!rawName) {
      skippedCount += 1;
      continue;
    }
    if (typeof item.name === "string" && rawName !== item.name.trim()) {
      adjustedCount += 1;
    }

    const note = stripControlChars(item.note, MAX_PRESET_NOTE_LEN);
    if (typeof item.note === "string" && note !== item.note.trim()) {
      adjustedCount += 1;
    }

    const sanitized = sanitizeCoreSettingsWithStats(item.settings);
    adjustedCount += sanitized.adjustedCount;
    const isIncomingFavorite = item.favorite === true;
    const updatedAt =
      typeof item.updatedAt === "string" && item.updatedAt
        ? item.updatedAt
        : new Date().toISOString();

    if (isReservedBuiltinName(rawName)) {
      if (policy === "rename") {
        const uniqueName = makeUniquePresetName(rawName, usedLowerNames);
        const created: ColorMatchPreset = {
          id: nextInternalId(),
          name: uniqueName,
          note,
          settings: sanitized.settings,
          updatedAt,
        };
        nextPresets.unshift(created);
        usedLowerNames.add(uniqueName.toLowerCase());
        if (isIncomingFavorite) nextFavoriteSet.add(created.id);
        renamedCount += 1;
      } else {
        skippedCount += 1;
      }
      continue;
    }

    const existingIdx = nextPresets.findIndex(
      (p) => p.name.toLowerCase() === rawName.toLowerCase(),
    );
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextPresets[existingIdx];
        // Preserve existing internal ID and favorite flag on overwrite
        nextPresets[existingIdx] = {
          ...existing,
          name: rawName,
          note,
          settings: sanitized.settings,
          updatedAt,
        };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = makeUniquePresetName(rawName, usedLowerNames);
      const created: ColorMatchPreset = {
        id: nextInternalId(),
        name: uniqueName,
        note,
        settings: sanitized.settings,
        updatedAt,
      };
      nextPresets.unshift(created);
      usedLowerNames.add(uniqueName.toLowerCase());
      if (isIncomingFavorite) nextFavoriteSet.add(created.id);
      renamedCount += 1;
      continue;
    }

    const created: ColorMatchPreset = {
      id: nextInternalId(),
      name: rawName,
      note,
      settings: sanitized.settings,
      updatedAt,
    };
    nextPresets.unshift(created);
    usedLowerNames.add(rawName.toLowerCase());
    if (isIncomingFavorite) nextFavoriteSet.add(created.id);
    addedCount += 1;
  }

  const nextState: ColorMatchPresetStoreState = {
    presets: nextPresets,
    favoriteIds: Array.from(nextFavoriteSet),
  };
  persistColorMatchPresets(nextState);

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名追加 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (adjustedCount > 0) parts.push(`値補正 ${adjustedCount}箇所`);
  const summary = parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み対象なし";

  return {
    nextState,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    adjustedCount,
    summary,
    error: null,
  };
}
