import { useSyncExternalStore } from "react";
import {
  applyShotCastingPreset,
  assignCutToScene,
  type CastingSceneGroup,
  type CastingScopeLevel,
  type CastMemberFieldKey,
  type CastSubjectKind,
  clearCastMemberFieldOverride,
  clearConditionFieldOverride,
  cloneShotCastingDocument,
  createEmptyShotCastingDocument,
  createManualCut,
  createSceneGroup,
  type FieldOverride,
  type ManualCutEntry,
  normalizeShotCastingDocument,
  overrideField,
  removeManualCut,
  removeSceneGroup,
  type SceneConditionFieldKey,
  type ShotCastingDocument,
  type ShotCastingPresetKind,
  setCastMemberFieldOverride,
  setConditionFieldOverride,
  type TimelineCutDescriptor,
  updateSceneGroup,
} from "./shotCastingEngine";
import type { WorldBibleContext, WorldBibleEntry } from "./worldBibleEngine";

export const SHOT_CASTING_STORAGE_KEY = "shitateya.shot_casting.v1";

const MAX_HISTORY_DEPTH = 60;

export type WorldBibleWorkspaceTab =
  "articles" | "graph" | "map" | "timeline" | "casting" | "versions" | "consistency" | "sync";

export interface ShotCastingContext extends WorldBibleContext {
  readonly episodeId?: string | null;
  readonly episodeTitle?: string | null;
  readonly episodeNumber?: number | null;
}

export interface ShotCastingHistoryStep {
  readonly label: string;
  readonly document: ShotCastingDocument;
  readonly selectedLevel: CastingScopeLevel;
  readonly selectedSceneId: string | null;
  readonly selectedClipId: string | null;
}

export interface ShotCastingStoreState {
  readonly activeTab: WorldBibleWorkspaceTab;
  readonly context: ShotCastingContext;
  readonly document: ShotCastingDocument;
  readonly selectedLevel: CastingScopeLevel;
  readonly selectedSceneId: string | null;
  readonly selectedClipId: string | null;
  readonly statusMessage: string;
  readonly past: ShotCastingHistoryStep[];
  readonly future: ShotCastingHistoryStep[];
  readonly initialized: boolean;
  readonly revision: number;
}

type Listener = () => void;

const listeners = new Set<Listener>();

function createEmptyContext(): ShotCastingContext {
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

function createInitialState(): ShotCastingStoreState {
  return {
    activeTab: "articles",
    context: createEmptyContext(),
    document: createEmptyShotCastingDocument(),
    selectedLevel: "cut",
    selectedSceneId: null,
    selectedClipId: null,
    statusMessage: "場面・カット割り当ての準備ができました",
    past: [],
    future: [],
    initialized: false,
    revision: 0,
  };
}

let state: ShotCastingStoreState = createInitialState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getLocalStorageSafe(): Storage | null {
  if (typeof globalThis === "undefined") return null;
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}

function readPersistedDocument(): ShotCastingDocument | null {
  const storage = getLocalStorageSafe();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SHOT_CASTING_STORAGE_KEY);
    if (!raw) return null;
    return normalizeShotCastingDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writePersistedDocument(doc: ShotCastingDocument): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.setItem(SHOT_CASTING_STORAGE_KEY, JSON.stringify(cloneShotCastingDocument(doc)));
  } catch {
    // Ignore storage quota or private browsing errors safely.
  }
}

function removePersistedDocument(): void {
  const storage = getLocalStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(SHOT_CASTING_STORAGE_KEY);
  } catch {
    // Ignore storage errors safely.
  }
}

function sameContext(a: ShotCastingContext, b: ShotCastingContext): boolean {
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
  nextDoc: ShotCastingDocument,
  statusMessage: string,
  selectionOverride?: {
    readonly selectedLevel?: CastingScopeLevel;
    readonly selectedSceneId?: string | null;
    readonly selectedClipId?: string | null;
  },
): ShotCastingStoreState {
  const historyStep: ShotCastingHistoryStep = {
    label,
    document: cloneShotCastingDocument(state.document),
    selectedLevel: state.selectedLevel,
    selectedSceneId: state.selectedSceneId,
    selectedClipId: state.selectedClipId,
  };
  const past = [...state.past, historyStep].slice(-MAX_HISTORY_DEPTH);
  state = {
    ...state,
    document: nextDoc,
    selectedLevel: selectionOverride?.selectedLevel ?? state.selectedLevel,
    selectedSceneId:
      selectionOverride?.selectedSceneId !== undefined
        ? selectionOverride.selectedSceneId
        : state.selectedSceneId,
    selectedClipId:
      selectionOverride?.selectedClipId !== undefined
        ? selectionOverride.selectedClipId
        : state.selectedClipId,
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

export function subscribeShotCasting(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getShotCastingState(): ShotCastingStoreState {
  return state;
}

export function useShotCastingState(): ShotCastingStoreState {
  return useSyncExternalStore(subscribeShotCasting, getShotCastingState, getShotCastingState);
}

export const shotCastingActions = {
  setActiveTab(tab: WorldBibleWorkspaceTab): void {
    if (state.activeTab === tab) return;
    state = { ...state, activeTab: tab };
    emit();
  },

  syncContext(context: ShotCastingContext): ShotCastingStoreState {
    const normalized: ShotCastingContext = {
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
      const document = persisted ?? createEmptyShotCastingDocument();
      const projectScenes = normalized.projectId
        ? document.scenes.filter((s) => s.projectId === normalized.projectId)
        : document.scenes;
      state = {
        ...state,
        context: normalized,
        document,
        selectedSceneId: projectScenes[0]?.sceneId ?? null,
        initialized: true,
        statusMessage:
          Object.keys(document.layers).length > 0
            ? `場面・カット割り当て（${Object.keys(document.layers).length} 階層）を読み込みました`
            : "絵コンテ前でもタイムラインのクリップから割り当てできます",
      };
      emit();
      return state;
    }

    if (sameContext(state.context, normalized)) {
      return state;
    }

    const projectChanged = state.context.projectId !== normalized.projectId;
    const projectScenes = normalized.projectId
      ? state.document.scenes.filter((s) => s.projectId === normalized.projectId)
      : state.document.scenes;

    state = {
      ...state,
      context: normalized,
      selectedSceneId: projectChanged ? (projectScenes[0]?.sceneId ?? null) : state.selectedSceneId,
      selectedClipId: projectChanged ? null : state.selectedClipId,
      statusMessage: "現在の作品・シリーズの割り当てへ切り替えました",
    };
    emit();
    return state;
  },

  selectScope(
    level: CastingScopeLevel,
    options?: { readonly sceneId?: string | null; readonly clipId?: string | null },
  ): void {
    const nextSceneId = options?.sceneId !== undefined ? options.sceneId : state.selectedSceneId;
    const nextClipId = options?.clipId !== undefined ? options.clipId : state.selectedClipId;
    if (
      state.selectedLevel === level &&
      state.selectedSceneId === nextSceneId &&
      state.selectedClipId === nextClipId
    ) {
      return;
    }
    state = {
      ...state,
      selectedLevel: level,
      selectedSceneId: nextSceneId,
      selectedClipId: nextClipId,
    };
    emit();
  },

  setConditionField(
    level: CastingScopeLevel,
    targetId: string,
    fieldKey: SceneConditionFieldKey,
    override: FieldOverride<string>,
    label?: string,
  ): void {
    const nextDoc = setConditionFieldOverride(state.document, level, targetId, fieldKey, override);
    const modeLabel =
      override.mode === "override"
        ? "例外指定"
        : override.mode === "exclude"
          ? "意図的除外"
          : "上位継承へ戻す";
    commitMutation(
      label ?? `環境条件（${fieldKey}）を${modeLabel}`,
      nextDoc,
      label ?? `環境条件を更新しました（${modeLabel}）`,
    );
  },

  clearConditionField(
    level: CastingScopeLevel,
    targetId: string,
    fieldKey: SceneConditionFieldKey,
  ): void {
    const nextDoc = clearConditionFieldOverride(state.document, level, targetId, fieldKey);
    commitMutation(
      `環境条件（${fieldKey}）の例外を解除`,
      nextDoc,
      "例外を外して上位階層の指定へ戻しました",
    );
  },

  setCastMemberField(
    level: CastingScopeLevel,
    targetId: string,
    subject: {
      readonly entryId: string;
      readonly subjectKind: CastSubjectKind;
      readonly fallbackTitle: string;
    },
    fieldKey: CastMemberFieldKey,
    override: FieldOverride<string> | FieldOverride<boolean>,
    label?: string,
  ): void {
    const nextDoc = setCastMemberFieldOverride(
      state.document,
      level,
      targetId,
      subject,
      fieldKey,
      override,
    );
    const modeLabel =
      override.mode === "override"
        ? "例外指定"
        : override.mode === "exclude"
          ? "意図的除外"
          : "上位継承へ戻す";
    commitMutation(
      label ?? `「${subject.fallbackTitle}」を更新（${modeLabel}）`,
      nextDoc,
      label ?? `「${subject.fallbackTitle}」を更新しました（${modeLabel}）`,
    );
  },

  clearCastMemberField(
    level: CastingScopeLevel,
    targetId: string,
    entryId: string,
    fieldKey: CastMemberFieldKey,
  ): void {
    const nextDoc = clearCastMemberFieldOverride(
      state.document,
      level,
      targetId,
      entryId,
      fieldKey,
    );
    commitMutation(`登場素材の例外を解除`, nextDoc, "例外を外して上位階層の指定へ戻しました");
  },

  addCastSubject(
    level: CastingScopeLevel,
    targetId: string,
    subject: {
      readonly entryId: string;
      readonly subjectKind: CastSubjectKind;
      readonly fallbackTitle: string;
      readonly initialAgeOrVariant?: string;
      readonly initialCostumeOrColor?: string;
      readonly initialProps?: string;
      readonly reason?: string;
    },
  ): void {
    let nextDoc = setCastMemberFieldOverride(
      state.document,
      level,
      targetId,
      subject,
      "presence",
      overrideField(true, subject.reason ?? ""),
    );
    if (subject.initialAgeOrVariant?.trim()) {
      nextDoc = setCastMemberFieldOverride(
        nextDoc,
        level,
        targetId,
        subject,
        "ageOrVariant",
        overrideField(subject.initialAgeOrVariant.trim(), subject.reason ?? ""),
      );
    }
    if (subject.initialCostumeOrColor?.trim()) {
      nextDoc = setCastMemberFieldOverride(
        nextDoc,
        level,
        targetId,
        subject,
        "costumeOrColor",
        overrideField(subject.initialCostumeOrColor.trim(), subject.reason ?? ""),
      );
    }
    if (subject.initialProps?.trim()) {
      nextDoc = setCastMemberFieldOverride(
        nextDoc,
        level,
        targetId,
        subject,
        "props",
        overrideField(subject.initialProps.trim(), subject.reason ?? ""),
      );
    }
    commitMutation(
      `「${subject.fallbackTitle}」を割り当て`,
      nextDoc,
      `「${subject.fallbackTitle}」を割り当てました`,
    );
  },

  createScene(input: {
    readonly sceneId?: string;
    readonly title: string;
    readonly summary?: string;
    readonly kindTag?: string;
  }): CastingSceneGroup {
    const projectId = state.context.projectId?.trim() || "project_default";
    const { document: nextDoc, scene } = createSceneGroup(state.document, {
      ...input,
      projectId,
    });
    commitMutation(
      `場面「${scene.title}」を作成`,
      nextDoc,
      `場面「${scene.title}」を作成しました`,
      {
        selectedLevel: "scene",
        selectedSceneId: scene.sceneId,
      },
    );
    return scene;
  },

  updateScene(
    sceneId: string,
    patch: { readonly title?: string; readonly summary?: string; readonly kindTag?: string },
  ): void {
    const nextDoc = updateSceneGroup(state.document, sceneId, patch);
    commitMutation("場面情報を更新", nextDoc, "場面情報を更新しました");
  },

  removeScene(sceneId: string): void {
    const target = state.document.scenes.find((s) => s.sceneId === sceneId);
    const nextDoc = removeSceneGroup(state.document, sceneId);
    commitMutation(
      `場面「${target?.title ?? sceneId}」を削除`,
      nextDoc,
      `場面「${target?.title ?? sceneId}」を削除しました`,
      {
        selectedSceneId: state.selectedSceneId === sceneId ? null : state.selectedSceneId,
        selectedLevel: state.selectedSceneId === sceneId ? "project" : state.selectedLevel,
      },
    );
  },

  assignCutToScene(clipId: string, sceneId: string | null): void {
    const nextDoc = assignCutToScene(state.document, clipId, sceneId);
    const sceneTitle = sceneId
      ? (state.document.scenes.find((s) => s.sceneId === sceneId)?.title ?? "場面")
      : "未所属";
    commitMutation(
      `カットの場面を「${sceneTitle}」へ変更`,
      nextDoc,
      `カットの所属場面を「${sceneTitle}」へ変更しました`,
    );
  },

  addManualCut(input: {
    readonly clipId?: string;
    readonly name: string;
    readonly durationMs?: number;
  }): ManualCutEntry {
    const projectId = state.context.projectId?.trim() || "project_default";
    const { document: nextDoc, cut } = createManualCut(state.document, {
      ...input,
      projectId,
    });
    commitMutation(
      `絵コンテ前カット「${cut.name}」を追加`,
      nextDoc,
      `絵コンテ前カット「${cut.name}」を追加しました`,
      {
        selectedLevel: "cut",
        selectedClipId: cut.clipId,
      },
    );
    return cut;
  },

  removeManualCut(clipId: string): void {
    const target = state.document.manualCuts.find((c) => c.clipId === clipId);
    const nextDoc = removeManualCut(state.document, clipId);
    commitMutation(
      `カット「${target?.name ?? clipId}」を削除`,
      nextDoc,
      `カット「${target?.name ?? clipId}」を削除しました`,
      {
        selectedClipId: state.selectedClipId === clipId ? null : state.selectedClipId,
      },
    );
  },

  applyPreset(
    preset: ShotCastingPresetKind,
    bibleEntries: readonly WorldBibleEntry[],
    timelineCuts: readonly TimelineCutDescriptor[],
  ): void {
    const applied = applyShotCastingPreset(
      state.document,
      preset,
      state.context,
      bibleEntries,
      timelineCuts,
    );
    const presetLabel =
      preset === "narrative_flashback"
        ? "物語・回想シーン確認プリセット"
        : "広告・商品カラー切替プリセット";
    commitMutation(`${presetLabel}を適用`, applied.document, `${presetLabel}を適用しました`, {
      selectedLevel: applied.focusLevel,
      selectedSceneId: applied.focusSceneId,
      selectedClipId: applied.focusClipId,
    });
  },

  undo(): boolean {
    const previous = state.past[state.past.length - 1];
    if (!previous) return false;
    const currentStep: ShotCastingHistoryStep = {
      label: previous.label,
      document: cloneShotCastingDocument(state.document),
      selectedLevel: state.selectedLevel,
      selectedSceneId: state.selectedSceneId,
      selectedClipId: state.selectedClipId,
    };
    state = {
      ...state,
      document: cloneShotCastingDocument(previous.document),
      selectedLevel: previous.selectedLevel,
      selectedSceneId: previous.selectedSceneId,
      selectedClipId: previous.selectedClipId,
      past: state.past.slice(0, -1),
      future: [currentStep, ...state.future].slice(0, MAX_HISTORY_DEPTH),
      statusMessage: `元に戻しました: ${previous.label}`,
      revision: state.revision + 1,
    };
    writePersistedDocument(state.document);
    emit();
    return true;
  },

  redo(): boolean {
    const next = state.future[0];
    if (!next) return false;
    const currentStep: ShotCastingHistoryStep = {
      label: next.label,
      document: cloneShotCastingDocument(state.document),
      selectedLevel: state.selectedLevel,
      selectedSceneId: state.selectedSceneId,
      selectedClipId: state.selectedClipId,
    };
    state = {
      ...state,
      document: cloneShotCastingDocument(next.document),
      selectedLevel: next.selectedLevel,
      selectedSceneId: next.selectedSceneId,
      selectedClipId: next.selectedClipId,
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
      document: persisted ?? createEmptyShotCastingDocument(),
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
