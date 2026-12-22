import { useSyncExternalStore } from "react";
import type { WorldBibleEntry } from "./worldBibleEngine";
import {
  canUseSeriesScope,
  WORLD_BIBLE_KIND_ORDER,
  type WorldBibleContext,
  type WorldBibleEntryKind,
} from "./worldBibleEngine";
import {
  cloneWorldGraphMapDocument,
  computeAutoGraphPositions,
  createEmptyWorldGraphMapDocument,
  moveWorldMapPin,
  normalizeWorldGraphMapDocument,
  removeWorldAffiliation,
  removeWorldMapPin,
  removeWorldRelation,
  resolveMapScopeKey,
  reverseWorldRelation,
  setGraphNodePosition,
  type UpsertAffiliationInput,
  type UpsertMapPinInput,
  type UpsertRelationInput,
  updateStageMapConfig,
  upsertWorldAffiliation,
  upsertWorldMapPin,
  upsertWorldRelation,
  WORLD_KIND_PRESETS,
  type WorldAffiliationLink,
  type WorldGraphMapDocument,
  type WorldGraphNodePosition,
  type WorldKindPresetId,
  type WorldMapPin,
  type WorldRelationEdge,
  type WorldStageMapConfig,
} from "./worldGraphMapEngine";

export const WORLD_GRAPH_MAP_STORAGE_KEY = "shitateya.world_graph_map.v1";

const MAX_HISTORY_DEPTH = 60;

export interface WorldGraphMapHistoryStep {
  readonly label: string;
  readonly document: WorldGraphMapDocument;
  readonly selectedNodeEntryId: string | null;
  readonly selectedRelationId: string | null;
  readonly selectedPinId: string | null;
}

export interface WorldGraphMapStoreState {
  readonly context: WorldBibleContext;
  readonly document: WorldGraphMapDocument;
  readonly activePreset: WorldKindPresetId;
  readonly enabledKinds: WorldBibleEntryKind[];
  readonly selectedNodeEntryId: string | null;
  readonly selectedRelationId: string | null;
  readonly selectedPinId: string | null;
  readonly statusMessage: string;
  readonly past: WorldGraphMapHistoryStep[];
  readonly future: WorldGraphMapHistoryStep[];
  readonly initialized: boolean;
  readonly revision: number;
}

type Listener = () => void;

const listeners = new Set<Listener>();

function createEmptyContext(): WorldBibleContext {
  return {
    projectId: null,
    projectTitle: null,
    seriesId: null,
    seriesTitle: null,
    sharedScopeId: undefined,
  };
}

function createInitialState(): WorldGraphMapStoreState {
  return {
    context: createEmptyContext(),
    document: createEmptyWorldGraphMapDocument(),
    activePreset: "all",
    enabledKinds: [...WORLD_BIBLE_KIND_ORDER],
    selectedNodeEntryId: null,
    selectedRelationId: null,
    selectedPinId: null,
    statusMessage: "相関図・舞台地図は必要な作品だけいつでも使えます",
    past: [],
    future: [],
    initialized: false,
    revision: 0,
  };
}

let state: WorldGraphMapStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): WorldGraphMapDocument | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(WORLD_GRAPH_MAP_STORAGE_KEY);
    if (!raw) return null;
    return normalizeWorldGraphMapDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedDocument(doc: WorldGraphMapDocument): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(WORLD_GRAPH_MAP_STORAGE_KEY, JSON.stringify(cloneWorldGraphMapDocument(doc)));
  } catch {
    // Ignore storage quota or private browsing errors safely.
  }
}

function removePersistedDocument(): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(WORLD_GRAPH_MAP_STORAGE_KEY);
  } catch {
    // Ignore storage errors safely.
  }
}

function sameContext(a: WorldBibleContext, b: WorldBibleContext): boolean {
  return (
    a.projectId === b.projectId &&
    a.projectTitle === b.projectTitle &&
    a.seriesId === b.seriesId &&
    a.seriesTitle === b.seriesTitle &&
    a.sharedScopeId === b.sharedScopeId
  );
}

function commitMutation(
  label: string,
  nextDoc: WorldGraphMapDocument,
  statusMessage: string,
  selectionOverride?: {
    readonly selectedNodeEntryId?: string | null;
    readonly selectedRelationId?: string | null;
    readonly selectedPinId?: string | null;
  },
): WorldGraphMapStoreState {
  const step: WorldGraphMapHistoryStep = {
    label,
    document: cloneWorldGraphMapDocument(state.document),
    selectedNodeEntryId: state.selectedNodeEntryId,
    selectedRelationId: state.selectedRelationId,
    selectedPinId: state.selectedPinId,
  };
  const past = [...state.past, step].slice(-MAX_HISTORY_DEPTH);
  state = {
    ...state,
    document: nextDoc,
    selectedNodeEntryId:
      selectionOverride?.selectedNodeEntryId !== undefined
        ? selectionOverride.selectedNodeEntryId
        : state.selectedNodeEntryId,
    selectedRelationId:
      selectionOverride?.selectedRelationId !== undefined
        ? selectionOverride.selectedRelationId
        : state.selectedRelationId,
    selectedPinId:
      selectionOverride?.selectedPinId !== undefined
        ? selectionOverride.selectedPinId
        : state.selectedPinId,
    statusMessage,
    past,
    future: [],
    initialized: true,
    revision: state.revision + 1,
  };
  writePersistedDocument(state.document);
  emit();
  return state;
}

export function subscribeWorldGraphMap(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWorldGraphMapState(): WorldGraphMapStoreState {
  return state;
}

export function useWorldGraphMapState(): WorldGraphMapStoreState {
  return useSyncExternalStore(subscribeWorldGraphMap, getWorldGraphMapState, getWorldGraphMapState);
}

export const worldGraphMapActions = {
  syncContext(context: WorldBibleContext): WorldGraphMapStoreState {
    const normalized: WorldBibleContext = {
      projectId: context.projectId?.trim() || null,
      projectTitle: context.projectTitle?.trim() || null,
      seriesId: context.seriesId?.trim() || null,
      seriesTitle: context.seriesTitle?.trim() || null,
      sharedScopeId: context.sharedScopeId,
      episodeId: context.episodeId?.trim() || null,
      episodeTitle: context.episodeTitle?.trim() || null,
      episodeNumber: context.episodeNumber ?? null,
    };

    if (!state.initialized) {
      const persisted = readPersistedDocument();
      const document = persisted ?? createEmptyWorldGraphMapDocument();
      state = {
        ...state,
        context: normalized,
        document,
        initialized: true,
        statusMessage:
          document.relations.length > 0 || document.pins.length > 0
            ? `相関 ${document.relations.length} 件 · 地点ピン ${document.pins.length} 件を読み込みました`
            : "相関図・舞台地図は必要な作品だけいつでも使えます",
      };
      emit();
      return state;
    }

    if (sameContext(state.context, normalized)) {
      return state;
    }

    state = {
      ...state,
      context: normalized,
      statusMessage: canUseSeriesScope(normalized)
        ? `シリーズ「${normalized.seriesTitle || normalized.seriesId}」の相関・地図へ切り替えました`
        : "現在の作品の相関・地図へ切り替えました",
    };
    emit();
    return state;
  },

  setKindPreset(preset: Exclude<WorldKindPresetId, "custom">): void {
    const meta = WORLD_KIND_PRESETS[preset];
    state = {
      ...state,
      activePreset: preset,
      enabledKinds: [...meta.kinds],
      statusMessage: `表示種別を「${meta.labelJa}」へ切り替えました`,
    };
    emit();
  },

  toggleKind(kind: WorldBibleEntryKind): void {
    const has = state.enabledKinds.includes(kind);
    let nextKinds: WorldBibleEntryKind[];
    if (has) {
      if (state.enabledKinds.length <= 1) return;
      nextKinds = state.enabledKinds.filter((k) => k !== kind);
    } else {
      nextKinds = WORLD_BIBLE_KIND_ORDER.filter(
        (k) => state.enabledKinds.includes(k) || k === kind,
      );
    }

    // Detect if custom selection matches a built-in preset
    let matchedPreset: WorldKindPresetId = "custom";
    for (const presetId of ["all", "worldbuilding", "commercial"] as const) {
      const target = WORLD_KIND_PRESETS[presetId].kinds;
      if (target.length === nextKinds.length && target.every((k) => nextKinds.includes(k))) {
        matchedPreset = presetId;
        break;
      }
    }

    state = {
      ...state,
      activePreset: matchedPreset,
      enabledKinds: nextKinds,
      statusMessage: `表示する設定種別を更新しました（${nextKinds.length} 種別）`,
    };
    emit();
  },

  setEnabledKinds(kinds: readonly WorldBibleEntryKind[]): void {
    const clean = WORLD_BIBLE_KIND_ORDER.filter((k) => kinds.includes(k));
    if (clean.length === 0) return;
    let matchedPreset: WorldKindPresetId = "custom";
    for (const presetId of ["all", "worldbuilding", "commercial"] as const) {
      const target = WORLD_KIND_PRESETS[presetId].kinds;
      if (target.length === clean.length && target.every((k) => clean.includes(k))) {
        matchedPreset = presetId;
        break;
      }
    }
    state = {
      ...state,
      activePreset: matchedPreset,
      enabledKinds: clean,
    };
    emit();
  },

  selectNode(entryId: string | null): void {
    state = {
      ...state,
      selectedNodeEntryId: entryId,
      selectedRelationId: null,
    };
    emit();
  },

  selectRelation(relationId: string | null): void {
    state = {
      ...state,
      selectedRelationId: relationId,
      selectedNodeEntryId: null,
    };
    emit();
  },

  selectPin(pinId: string | null): void {
    if (state.selectedPinId === pinId) return;
    state = {
      ...state,
      selectedPinId: pinId,
    };
    emit();
  },

  upsertRelation(input: UpsertRelationInput): WorldRelationEdge | null {
    const { document, relation } = upsertWorldRelation(state.document, input);
    if (!relation) return null;
    commitMutation(
      `関係「${relation.label}」を保存`,
      document,
      `関係「${relation.label}」を登録しました`,
      { selectedRelationId: relation.relationId, selectedNodeEntryId: null },
    );
    return relation;
  },

  reverseRelation(relationId: string): void {
    const target = state.document.relations.find((r) => r.relationId === relationId);
    if (!target) return;
    const nextDoc = reverseWorldRelation(state.document, relationId);
    commitMutation(`関係「${target.label}」の向きを反転`, nextDoc, "関係の向きを反転しました");
  },

  removeRelation(relationId: string): void {
    const target = state.document.relations.find((r) => r.relationId === relationId);
    if (!target) return;
    const nextDoc = removeWorldRelation(state.document, relationId);
    commitMutation(
      `関係「${target.label}」を削除`,
      nextDoc,
      `関係「${target.label}」を削除しました`,
      {
        selectedRelationId:
          state.selectedRelationId === relationId ? null : state.selectedRelationId,
      },
    );
  },

  upsertAffiliation(input: UpsertAffiliationInput): WorldAffiliationLink | null {
    const { document, affiliation } = upsertWorldAffiliation(state.document, input);
    if (!affiliation) return null;
    commitMutation(
      "所属設定を保存",
      document,
      affiliation.roleLabel
        ? `所属（${affiliation.roleLabel}）を登録しました`
        : "所属を登録しました",
      { selectedNodeEntryId: affiliation.memberEntryId, selectedRelationId: null },
    );
    return affiliation;
  },

  removeAffiliation(affiliationId: string): void {
    const target = state.document.affiliations.find((a) => a.affiliationId === affiliationId);
    if (!target) return;
    const nextDoc = removeWorldAffiliation(state.document, affiliationId);
    commitMutation("所属設定を解除", nextDoc, "所属を解除しました");
  },

  moveNode(entryId: string, position: WorldGraphNodePosition): void {
    const nextDoc = setGraphNodePosition(state.document, entryId, position);
    commitMutation("相関図ノード位置を変更", nextDoc, "ノード位置を更新しました");
  },

  autoLayoutNodes(visibleEntries: readonly WorldBibleEntry[]): void {
    const autoPos = computeAutoGraphPositions(visibleEntries, state.document.affiliations);
    const nextDoc: WorldGraphMapDocument = {
      ...state.document,
      nodePositions: {
        ...state.document.nodePositions,
        ...autoPos,
      },
    };
    commitMutation("相関図を自動整列", nextDoc, "相関図を自動整列しました");
  },

  placePin(input: UpsertMapPinInput): WorldMapPin | null {
    const { document, pin } = upsertWorldMapPin(state.document, input);
    if (!pin) return null;
    commitMutation("地図へ地点ピンを配置", document, "地図上へ地点ピンを配置しました", {
      selectedPinId: pin.pinId,
    });
    return pin;
  },

  movePin(pinId: string, xPercent: number, yPercent: number): void {
    const existing = state.document.pins.find((p) => p.pinId === pinId);
    if (!existing) return;
    const nextDoc = moveWorldMapPin(state.document, pinId, xPercent, yPercent);
    commitMutation("地点ピンの位置を移動", nextDoc, "地点ピンの位置を更新しました", {
      selectedPinId: pinId,
    });
  },

  removePin(pinId: string): void {
    const existing = state.document.pins.find((p) => p.pinId === pinId);
    if (!existing) return;
    const nextDoc = removeWorldMapPin(state.document, pinId);
    commitMutation("地点ピンを削除", nextDoc, "地図から地点ピンを外しました", {
      selectedPinId: state.selectedPinId === pinId ? null : state.selectedPinId,
    });
  },

  updateMapConfig(patch: Partial<WorldStageMapConfig>): void {
    const scopeKey = resolveMapScopeKey(state.context);
    const nextDoc = updateStageMapConfig(state.document, scopeKey, patch);
    commitMutation("舞台地図の設定を更新", nextDoc, "舞台地図の設定を更新しました");
  },

  undo(): boolean {
    if (state.past.length === 0) return false;
    const prev = state.past[state.past.length - 1];
    if (!prev) return false;
    const currentStep: WorldGraphMapHistoryStep = {
      label: prev.label,
      document: cloneWorldGraphMapDocument(state.document),
      selectedNodeEntryId: state.selectedNodeEntryId,
      selectedRelationId: state.selectedRelationId,
      selectedPinId: state.selectedPinId,
    };
    state = {
      ...state,
      document: prev.document,
      selectedNodeEntryId: prev.selectedNodeEntryId,
      selectedRelationId: prev.selectedRelationId,
      selectedPinId: prev.selectedPinId,
      past: state.past.slice(0, -1),
      future: [currentStep, ...state.future].slice(0, MAX_HISTORY_DEPTH),
      statusMessage: `元に戻しました: ${prev.label}`,
      revision: state.revision + 1,
    };
    writePersistedDocument(state.document);
    emit();
    return true;
  },

  redo(): boolean {
    if (state.future.length === 0) return false;
    const next = state.future[0];
    if (!next) return false;
    const currentStep: WorldGraphMapHistoryStep = {
      label: next.label,
      document: cloneWorldGraphMapDocument(state.document),
      selectedNodeEntryId: state.selectedNodeEntryId,
      selectedRelationId: state.selectedRelationId,
      selectedPinId: state.selectedPinId,
    };
    state = {
      ...state,
      document: next.document,
      selectedNodeEntryId: next.selectedNodeEntryId,
      selectedRelationId: next.selectedRelationId,
      selectedPinId: next.selectedPinId,
      past: [...state.past, currentStep].slice(-MAX_HISTORY_DEPTH),
      future: state.future.slice(1),
      statusMessage: `やり直しました: ${next.label}`,
      revision: state.revision + 1,
    };
    writePersistedDocument(state.document);
    emit();
    return true;
  },

  resetAllForTests(): void {
    removePersistedDocument();
    state = createInitialState();
    emit();
  },
};
