import { useSyncExternalStore } from "react";

export interface PortableAssetUsage {
  readonly kind: "layer" | "media_asset" | "timeline_clip" | "audio_split_edit";
  readonly name: string;
  /** 複合クリップ（まとめた場面）名。null の場合は本編タイムライン。 */
  readonly sceneName: string | null;
}

export interface PortableMissingAssetItem {
  readonly key: string;
  readonly displayName: string;
  readonly usages: readonly PortableAssetUsage[];
  readonly relinkedTo: string | null;
}

export interface PortableCollectionSummary {
  readonly copiedCount: number;
  readonly reusedCount: number;
  readonly renamedCollisionCount: number;
  readonly missingCount: number;
  readonly adoptedVersions: readonly string[];
  readonly cutOverrideLabels: readonly string[];
  readonly manifestIncluded: boolean;
}

export interface PortableAssetsState {
  readonly missingItems: readonly PortableMissingAssetItem[];
  readonly lastSummary: PortableCollectionSummary | null;
  readonly statusMessage: string;
  readonly initialized: boolean;
}

export const PORTABLE_ASSETS_STORAGE_KEY = "shitateya.portable_assets.v1";

const INITIAL_STATE: PortableAssetsState = {
  missingItems: [],
  lastSummary: null,
  statusMessage: "不足している素材は見つかりませんでした",
  initialized: false,
};

let state: PortableAssetsState = INITIAL_STATE;
const listeners = new Set<() => void>();

function getStorage(): Storage | null {
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function emit() {
  for (const listener of listeners) listener();
}

function persist() {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PORTABLE_ASSETS_STORAGE_KEY,
      JSON.stringify({
        missingItems: state.missingItems,
        lastSummary: state.lastSummary,
      }),
    );
  } catch {
    // ignore storage failures
  }
}

function deriveStatusMessage(
  missingItems: readonly PortableMissingAssetItem[],
  lastSummary: PortableCollectionSummary | null,
): string {
  const activeMissing = missingItems.filter((item) => item.relinkedTo === null).length;
  if (activeMissing > 0) {
    return `不足している素材が ${activeMissing} 件あります（場面単位で確認できます）`;
  }
  if (lastSummary) {
    return `収集完了：複写 ${lastSummary.copiedCount} 件・再利用 ${lastSummary.reusedCount} 件・衝突別名 ${lastSummary.renamedCollisionCount} 件`;
  }
  return INITIAL_STATE.statusMessage;
}

function loadFromStorage() {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(PORTABLE_ASSETS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PortableAssetsState>;
    const missingItems = Array.isArray(parsed.missingItems) ? parsed.missingItems : [];
    const lastSummary = parsed.lastSummary ?? null;
    state = {
      missingItems,
      lastSummary,
      statusMessage: deriveStatusMessage(missingItems, lastSummary),
      initialized: true,
    };
  } catch {
    // keep defaults
  }
}

function ensureInitialized() {
  if (!state.initialized) {
    loadFromStorage();
    state = { ...state, initialized: true };
  }
}

export function subscribePortableAssets(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPortableAssetsState(): PortableAssetsState {
  ensureInitialized();
  return state;
}

export function usePortableAssetsState(): PortableAssetsState {
  return useSyncExternalStore(subscribePortableAssets, getPortableAssetsState, () => state);
}

export const portableAssetsActions = {
  resetForTest() {
    state = { ...INITIAL_STATE, initialized: true };
    try {
      getStorage()?.removeItem(PORTABLE_ASSETS_STORAGE_KEY);
    } catch {
      // ignore
    }
    emit();
  },

  setSnapshot(
    missingItems: readonly PortableMissingAssetItem[],
    lastSummary: PortableCollectionSummary | null,
  ) {
    ensureInitialized();
    state = {
      missingItems,
      lastSummary,
      statusMessage: deriveStatusMessage(missingItems, lastSummary),
      initialized: true,
    };
    persist();
    emit();
  },

  relinkItem(
    key: string,
    targetLabel: string,
  ): { ok: boolean; error?: string; restoredUsageCount?: number } {
    ensureInitialized();
    const trimmed = targetLabel.trim();
    if (!trimmed) {
      return { ok: false, error: "つなぎ直し先の素材名または場所を指定してください" };
    }
    if (trimmed.includes("..")) {
      return { ok: false, error: "上位フォルダを遡る不正な指定は安全のため拒否されました" };
    }
    const idx = state.missingItems.findIndex((item) => item.key === key);
    if (idx < 0) {
      return { ok: false, error: "対象の不足素材が見つかりません" };
    }
    const target = state.missingItems[idx];
    const next = state.missingItems.slice();
    next[idx] = { ...target, relinkedTo: trimmed };
    const remainingMissing = next.filter((item) => item.relinkedTo === null).length;
    const nextSummary = state.lastSummary
      ? { ...state.lastSummary, missingCount: remainingMissing }
      : null;
    state = {
      ...state,
      missingItems: next,
      lastSummary: nextSummary,
      statusMessage: `「${target.displayName}」の使用箇所 ${target.usages.length} 件をすべてつなぎ直しました`,
    };
    persist();
    emit();
    return { ok: true, restoredUsageCount: target.usages.length };
  },
};
