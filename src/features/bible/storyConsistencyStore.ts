import { useSyncExternalStore } from "react";
import {
  buildValidatedComparisonRecord,
  type ConsistencyBenchmarkSampleMeta,
  type ConsistencyComparisonInput,
  type ConsistencyComparisonRecord,
  type ConsistencyCutDraft,
  type ConsistencyFindingCategory,
  type ConsistencyFindingKind,
  clearFindingDecision,
  cloneStoryConsistencyDocument,
  createEmptyStoryConsistencyDocument,
  getScopedConsistencyDrafts,
  normalizeStoryConsistencyDocument,
  removeConsistencyCutDraft,
  removeIntentionalExceptionRule,
  resolveConsistencyScopeKey,
  type StoryConsistencyDocument,
  setFindingDecision,
  setIntentionalExceptionRule,
  type UpsertConsistencyCutDraftInput,
  upsertConsistencyCutDraft,
} from "./storyConsistencyEngine";
import { canUseSeriesScope, type WorldBibleContext } from "./worldBibleEngine";

export const STORY_CONSISTENCY_STORAGE_KEY = "shitateya.story_consistency.v1";

const MAX_HISTORY_DEPTH = 60;

export type ConsistencyPanelSubView = "findings" | "cuts" | "evaluation";
export type ConsistencyKindFilter = "all" | ConsistencyFindingKind | "excluded_exception";

export interface StoryConsistencyHistoryStep {
  readonly label: string;
  readonly document: StoryConsistencyDocument;
  readonly selectedFindingKey: string | null;
}

export interface StoryConsistencyStoreState {
  readonly context: WorldBibleContext;
  readonly scopeKey: string;
  readonly document: StoryConsistencyDocument;
  readonly activeSubView: ConsistencyPanelSubView;
  readonly kindFilter: ConsistencyKindFilter;
  readonly categoryFilter: "all" | ConsistencyFindingCategory;
  readonly selectedFindingKey: string | null;
  readonly lastCheckedAtIso: string | null;
  readonly recheckCount: number;
  readonly lastIntegritySummaryJa: string;
  readonly statusMessage: string;
  readonly past: StoryConsistencyHistoryStep[];
  readonly future: StoryConsistencyHistoryStep[];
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
    episodeId: null,
    episodeTitle: null,
    episodeNumber: null,
  };
}

function createInitialState(): StoryConsistencyStoreState {
  const ctx = createEmptyContext();
  return {
    context: ctx,
    scopeKey: resolveConsistencyScopeKey(ctx),
    document: createEmptyStoryConsistencyDocument(),
    activeSubView: "findings",
    kindFilter: "all",
    categoryFilter: "all",
    selectedFindingKey: null,
    lastCheckedAtIso: null,
    recheckCount: 0,
    lastIntegritySummaryJa: "自動改変ゼロ（検査は常に読み取り専用で実行されます）",
    statusMessage: "セリフ・行動と設定・年表の整合性検査は必要な作品だけいつでも使えます",
    past: [],
    future: [],
    initialized: false,
    revision: 0,
  };
}

let state: StoryConsistencyStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): StoryConsistencyDocument | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORY_CONSISTENCY_STORAGE_KEY);
    if (!raw) return null;
    return normalizeStoryConsistencyDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedDocument(doc: StoryConsistencyDocument): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(
      STORY_CONSISTENCY_STORAGE_KEY,
      JSON.stringify(cloneStoryConsistencyDocument(doc)),
    );
  } catch {
    // Ignore storage quota or private browsing errors safely.
  }
}

function removePersistedDocument(): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(STORY_CONSISTENCY_STORAGE_KEY);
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
    a.sharedScopeId === b.sharedScopeId &&
    a.episodeId === b.episodeId &&
    a.episodeTitle === b.episodeTitle &&
    a.episodeNumber === b.episodeNumber
  );
}

function commitMutation(
  label: string,
  nextDoc: StoryConsistencyDocument,
  statusMessage: string,
  selectionOverride?: {
    readonly selectedFindingKey?: string | null;
  },
): StoryConsistencyStoreState {
  const step: StoryConsistencyHistoryStep = {
    label,
    document: cloneStoryConsistencyDocument(state.document),
    selectedFindingKey: state.selectedFindingKey,
  };
  const past = [...state.past, step].slice(-MAX_HISTORY_DEPTH);
  state = {
    ...state,
    document: nextDoc,
    selectedFindingKey:
      selectionOverride?.selectedFindingKey !== undefined
        ? selectionOverride.selectedFindingKey
        : state.selectedFindingKey,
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

export function subscribeStoryConsistency(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStoryConsistencyState(): StoryConsistencyStoreState {
  return state;
}

export function useStoryConsistencyState(): StoryConsistencyStoreState {
  return useSyncExternalStore(
    subscribeStoryConsistency,
    getStoryConsistencyState,
    getStoryConsistencyState,
  );
}

export const storyConsistencyActions = {
  syncContext(context: WorldBibleContext): StoryConsistencyStoreState {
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
    const scopeKey = resolveConsistencyScopeKey(normalized);

    if (!state.initialized) {
      const persisted = readPersistedDocument();
      const document = persisted ?? createEmptyStoryConsistencyDocument();
      const scopedDrafts = getScopedConsistencyDrafts(document, scopeKey);
      state = {
        ...state,
        context: normalized,
        scopeKey,
        document,
        initialized: true,
        statusMessage:
          scopedDrafts.length > 0
            ? `整合性検査の対象カット（${scopedDrafts.length} 件）を読み込みました`
            : "セリフ・行動と設定・年表の整合性検査は必要な作品だけいつでも使えます",
      };
      emit();
      return state;
    }

    if (sameContext(state.context, normalized)) {
      return state;
    }

    const scopeChanged = state.scopeKey !== scopeKey;
    state = {
      ...state,
      context: normalized,
      scopeKey,
      selectedFindingKey: scopeChanged ? null : state.selectedFindingKey,
      statusMessage: canUseSeriesScope(normalized)
        ? `シリーズ「${normalized.seriesTitle || normalized.seriesId}」の整合性検査へ切り替えました`
        : "現在の作品の整合性検査へ切り替えました",
    };
    emit();
    return state;
  },

  setActiveSubView(view: ConsistencyPanelSubView): void {
    if (state.activeSubView === view) return;
    state = { ...state, activeSubView: view };
    emit();
  },

  setKindFilter(filter: ConsistencyKindFilter): void {
    if (state.kindFilter === filter) return;
    state = { ...state, kindFilter: filter };
    emit();
  },

  setCategoryFilter(filter: "all" | ConsistencyFindingCategory): void {
    if (state.categoryFilter === filter) return;
    state = { ...state, categoryFilter: filter };
    emit();
  },

  selectFinding(findingKey: string | null): void {
    if (state.selectedFindingKey === findingKey) return;
    state = { ...state, selectedFindingKey: findingKey };
    emit();
  },

  upsertDraft(
    input: Omit<UpsertConsistencyCutDraftInput, "scopeKey"> & { readonly scopeKey?: string },
  ): ConsistencyCutDraft | null {
    const scopeKey = input.scopeKey?.trim() || state.scopeKey;
    const { document, draft } = upsertConsistencyCutDraft(state.document, { ...input, scopeKey });
    if (!draft) return null;
    commitMutation(
      `検査対象カット「${draft.cutTitle}」を保存`,
      document,
      `検査対象カット「${draft.cutTitle}」を保存しました`,
    );
    return draft;
  },

  removeDraft(draftId: string): void {
    const target = state.document.drafts.find((d) => d.draftId === draftId);
    if (!target) return;
    const nextDoc = removeConsistencyCutDraft(state.document, draftId);
    commitMutation(
      `検査対象カット「${target.cutTitle}」を削除`,
      nextDoc,
      `検査対象カット「${target.cutTitle}」を削除しました`,
    );
  },

  setSampleMeta(meta: ConsistencyBenchmarkSampleMeta): void {
    const nextDoc = cloneStoryConsistencyDocument(state.document);
    nextDoc.sampleMetaByScope[state.scopeKey] = { ...meta };
    commitMutation(
      `評価見本「${meta.title}」を設定`,
      nextDoc,
      `評価見本「${meta.title}」を設定しました`,
    );
  },

  registerIntentionalException(input: {
    readonly findingKey: string;
    readonly cutTitle: string;
    readonly category: ConsistencyFindingCategory;
    readonly reason: string;
  }): { readonly ok: boolean; readonly errorJa?: string } {
    const res = setIntentionalExceptionRule(state.document, {
      scopeKey: state.scopeKey,
      ...input,
    });
    if (!res.ok) {
      state = { ...state, statusMessage: res.errorJa ?? "意図的例外の登録に失敗しました" };
      emit();
      return { ok: false, errorJa: res.errorJa };
    }
    commitMutation(
      `意図的例外を登録（${input.cutTitle}）`,
      res.document,
      `「${input.cutTitle}」の指摘を意図的な例外として除外しました（再確認時も維持・自動改変なし）`,
    );
    return { ok: true };
  },

  removeIntentionalException(findingKey: string): void {
    const nextDoc = removeIntentionalExceptionRule(state.document, state.scopeKey, findingKey);
    commitMutation(
      "意図的例外を解除",
      nextDoc,
      "意図的例外を解除しました（再確認で再び検査対象になります）",
    );
  },

  setFindingDecision(input: {
    readonly findingKey: string;
    readonly status: "deferred" | "acknowledged_for_manual_fix";
    readonly note?: string;
  }): void {
    const nextDoc = setFindingDecision(state.document, {
      scopeKey: state.scopeKey,
      ...input,
    });
    const label =
      input.status === "deferred" ? "指摘を保留へ変更" : "指摘を確認済み（手動修正予定）へ変更";
    commitMutation(
      label,
      nextDoc,
      input.status === "deferred"
        ? "指摘を保留にしました（脚本・絵は変更していません）"
        : "指摘を確認済みにしました（修正は人の操作で行います）",
    );
  },

  clearFindingDecision(findingKey: string): void {
    const nextDoc = clearFindingDecision(state.document, state.scopeKey, findingKey);
    commitMutation("指摘の判断を未対応へ戻す", nextDoc, "指摘の判断を未対応へ戻しました");
  },

  recordComparisonResult(input: ConsistencyComparisonInput): {
    readonly ok: boolean;
    readonly record?: ConsistencyComparisonRecord;
    readonly errorJa?: string;
  } {
    const expectedSampleId =
      input.expectedSampleId !== undefined
        ? input.expectedSampleId
        : (state.document.sampleMetaByScope[state.scopeKey]?.sampleId ?? null);

    const built = buildValidatedComparisonRecord(state.scopeKey, {
      ...input,
      expectedSampleId,
    });
    if (!built.ok || !built.record) {
      state = { ...state, statusMessage: built.errorJa ?? "比較評価の記録に失敗しました" };
      emit();
      return { ok: false, errorJa: built.errorJa };
    }

    const nextDoc = cloneStoryConsistencyDocument(state.document);
    nextDoc.comparisonRecords.push(built.record);
    commitMutation(
      `比較評価記録を追加（${built.record.sampleTitle}）`,
      nextDoc,
      `使用許可済み同一見本「${built.record.sampleTitle}」の比較評価を記録しました`,
    );
    return { ok: true, record: built.record };
  },

  removeComparisonRecord(recordId: string): void {
    const target = state.document.comparisonRecords.find((r) => r.recordId === recordId);
    if (!target) return;
    const base = cloneStoryConsistencyDocument(state.document);
    const nextDoc: StoryConsistencyDocument = {
      ...base,
      comparisonRecords: base.comparisonRecords.filter((r) => r.recordId !== recordId),
    };
    commitMutation(
      `比較評価記録を削除（${target.sampleTitle}）`,
      nextDoc,
      `比較評価記録を削除しました`,
    );
  },

  markRecheckCompleted(integritySummaryJa: string): void {
    state = {
      ...state,
      lastCheckedAtIso: new Date().toISOString(),
      recheckCount: state.recheckCount + 1,
      lastIntegritySummaryJa: integritySummaryJa,
      statusMessage: `再確認を完了しました（${integritySummaryJa}）`,
    };
    emit();
  },

  undo(): boolean {
    const prev = state.past[state.past.length - 1];
    if (!prev) return false;
    const currentStep: StoryConsistencyHistoryStep = {
      label: prev.label,
      document: cloneStoryConsistencyDocument(state.document),
      selectedFindingKey: state.selectedFindingKey,
    };
    state = {
      ...state,
      document: cloneStoryConsistencyDocument(prev.document),
      selectedFindingKey: prev.selectedFindingKey,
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
    const next = state.future[0];
    if (!next) return false;
    const currentStep: StoryConsistencyHistoryStep = {
      label: next.label,
      document: cloneStoryConsistencyDocument(state.document),
      selectedFindingKey: state.selectedFindingKey,
    };
    state = {
      ...state,
      document: cloneStoryConsistencyDocument(next.document),
      selectedFindingKey: next.selectedFindingKey,
      past: [...state.past, currentStep].slice(-MAX_HISTORY_DEPTH),
      future: state.future.slice(1),
      statusMessage: `やり直しました: ${next.label}`,
      revision: state.revision + 1,
    };
    writePersistedDocument(state.document);
    emit();
    return true;
  },

  reloadFromStorage(): void {
    const persisted = readPersistedDocument();
    state = {
      ...state,
      document: persisted ?? createEmptyStoryConsistencyDocument(),
      past: [],
      future: [],
      initialized: true,
      revision: state.revision + 1,
    };
    emit();
  },

  resetAllForTests(options?: { readonly clearStorage?: boolean }): void {
    if (options?.clearStorage ?? true) {
      removePersistedDocument();
    }
    state = createInitialState();
    emit();
  },
};
