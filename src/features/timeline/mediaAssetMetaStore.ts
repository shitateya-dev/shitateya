import { useSyncExternalStore } from "react";
import {
  type AssetColorLabel,
  DEFAULT_MEDIA_ASSET_METADATA,
  type MediaAssetMetadata,
  VALID_ASSET_COLOR_LABELS,
} from "./mediaPoolSmartBins";

export const MEDIA_ASSET_META_STORAGE_KEY = "shitateya.mediaPool.assetMeta.v1";

export interface MediaMetaStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type MediaAssetMetaMap = Readonly<Record<string, MediaAssetMetadata>>;

function resolveDefaultStorage(): MediaMetaStorageLike | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to sessionStorage below
  }
  try {
    if (
      typeof globalThis !== "undefined" &&
      "sessionStorage" in globalThis &&
      globalThis.sessionStorage
    ) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore restricted storage access
  }
  return null;
}

export function normalizeAssetColorLabel(raw: unknown): AssetColorLabel {
  if (typeof raw === "string" && VALID_ASSET_COLOR_LABELS.has(raw as AssetColorLabel)) {
    return raw as AssetColorLabel;
  }
  return "none";
}

export function normalizeAssetTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
  }
  return normalized;
}

export function parseTagsInput(rawInput: string): string[] {
  return normalizeAssetTags(rawInput.split(/[,、\s]+/));
}

export function normalizeMediaAssetMetadata(raw: unknown): MediaAssetMetadata {
  if (!raw || typeof raw !== "object") {
    return DEFAULT_MEDIA_ASSET_METADATA;
  }
  const obj = raw as Record<string, unknown>;
  const colorLabel = normalizeAssetColorLabel(obj.colorLabel);
  const tags = normalizeAssetTags(obj.tags);
  const note = typeof obj.note === "string" ? obj.note.trim() : "";
  if (colorLabel === "none" && tags.length === 0 && note === "") {
    return DEFAULT_MEDIA_ASSET_METADATA;
  }
  return { colorLabel, tags, note };
}

function isEmptyMetadata(meta: MediaAssetMetadata): boolean {
  return meta.colorLabel === "none" && meta.tags.length === 0 && meta.note.trim() === "";
}

export function readMediaAssetMetaMapFromStorage(
  storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
): Record<string, MediaAssetMetadata> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(MEDIA_ASSET_META_STORAGE_KEY);
    if (!raw || raw.trim() === "") return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const next: Record<string, MediaAssetMetadata> = {};
    for (const [assetId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const trimmedId = assetId.trim();
      if (!trimmedId) continue;
      const normalized = normalizeMediaAssetMetadata(value);
      if (!isEmptyMetadata(normalized)) {
        next[trimmedId] = normalized;
      }
    }
    return next;
  } catch {
    return {};
  }
}

export function writeMediaAssetMetaMapToStorage(
  metaMap: MediaAssetMetaMap,
  storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    const cleaned: Record<string, MediaAssetMetadata> = {};
    for (const [assetId, meta] of Object.entries(metaMap)) {
      const normalized = normalizeMediaAssetMetadata(meta);
      if (!isEmptyMetadata(normalized)) {
        cleaned[assetId] = normalized;
      }
    }
    if (Object.keys(cleaned).length === 0) {
      storage.removeItem(MEDIA_ASSET_META_STORAGE_KEY);
    } else {
      storage.setItem(MEDIA_ASSET_META_STORAGE_KEY, JSON.stringify(cleaned));
    }
    return true;
  } catch {
    return false;
  }
}

let state: Record<string, MediaAssetMetadata> = readMediaAssetMetaMapFromStorage();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitNextState(
  next: Record<string, MediaAssetMetadata>,
  storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
): void {
  state = next;
  writeMediaAssetMetaMapToStorage(state, storage);
  emit();
}

export function getMediaAssetMetaMap(): MediaAssetMetaMap {
  return state;
}

export function getMediaAssetMeta(assetId: string): MediaAssetMetadata {
  return state[assetId] ?? DEFAULT_MEDIA_ASSET_METADATA;
}

export function subscribeMediaAssetMeta(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMediaAssetMetaMap(): MediaAssetMetaMap {
  return useSyncExternalStore(subscribeMediaAssetMeta, getMediaAssetMetaMap, getMediaAssetMetaMap);
}

export const mediaAssetMetaActions = {
  hydrateFromStorage(
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): MediaAssetMetaMap {
    state = readMediaAssetMetaMapFromStorage(storage);
    emit();
    return state;
  },

  updateAssetMeta(
    assetId: string,
    patch: Partial<MediaAssetMetadata>,
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): MediaAssetMetadata {
    const trimmedId = assetId.trim();
    if (!trimmedId) return DEFAULT_MEDIA_ASSET_METADATA;
    const current = state[trimmedId] ?? DEFAULT_MEDIA_ASSET_METADATA;
    const nextMeta = normalizeMediaAssetMetadata({
      colorLabel: patch.colorLabel ?? current.colorLabel,
      tags: patch.tags ?? current.tags,
      note: patch.note !== undefined ? patch.note : current.note,
    });
    const nextState: Record<string, MediaAssetMetadata> = { ...state };
    if (isEmptyMetadata(nextMeta)) {
      delete nextState[trimmedId];
    } else {
      nextState[trimmedId] = nextMeta;
    }
    commitNextState(nextState, storage);
    return nextMeta;
  },

  setAssetColorLabel(
    assetId: string,
    colorLabel: AssetColorLabel,
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): MediaAssetMetadata {
    return mediaAssetMetaActions.updateAssetMeta(assetId, { colorLabel }, storage);
  },

  setAssetNote(
    assetId: string,
    note: string,
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): MediaAssetMetadata {
    return mediaAssetMetaActions.updateAssetMeta(assetId, { note }, storage);
  },

  setAssetTags(
    assetId: string,
    tags: readonly string[],
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): MediaAssetMetadata {
    return mediaAssetMetaActions.updateAssetMeta(assetId, { tags }, storage);
  },

  addAssetTag(
    assetId: string,
    tag: string,
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): MediaAssetMetadata {
    const current = getMediaAssetMeta(assetId);
    return mediaAssetMetaActions.updateAssetMeta(
      assetId,
      { tags: [...current.tags, tag] },
      storage,
    );
  },

  removeAssetTag(
    assetId: string,
    tag: string,
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): MediaAssetMetadata {
    const current = getMediaAssetMeta(assetId);
    const target = tag.trim().toLowerCase();
    return mediaAssetMetaActions.updateAssetMeta(
      assetId,
      { tags: current.tags.filter((existing) => existing.toLowerCase() !== target) },
      storage,
    );
  },

  clearAssetMeta(
    assetId: string,
    storage: MediaMetaStorageLike | null = resolveDefaultStorage(),
  ): void {
    if (!Object.hasOwn(state, assetId)) return;
    const nextState: Record<string, MediaAssetMetadata> = { ...state };
    delete nextState[assetId];
    commitNextState(nextState, storage);
  },
};

export function resetMediaAssetMetaStore(options?: {
  clearStorage?: boolean;
  storage?: MediaMetaStorageLike | null;
}): void {
  const storage = options?.storage === undefined ? resolveDefaultStorage() : options.storage;
  if (options?.clearStorage && storage) {
    try {
      storage.removeItem(MEDIA_ASSET_META_STORAGE_KEY);
    } catch {
      // Ignore storage removal errors
    }
  }
  state = {};
  emit();
}
