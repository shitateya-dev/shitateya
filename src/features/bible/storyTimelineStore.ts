import { useSyncExternalStore } from "react";
import {
  clearStoryTimeBinding,
  cloneStoryTimelineDocument,
  createEmptyStoryTimelineDocument,
  getScopedStoryEvents,
  normalizeStoryTimelineDocument,
  removeStoryEvent,
  removeTemporalFact,
  reorderStoryEvent,
  resolveStoryTimelineScopeKey,
  type SetStoryTimeBindingInput,
  type StoryPointPhase,
  type StoryTimeBinding,
  type StoryTimeBindingTargetKind,
  type StoryTimelineDocument,
  type StoryTimelineEvent,
  setStoryTimeBinding,
  type TemporalFactSpan,
  type UpsertStoryEventInput,
  type UpsertTemporalFactInput,
  upsertStoryEvent,
  upsertTemporalFact,
} from "./storyTimelineEngine";
import { canUseSeriesScope, type WorldBibleContext } from "./worldBibleEngine";

export const STORY_TIMELINE_STORAGE_KEY = "shitateya.story_timeline.v1";

const MAX_HISTORY_DEPTH = 60;

export interface StoryTimelineHistoryStep {
  readonly label: string;
  readonly document: StoryTimelineDocument;
  readonly selectedEventId: string | null;
  readonly selectedPhase: StoryPointPhase;
  readonly selectedCutId: string | null;
}

export interface StoryTimelineStoreState {
  readonly context: WorldBibleContext;
  readonly scopeKey: string;
  readonly document: StoryTimelineDocument;
  readonly selectedEventId: string | null;
  readonly selectedPhase: StoryPointPhase;
  readonly selectedCutId: string | null;
  readonly compareCutId: string | null;
  readonly statusMessage: string;
  readonly past: StoryTimelineHistoryStep[];
  readonly future: StoryTimelineHistoryStep[];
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

function createInitialState(): StoryTimelineStoreState {
  const ctx = createEmptyContext();
  return {
    context: ctx,
    scopeKey: resolveStoryTimelineScopeKey(ctx),
    document: createEmptyStoryTimelineDocument(),
    selectedEventId: null,
    selectedPhase: "at",
    selectedCutId: null,
    compareCutId: null,
    statusMessage: "作中時系列の年表は必要な作品だけいつでも使えます",
    past: [],
    future: [],
    initialized: false,
    revision: 0,
  };
}

let state: StoryTimelineStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): StoryTimelineDocument | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORY_TIMELINE_STORAGE_KEY);
    if (!raw) return null;
    return normalizeStoryTimelineDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedDocument(doc: StoryTimelineDocument): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(STORY_TIMELINE_STORAGE_KEY, JSON.stringify(cloneStoryTimelineDocument(doc)));
  } catch {
    // Ignore storage quota or private browsing errors safely.
  }
}

function removePersistedDocument(): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(STORY_TIMELINE_STORAGE_KEY);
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
  nextDoc: StoryTimelineDocument,
  statusMessage: string,
  selectionOverride?: {
    readonly selectedEventId?: string | null;
    readonly selectedPhase?: StoryPointPhase;
    readonly selectedCutId?: string | null;
  },
): StoryTimelineStoreState {
  const step: StoryTimelineHistoryStep = {
    label,
    document: cloneStoryTimelineDocument(state.document),
    selectedEventId: state.selectedEventId,
    selectedPhase: state.selectedPhase,
    selectedCutId: state.selectedCutId,
  };
  const past = [...state.past, step].slice(-MAX_HISTORY_DEPTH);
  state = {
    ...state,
    document: nextDoc,
    selectedEventId:
      selectionOverride?.selectedEventId !== undefined
        ? selectionOverride.selectedEventId
        : state.selectedEventId,
    selectedPhase: selectionOverride?.selectedPhase ?? state.selectedPhase,
    selectedCutId:
      selectionOverride?.selectedCutId !== undefined
        ? selectionOverride.selectedCutId
        : state.selectedCutId,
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

export function subscribeStoryTimeline(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getStoryTimelineState(): StoryTimelineStoreState {
  return state;
}

export function useStoryTimelineState(): StoryTimelineStoreState {
  return useSyncExternalStore(subscribeStoryTimeline, getStoryTimelineState, getStoryTimelineState);
}

export const storyTimelineActions = {
  syncContext(context: WorldBibleContext): StoryTimelineStoreState {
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
    const scopeKey = resolveStoryTimelineScopeKey(normalized);

    if (!state.initialized) {
      const persisted = readPersistedDocument();
      const document = persisted ?? createEmptyStoryTimelineDocument();
      const scopedEvents = getScopedStoryEvents(document, scopeKey);
      state = {
        ...state,
        context: normalized,
        scopeKey,
        document,
        selectedEventId: scopedEvents[0]?.eventId ?? null,
        initialized: true,
        statusMessage:
          scopedEvents.length > 0
            ? `作中時系列（出来事 ${scopedEvents.length} 件）を読み込みました`
            : "作中時系列の年表は必要な作品だけいつでも使えます",
      };
      emit();
      return state;
    }

    if (sameContext(state.context, normalized)) {
      return state;
    }

    const scopeChanged = state.scopeKey !== scopeKey;
    const scopedEvents = getScopedStoryEvents(state.document, scopeKey);
    state = {
      ...state,
      context: normalized,
      scopeKey,
      selectedEventId: scopeChanged ? (scopedEvents[0]?.eventId ?? null) : state.selectedEventId,
      selectedCutId: scopeChanged ? null : state.selectedCutId,
      compareCutId: scopeChanged ? null : state.compareCutId,
      statusMessage: canUseSeriesScope(normalized)
        ? `シリーズ「${normalized.seriesTitle || normalized.seriesId}」の年表へ切り替えました`
        : "現在の作品の年表へ切り替えました",
    };
    emit();
    return state;
  },

  selectEvent(eventId: string | null, phase?: StoryPointPhase): void {
    state = {
      ...state,
      selectedEventId: eventId,
      selectedPhase: phase ?? state.selectedPhase,
    };
    emit();
  },

  setSelectedPhase(phase: StoryPointPhase): void {
    if (state.selectedPhase === phase) return;
    state = { ...state, selectedPhase: phase };
    emit();
  },

  selectCut(clipId: string | null): void {
    if (state.selectedCutId === clipId) return;
    state = { ...state, selectedCutId: clipId };
    emit();
  },

  setCompareCut(clipId: string | null): void {
    if (state.compareCutId === clipId) return;
    state = { ...state, compareCutId: clipId };
    emit();
  },

  upsertEvent(
    input: Omit<UpsertStoryEventInput, "scopeKey"> & { readonly scopeKey?: string },
  ): StoryTimelineEvent | null {
    const scopeKey = input.scopeKey?.trim() || state.scopeKey;
    const { document, event } = upsertStoryEvent(state.document, { ...input, scopeKey });
    if (!event) return null;
    commitMutation(
      `出来事「${event.title}」を保存`,
      document,
      `年表に出来事「${event.title}」を保存しました`,
      { selectedEventId: event.eventId },
    );
    return event;
  },

  removeEvent(eventId: string): void {
    const target = state.document.events.find((ev) => ev.eventId === eventId);
    if (!target) return;
    const nextDoc = removeStoryEvent(state.document, eventId);
    const remaining = getScopedStoryEvents(nextDoc, state.scopeKey);
    commitMutation(
      `出来事「${target.title}」を削除`,
      nextDoc,
      `出来事「${target.title}」を削除しました（紐づいていた場面は再確定待ちになります）`,
      {
        selectedEventId:
          state.selectedEventId === eventId
            ? (remaining[0]?.eventId ?? null)
            : state.selectedEventId,
      },
    );
  },

  reorderEvent(eventId: string, targetOrder: number): void {
    const target = state.document.events.find((ev) => ev.eventId === eventId);
    if (!target) return;
    const nextDoc = reorderStoryEvent(state.document, state.scopeKey, eventId, targetOrder);
    commitMutation(
      `出来事「${target.title}」の順序を変更`,
      nextDoc,
      `出来事「${target.title}」の順序を更新しました（固定版・カット固有例外は保持）`,
      { selectedEventId: eventId },
    );
  },

  upsertFact(
    input: Omit<UpsertTemporalFactInput, "scopeKey"> & { readonly scopeKey?: string },
  ): TemporalFactSpan | null {
    const scopeKey = input.scopeKey?.trim() || state.scopeKey;
    const { document, fact } = upsertTemporalFact(state.document, { ...input, scopeKey });
    if (!fact) return null;
    commitMutation(
      `状態「${fact.label}」を保存`,
      document,
      `有効期間付き状態「${fact.label}」を保存しました`,
    );
    return fact;
  },

  removeFact(factId: string): void {
    const target = state.document.facts.find((f) => f.factId === factId);
    if (!target) return;
    const nextDoc = removeTemporalFact(state.document, factId);
    commitMutation(
      `状態「${target.label}」を削除`,
      nextDoc,
      `状態「${target.label}」を削除しました`,
    );
  },

  setBinding(
    input: Omit<SetStoryTimeBindingInput, "scopeKey"> & { readonly scopeKey?: string },
  ): StoryTimeBinding | null {
    const scopeKey = input.scopeKey?.trim() || state.scopeKey;
    const { document, binding } = setStoryTimeBinding(state.document, { ...input, scopeKey });
    if (!binding) return null;
    const statusText =
      binding.status === "confirmed"
        ? "物語上の時点を確定しました"
        : binding.status === "ambiguous"
          ? "物語上の時点を曖昧（候補あり）として記録しました"
          : "物語上の時点を未定へ戻しました";
    commitMutation(statusText, document, statusText, {
      selectedEventId:
        binding.status === "confirmed" && binding.eventId ? binding.eventId : state.selectedEventId,
      selectedPhase: binding.status === "confirmed" ? binding.phase : state.selectedPhase,
      selectedCutId: binding.targetKind === "cut" ? binding.targetId : state.selectedCutId,
    });
    return binding;
  },

  clearBinding(targetKind: StoryTimeBindingTargetKind, targetId: string): void {
    const nextDoc = clearStoryTimeBinding(state.document, targetKind, targetId);
    commitMutation("物語上の時点指定を解除", nextDoc, "物語上の時点指定を解除しました");
  },

  undo(): boolean {
    const prev = state.past[state.past.length - 1];
    if (!prev) return false;
    const currentStep: StoryTimelineHistoryStep = {
      label: prev.label,
      document: cloneStoryTimelineDocument(state.document),
      selectedEventId: state.selectedEventId,
      selectedPhase: state.selectedPhase,
      selectedCutId: state.selectedCutId,
    };
    state = {
      ...state,
      document: cloneStoryTimelineDocument(prev.document),
      selectedEventId: prev.selectedEventId,
      selectedPhase: prev.selectedPhase,
      selectedCutId: prev.selectedCutId,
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
    const currentStep: StoryTimelineHistoryStep = {
      label: next.label,
      document: cloneStoryTimelineDocument(state.document),
      selectedEventId: state.selectedEventId,
      selectedPhase: state.selectedPhase,
      selectedCutId: state.selectedCutId,
    };
    state = {
      ...state,
      document: cloneStoryTimelineDocument(next.document),
      selectedEventId: next.selectedEventId,
      selectedPhase: next.selectedPhase,
      selectedCutId: next.selectedCutId,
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
    const document = persisted ?? createEmptyStoryTimelineDocument();
    const scopedEvents = getScopedStoryEvents(document, state.scopeKey);
    state = {
      ...state,
      document,
      selectedEventId: scopedEvents[0]?.eventId ?? null,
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
