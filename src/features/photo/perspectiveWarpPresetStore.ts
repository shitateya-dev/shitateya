import { useSyncExternalStore } from "react";
import {
  clampPerspectiveCornerCoord,
  clampPerspectiveKeystone,
  clonePerspectiveCorners,
  PERSPECTIVE_CORNER_MAX,
  PERSPECTIVE_CORNER_MIN,
  PERSPECTIVE_KEYSTONE_MAX,
  PERSPECTIVE_KEYSTONE_MIN,
  PERSPECTIVE_WARP_PRESETS,
  type PerspectiveInterpolationMode,
  type PerspectiveQuadCorners,
  type PerspectiveWarpConfig,
  type PerspectiveWarpPresetId,
} from "./perspectiveWarpEngine";

export const PERSPECTIVE_WARP_PRESETS_STORAGE_KEY = "shitateya.photo.perspectiveWarpPresets.v1";
export const PERSPECTIVE_WARP_PACK_SCHEMA = "shitateya.perspective-warp-presets";
export const PERSPECTIVE_WARP_PACK_VERSION = 1;
export const MAX_PERSPECTIVE_WARP_PRESETS = 100;
export const MAX_PERSPECTIVE_WARP_NAME_LEN = 48;
export const MAX_PERSPECTIVE_WARP_NOTE_LEN = 120;
export const MAX_PERSPECTIVE_WARP_UNDO_HISTORY = 50;

export type PerspectiveWarpConflictPolicy = "skip" | "overwrite" | "rename";

export interface PerspectiveWarpValues {
  readonly corners: PerspectiveQuadCorners;
  readonly verticalKeystone: number;
  readonly horizontalKeystone: number;
  readonly interpolation: PerspectiveInterpolationMode;
  readonly showGridOverlay: boolean;
}

export interface PerspectiveWarpCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly values: PerspectiveWarpValues;
  readonly createdAt: number;
}

export interface PerspectiveWarpPresetState {
  readonly presets: readonly PerspectiveWarpCustomPreset[];
  readonly favoriteIds: readonly string[];
}

export interface PerspectiveWarpClipboard {
  readonly values: PerspectiveWarpValues;
  readonly copiedAt: number;
}

export type PerspectiveWarpPresetMutationResult =
  | { readonly ok: true; readonly preset: PerspectiveWarpCustomPreset; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type PerspectiveWarpPackExportResult =
  | { readonly ok: true; readonly json: string; readonly count: number; readonly message: string }
  | { readonly ok: false; readonly message: string };

export interface PerspectiveWarpPackImportResult {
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
  return stripControlChars(raw).replace(/\s+/g, " ").trim().slice(0, MAX_PERSPECTIVE_WARP_NAME_LEN);
}

function sanitizeNote(raw: string): string {
  return stripControlChars(raw).trim().slice(0, MAX_PERSPECTIVE_WARP_NOTE_LEN);
}

function normalizeKey(name: string): string {
  return name.trim().toLowerCase();
}

export function isReservedPerspectiveWarpPresetName(rawName: string): boolean {
  const key = normalizeKey(rawName);
  if (key === "reset" || key === "初期値に戻す" || key === "標準") return true;
  return PERSPECTIVE_WARP_PRESETS.some(
    (preset) => normalizeKey(preset.id) === key || normalizeKey(preset.label) === key,
  );
}

export function extractPerspectiveWarpValues(config: PerspectiveWarpConfig): PerspectiveWarpValues {
  return {
    corners: [
      {
        x: clampPerspectiveCornerCoord(config.corners[0].x),
        y: clampPerspectiveCornerCoord(config.corners[0].y),
      },
      {
        x: clampPerspectiveCornerCoord(config.corners[1].x),
        y: clampPerspectiveCornerCoord(config.corners[1].y),
      },
      {
        x: clampPerspectiveCornerCoord(config.corners[2].x),
        y: clampPerspectiveCornerCoord(config.corners[2].y),
      },
      {
        x: clampPerspectiveCornerCoord(config.corners[3].x),
        y: clampPerspectiveCornerCoord(config.corners[3].y),
      },
    ],
    verticalKeystone: clampPerspectiveKeystone(config.verticalKeystone),
    horizontalKeystone: clampPerspectiveKeystone(config.horizontalKeystone),
    interpolation: config.interpolation === "bilinear" ? "bilinear" : "bicubic",
    showGridOverlay: Boolean(config.showGridOverlay),
  };
}

export function clonePerspectiveWarpValues(values: PerspectiveWarpValues): PerspectiveWarpValues {
  return {
    corners: clonePerspectiveCorners(values.corners),
    verticalKeystone: values.verticalKeystone,
    horizontalKeystone: values.horizontalKeystone,
    interpolation: values.interpolation,
    showGridOverlay: values.showGridOverlay,
  };
}

export function perspectiveWarpValuesEqual(
  a: PerspectiveWarpValues,
  b: PerspectiveWarpValues,
): boolean {
  if (
    a.interpolation !== b.interpolation ||
    a.showGridOverlay !== b.showGridOverlay ||
    Math.abs(a.verticalKeystone - b.verticalKeystone) >= 1e-4 ||
    Math.abs(a.horizontalKeystone - b.horizontalKeystone) >= 1e-4
  ) {
    return false;
  }
  return a.corners.every(
    (pt, i) => Math.abs(pt.x - b.corners[i].x) < 1e-4 && Math.abs(pt.y - b.corners[i].y) < 1e-4,
  );
}

export function countPerspectiveWarpDiffs(
  a: PerspectiveWarpValues,
  b: PerspectiveWarpValues,
): number {
  let diff = 0;
  for (let i = 0; i < 4; i += 1) {
    if (Math.abs(a.corners[i].x - b.corners[i].x) >= 1e-4) diff += 1;
    if (Math.abs(a.corners[i].y - b.corners[i].y) >= 1e-4) diff += 1;
  }
  if (Math.abs(a.verticalKeystone - b.verticalKeystone) >= 1e-4) diff += 1;
  if (Math.abs(a.horizontalKeystone - b.horizontalKeystone) >= 1e-4) diff += 1;
  if (a.interpolation !== b.interpolation) diff += 1;
  if (a.showGridOverlay !== b.showGridOverlay) diff += 1;
  return diff;
}

export function detectActivePerspectiveWarpPresetId(
  config: PerspectiveWarpConfig,
): Exclude<PerspectiveWarpPresetId, "reset"> | null {
  const matched = PERSPECTIVE_WARP_PRESETS.find((preset) => {
    if (
      Math.abs(preset.verticalKeystone - config.verticalKeystone) >= 1e-4 ||
      Math.abs(preset.horizontalKeystone - config.horizontalKeystone) >= 1e-4
    ) {
      return false;
    }
    return preset.corners.every(
      (pt, i) =>
        Math.abs(pt.x - config.corners[i].x) < 1e-4 && Math.abs(pt.y - config.corners[i].y) < 1e-4,
    );
  });
  return matched ? matched.id : null;
}

export function applyPerspectiveWarpValues(
  baseConfig: PerspectiveWarpConfig,
  values: PerspectiveWarpValues,
  options: { preserveBypassed?: boolean; forceEnable?: boolean } = {},
): PerspectiveWarpConfig {
  const cloned = clonePerspectiveWarpValues(values);
  const next: PerspectiveWarpConfig = {
    enabled: options.forceEnable ? true : baseConfig.enabled,
    bypassed: options.preserveBypassed ? baseConfig.bypassed : false,
    corners: cloned.corners,
    verticalKeystone: cloned.verticalKeystone,
    horizontalKeystone: cloned.horizontalKeystone,
    interpolation: cloned.interpolation,
    showGridOverlay: cloned.showGridOverlay,
    presetId: null,
  };
  return {
    ...next,
    presetId: detectActivePerspectiveWarpPresetId(next),
  };
}

export function computePerspectiveWarpValuesSignature(values: PerspectiveWarpValues): string {
  const c = values.corners.map((pt) => `${pt.x.toFixed(3)},${pt.y.toFixed(3)}`).join(";");
  return `${c}|${values.verticalKeystone.toFixed(1)}|${values.horizontalKeystone.toFixed(1)}|${values.interpolation}|${values.showGridOverlay ? 1 : 0}`;
}

export function sanitizePerspectiveWarpValues(raw: unknown): {
  values: PerspectiveWarpValues;
  clampedCount: number;
} | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.corners) || obj.corners.length !== 4) return null;

  let clampedCount = 0;
  const sanitizedCorners: { x: number; y: number }[] = [];

  for (let i = 0; i < 4; i += 1) {
    const pt = obj.corners[i];
    if (typeof pt !== "object" || pt === null) return null;
    const pObj = pt as Record<string, unknown>;
    if (
      typeof pObj.x !== "number" ||
      !Number.isFinite(pObj.x) ||
      typeof pObj.y !== "number" ||
      !Number.isFinite(pObj.y)
    ) {
      return null;
    }
    const cx = clampPerspectiveCornerCoord(pObj.x);
    const cy = clampPerspectiveCornerCoord(pObj.y);
    if (
      pObj.x < PERSPECTIVE_CORNER_MIN ||
      pObj.x > PERSPECTIVE_CORNER_MAX ||
      Math.abs(cx - pObj.x) > 1e-4
    ) {
      clampedCount += 1;
    }
    if (
      pObj.y < PERSPECTIVE_CORNER_MIN ||
      pObj.y > PERSPECTIVE_CORNER_MAX ||
      Math.abs(cy - pObj.y) > 1e-4
    ) {
      clampedCount += 1;
    }
    sanitizedCorners.push({ x: cx, y: cy });
  }

  let verticalKeystone = 0;
  if (typeof obj.verticalKeystone === "number" && Number.isFinite(obj.verticalKeystone)) {
    verticalKeystone = clampPerspectiveKeystone(obj.verticalKeystone);
    if (
      obj.verticalKeystone < PERSPECTIVE_KEYSTONE_MIN ||
      obj.verticalKeystone > PERSPECTIVE_KEYSTONE_MAX ||
      Math.abs(verticalKeystone - obj.verticalKeystone) > 1e-4
    ) {
      clampedCount += 1;
    }
  } else {
    clampedCount += 1;
  }

  let horizontalKeystone = 0;
  if (typeof obj.horizontalKeystone === "number" && Number.isFinite(obj.horizontalKeystone)) {
    horizontalKeystone = clampPerspectiveKeystone(obj.horizontalKeystone);
    if (
      obj.horizontalKeystone < PERSPECTIVE_KEYSTONE_MIN ||
      obj.horizontalKeystone > PERSPECTIVE_KEYSTONE_MAX ||
      Math.abs(horizontalKeystone - obj.horizontalKeystone) > 1e-4
    ) {
      clampedCount += 1;
    }
  } else {
    clampedCount += 1;
  }

  let interpolation: PerspectiveInterpolationMode = "bicubic";
  if (obj.interpolation === "bicubic" || obj.interpolation === "bilinear") {
    interpolation = obj.interpolation;
  } else {
    clampedCount += 1;
  }

  let showGridOverlay = true;
  if (typeof obj.showGridOverlay === "boolean") {
    showGridOverlay = obj.showGridOverlay;
  } else {
    clampedCount += 1;
  }

  return {
    values: {
      corners: [sanitizedCorners[0], sanitizedCorners[1], sanitizedCorners[2], sanitizedCorners[3]],
      verticalKeystone,
      horizontalKeystone,
      interpolation,
      showGridOverlay,
    },
    clampedCount,
  };
}

function emptyState(): PerspectiveWarpPresetState {
  return { presets: [], favoriteIds: [] };
}

let presetSeq = 0;

function generatePresetId(): string {
  presetSeq += 1;
  return `pwp-${Date.now().toString(36)}-${presetSeq.toString(36)}`;
}

function sanitizeStoredPreset(raw: unknown): PerspectiveWarpCustomPreset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.trim().length === 0) return null;
  if (typeof obj.name !== "string") return null;
  const name = sanitizeName(obj.name);
  if (name.length === 0 || isReservedPerspectiveWarpPresetName(name)) return null;
  const sanitized = sanitizePerspectiveWarpValues(obj.values);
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

function loadStateFromStorage(): PerspectiveWarpPresetState {
  if (typeof localStorage === "undefined") return emptyState();
  try {
    const raw = localStorage.getItem(PERSPECTIVE_WARP_PRESETS_STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return emptyState();
    const obj = parsed as Record<string, unknown>;
    const rawPresets = Array.isArray(obj.presets) ? obj.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: PerspectiveWarpCustomPreset[] = [];
    for (const candidate of rawPresets) {
      if (presets.length >= MAX_PERSPECTIVE_WARP_PRESETS) break;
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

function persistState(state: PerspectiveWarpPresetState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PERSPECTIVE_WARP_PRESETS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / security errors in restricted environments
  }
}

let storeState: PerspectiveWarpPresetState = loadStateFromStorage();
let clipboardState: PerspectiveWarpClipboard | null = null;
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
    const candidate = `${baseName.slice(0, Math.max(1, MAX_PERSPECTIVE_WARP_NAME_LEN - suffix.length))}${suffix}`;
    if (
      !isReservedPerspectiveWarpPresetName(candidate) &&
      !existingKeys.has(normalizeKey(candidate))
    ) {
      return candidate;
    }
  }
  return `${baseName.slice(0, MAX_PERSPECTIVE_WARP_NAME_LEN - 4)} (x)`;
}

export function listFilteredPerspectiveWarpPresets(
  state: PerspectiveWarpPresetState,
  query: string,
  favoritesOnly: boolean,
): PerspectiveWarpCustomPreset[] {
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

export const perspectiveWarpPresetActions = {
  getState(): PerspectiveWarpPresetState {
    return storeState;
  },

  savePreset(
    rawName: string,
    rawNote: string,
    config: PerspectiveWarpConfig,
  ): PerspectiveWarpPresetMutationResult {
    const name = sanitizeName(rawName);
    if (name.length === 0) {
      return { ok: false, message: "レシピ名を入力してください。" };
    }
    if (isReservedPerspectiveWarpPresetName(name)) {
      return {
        ok: false,
        message: `「${name}」は標準見本の予約名のため使用できません。`,
      };
    }
    if (storeState.presets.length >= MAX_PERSPECTIVE_WARP_PRESETS) {
      return {
        ok: false,
        message: `自作レシピは最大 ${MAX_PERSPECTIVE_WARP_PRESETS} 件まで保存できます。`,
      };
    }
    const key = normalizeKey(name);
    if (storeState.presets.some((item) => normalizeKey(item.name) === key)) {
      return {
        ok: false,
        message: `「${name}」は既に登録されています。別の名前を指定してください。`,
      };
    }

    const preset: PerspectiveWarpCustomPreset = {
      id: generatePresetId(),
      name,
      note: sanitizeNote(rawNote),
      values: extractPerspectiveWarpValues(config),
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
      message: `透視レシピ「${preset.name}」を保存しました。`,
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

  deletePreset(presetId: string): PerspectiveWarpPresetMutationResult {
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
      message: `透視レシピ「${target.name}」を削除しました。`,
    };
  },

  copyToClipboard(config: PerspectiveWarpConfig): { ok: true; message: string } {
    clipboardState = {
      values: extractPerspectiveWarpValues(config),
      copiedAt: Date.now(),
    };
    emitClipboardChange();
    return { ok: true, message: "透視変形・台形補正の全 12 項目をコピーしました。" };
  },

  getClipboard(): PerspectiveWarpClipboard | null {
    return clipboardState;
  },

  clearClipboard(): void {
    clipboardState = null;
    emitClipboardChange();
  },

  exportJson(): PerspectiveWarpPackExportResult {
    if (storeState.presets.length === 0) {
      return { ok: false, message: "書き出す自作透視レシピがありません。" };
    }
    const favSet = new Set(storeState.favoriteIds);
    const payload = {
      schema: PERSPECTIVE_WARP_PACK_SCHEMA,
      version: PERSPECTIVE_WARP_PACK_VERSION,
      presets: storeState.presets.map((preset) => ({
        name: preset.name,
        note: preset.note,
        favorite: favSet.has(preset.id),
        values: {
          corners: preset.values.corners.map((pt) => ({ x: pt.x, y: pt.y })),
          verticalKeystone: preset.values.verticalKeystone,
          horizontalKeystone: preset.values.horizontalKeystone,
          interpolation: preset.values.interpolation,
          showGridOverlay: preset.values.showGridOverlay,
        },
      })),
    };
    return {
      ok: true,
      json: JSON.stringify(payload, null, 2),
      count: storeState.presets.length,
      message: `自作透視レシピ ${storeState.presets.length} 件を書き出しました。`,
    };
  },

  importJson(
    rawText: string,
    policy: PerspectiveWarpConflictPolicy = "skip",
  ): PerspectiveWarpPackImportResult {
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
    if (root.schema !== undefined && root.schema !== PERSPECTIVE_WARP_PACK_SCHEMA) {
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
      if (name.length === 0 || isReservedPerspectiveWarpPresetName(name)) {
        invalid += 1;
        continue;
      }

      const key = normalizeKey(name);
      const existingIdx = nextPresets.findIndex((p) => normalizeKey(p.name) === key);
      if (existingIdx >= 0 && policy === "skip") {
        skipped += 1;
        continue;
      }

      const sanitized = sanitizePerspectiveWarpValues(entry.values);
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

      if (nextPresets.length >= MAX_PERSPECTIVE_WARP_PRESETS) {
        skipped += 1;
        continue;
      }

      const finalName =
        existingIdx >= 0 && policy === "rename" ? buildUniqueRename(name, existingKeys) : name;
      existingKeys.add(normalizeKey(finalName));
      const newPreset: PerspectiveWarpCustomPreset = {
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
        localStorage.removeItem(PERSPECTIVE_WARP_PRESETS_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    emitStoreChange();
    emitClipboardChange();
  },
};

export function usePerspectiveWarpPresetState(): PerspectiveWarpPresetState {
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

export function usePerspectiveWarpClipboard(): PerspectiveWarpClipboard | null {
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
