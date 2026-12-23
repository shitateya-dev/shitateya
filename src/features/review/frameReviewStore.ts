import { useSyncExternalStore } from "react";
import {
  FRAME_REVIEW_MAX_ANNOTATIONS,
  FRAME_REVIEW_MAX_BODY_LEN,
  FRAME_REVIEW_MAX_META_LEN,
  FRAME_REVIEW_MAX_ONION_SKIN_RADIUS,
  FRAME_REVIEW_MAX_REPLIES_PER_ANNOTATION,
  FRAME_REVIEW_UNDO_LIMIT,
  type FrameReviewAnnotation,
  type FrameReviewColorToken,
  type FrameReviewDraftInput,
  type FrameReviewFilterState,
  type FrameReviewImportMode,
  type FrameReviewOnionSkinConfig,
  type FrameReviewPriority,
  type FrameReviewReply,
  type FrameReviewShape,
  type FrameReviewStatus,
  type FrameReviewTimelineRate,
  type FrameReviewTool,
  parseAndValidateFrameReviewPack,
  serializeFrameReviewStoragePack,
  validateDraftInput,
} from "./frameReviewEngine";

export const FRAME_REVIEW_STORAGE_PREFIX = "shitateya.frameReview.v1:";

export interface FrameReviewHistorySnapshot {
  readonly annotations: readonly FrameReviewAnnotation[];
  readonly nextPinNumber: number;
}

export interface FrameReviewProjectBucket {
  readonly projectKey: string;
  readonly annotations: readonly FrameReviewAnnotation[];
  readonly nextPinNumber: number;
  readonly past: readonly FrameReviewHistorySnapshot[];
  readonly future: readonly FrameReviewHistorySnapshot[];
  readonly loadedFromStorage: boolean;
}

export interface FrameReviewStoreSnapshot {
  readonly activeProjectKey: string;
  readonly panelOpen: boolean;
  readonly activeTool: FrameReviewTool;
  readonly activeColorToken: FrameReviewColorToken;
  readonly defaultAuthor: string;
  readonly defaultAssignee: string;
  readonly defaultVersionTag: string;
  readonly defaultPriority: FrameReviewPriority;
  readonly onionSkin: FrameReviewOnionSkinConfig;
  readonly filter: FrameReviewFilterState;
  readonly selectedAnnotationId: string | null;
  readonly pendingShape: FrameReviewShape | null;
  readonly pendingStartFrame: number | null;
  readonly errorMessage: string | null;
  readonly noticeMessage: string | null;
  readonly busy: boolean;
  readonly buckets: Readonly<Record<string, FrameReviewProjectBucket>>;
}

export interface FrameReviewMutationResult<T = true> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

let customStorageOverride: StorageLike | null | undefined;
let idSequence = 1;

function resolveStorage(): StorageLike | null {
  if (customStorageOverride !== undefined) return customStorageOverride;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizeProjectKey(projectId: string | null | undefined): string {
  const raw = (projectId ?? "").trim();
  return raw ? raw : "__default__";
}

function buildStorageKey(projectKey: string): string {
  return `${FRAME_REVIEW_STORAGE_PREFIX}${encodeURIComponent(projectKey)}`;
}

function createEmptyBucket(
  projectKey: string,
  loadedFromStorage = false,
): FrameReviewProjectBucket {
  return {
    projectKey,
    annotations: [],
    nextPinNumber: 1,
    past: [],
    future: [],
    loadedFromStorage,
  };
}

function createInitialState(): FrameReviewStoreSnapshot {
  return {
    activeProjectKey: "__default__",
    panelOpen: false,
    activeTool: "select",
    activeColorToken: "danger",
    defaultAuthor: "監督",
    defaultAssignee: "編集担当",
    defaultVersionTag: "v1",
    defaultPriority: "high",
    onionSkin: {
      enabled: false,
      radiusFrames: 3,
    },
    filter: {
      status: "all",
      versionTag: "all",
      query: "",
    },
    selectedAnnotationId: null,
    pendingShape: null,
    pendingStartFrame: null,
    errorMessage: null,
    noticeMessage: null,
    busy: false,
    buckets: {},
  };
}

let state: FrameReviewStoreSnapshot = createInitialState();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateState(next: FrameReviewStoreSnapshot): void {
  state = next;
  emit();
}

function mintId(prefix: string): string {
  idSequence += 1;
  return `${prefix}_${Date.now().toString(36)}_${idSequence.toString(36)}`;
}

function hasControlChars(text: string, allowNewlines: boolean): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlines && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function loadBucketFromStorage(projectKey: string): {
  readonly bucket: FrameReviewProjectBucket;
  readonly error: string | null;
} {
  const storage = resolveStorage();
  if (!storage) {
    return { bucket: createEmptyBucket(projectKey, true), error: null };
  }
  const key = buildStorageKey(projectKey);
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return {
      bucket: createEmptyBucket(projectKey, true),
      error: "保存領域の読み込みに失敗しました。メモリ上で続行します。",
    };
  }
  if (!raw) {
    return { bucket: createEmptyBucket(projectKey, true), error: null };
  }
  const validated = parseAndValidateFrameReviewPack(raw);
  if (!validated.ok || !validated.value) {
    return {
      bucket: createEmptyBucket(projectKey, true),
      error: `保存済み注釈データが破損しているため安全に初期状態で開きました（${validated.error ?? "形式不正"}）。`,
    };
  }
  return {
    bucket: {
      projectKey,
      annotations: validated.value.annotations,
      nextPinNumber: validated.value.nextPinNumber,
      past: [],
      future: [],
      loadedFromStorage: true,
    },
    error: null,
  };
}

function ensureBucketLoaded(projectKey: string): {
  readonly bucket: FrameReviewProjectBucket;
  readonly loadError: string | null;
} {
  const existing = state.buckets[projectKey];
  if (existing?.loadedFromStorage) {
    return { bucket: existing, loadError: null };
  }
  const { bucket, error } = loadBucketFromStorage(projectKey);
  return { bucket, loadError: error };
}

/**
 * Persists a project bucket with immediate read-back verification.
 * On any write error or read-back mismatch, restores previous storage content
 * so storage and memory remain atomically consistent.
 */
function persistBucketWithRollback(
  bucket: FrameReviewProjectBucket,
  rate?: FrameReviewTimelineRate | null,
): FrameReviewMutationResult<true> {
  const storage = resolveStorage();
  if (!storage) {
    return { ok: true, value: true };
  }
  const key = buildStorageKey(bucket.projectKey);
  let prevRaw: string | null = null;
  let hadPrev = false;
  try {
    prevRaw = storage.getItem(key);
    hadPrev = prevRaw !== null;
  } catch {
    return {
      ok: false,
      error: "保存領域へアクセスできないため変更を保存できませんでした。直前の状態へ戻しました。",
    };
  }

  const serialized = serializeFrameReviewStoragePack(
    bucket.annotations,
    bucket.nextPinNumber,
    rate,
  );
  const preflight = parseAndValidateFrameReviewPack(serialized);
  if (!preflight.ok) {
    return {
      ok: false,
      error: `保存データの上限または整合性検査を超えたため、変更を保存せず巻き戻しました（${preflight.error ?? "形式不正"}）。`,
    };
  }
  const restorePrev = () => {
    try {
      if (hadPrev && prevRaw !== null) {
        storage.setItem(key, prevRaw);
      } else {
        storage.removeItem(key);
      }
    } catch {
      // Best-effort rollback when storage itself is failing
    }
  };

  try {
    storage.setItem(key, serialized);
    const readBack = storage.getItem(key);
    if (readBack !== serialized) {
      restorePrev();
      return {
        ok: false,
        error: "保存内容の整合性確認（読み戻し検証）に失敗したため、変更を巻き戻しました。",
      };
    }
    return { ok: true, value: true };
  } catch {
    restorePrev();
    return {
      ok: false,
      error: "保存領域への書き込みに失敗したため（容量超過等）、変更を巻き戻しました。",
    };
  }
}

function commitBucketChange(
  projectKey: string,
  prevBucket: FrameReviewProjectBucket,
  nextBucket: FrameReviewProjectBucket,
  rate: FrameReviewTimelineRate | null | undefined,
  extraStatePatch: Partial<FrameReviewStoreSnapshot>,
  noticeMessage: string | null,
): FrameReviewMutationResult<true> {
  const persistRes = persistBucketWithRollback(nextBucket, rate);
  if (!persistRes.ok) {
    // Roll back memory and Undo/Redo history completely
    updateState({
      ...state,
      buckets: {
        ...state.buckets,
        [projectKey]: prevBucket,
      },
      errorMessage: persistRes.error ?? "注釈の保存に失敗しました。",
      noticeMessage: null,
    });
    return { ok: false, error: persistRes.error };
  }
  updateState({
    ...state,
    ...extraStatePatch,
    buckets: {
      ...state.buckets,
      [projectKey]: nextBucket,
    },
    errorMessage: null,
    noticeMessage,
  });
  return { ok: true, value: true };
}

function pushUndo(
  prevBucket: FrameReviewProjectBucket,
  nextAnnotations: readonly FrameReviewAnnotation[],
  nextPinNumber: number,
): FrameReviewProjectBucket {
  const snapshot: FrameReviewHistorySnapshot = {
    annotations: prevBucket.annotations,
    nextPinNumber: prevBucket.nextPinNumber,
  };
  const nextPast = [...prevBucket.past.slice(-(FRAME_REVIEW_UNDO_LIMIT - 1)), snapshot];
  return {
    ...prevBucket,
    annotations: nextAnnotations,
    nextPinNumber,
    past: nextPast,
    future: [],
    loadedFromStorage: true,
  };
}

export function getFrameReviewStoreSnapshot(): FrameReviewStoreSnapshot {
  return state;
}

export function subscribeFrameReviewStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFrameReviewStore(): FrameReviewStoreSnapshot {
  return useSyncExternalStore(
    subscribeFrameReviewStore,
    getFrameReviewStoreSnapshot,
    getFrameReviewStoreSnapshot,
  );
}

export function getActiveFrameReviewBucket(
  snapshot: FrameReviewStoreSnapshot = state,
  projectId?: string | null,
): FrameReviewProjectBucket {
  const key = projectId !== undefined ? normalizeProjectKey(projectId) : snapshot.activeProjectKey;
  return snapshot.buckets[key] ?? createEmptyBucket(key, false);
}

export const frameReviewStoreActions = {
  /** Test seam for injecting a failing/mock storage implementation. */
  setStorageForTesting(storage: StorageLike | null | undefined): void {
    customStorageOverride = storage;
  },

  resetAllForTesting(): void {
    customStorageOverride = undefined;
    idSequence = 1;
    state = createInitialState();
    emit();
  },

  setActiveProject(projectId: string | null | undefined): void {
    const key = normalizeProjectKey(projectId);
    if (key === state.activeProjectKey && state.buckets[key]?.loadedFromStorage) {
      return;
    }
    const switchingProject = key !== state.activeProjectKey;
    const { bucket, loadError } = ensureBucketLoaded(key);
    updateState({
      ...state,
      activeProjectKey: key,
      // Never carry over drafts, selection, or pending shapes across projects
      selectedAnnotationId: switchingProject ? null : state.selectedAnnotationId,
      pendingShape: switchingProject ? null : state.pendingShape,
      pendingStartFrame: switchingProject ? null : state.pendingStartFrame,
      errorMessage: loadError ?? (switchingProject ? null : state.errorMessage),
      noticeMessage: switchingProject ? null : state.noticeMessage,
      buckets: {
        ...state.buckets,
        [key]: bucket,
      },
    });
  },

  setPanelOpen(open: boolean): void {
    if (state.panelOpen === open) return;
    updateState({
      ...state,
      panelOpen: open,
      activeTool: open ? state.activeTool : "select",
      pendingShape: open ? state.pendingShape : null,
      pendingStartFrame: open ? state.pendingStartFrame : null,
    });
  },

  togglePanelOpen(): void {
    this.setPanelOpen(!state.panelOpen);
  },

  setActiveTool(tool: FrameReviewTool): void {
    if (state.activeTool === tool) return;
    updateState({
      ...state,
      activeTool: tool,
      pendingShape: tool === "select" ? null : state.pendingShape,
      pendingStartFrame: tool === "select" ? null : state.pendingStartFrame,
    });
  },

  setActiveColorToken(colorToken: FrameReviewColorToken): void {
    if (state.activeColorToken === colorToken) return;
    updateState({ ...state, activeColorToken: colorToken });
  },

  setDefaults(
    patch: Partial<
      Pick<
        FrameReviewStoreSnapshot,
        "defaultAuthor" | "defaultAssignee" | "defaultVersionTag" | "defaultPriority"
      >
    >,
  ): void {
    updateState({ ...state, ...patch });
  },

  setOnionSkin(patch: Partial<FrameReviewOnionSkinConfig>): void {
    const radius =
      patch.radiusFrames !== undefined && Number.isFinite(patch.radiusFrames)
        ? Math.max(1, Math.min(FRAME_REVIEW_MAX_ONION_SKIN_RADIUS, Math.round(patch.radiusFrames)))
        : state.onionSkin.radiusFrames;
    updateState({
      ...state,
      onionSkin: {
        enabled: patch.enabled ?? state.onionSkin.enabled,
        radiusFrames: radius,
      },
    });
  },

  setFilter(patch: Partial<FrameReviewFilterState>): void {
    updateState({
      ...state,
      filter: {
        status: patch.status ?? state.filter.status,
        versionTag: patch.versionTag ?? state.filter.versionTag,
        query: patch.query ?? state.filter.query,
      },
    });
  },

  setSelectedAnnotationId(id: string | null): void {
    if (state.selectedAnnotationId === id) return;
    updateState({ ...state, selectedAnnotationId: id });
  },

  setPendingShape(shape: FrameReviewShape | null, startFrame: number | null): void {
    updateState({
      ...state,
      pendingShape: shape,
      pendingStartFrame: shape ? startFrame : null,
      errorMessage: null,
    });
  },

  clearError(): void {
    if (state.errorMessage === null) return;
    updateState({ ...state, errorMessage: null });
  },

  clearNotice(): void {
    if (state.noticeMessage === null) return;
    updateState({ ...state, noticeMessage: null });
  },

  setError(message: string): void {
    updateState({ ...state, errorMessage: message, noticeMessage: null });
  },

  setNotice(message: string): void {
    updateState({ ...state, noticeMessage: message, errorMessage: null });
  },

  setBusy(busy: boolean): void {
    if (state.busy === busy) return;
    updateState({ ...state, busy });
  },

  addAnnotation(
    draft: FrameReviewDraftInput,
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<FrameReviewAnnotation> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const validation = validateDraftInput(draft);
    if (!validation.ok || !validation.value) {
      updateState({ ...state, errorMessage: validation.error ?? "入力内容が不正です。" });
      return { ok: false, error: validation.error };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    if (prevBucket.annotations.length >= FRAME_REVIEW_MAX_ANNOTATIONS) {
      const error = `注釈件数が上限（${FRAME_REVIEW_MAX_ANNOTATIONS} 件）に達しているため追加できません。`;
      updateState({ ...state, errorMessage: error });
      return { ok: false, error };
    }
    const now = new Date().toISOString();
    const valid = validation.value;
    const pinNumber = prevBucket.nextPinNumber;
    const annotation: FrameReviewAnnotation = {
      id: mintId("fra"),
      pinNumber,
      startFrame: valid.startFrame,
      endFrame: valid.endFrame,
      shape: valid.shape,
      colorToken: valid.colorToken,
      title: valid.title,
      body: valid.body,
      author: valid.author,
      assignee: valid.assignee,
      priority: valid.priority,
      status: "open",
      versionTag: valid.versionTag,
      replies: [],
      createdAt: now,
      updatedAt: now,
    };
    const nextBucket = pushUndo(prevBucket, [...prevBucket.annotations, annotation], pinNumber + 1);
    const res = commitBucketChange(
      key,
      prevBucket,
      nextBucket,
      rate,
      {
        activeProjectKey: key,
        selectedAnnotationId: annotation.id,
        pendingShape: null,
        pendingStartFrame: null,
        defaultAuthor: valid.author,
        defaultAssignee: valid.assignee,
        defaultVersionTag: valid.versionTag,
        defaultPriority: valid.priority,
      },
      `注釈 #${pinNumber} を保存しました`,
    );
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, value: annotation };
  },

  updateAnnotationStatus(
    annotationId: string,
    status: FrameReviewStatus,
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<true> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    const target = prevBucket.annotations.find((item) => item.id === annotationId);
    if (!target) return { ok: false, error: "対象の注釈が見つかりません。" };
    if (target.status === status) return { ok: true, value: true };
    const now = new Date().toISOString();
    const nextAnnotations = prevBucket.annotations.map((item) =>
      item.id === annotationId ? { ...item, status, updatedAt: now } : item,
    );
    const nextBucket = pushUndo(prevBucket, nextAnnotations, prevBucket.nextPinNumber);
    return commitBucketChange(key, prevBucket, nextBucket, rate, {}, null);
  },

  updateAnnotationContent(
    annotationId: string,
    patch: Partial<
      Pick<
        FrameReviewAnnotation,
        "title" | "body" | "assignee" | "priority" | "versionTag" | "startFrame" | "endFrame"
      >
    >,
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<true> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    const target = prevBucket.annotations.find((item) => item.id === annotationId);
    if (!target) return { ok: false, error: "対象の注釈が見つかりません。" };
    const merged: FrameReviewDraftInput = {
      startFrame: patch.startFrame ?? target.startFrame,
      endFrame: patch.endFrame ?? target.endFrame,
      shape: target.shape,
      colorToken: target.colorToken,
      title: patch.title ?? target.title,
      body: patch.body ?? target.body,
      author: target.author,
      assignee: patch.assignee ?? target.assignee,
      priority: patch.priority ?? target.priority,
      versionTag: patch.versionTag ?? target.versionTag,
    };
    const validation = validateDraftInput(merged);
    if (!validation.ok || !validation.value) {
      updateState({ ...state, errorMessage: validation.error ?? "更新内容が不正です。" });
      return { ok: false, error: validation.error };
    }
    const valid = validation.value;
    const now = new Date().toISOString();
    const nextAnnotations = prevBucket.annotations.map((item) =>
      item.id === annotationId
        ? {
            ...item,
            startFrame: valid.startFrame,
            endFrame: valid.endFrame,
            title: valid.title,
            body: valid.body,
            assignee: valid.assignee,
            priority: valid.priority,
            versionTag: valid.versionTag,
            updatedAt: now,
          }
        : item,
    );
    const nextBucket = pushUndo(prevBucket, nextAnnotations, prevBucket.nextPinNumber);
    return commitBucketChange(
      key,
      prevBucket,
      nextBucket,
      rate,
      {},
      `注釈 #${target.pinNumber} を更新しました`,
    );
  },

  addReply(
    annotationId: string,
    authorRaw: string,
    bodyRaw: string,
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<FrameReviewReply> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const body = bodyRaw.trim();
    if (!body) {
      const error = "返信内容を入力してください。";
      updateState({ ...state, errorMessage: error });
      return { ok: false, error };
    }
    if (body.length > FRAME_REVIEW_MAX_BODY_LEN || hasControlChars(body, true)) {
      const error = `返信内容は ${FRAME_REVIEW_MAX_BODY_LEN} 文字以内（制御文字なし）で入力してください。`;
      updateState({ ...state, errorMessage: error });
      return { ok: false, error };
    }
    const author = authorRaw.trim() || state.defaultAuthor || "確認者";
    if (author.length > FRAME_REVIEW_MAX_META_LEN || hasControlChars(author, false)) {
      const error = `返信者名は ${FRAME_REVIEW_MAX_META_LEN} 文字以内で入力してください。`;
      updateState({ ...state, errorMessage: error });
      return { ok: false, error };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    const target = prevBucket.annotations.find((item) => item.id === annotationId);
    if (!target) return { ok: false, error: "対象の注釈が見つかりません。" };
    if (target.replies.length >= FRAME_REVIEW_MAX_REPLIES_PER_ANNOTATION) {
      const error = `返信件数が上限（${FRAME_REVIEW_MAX_REPLIES_PER_ANNOTATION} 件）に達しています。`;
      updateState({ ...state, errorMessage: error });
      return { ok: false, error };
    }
    const now = new Date().toISOString();
    const reply: FrameReviewReply = {
      id: mintId("frr"),
      author,
      body,
      createdAt: now,
    };
    const nextAnnotations = prevBucket.annotations.map((item) =>
      item.id === annotationId
        ? { ...item, replies: [...item.replies, reply], updatedAt: now }
        : item,
    );
    const nextBucket = pushUndo(prevBucket, nextAnnotations, prevBucket.nextPinNumber);
    const res = commitBucketChange(
      key,
      prevBucket,
      nextBucket,
      rate,
      { defaultAuthor: author },
      `注釈 #${target.pinNumber} に返信を追加しました`,
    );
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, value: reply };
  },

  removeAnnotation(
    annotationId: string,
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<true> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    const target = prevBucket.annotations.find((item) => item.id === annotationId);
    if (!target) return { ok: false, error: "対象の注釈が見つかりません。" };
    const nextAnnotations = prevBucket.annotations.filter((item) => item.id !== annotationId);
    // Keep nextPinNumber monotonically increasing so existing/future pin numbers never shift or collide
    const nextBucket = pushUndo(prevBucket, nextAnnotations, prevBucket.nextPinNumber);
    return commitBucketChange(
      key,
      prevBucket,
      nextBucket,
      rate,
      {
        selectedAnnotationId:
          state.selectedAnnotationId === annotationId ? null : state.selectedAnnotationId,
      },
      `注釈 #${target.pinNumber} を削除しました`,
    );
  },

  bulkResolve(
    targetIds: readonly string[],
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<number> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    const idSet = new Set(targetIds);
    let changedCount = 0;
    const now = new Date().toISOString();
    const nextAnnotations = prevBucket.annotations.map((item) => {
      if (idSet.has(item.id) && item.status !== "resolved") {
        changedCount += 1;
        return { ...item, status: "resolved" as const, updatedAt: now };
      }
      return item;
    });
    if (changedCount === 0) {
      return { ok: true, value: 0 };
    }
    const nextBucket = pushUndo(prevBucket, nextAnnotations, prevBucket.nextPinNumber);
    const res = commitBucketChange(
      key,
      prevBucket,
      nextBucket,
      rate,
      {},
      `${changedCount} 件の注釈を解決済みにしました`,
    );
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, value: changedCount };
  },

  importPackJson(
    rawJson: string,
    mode: FrameReviewImportMode,
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<number> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const validated = parseAndValidateFrameReviewPack(rawJson);
    if (!validated.ok || !validated.value) {
      updateState({ ...state, errorMessage: validated.error ?? "JSON の検証に失敗しました。" });
      return { ok: false, error: validated.error };
    }
    const pack = validated.value;
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);

    let nextAnnotations: FrameReviewAnnotation[];
    let nextPinNumber: number;
    if (mode === "replace") {
      nextAnnotations = [...pack.annotations];
      nextPinNumber = Math.max(
        1,
        pack.nextPinNumber,
        prevBucket.nextPinNumber,
        pack.annotations.reduce((max, a) => Math.max(max, a.pinNumber + 1), 1),
      );
    } else {
      if (prevBucket.annotations.length + pack.annotations.length > FRAME_REVIEW_MAX_ANNOTATIONS) {
        const error = `マージ後の注釈件数が上限（${FRAME_REVIEW_MAX_ANNOTATIONS} 件）を超えるため取り込みを中止しました。`;
        updateState({ ...state, errorMessage: error });
        return { ok: false, error };
      }
      const existingIds = new Set(prevBucket.annotations.map((a) => a.id));
      for (const incoming of pack.annotations) {
        if (existingIds.has(incoming.id)) {
          const error = `既存の注釈 ID（${incoming.id}）と重複するため、マージ取り込みを中止しました。`;
          updateState({ ...state, errorMessage: error });
          return { ok: false, error };
        }
      }
      // Re-assign pin numbers only if incoming collides with an existing pin number
      let pinCursor = prevBucket.nextPinNumber;
      const usedPins = new Set(prevBucket.annotations.map((a) => a.pinNumber));
      const mergedIncoming = pack.annotations.map((incoming) => {
        if (!usedPins.has(incoming.pinNumber)) {
          usedPins.add(incoming.pinNumber);
          pinCursor = Math.max(pinCursor, incoming.pinNumber + 1);
          return incoming;
        }
        while (usedPins.has(pinCursor)) pinCursor += 1;
        const assigned = pinCursor;
        usedPins.add(assigned);
        pinCursor += 1;
        return { ...incoming, pinNumber: assigned };
      });
      nextAnnotations = [...prevBucket.annotations, ...mergedIncoming];
      nextPinNumber = Math.max(pinCursor, prevBucket.nextPinNumber, pack.nextPinNumber);
    }

    const nextBucket = pushUndo(prevBucket, nextAnnotations, nextPinNumber);
    const res = commitBucketChange(
      key,
      prevBucket,
      nextBucket,
      rate,
      {
        selectedAnnotationId: nextAnnotations[0]?.id ?? null,
        pendingShape: null,
        pendingStartFrame: null,
      },
      mode === "replace"
        ? `${pack.annotations.length} 件の注釈パックを読み込み（置換）しました`
        : `${pack.annotations.length} 件の注釈を追加マージしました`,
    );
    if (!res.ok) return { ok: false, error: res.error };
    return { ok: true, value: pack.annotations.length };
  },

  undo(
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<true> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    if (prevBucket.past.length === 0) return { ok: false, error: "取り消す履歴がありません。" };
    const target = prevBucket.past[prevBucket.past.length - 1];
    const currentSnapshot: FrameReviewHistorySnapshot = {
      annotations: prevBucket.annotations,
      nextPinNumber: prevBucket.nextPinNumber,
    };
    const nextBucket: FrameReviewProjectBucket = {
      ...prevBucket,
      annotations: target.annotations,
      nextPinNumber: target.nextPinNumber,
      past: prevBucket.past.slice(0, -1),
      future: [currentSnapshot, ...prevBucket.future].slice(0, FRAME_REVIEW_UNDO_LIMIT),
      loadedFromStorage: true,
    };
    return commitBucketChange(key, prevBucket, nextBucket, rate, {}, "操作を取り消しました");
  },

  redo(
    rate?: FrameReviewTimelineRate | null,
    projectId?: string | null,
  ): FrameReviewMutationResult<true> {
    if (state.busy) {
      return { ok: false, error: "別の処理を実行中です。完了後にもう一度お試しください。" };
    }
    const key = projectId !== undefined ? normalizeProjectKey(projectId) : state.activeProjectKey;
    const { bucket: prevBucket } = ensureBucketLoaded(key);
    if (prevBucket.future.length === 0) return { ok: false, error: "やり直す履歴がありません。" };
    const target = prevBucket.future[0];
    const currentSnapshot: FrameReviewHistorySnapshot = {
      annotations: prevBucket.annotations,
      nextPinNumber: prevBucket.nextPinNumber,
    };
    const nextBucket: FrameReviewProjectBucket = {
      ...prevBucket,
      annotations: target.annotations,
      nextPinNumber: target.nextPinNumber,
      past: [...prevBucket.past.slice(-(FRAME_REVIEW_UNDO_LIMIT - 1)), currentSnapshot],
      future: prevBucket.future.slice(1),
      loadedFromStorage: true,
    };
    return commitBucketChange(key, prevBucket, nextBucket, rate, {}, "操作をやり直しました");
  },
};
