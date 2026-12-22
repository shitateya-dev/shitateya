import { useSyncExternalStore } from "react";
import {
  type AddEvaluationRecordInput,
  type AddEvaluationRecordResult,
  type AspectVerdict,
  addLicensedEvaluationRecord,
  adoptSceneCandidate,
  attemptOverwriteProtectedAsset,
  type CompareViewMode,
  type ConsistencyAspectKey,
  cloneStyleConsistencyDocument,
  createStarterStyleConsistencyDocument,
  type ExternalDestinationId,
  type ExternalHandoffExecutionResult,
  type ExternalHandoffItem,
  executeExternalStyleHandoff,
  type ProtectedAssetOverwriteResult,
  rollbackSceneCandidate,
  type StyleConsistencyDocument,
  updateSceneAspectCheck,
} from "./styleConsistencyEngine";

export const STYLE_CONSISTENCY_STORAGE_KEY = "shitateya.style_consistency.v1";

export type StyleConsistencySectionTab = "compare_brief" | "inspect_consent" | "evaluation";

export interface StyleConsistencyBanner {
  readonly tone: "success" | "info" | "warning" | "danger";
  readonly message: string;
}

export interface StyleConsistencyStoreState {
  readonly document: StyleConsistencyDocument;
  readonly selectedSceneKey: string;
  readonly activeSection: StyleConsistencySectionTab;
  readonly compareMode: CompareViewMode;
  readonly splitPercent: number;
  readonly selectedDestinationId: ExternalDestinationId;
  readonly includedExtraItemIds: readonly string[];
  readonly consentAgreed: boolean;
  readonly statusBanner: StyleConsistencyBanner | null;
  readonly revision: number;
}

type Listener = () => void;

const listeners = new Set<Listener>();

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): StyleConsistencyDocument | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STYLE_CONSISTENCY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StyleConsistencyDocument>;
    if (
      parsed &&
      parsed.version === 1 &&
      Array.isArray(parsed.scenes) &&
      parsed.scenes.length > 0
    ) {
      return cloneStyleConsistencyDocument(parsed as StyleConsistencyDocument);
    }
    return null;
  } catch {
    return null;
  }
}

function writePersistedDocument(doc: StyleConsistencyDocument): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(STYLE_CONSISTENCY_STORAGE_KEY, JSON.stringify(doc));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function createInitialState(doc?: StyleConsistencyDocument): StyleConsistencyStoreState {
  const resolvedDoc = doc ?? readPersistedDocument() ?? createStarterStyleConsistencyDocument();
  return {
    document: resolvedDoc,
    selectedSceneKey: resolvedDoc.scenes[0]?.sceneKey ?? "scene_char_normal",
    activeSection: "compare_brief",
    compareMode: "side_by_side",
    splitPercent: 50,
    selectedDestinationId: "adobe_firefly",
    includedExtraItemIds: [],
    consentAgreed: false,
    statusBanner: null,
    revision: 0,
  };
}

let state: StyleConsistencyStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: StyleConsistencyStoreState) => StyleConsistencyStoreState): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  emit();
}

export function subscribeStyleConsistency(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStyleConsistencyState(): StyleConsistencyStoreState {
  return state;
}

export function useStyleConsistencyState(): StyleConsistencyStoreState {
  return useSyncExternalStore(
    subscribeStyleConsistency,
    getStyleConsistencyState,
    getStyleConsistencyState,
  );
}

export const styleConsistencyActions = {
  resetStore(customDoc?: StyleConsistencyDocument): void {
    const storage = getLocalStorageSafe();
    if (storage && !customDoc) {
      try {
        storage.removeItem(STYLE_CONSISTENCY_STORAGE_KEY);
      } catch {
        // Ignore storage errors.
      }
    }
    state = createInitialState(customDoc ?? createStarterStyleConsistencyDocument());
    emit();
  },

  selectScene(sceneKey: string): void {
    setState((prev) => {
      if (!prev.document.scenes.some((s) => s.sceneKey === sceneKey)) return prev;
      return {
        ...prev,
        selectedSceneKey: sceneKey,
        consentAgreed: false,
      };
    });
  },

  setActiveSection(activeSection: StyleConsistencySectionTab): void {
    setState((prev) => ({ ...prev, activeSection }));
  },

  setCompareMode(compareMode: CompareViewMode): void {
    setState((prev) => ({ ...prev, compareMode }));
  },

  setSplitPercent(splitPercent: number): void {
    const clamped = Math.max(5, Math.min(95, Math.round(splitPercent)));
    setState((prev) => ({ ...prev, splitPercent: clamped }));
  },

  setDestination(destinationId: ExternalDestinationId): void {
    setState((prev) => ({
      ...prev,
      selectedDestinationId: destinationId,
      consentAgreed: false,
    }));
  },

  toggleExtraExternalItem(itemId: string): void {
    setState((prev) => {
      const exists = prev.includedExtraItemIds.includes(itemId);
      const nextIds = exists
        ? prev.includedExtraItemIds.filter((id) => id !== itemId)
        : [...prev.includedExtraItemIds, itemId];
      return {
        ...prev,
        includedExtraItemIds: nextIds,
        consentAgreed: false,
      };
    });
  },

  setConsentAgreed(consentAgreed: boolean): void {
    setState((prev) => ({ ...prev, consentAgreed }));
  },

  clearStatusBanner(): void {
    setState((prev) => ({ ...prev, statusBanner: null }));
  },

  setStatusBanner(statusBanner: StyleConsistencyBanner | null): void {
    setState((prev) => ({ ...prev, statusBanner }));
  },

  updateAspectCheck(params: {
    readonly sceneKey: string;
    readonly aspect: ConsistencyAspectKey;
    readonly verdict: AspectVerdict;
    readonly note: string;
    readonly nowIso?: string;
  }): void {
    const nextDoc = updateSceneAspectCheck(state.document, params);
    writePersistedDocument(nextDoc);
    setState((prev) => ({
      ...prev,
      document: nextDoc,
      revision: prev.revision + 1,
    }));
  },

  adoptScene(params: {
    readonly sceneKey: string;
    readonly candidateId?: string;
    readonly reason?: string;
    readonly nowIso?: string;
  }): void {
    const targetScene = state.document.scenes.find((s) => s.sceneKey === params.sceneKey);
    const nextDoc = adoptSceneCandidate(state.document, params);
    writePersistedDocument(nextDoc);
    setState((prev) => ({
      ...prev,
      document: nextDoc,
      revision: prev.revision + 1,
      statusBanner: {
        tone: "success",
        message: `「${targetScene?.sceneTitle ?? "対象場面"}」のみ候補を採用しました（原画・承認済み見本および他場面は未変更のまま保護されています）。`,
      },
    }));
  },

  rollbackScene(params: {
    readonly sceneKey: string;
    readonly reason?: string;
    readonly nowIso?: string;
  }): void {
    const targetScene = state.document.scenes.find((s) => s.sceneKey === params.sceneKey);
    const nextDoc = rollbackSceneCandidate(state.document, params);
    writePersistedDocument(nextDoc);
    setState((prev) => ({
      ...prev,
      document: nextDoc,
      revision: prev.revision + 1,
      statusBanner: {
        tone: "info",
        message: `「${targetScene?.sceneTitle ?? "対象場面"}」の候補採用を取り消し、承認済み見本基準へ戻しました。`,
      },
    }));
  },

  attemptProtectedOverwrite(sceneKey: string): ProtectedAssetOverwriteResult | null {
    const scene = state.document.scenes.find((s) => s.sceneKey === sceneKey);
    if (!scene) return null;
    const result = attemptOverwriteProtectedAsset(scene.referenceAsset, {
      styleSummary: "直接上書きの試行",
    });
    setState((prev) => ({
      ...prev,
      statusBanner: {
        tone: "warning",
        message: result.messageJa,
      },
    }));
    return result;
  },

  executeExternalHandoff(params: {
    readonly sceneKey: string;
    readonly destinationId: ExternalDestinationId;
    readonly items: readonly ExternalHandoffItem[];
    readonly agreedByUser: boolean;
    readonly consentNote?: string;
    readonly nowIso?: string;
  }): ExternalHandoffExecutionResult {
    const result = executeExternalStyleHandoff(state.document, params);
    if (result.ok) {
      writePersistedDocument(result.nextDocument);
    }
    setState((prev) => ({
      ...prev,
      document: result.nextDocument,
      consentAgreed: result.ok ? false : prev.consentAgreed,
      revision: result.ok ? prev.revision + 1 : prev.revision,
      statusBanner: {
        tone: result.ok ? "success" : "danger",
        message: result.messageJa,
      },
    }));
    return result;
  },

  addEvaluationRecord(input: AddEvaluationRecordInput): AddEvaluationRecordResult {
    const result = addLicensedEvaluationRecord(state.document, input);
    if (result.ok) {
      writePersistedDocument(result.nextDocument);
    }
    setState((prev) => ({
      ...prev,
      document: result.nextDocument,
      revision: result.ok ? prev.revision + 1 : prev.revision,
      statusBanner: {
        tone: result.ok ? "success" : "danger",
        message: result.messageJa,
      },
    }));
    return result;
  },
};
