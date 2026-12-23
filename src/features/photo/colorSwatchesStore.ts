import { useSyncExternalStore } from "react";
import {
  BUILTIN_COLOR_PALETTES,
  type BuiltinColorPaletteId,
  describeColorInJapanese,
  type ExtractedColorSwatch,
  type ImportedPaletteEntry,
  isSwatchSortOrder,
  normalizeSwatchHex,
  type SwatchSortOrder,
} from "./colorSwatchesEngine";

export const PHOTO_COLOR_SWATCHES_STORAGE_KEY = "shitateya.photo.colorSwatches.v1";

export type ColorSwatchesTabId = "builtin" | "brand" | "extracted";

export interface CustomColorSwatch {
  readonly id: string;
  readonly name: string;
  readonly hex: string;
  readonly createdAt: string;
}

export interface ColorSwatchesStoreState {
  readonly activeTab: ColorSwatchesTabId;
  readonly selectedBuiltinPaletteId: BuiltinColorPaletteId;
  readonly customSwatches: readonly CustomColorSwatch[];
  readonly recentColors: readonly string[];
  readonly extractedPalette: readonly ExtractedColorSwatch[];
  readonly extractedSourceLabel: string | null;
  readonly activeColorHex: string;
  readonly contrastBgHex: string;
  readonly favoriteHexes: readonly string[];
  readonly sortOrder: SwatchSortOrder;
  readonly favoritesOnly: boolean;
}

const MAX_CUSTOM_SWATCHES = 64;
const MAX_RECENT_COLORS = 10;

const VALID_TABS = new Set<ColorSwatchesTabId>(["builtin", "brand", "extracted"]);
const VALID_PALETTE_IDS = new Set<BuiltinColorPaletteId>(
  BUILTIN_COLOR_PALETTES.map((palette) => palette.id),
);

function createDefaultStoreState(): ColorSwatchesStoreState {
  return {
    activeTab: "builtin",
    selectedBuiltinPaletteId: "thumbnail_high_visibility",
    customSwatches: [],
    recentColors: [],
    extractedPalette: [],
    extractedSourceLabel: null,
    activeColorHex: "#FFD600",
    contrastBgHex: "#141518",
    favoriteHexes: [],
    sortOrder: "registered",
    favoritesOnly: false,
  };
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function sanitizeCustomSwatch(raw: unknown, index: number): CustomColorSwatch | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.hex !== "string" || obj.hex.trim().length === 0) return null;
  const hex = normalizeSwatchHex(obj.hex, "#FFD600");
  const id =
    typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : `brand_${index}`;
  const name =
    typeof obj.name === "string" && obj.name.trim().length > 0
      ? obj.name.trim().slice(0, 32)
      : describeColorInJapanese(hex);
  const createdAt =
    typeof obj.createdAt === "string" && obj.createdAt.trim().length > 0
      ? obj.createdAt
      : new Date(0).toISOString();
  return { id, name, hex, createdAt };
}

function sanitizeExtractedSwatch(raw: unknown): ExtractedColorSwatch | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.hex !== "string" || obj.hex.trim().length === 0) return null;
  const hex = normalizeSwatchHex(obj.hex, "#141518");
  const ratio =
    typeof obj.ratio === "number" && Number.isFinite(obj.ratio)
      ? Math.max(0, Math.min(1, obj.ratio))
      : 0.1;
  const percent =
    typeof obj.percent === "number" && Number.isFinite(obj.percent)
      ? Math.max(1, Math.min(100, Math.round(obj.percent)))
      : Math.max(1, Math.round(ratio * 100));
  const name =
    typeof obj.name === "string" && obj.name.trim().length > 0
      ? obj.name.trim().slice(0, 24)
      : describeColorInJapanese(hex);
  return { hex, ratio, percent, name };
}

function readPersistedState(): ColorSwatchesStoreState {
  const defaults = createDefaultStoreState();
  const storage = getStorage();
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(PHOTO_COLOR_SWATCHES_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return defaults;
    const record = parsed as Record<string, unknown>;

    const activeTab =
      typeof record.activeTab === "string" && VALID_TABS.has(record.activeTab as ColorSwatchesTabId)
        ? (record.activeTab as ColorSwatchesTabId)
        : defaults.activeTab;

    const selectedBuiltinPaletteId =
      typeof record.selectedBuiltinPaletteId === "string" &&
      VALID_PALETTE_IDS.has(record.selectedBuiltinPaletteId as BuiltinColorPaletteId)
        ? (record.selectedBuiltinPaletteId as BuiltinColorPaletteId)
        : defaults.selectedBuiltinPaletteId;

    const customSwatches: CustomColorSwatch[] = [];
    if (Array.isArray(record.customSwatches)) {
      const seenIds = new Set<string>();
      for (let i = 0; i < record.customSwatches.length; i += 1) {
        const sanitized = sanitizeCustomSwatch(record.customSwatches[i], i);
        if (!sanitized || seenIds.has(sanitized.id)) continue;
        seenIds.add(sanitized.id);
        customSwatches.push(sanitized);
        if (customSwatches.length >= MAX_CUSTOM_SWATCHES) break;
      }
    }

    const recentColors: string[] = [];
    if (Array.isArray(record.recentColors)) {
      const seenHex = new Set<string>();
      for (const entry of record.recentColors) {
        if (typeof entry !== "string") continue;
        const hex = normalizeSwatchHex(entry, "");
        if (!hex || seenHex.has(hex)) continue;
        seenHex.add(hex);
        recentColors.push(hex);
        if (recentColors.length >= MAX_RECENT_COLORS) break;
      }
    }

    const extractedPalette: ExtractedColorSwatch[] = [];
    if (Array.isArray(record.extractedPalette)) {
      for (const entry of record.extractedPalette) {
        const sanitized = sanitizeExtractedSwatch(entry);
        if (!sanitized) continue;
        extractedPalette.push(sanitized);
        if (extractedPalette.length >= 8) break;
      }
    }

    const extractedSourceLabel =
      typeof record.extractedSourceLabel === "string" &&
      record.extractedSourceLabel.trim().length > 0
        ? record.extractedSourceLabel.trim().slice(0, 64)
        : null;

    const activeColorHex =
      typeof record.activeColorHex === "string"
        ? normalizeSwatchHex(record.activeColorHex, defaults.activeColorHex)
        : defaults.activeColorHex;

    const contrastBgHex =
      typeof record.contrastBgHex === "string"
        ? normalizeSwatchHex(record.contrastBgHex, defaults.contrastBgHex)
        : defaults.contrastBgHex;

    const favoriteHexes: string[] = [];
    if (Array.isArray(record.favoriteHexes)) {
      const seenFav = new Set<string>();
      for (const entry of record.favoriteHexes) {
        if (typeof entry !== "string") continue;
        const hex = normalizeSwatchHex(entry, "");
        if (!hex || seenFav.has(hex)) continue;
        seenFav.add(hex);
        favoriteHexes.push(hex);
        if (favoriteHexes.length >= MAX_CUSTOM_SWATCHES * 2) break;
      }
    }

    const sortOrder: SwatchSortOrder = isSwatchSortOrder(record.sortOrder)
      ? record.sortOrder
      : defaults.sortOrder;

    const favoritesOnly =
      typeof record.favoritesOnly === "boolean" ? record.favoritesOnly : defaults.favoritesOnly;

    return {
      activeTab,
      selectedBuiltinPaletteId,
      customSwatches,
      recentColors,
      extractedPalette,
      extractedSourceLabel,
      activeColorHex,
      contrastBgHex,
      favoriteHexes,
      sortOrder,
      favoritesOnly,
    };
  } catch {
    return defaults;
  }
}

function persistState(state: ColorSwatchesStoreState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(PHOTO_COLOR_SWATCHES_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ストレージ容量制限時はインメモリ状態のみを維持する
  }
}

let currentState: ColorSwatchesStoreState = readPersistedState();
let swatchIdCounter = 1;
const listeners = new Set<() => void>();

function emit(next: ColorSwatchesStoreState, persist = true): ColorSwatchesStoreState {
  currentState = next;
  if (persist) {
    persistState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getColorSwatchesState(): ColorSwatchesStoreState {
  return currentState;
}

export function subscribeColorSwatchesState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useColorSwatchesState(): ColorSwatchesStoreState {
  return useSyncExternalStore(
    subscribeColorSwatchesState,
    getColorSwatchesState,
    getColorSwatchesState,
  );
}

export const colorSwatchesActions = {
  setActiveTab(activeTab: ColorSwatchesTabId): ColorSwatchesStoreState {
    if (currentState.activeTab === activeTab) return currentState;
    return emit({ ...currentState, activeTab });
  },

  setSelectedBuiltinPalette(
    selectedBuiltinPaletteId: BuiltinColorPaletteId,
  ): ColorSwatchesStoreState {
    if (!VALID_PALETTE_IDS.has(selectedBuiltinPaletteId)) return currentState;
    return emit({
      ...currentState,
      activeTab: "builtin",
      selectedBuiltinPaletteId,
    });
  },

  setActiveColor(hex: string): ColorSwatchesStoreState {
    const normalized = normalizeSwatchHex(hex, currentState.activeColorHex);
    if (normalized === currentState.activeColorHex) return currentState;
    return emit({ ...currentState, activeColorHex: normalized });
  },

  setContrastBg(hex: string): ColorSwatchesStoreState {
    const normalized = normalizeSwatchHex(hex, currentState.contrastBgHex);
    if (normalized === currentState.contrastBgHex) return currentState;
    return emit({ ...currentState, contrastBgHex: normalized });
  },

  swapContrastColors(): ColorSwatchesStoreState {
    return emit({
      ...currentState,
      activeColorHex: currentState.contrastBgHex,
      contrastBgHex: currentState.activeColorHex,
    });
  },

  recordRecentColor(hex: string): ColorSwatchesStoreState {
    const normalized = normalizeSwatchHex(hex, currentState.activeColorHex);
    const nextRecent = [
      normalized,
      ...currentState.recentColors.filter((item) => item !== normalized),
    ].slice(0, MAX_RECENT_COLORS);
    return emit({
      ...currentState,
      activeColorHex: normalized,
      recentColors: nextRecent,
    });
  },

  addCustomSwatch(hex: string, customName?: string): CustomColorSwatch {
    const normalized = normalizeSwatchHex(hex, currentState.activeColorHex);
    const existing = currentState.customSwatches.find((item) => item.hex === normalized);
    if (existing) {
      const trimmedName = customName?.trim();
      if (trimmedName && trimmedName !== existing.name) {
        const updated: CustomColorSwatch = {
          ...existing,
          name: trimmedName.slice(0, 32),
        };
        emit({
          ...currentState,
          activeColorHex: normalized,
          customSwatches: currentState.customSwatches.map((item) =>
            item.id === existing.id ? updated : item,
          ),
        });
        return updated;
      }
      emit({ ...currentState, activeColorHex: normalized });
      return existing;
    }

    const created: CustomColorSwatch = {
      id: `brand_${Date.now().toString(36)}_${swatchIdCounter++}`,
      name: (customName?.trim() || describeColorInJapanese(normalized)).slice(0, 32),
      hex: normalized,
      createdAt: new Date().toISOString(),
    };
    const nextSwatches = [created, ...currentState.customSwatches].slice(0, MAX_CUSTOM_SWATCHES);
    emit({
      ...currentState,
      activeColorHex: normalized,
      customSwatches: nextSwatches,
    });
    return created;
  },

  removeCustomSwatch(id: string): ColorSwatchesStoreState {
    const nextSwatches = currentState.customSwatches.filter((item) => item.id !== id);
    if (nextSwatches.length === currentState.customSwatches.length) {
      return currentState;
    }
    return emit({
      ...currentState,
      customSwatches: nextSwatches,
    });
  },

  toggleFavoriteHex(hex: string): ColorSwatchesStoreState {
    const normalized = normalizeSwatchHex(hex, "");
    if (!normalized) return currentState;
    const exists = currentState.favoriteHexes.includes(normalized);
    const nextFavorites = exists
      ? currentState.favoriteHexes.filter((item) => item !== normalized)
      : [normalized, ...currentState.favoriteHexes].slice(0, MAX_CUSTOM_SWATCHES * 2);
    return emit({
      ...currentState,
      favoriteHexes: nextFavorites,
    });
  },

  setSortOrder(sortOrder: SwatchSortOrder): ColorSwatchesStoreState {
    if (!isSwatchSortOrder(sortOrder) || currentState.sortOrder === sortOrder) {
      return currentState;
    }
    return emit({
      ...currentState,
      sortOrder,
    });
  },

  setFavoritesOnly(favoritesOnly: boolean): ColorSwatchesStoreState {
    if (currentState.favoritesOnly === favoritesOnly) return currentState;
    return emit({
      ...currentState,
      favoritesOnly,
    });
  },

  importCustomSwatches(entries: readonly ImportedPaletteEntry[]): {
    addedCount: number;
    skippedDuplicateCount: number;
    state: ColorSwatchesStoreState;
  } {
    const existingHexSet = new Set<string>(
      currentState.customSwatches.map((item) => normalizeSwatchHex(item.hex, "")),
    );
    const added: CustomColorSwatch[] = [];
    let skippedDuplicateCount = 0;

    for (const entry of entries) {
      const normalized = normalizeSwatchHex(entry.hex, "");
      if (!normalized) continue;
      if (existingHexSet.has(normalized)) {
        skippedDuplicateCount += 1;
        continue;
      }
      if (currentState.customSwatches.length + added.length >= MAX_CUSTOM_SWATCHES) {
        skippedDuplicateCount += 1;
        continue;
      }
      existingHexSet.add(normalized);
      added.push({
        id: `brand_${Date.now().toString(36)}_${swatchIdCounter++}`,
        name: (entry.name.trim() || describeColorInJapanese(normalized)).slice(0, 32),
        hex: normalized,
        createdAt: new Date().toISOString(),
      });
    }

    if (added.length === 0) {
      return { addedCount: 0, skippedDuplicateCount, state: currentState };
    }

    const nextState = emit({
      ...currentState,
      activeTab: "brand",
      customSwatches: [...added, ...currentState.customSwatches].slice(0, MAX_CUSTOM_SWATCHES),
    });
    return {
      addedCount: added.length,
      skippedDuplicateCount,
      state: nextState,
    };
  },

  setExtractedPalette(
    swatches: readonly ExtractedColorSwatch[],
    sourceLabel?: string | null,
  ): ColorSwatchesStoreState {
    const cleaned = swatches.slice(0, 8).map((item) => ({
      ...item,
      hex: normalizeSwatchHex(item.hex, "#141518"),
    }));
    return emit({
      ...currentState,
      activeTab: "extracted",
      extractedPalette: cleaned,
      extractedSourceLabel: sourceLabel?.trim() || null,
      activeColorHex: cleaned[0]?.hex ?? currentState.activeColorHex,
    });
  },

  clearExtractedPalette(): ColorSwatchesStoreState {
    return emit({
      ...currentState,
      extractedPalette: [],
      extractedSourceLabel: null,
    });
  },

  hydrateFromStorage(): ColorSwatchesStoreState {
    return emit(readPersistedState(), false);
  },

  resetStore(options?: { readonly clearStorage?: boolean }): ColorSwatchesStoreState {
    if (options?.clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(PHOTO_COLOR_SWATCHES_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }
    return emit(createDefaultStoreState(), false);
  },
};
