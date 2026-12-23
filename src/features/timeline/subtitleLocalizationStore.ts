import { useSyncExternalStore } from "react";
import {
  cloneLocalizationData,
  createDefaultLocalizationData,
  isDangerousObjectKey,
  MAX_GLOSSARY_ENTRIES,
  MAX_TRANSLATION_NOTE_LENGTH,
  MAX_TRANSLATION_TEXT_LENGTH,
  SUBTITLE_L10N_PACK_FORMAT,
  SUBTITLE_L10N_PACK_VERSION,
  type SubtitleLocalizationData,
  scanRawJsonSafety,
  type TranslationStatus,
  validateBcp47Tag,
  validateGlossaryEntryInput,
  validateLanguageSpecInput,
  validateLocalizationDataObject,
  validateQcThresholdsInput,
} from "./subtitleLocalizationEngine";

// ---------------------------------------------------------------------------
// Subtitle Localization Per-Project Store (Issue #1258)
// Namespaced projectId isolation, 50-step dedicated Undo/Redo stack,
// read-back verified localStorage persistence with 3-point rollback on failure,
// and non-destructive corruption recovery.
// ---------------------------------------------------------------------------

export const SUBTITLE_L10N_STORAGE_KEY = "shitateya:subtitle-l10n:v1";
const RESERVED_DEFAULT_PROJECT_KEY = "__default__";
const MAX_HISTORY_ENTRIES = 50;

export interface ProjectLocalizationState {
  readonly data: SubtitleLocalizationData;
  readonly undoStack: readonly SubtitleLocalizationData[];
  readonly redoStack: readonly SubtitleLocalizationData[];
}

export interface SubtitleLocalizationStoreSnapshot {
  readonly byProjectId: Readonly<Record<string, ProjectLocalizationState>>;
  readonly lastStorageError: string | null;
}

export interface ActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

const listeners = new Set<() => void>();
let byProjectId = new Map<string, ProjectLocalizationState>();
let lastStorageError: string | null = null;
let hydratedStorageRef: Storage | null = null;
let snapshotCache: SubtitleLocalizationStoreSnapshot = {
  byProjectId: {},
  lastStorageError: null,
};

function emitChange(): void {
  const obj: Record<string, ProjectLocalizationState> = {};
  for (const [k, v] of byProjectId.entries()) {
    obj[k] = v;
  }
  snapshotCache = { byProjectId: obj, lastStorageError };
  for (const listener of listeners) {
    listener();
  }
}

export function resolveLocalizationProjectKey(projectId: string | null | undefined): string {
  const trimmed = projectId?.trim();
  if (!trimmed) return RESERVED_DEFAULT_PROJECT_KEY;
  return `id:${JSON.stringify(trimmed)}`;
}

function getStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createEmptyProjectState(): ProjectLocalizationState {
  return {
    data: createDefaultLocalizationData("ja"),
    undoStack: [],
    redoStack: [],
  };
}

function serializeStoreMap(map: Map<string, ProjectLocalizationState>): string {
  const projects: Record<string, unknown> = {};
  for (const [key, state] of map.entries()) {
    projects[key] = {
      format: SUBTITLE_L10N_PACK_FORMAT,
      version: SUBTITLE_L10N_PACK_VERSION,
      baseLanguageCode: state.data.baseLanguageCode,
      languages: state.data.languages,
      translations: state.data.translations,
      glossary: state.data.glossary,
    };
  }
  return JSON.stringify({ version: 1, byProjectId: projects });
}

const STORAGE_JSON_LIMITS = {
  maxBytes: 10 * 1024 * 1024, // 10 MiB aggregate multi-project storage cap
  maxDepth: 16,
  maxNodes: 500_000,
} as const;

let glossaryIdSeq = 0;

function nextUniqueGlossaryId(existing: readonly { id: string }[]): string {
  const existingIds = new Set(existing.map((e) => e.id));
  while (true) {
    glossaryIdSeq += 1;
    const candidate = `term_${Date.now().toString(36)}_${glossaryIdSeq.toString(36)}`;
    if (!existingIds.has(candidate)) return candidate;
  }
}

function hydrateFromStorage(storage: Storage | null, notify = true): void {
  if (!storage || storage === hydratedStorageRef) return;
  hydratedStorageRef = storage;
  // Reset previous storage state cleanly on storage switch
  byProjectId = new Map();
  lastStorageError = null;
  const syncSnapshot = () => {
    const obj: Record<string, ProjectLocalizationState> = {};
    for (const [k, v] of byProjectId.entries()) {
      obj[k] = v;
    }
    snapshotCache = { byProjectId: obj, lastStorageError };
    if (notify) {
      for (const listener of listeners) {
        listener();
      }
    }
  };
  let raw: string | null = null;
  try {
    raw = storage.getItem(SUBTITLE_L10N_STORAGE_KEY);
  } catch {
    lastStorageError = "保存領域の読み込みに失敗しました";
    syncSnapshot();
    return;
  }
  if (raw === null) {
    syncSnapshot();
    return;
  }

  const scanRes = scanRawJsonSafety(raw, STORAGE_JSON_LIMITS);
  if (!scanRes.ok) {
    lastStorageError = `保存データが破損しているため既定状態で起動しました（${scanRes.error}）`;
    syncSnapshot();
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    lastStorageError = "保存データが破損しているため既定状態で起動しました";
    syncSnapshot();
    return;
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as Record<string, unknown>).version !== 1
  ) {
    lastStorageError = "保存データの形式が未対応のため既定状態で起動しました";
    syncSnapshot();
    return;
  }

  const projectsRaw = (parsed as Record<string, unknown>).byProjectId;
  if (!projectsRaw || typeof projectsRaw !== "object" || Array.isArray(projectsRaw)) {
    lastStorageError = "保存データの作品一覧が破損しているため既定状態で起動しました";
    syncSnapshot();
    return;
  }

  const nextMap = new Map<string, ProjectLocalizationState>();
  let hadCorruptEntry = false;
  for (const [key, entryRaw] of Object.entries(projectsRaw as Record<string, unknown>)) {
    if (isDangerousObjectKey(key)) {
      hadCorruptEntry = true;
      continue;
    }
    const valid = validateLocalizationDataObject(entryRaw);
    if (!valid.ok) {
      hadCorruptEntry = true;
      continue;
    }
    nextMap.set(key, {
      data: valid.value,
      undoStack: [],
      redoStack: [],
    });
  }
  byProjectId = nextMap;
  if (hadCorruptEntry) {
    lastStorageError = "一部の保存データが破損していたため安全に除外しました";
  }
  syncSnapshot();
}

function commitProjectState(
  projectKey: string,
  nextState: ProjectLocalizationState,
  storageOverride?: Storage | null,
): ActionResult {
  const storage = getStorage(storageOverride);
  hydrateFromStorage(storage);

  const prevProjectState = byProjectId.get(projectKey) ?? null;
  let prevRaw: string | null = null;
  if (storage) {
    try {
      prevRaw = storage.getItem(SUBTITLE_L10N_STORAGE_KEY);
    } catch {
      lastStorageError = "保存領域の事前確認に失敗したため変更を中止しました";
      emitChange();
      return { ok: false, error: lastStorageError };
    }
  }

  const nextMap = new Map(byProjectId);
  nextMap.set(projectKey, nextState);
  byProjectId = nextMap;

  if (storage) {
    const serialized = serializeStoreMap(nextMap);
    const sizeCheck = scanRawJsonSafety(serialized, STORAGE_JSON_LIMITS);
    if (!sizeCheck.ok) {
      const rollbackMap = new Map(byProjectId);
      if (prevProjectState) {
        rollbackMap.set(projectKey, prevProjectState);
      } else {
        rollbackMap.delete(projectKey);
      }
      byProjectId = rollbackMap;
      lastStorageError = `保存データ上限を超えたため変更を中止しました（${sizeCheck.error}）`;
      emitChange();
      return { ok: false, error: lastStorageError };
    }
    try {
      storage.setItem(SUBTITLE_L10N_STORAGE_KEY, serialized);
      const readBack = storage.getItem(SUBTITLE_L10N_STORAGE_KEY);
      if (readBack !== serialized) {
        throw new Error("read-back mismatch");
      }
    } catch {
      // 3-point rollback: memory + undo/redo history + storage
      const rollbackMap = new Map(byProjectId);
      if (prevProjectState) {
        rollbackMap.set(projectKey, prevProjectState);
      } else {
        rollbackMap.delete(projectKey);
      }
      byProjectId = rollbackMap;
      try {
        if (prevRaw === null) {
          storage.removeItem(SUBTITLE_L10N_STORAGE_KEY);
        } else {
          storage.setItem(SUBTITLE_L10N_STORAGE_KEY, prevRaw);
        }
      } catch {
        // Secondary rollback error must never crash; memory & history are already rolled back
      }
      lastStorageError = "保存または読み戻し検証に失敗したため直前状態へ巻き戻しました";
      emitChange();
      return { ok: false, error: lastStorageError };
    }
  }

  lastStorageError = null;
  emitChange();
  return { ok: true };
}

function getOrCreateProjectState(projectKey: string): ProjectLocalizationState {
  return byProjectId.get(projectKey) ?? createEmptyProjectState();
}

function pushUndo(
  stack: readonly SubtitleLocalizationData[],
  snapshot: SubtitleLocalizationData,
): SubtitleLocalizationData[] {
  const next = [...stack, cloneLocalizationData(snapshot)];
  return next.length > MAX_HISTORY_ENTRIES ? next.slice(next.length - MAX_HISTORY_ENTRIES) : next;
}

export function resolveProjectLocalizationState(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): ProjectLocalizationState {
  const storage = getStorage(storageOverride);
  hydrateFromStorage(storage);
  const key = resolveLocalizationProjectKey(projectId);
  return byProjectId.get(key) ?? createEmptyProjectState();
}

export function useSubtitleLocalizationStore(
  storageOverride?: Storage | null,
): SubtitleLocalizationStoreSnapshot {
  const storage = getStorage(storageOverride);
  hydrateFromStorage(storage, false);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshotCache,
    () => snapshotCache,
  );
}

function mutateData(
  projectId: string | null | undefined,
  mutator: (draft: SubtitleLocalizationData) => ActionResult,
  storageOverride?: Storage | null,
  options?: { recordHistory?: boolean },
): ActionResult {
  const storage = getStorage(storageOverride);
  hydrateFromStorage(storage);
  const key = resolveLocalizationProjectKey(projectId);
  const current = getOrCreateProjectState(key);
  const draft = cloneLocalizationData(current.data);
  const res = mutator(draft);
  if (!res.ok) {
    return res;
  }
  const recordHistory = options?.recordHistory ?? true;
  const nextState: ProjectLocalizationState = {
    data: draft,
    undoStack: recordHistory ? pushUndo(current.undoStack, current.data) : [...current.undoStack],
    redoStack: recordHistory ? [] : [...current.redoStack],
  };
  return commitProjectState(key, nextState, storageOverride);
}

export const subtitleLocalizationActions = {
  resetForTesting(): void {
    byProjectId = new Map();
    lastStorageError = null;
    hydratedStorageRef = null;
    emitChange();
  },

  clearStorageError(): void {
    if (lastStorageError === null) return;
    lastStorageError = null;
    emitChange();
  },

  setBaseLanguageCode(
    projectId: string | null | undefined,
    rawCode: string,
    storageOverride?: Storage | null,
  ): ActionResult {
    return mutateData(
      projectId,
      (draft) => {
        const res = validateBcp47Tag(rawCode);
        if (!res.ok) return res;
        if (draft.languages.some((l) => l.code.toLowerCase() === res.value.toLowerCase())) {
          return { ok: false, error: "翻訳対象言語と同じ言語コードは基準言語に設定できません" };
        }
        draft.baseLanguageCode = res.value;
        return { ok: true };
      },
      storageOverride,
    );
  },

  addLanguage(
    projectId: string | null | undefined,
    input: { code: string; label: string },
    storageOverride?: Storage | null,
  ): ActionResult {
    return mutateData(
      projectId,
      (draft) => {
        const res = validateLanguageSpecInput({
          code: input.code,
          label: input.label,
          baseLanguageCode: draft.baseLanguageCode,
          existingLanguages: draft.languages,
        });
        if (!res.ok) return res;
        draft.languages.push(res.value);
        if (!draft.translations[res.value.code]) {
          draft.translations[res.value.code] = {};
        }
        return { ok: true };
      },
      storageOverride,
    );
  },

  removeLanguage(
    projectId: string | null | undefined,
    langCode: string,
    storageOverride?: Storage | null,
  ): ActionResult {
    return mutateData(
      projectId,
      (draft) => {
        const idx = draft.languages.findIndex((l) => l.code === langCode);
        if (idx === -1) return { ok: false, error: "指定された言語が見つかりません" };
        draft.languages.splice(idx, 1);
        delete draft.translations[langCode];
        return { ok: true };
      },
      storageOverride,
    );
  },

  updateLanguageThresholds(
    projectId: string | null | undefined,
    langCode: string,
    input: { maxCps: string | number; maxCharsPerLine: string | number; maxLines: string | number },
    storageOverride?: Storage | null,
  ): ActionResult {
    return mutateData(
      projectId,
      (draft) => {
        const lang = draft.languages.find((l) => l.code === langCode);
        if (!lang) return { ok: false, error: "指定された言語が見つかりません" };
        const res = validateQcThresholdsInput(input);
        if (!res.ok) return res;
        draft.languages = draft.languages.map((item) =>
          item.code === langCode ? { ...item, thresholds: res.value } : item,
        );
        return { ok: true };
      },
      storageOverride,
    );
  },

  setCueTranslation(
    projectId: string | null | undefined,
    langCode: string,
    cueId: string,
    rawText: string,
    storageOverride?: Storage | null,
    options?: { recordHistory?: boolean; forceStatus?: TranslationStatus },
  ): ActionResult {
    if (isDangerousObjectKey(langCode) || isDangerousObjectKey(cueId)) {
      return { ok: false, error: "不正なキーが指定されました" };
    }
    if (rawText.length > MAX_TRANSLATION_TEXT_LENGTH) {
      return { ok: false, error: `訳文は ${MAX_TRANSLATION_TEXT_LENGTH} 文字以内にしてください` };
    }
    const res = mutateData(
      projectId,
      (draft) => {
        const cueMap = draft.translations[langCode] ?? {};
        const prev = cueMap[cueId] ?? { text: "", status: "untranslated" as const, note: "" };
        if (
          prev.text === rawText &&
          (!options?.forceStatus || prev.status === options.forceStatus)
        ) {
          return { ok: false, error: "__NOOP__" };
        }
        const trimmed = rawText.trim();
        let nextStatus: TranslationStatus = prev.status;
        if (trimmed.length === 0) {
          nextStatus = "untranslated";
        } else if (options?.forceStatus) {
          nextStatus = options.forceStatus;
        } else if (prev.status === "untranslated") {
          nextStatus = "draft";
        }
        cueMap[cueId] = { ...prev, text: rawText, status: nextStatus };
        draft.translations[langCode] = cueMap;
        return { ok: true };
      },
      storageOverride,
      options,
    );
    return res.error === "__NOOP__" ? { ok: true } : res;
  },

  setTranslationStatus(
    projectId: string | null | undefined,
    langCode: string,
    cueId: string,
    status: TranslationStatus,
    storageOverride?: Storage | null,
  ): ActionResult {
    if (isDangerousObjectKey(langCode) || isDangerousObjectKey(cueId)) {
      return { ok: false, error: "不正なキーが指定されました" };
    }
    const res = mutateData(
      projectId,
      (draft) => {
        const cueMap = draft.translations[langCode] ?? {};
        const prev = cueMap[cueId] ?? { text: "", status: "untranslated" as const, note: "" };
        if (prev.text.trim().length === 0 && status !== "untranslated") {
          return {
            ok: false,
            error: "未翻訳の字幕には状態を設定できません。先に訳文を入力してください",
          };
        }
        if (prev.text.trim().length > 0 && status === "untranslated") {
          return {
            ok: false,
            error:
              "訳文が入力されている字幕は「未翻訳」にできません。訳文を空にするか他の状態を選んでください",
          };
        }
        if (prev.status === status) {
          return { ok: false, error: "__NOOP__" };
        }
        cueMap[cueId] = { ...prev, status };
        draft.translations[langCode] = cueMap;
        return { ok: true };
      },
      storageOverride,
    );
    return res.error === "__NOOP__" ? { ok: true } : res;
  },

  setCueNote(
    projectId: string | null | undefined,
    langCode: string,
    cueId: string,
    rawNote: string,
    storageOverride?: Storage | null,
    options?: { recordHistory?: boolean },
  ): ActionResult {
    if (isDangerousObjectKey(langCode) || isDangerousObjectKey(cueId)) {
      return { ok: false, error: "不正なキーが指定されました" };
    }
    if (rawNote.length > MAX_TRANSLATION_NOTE_LENGTH) {
      return {
        ok: false,
        error: `訳注メモは ${MAX_TRANSLATION_NOTE_LENGTH} 文字以内にしてください`,
      };
    }
    const res = mutateData(
      projectId,
      (draft) => {
        const cueMap = draft.translations[langCode] ?? {};
        const prev = cueMap[cueId] ?? { text: "", status: "untranslated" as const, note: "" };
        if (prev.note === rawNote) return { ok: false, error: "__NOOP__" };
        cueMap[cueId] = { ...prev, note: rawNote };
        draft.translations[langCode] = cueMap;
        return { ok: true };
      },
      storageOverride,
      options,
    );
    return res.error === "__NOOP__" ? { ok: true } : res;
  },

  upsertGlossaryEntry(
    projectId: string | null | undefined,
    input: { id?: string; sourceTerm: string; translations: Record<string, string>; note: string },
    storageOverride?: Storage | null,
  ): ActionResult {
    return mutateData(
      projectId,
      (draft) => {
        const res = validateGlossaryEntryInput({
          sourceTerm: input.sourceTerm,
          translations: input.translations,
          note: input.note,
        });
        if (!res.ok) return res;
        const lowerSource = res.value.sourceTerm.toLowerCase();
        const existingIdx = input.id ? draft.glossary.findIndex((g) => g.id === input.id) : -1;
        const duplicate = draft.glossary.find(
          (g, idx) => idx !== existingIdx && g.sourceTerm.toLowerCase() === lowerSource,
        );
        if (duplicate) {
          return { ok: false, error: `用語「${res.value.sourceTerm}」はすでに登録されています` };
        }
        if (existingIdx >= 0) {
          draft.glossary[existingIdx] = {
            id: draft.glossary[existingIdx].id,
            sourceTerm: res.value.sourceTerm,
            translations: res.value.translations,
            note: res.value.note,
          };
        } else {
          if (draft.glossary.length >= MAX_GLOSSARY_ENTRIES) {
            return { ok: false, error: `用語集は最大 ${MAX_GLOSSARY_ENTRIES} 件まで登録できます` };
          }
          const nextId = nextUniqueGlossaryId(draft.glossary);
          draft.glossary.push({
            id: nextId,
            sourceTerm: res.value.sourceTerm,
            translations: res.value.translations,
            note: res.value.note,
          });
        }
        return { ok: true };
      },
      storageOverride,
    );
  },

  removeGlossaryEntry(
    projectId: string | null | undefined,
    entryId: string,
    storageOverride?: Storage | null,
  ): ActionResult {
    return mutateData(
      projectId,
      (draft) => {
        const idx = draft.glossary.findIndex((g) => g.id === entryId);
        if (idx === -1) return { ok: false, error: "指定された用語が見つかりません" };
        draft.glossary.splice(idx, 1);
        return { ok: true };
      },
      storageOverride,
    );
  },

  pruneOrphanTranslations(
    projectId: string | null | undefined,
    activeCueIds: readonly string[],
    storageOverride?: Storage | null,
  ): ActionResult {
    const activeSet = new Set(activeCueIds);
    const res = mutateData(
      projectId,
      (draft) => {
        let removed = 0;
        for (const cueMap of Object.values(draft.translations)) {
          for (const cueId of Object.keys(cueMap)) {
            if (!activeSet.has(cueId)) {
              delete cueMap[cueId];
              removed += 1;
            }
          }
        }
        if (removed === 0) return { ok: false, error: "__NOOP__" };
        return { ok: true };
      },
      storageOverride,
    );
    return res.error === "__NOOP__" ? { ok: true } : res;
  },

  replaceLocalizationData(
    projectId: string | null | undefined,
    nextData: SubtitleLocalizationData,
    storageOverride?: Storage | null,
  ): ActionResult {
    return mutateData(
      projectId,
      (draft) => {
        draft.baseLanguageCode = nextData.baseLanguageCode;
        draft.languages = nextData.languages.map((l) => ({
          code: l.code,
          label: l.label,
          thresholds: { ...l.thresholds },
        }));
        draft.translations = cloneLocalizationData(nextData).translations;
        draft.glossary = cloneLocalizationData(nextData).glossary;
        return { ok: true };
      },
      storageOverride,
    );
  },

  undo(projectId: string | null | undefined, storageOverride?: Storage | null): ActionResult {
    const storage = getStorage(storageOverride);
    hydrateFromStorage(storage);
    const key = resolveLocalizationProjectKey(projectId);
    const current = getOrCreateProjectState(key);
    if (current.undoStack.length === 0) {
      return { ok: false, error: "取り消せる操作がありません" };
    }
    const previous = current.undoStack[current.undoStack.length - 1];
    const nextState: ProjectLocalizationState = {
      data: cloneLocalizationData(previous),
      undoStack: current.undoStack.slice(0, -1),
      redoStack: pushUndo(current.redoStack, current.data),
    };
    return commitProjectState(key, nextState, storageOverride);
  },

  redo(projectId: string | null | undefined, storageOverride?: Storage | null): ActionResult {
    const storage = getStorage(storageOverride);
    hydrateFromStorage(storage);
    const key = resolveLocalizationProjectKey(projectId);
    const current = getOrCreateProjectState(key);
    if (current.redoStack.length === 0) {
      return { ok: false, error: "やり直せる操作がありません" };
    }
    const nextData = current.redoStack[current.redoStack.length - 1];
    const nextState: ProjectLocalizationState = {
      data: cloneLocalizationData(nextData),
      undoStack: pushUndo(current.undoStack, current.data),
      redoStack: current.redoStack.slice(0, -1),
    };
    return commitProjectState(key, nextState, storageOverride);
  },
};
