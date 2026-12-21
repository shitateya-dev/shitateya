import { useSyncExternalStore } from "react";
import { type CubicBezierCurve, clampCubicBezier } from "./bezierMath";
import {
  type CreativePreset,
  cloneCreativePreset,
  clonePresetParamValue,
  filterPresets,
  findBuiltinPreset,
  getBuiltinPresets,
  isBuiltinPresetId,
  type PresetBrowserTabId,
  type PresetCategory,
  type PresetColorTemplate,
  type PresetEffectTemplate,
  type PresetMaskTemplate,
  type PresetParamValue,
  type PresetSearchQuery,
  type PresetSubtitleTemplate,
  type PresetTuningOverrides,
  slugifyMacroId,
  tunePreset,
  validateCreativePreset,
  validatePresetId,
} from "./presetCatalog";

export type PresetStoreErrorCode =
  "NOT_FOUND" | "ALREADY_EXISTS" | "BUILTIN_PROTECTED" | "INVALID_SPEC" | "PARSE_ERROR";

export type PresetActionResult<T> =
  { ok: true; value: T } | { ok: false; code: PresetStoreErrorCode; error: string };

/**
 * Optional Tauri IPC adapter interface for connecting the frontend preset store
 * to Rust `PresetLibraryFlows` when Tauri commands are wired.
 */
export interface PresetIpcBridge {
  listPresets?: () => Promise<CreativePreset[]>;
  saveCustomPreset?: (preset: CreativePreset) => Promise<CreativePreset>;
  deletePreset?: (id: string) => Promise<void>;
  duplicatePreset?: (sourceId: string, newId: string, newName?: string) => Promise<CreativePreset>;
  exportPresetJson?: (id: string) => Promise<string>;
  importPresetJson?: (
    rawJson: string,
    overrideId?: string,
    overwrite?: boolean,
  ) => Promise<CreativePreset>;
}

export interface PresetLibraryState {
  customPresets: CreativePreset[];
  selectedPresetId: string;
  activeTab: PresetBrowserTabId;
  searchText: string;
  draftPreset: CreativePreset;
  isDraftDirty: boolean;
  lastAppliedPreset: CreativePreset | null;
  statusMessage: string | null;
  lastError: string | null;
}

const LOCAL_STORAGE_KEY = "shitateya.presets.custom.v1";
const DEFAULT_SELECTED_PRESET_ID = "builtin_transition_whip_zoom_in";

function getInitialDraft(): CreativePreset {
  return findBuiltinPreset(DEFAULT_SELECTED_PRESET_ID) ?? getBuiltinPresets()[0];
}

function readPersistedCustomPresets(): CreativePreset[] {
  if (typeof globalThis.localStorage === "undefined") {
    return [];
  }
  try {
    const raw = globalThis.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const loaded: CreativePreset[] = [];
    for (const item of parsed) {
      const candidate = normalizeIncomingPreset(item);
      if (candidate && !isBuiltinPresetId(candidate.id) && !validateCreativePreset(candidate)) {
        loaded.push(candidate);
      }
    }
    loaded.sort((a, b) => a.id.localeCompare(b.id));
    return loaded;
  } catch {
    return [];
  }
}

function writePersistedCustomPresets(customPresets: readonly CreativePreset[]): void {
  if (typeof globalThis.localStorage === "undefined") {
    return;
  }
  try {
    globalThis.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(customPresets));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function normalizeIncomingPreset(raw: unknown): CreativePreset | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== "string" ||
    typeof obj.name !== "string" ||
    typeof obj.category !== "string"
  ) {
    return null;
  }
  const curveRaw = (obj.curve ?? { x1: 0.42, y1: 0, x2: 0.58, y2: 1 }) as Record<string, unknown>;
  const preset: CreativePreset = {
    id: obj.id.trim(),
    name: obj.name.trim(),
    category: obj.category as PresetCategory,
    is_builtin: false,
    tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === "string") : [],
    description: typeof obj.description === "string" ? obj.description : "",
    duration_ms: typeof obj.duration_ms === "number" ? obj.duration_ms : null,
    curve: {
      x1: typeof curveRaw.x1 === "number" ? curveRaw.x1 : 0.42,
      y1: typeof curveRaw.y1 === "number" ? curveRaw.y1 : 0,
      x2: typeof curveRaw.x2 === "number" ? curveRaw.x2 : 0.58,
      y2: typeof curveRaw.y2 === "number" ? curveRaw.y2 : 1,
    },
    parameters:
      obj.parameters && typeof obj.parameters === "object"
        ? (obj.parameters as Record<string, PresetParamValue>)
        : {},
    keyframes: Array.isArray(obj.keyframes) ? (obj.keyframes as CreativePreset["keyframes"]) : [],
    effects: Array.isArray(obj.effects)
      ? (obj.effects as CreativePreset["effects"]).map((fx) => ({
          kind: fx.kind,
          enabled: fx.enabled ?? true,
          intensity: fx.intensity,
          color_hex: fx.color_hex ?? null,
          secondary: fx.secondary ?? null,
          params: fx.params ?? {},
        }))
      : [],
    color_grade: (obj.color_grade as PresetColorTemplate | null | undefined) ?? null,
    crop_mask: (obj.crop_mask as PresetMaskTemplate | null | undefined) ?? null,
    subtitle_style: (obj.subtitle_style as PresetSubtitleTemplate | null | undefined) ?? null,
    source_preset_ids: Array.isArray(obj.source_preset_ids)
      ? obj.source_preset_ids.filter((id): id is string => typeof id === "string")
      : [],
  };
  return cloneCreativePreset(preset);
}

function createInitialState(loadStorage = true): PresetLibraryState {
  const initialDraft = getInitialDraft();
  return {
    customPresets: loadStorage ? readPersistedCustomPresets() : [],
    selectedPresetId: initialDraft.id,
    activeTab: "all",
    searchText: "",
    draftPreset: initialDraft,
    isDraftDirty: false,
    lastAppliedPreset: null,
    statusMessage: null,
    lastError: null,
  };
}

let state: PresetLibraryState = createInitialState(true);
let ipcBridge: PresetIpcBridge | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: PresetLibraryState) => PresetLibraryState): void {
  state = updater(state);
  emit();
}

export function getPresetLibraryState(): PresetLibraryState {
  return state;
}

export function subscribePresetLibraryState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePresetLibraryState(): PresetLibraryState {
  return useSyncExternalStore(
    subscribePresetLibraryState,
    getPresetLibraryState,
    getPresetLibraryState,
  );
}

export function listAllPresetsFromState(current: PresetLibraryState = state): CreativePreset[] {
  const builtins = getBuiltinPresets();
  const customSorted = [...current.customPresets]
    .filter((preset) => !isBuiltinPresetId(preset.id))
    .map((preset) => ({ ...cloneCreativePreset(preset), is_builtin: false }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return [...builtins, ...customSorted];
}

export function findPresetInState(
  id: string,
  current: PresetLibraryState = state,
): CreativePreset | null {
  const builtin = findBuiltinPreset(id);
  if (builtin) return builtin;
  const custom = current.customPresets.find((preset) => preset.id === id);
  return custom ? cloneCreativePreset(custom) : null;
}

function upsertCustomPresetList(
  existing: readonly CreativePreset[],
  incoming: CreativePreset,
): CreativePreset[] {
  const clean = { ...cloneCreativePreset(incoming), is_builtin: false };
  const next = existing.filter((item) => item.id !== clean.id);
  next.push(clean);
  next.sort((a, b) => a.id.localeCompare(b.id));
  return next;
}

export const presetStoreActions = {
  setIpcBridge(bridge: PresetIpcBridge | null): void {
    ipcBridge = bridge;
  },

  async syncFromIpcBridge(): Promise<void> {
    if (!ipcBridge?.listPresets) return;
    try {
      const remote = await ipcBridge.listPresets();
      const customOnly = remote
        .filter((preset) => !isBuiltinPresetId(preset.id))
        .map((preset) => ({ ...cloneCreativePreset(preset), is_builtin: false }))
        .sort((a, b) => a.id.localeCompare(b.id));
      writePersistedCustomPresets(customOnly);
      setState((prev) => ({
        ...prev,
        customPresets: customOnly,
        lastError: null,
      }));
    } catch (err) {
      setState((prev) => ({
        ...prev,
        lastError: err instanceof Error ? err.message : "プリセット一覧の同期に失敗しました",
      }));
    }
  },

  listAll(): CreativePreset[] {
    return listAllPresetsFromState(state);
  },

  search(query: PresetSearchQuery): CreativePreset[] {
    return filterPresets(listAllPresetsFromState(state), query);
  },

  getPreset(id: string): CreativePreset | null {
    return findPresetInState(id, state);
  },

  setActiveTab(activeTab: PresetBrowserTabId): void {
    setState((prev) => ({ ...prev, activeTab, lastError: null }));
  },

  setSearchText(searchText: string): void {
    setState((prev) => ({ ...prev, searchText }));
  },

  clearFeedback(): void {
    setState((prev) => ({ ...prev, statusMessage: null, lastError: null }));
  },

  selectPreset(id: string): PresetActionResult<CreativePreset> {
    const found = findPresetInState(id, state);
    if (!found) {
      const error = `プリセットが見つかりません: ${id}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "NOT_FOUND", error };
    }
    setState((prev) => ({
      ...prev,
      selectedPresetId: found.id,
      draftPreset: cloneCreativePreset(found),
      isDraftDirty: false,
      lastError: null,
    }));
    return { ok: true, value: found };
  },

  resetDraft(): void {
    const base = findPresetInState(state.selectedPresetId, state) ?? getInitialDraft();
    setState((prev) => ({
      ...prev,
      draftPreset: cloneCreativePreset(base),
      isDraftDirty: false,
      statusMessage: "チューニング変更をリセットしました",
      lastError: null,
    }));
  },

  updateDraftDuration(durationMs: number | null): void {
    const clamped =
      durationMs === null ? null : Math.max(50, Math.min(600_000, Math.round(durationMs)));
    setState((prev) => ({
      ...prev,
      draftPreset: { ...prev.draftPreset, duration_ms: clamped },
      isDraftDirty: true,
      lastError: null,
    }));
  },

  updateDraftCurve(curve: CubicBezierCurve): void {
    const clamped = clampCubicBezier(curve, 3);
    setState((prev) => ({
      ...prev,
      draftPreset: { ...prev.draftPreset, curve: clamped },
      isDraftDirty: true,
      lastError: null,
    }));
  },

  updateDraftParameter(key: string, value: PresetParamValue): void {
    setState((prev) => ({
      ...prev,
      draftPreset: {
        ...prev.draftPreset,
        parameters: {
          ...prev.draftPreset.parameters,
          [key]: clonePresetParamValue(value),
        },
      },
      isDraftDirty: true,
      lastError: null,
    }));
  },

  updateDraftEffect(index: number, patch: Partial<PresetEffectTemplate>): void {
    setState((prev) => {
      if (index < 0 || index >= prev.draftPreset.effects.length) return prev;
      const effects = prev.draftPreset.effects.map((item, idx) =>
        idx === index ? { ...item, ...patch } : item,
      );
      return {
        ...prev,
        draftPreset: { ...prev.draftPreset, effects },
        isDraftDirty: true,
        lastError: null,
      };
    });
  },

  addDraftEffect(effect: PresetEffectTemplate): void {
    setState((prev) => ({
      ...prev,
      draftPreset: {
        ...prev.draftPreset,
        effects: [
          ...prev.draftPreset.effects,
          {
            kind: effect.kind,
            enabled: effect.enabled ?? true,
            intensity: effect.intensity,
            color_hex: effect.color_hex ?? null,
            secondary: effect.secondary ?? null,
            params: { ...(effect.params ?? {}) },
          },
        ],
      },
      isDraftDirty: true,
      lastError: null,
    }));
  },

  removeDraftEffect(index: number): void {
    setState((prev) => ({
      ...prev,
      draftPreset: {
        ...prev.draftPreset,
        effects: prev.draftPreset.effects.filter((_, idx) => idx !== index),
      },
      isDraftDirty: true,
      lastError: null,
    }));
  },

  updateDraftColorGrade(patch: Partial<PresetColorTemplate>): void {
    setState((prev) => {
      const current: PresetColorTemplate = prev.draftPreset.color_grade ?? {
        exposure: 0,
        contrast: 0,
        highlights: 0,
        shadows: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
      };
      return {
        ...prev,
        draftPreset: {
          ...prev.draftPreset,
          color_grade: { ...current, ...patch },
        },
        isDraftDirty: true,
        lastError: null,
      };
    });
  },

  updateDraftCropMask(patch: Partial<PresetMaskTemplate>): void {
    setState((prev) => {
      if (!prev.draftPreset.crop_mask) return prev;
      return {
        ...prev,
        draftPreset: {
          ...prev.draftPreset,
          crop_mask: { ...prev.draftPreset.crop_mask, ...patch },
        },
        isDraftDirty: true,
        lastError: null,
      };
    });
  },

  updateDraftSubtitleStyle(patch: Partial<PresetSubtitleTemplate>): void {
    setState((prev) => {
      if (!prev.draftPreset.subtitle_style) return prev;
      return {
        ...prev,
        draftPreset: {
          ...prev.draftPreset,
          subtitle_style: { ...prev.draftPreset.subtitle_style, ...patch },
        },
        isDraftDirty: true,
        lastError: null,
      };
    });
  },

  saveDraftAsCustomMacro(options: {
    id?: string;
    name: string;
    description?: string;
    category?: PresetCategory;
    tags?: string[];
    overwrite?: boolean;
  }): PresetActionResult<CreativePreset> {
    const trimmedName = options.name.trim();
    if (!trimmedName) {
      const error = "独自マクロ名を入力してください";
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "INVALID_SPEC", error };
    }

    const baseDraft = cloneCreativePreset(state.draftPreset);
    const targetId = (options.id?.trim() || slugifyMacroId(trimmedName)).trim();

    if (isBuiltinPresetId(targetId)) {
      const error = `標準プリセット ID (${targetId}) は上書き保護されています`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "BUILTIN_PROTECTED", error };
    }

    const idErr = validatePresetId(targetId);
    if (idErr) {
      setState((prev) => ({ ...prev, lastError: idErr }));
      return { ok: false, code: "INVALID_SPEC", error: idErr };
    }

    if (!options.overwrite && state.customPresets.some((item) => item.id === targetId)) {
      const error = `同じ ID の独自マクロが既に存在します: ${targetId}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "ALREADY_EXISTS", error };
    }

    const sourceIds = [...baseDraft.source_preset_ids];
    if (!sourceIds.includes(state.selectedPresetId)) {
      sourceIds.push(state.selectedPresetId);
    }

    const tags = [...baseDraft.tags];
    for (const tag of options.tags ?? ["custom"]) {
      const trimmed = tag.trim();
      if (trimmed && !tags.includes(trimmed)) {
        tags.push(trimmed);
      }
    }

    const created: CreativePreset = {
      ...baseDraft,
      id: targetId,
      name: trimmedName,
      description: options.description?.trim() || baseDraft.description,
      category: options.category ?? "macro",
      is_builtin: false,
      tags,
      source_preset_ids: sourceIds,
    };

    const validationErr = validateCreativePreset(created);
    if (validationErr) {
      setState((prev) => ({ ...prev, lastError: validationErr }));
      return { ok: false, code: "INVALID_SPEC", error: validationErr };
    }

    const nextCustom = upsertCustomPresetList(state.customPresets, created);
    writePersistedCustomPresets(nextCustom);
    setState((prev) => ({
      ...prev,
      customPresets: nextCustom,
      selectedPresetId: created.id,
      draftPreset: cloneCreativePreset(created),
      isDraftDirty: false,
      statusMessage: `独自マクロ「${created.name}」を保存しました`,
      lastError: null,
    }));

    if (ipcBridge?.saveCustomPreset) {
      void ipcBridge.saveCustomPreset(created).catch(() => {});
    }

    return { ok: true, value: created };
  },

  tuneAndSaveMacro(
    basePresetId: string,
    overrides: PresetTuningOverrides,
    overwrite = true,
  ): PresetActionResult<CreativePreset> {
    const base = findPresetInState(basePresetId, state);
    if (!base) {
      const error = `ベースプリセットが見つかりません: ${basePresetId}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "NOT_FOUND", error };
    }

    const tunedResult = tunePreset(base, overrides);
    if (!tunedResult.ok) {
      setState((prev) => ({ ...prev, lastError: tunedResult.error }));
      return { ok: false, code: "INVALID_SPEC", error: tunedResult.error };
    }

    const candidate = tunedResult.preset;
    if (isBuiltinPresetId(candidate.id)) {
      const error = `標準プリセット (${candidate.id}) は上書きできません`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "BUILTIN_PROTECTED", error };
    }

    if (!overwrite && state.customPresets.some((item) => item.id === candidate.id)) {
      const error = `既に同じ ID の独自マクロが存在します: ${candidate.id}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "ALREADY_EXISTS", error };
    }

    const nextCustom = upsertCustomPresetList(state.customPresets, candidate);
    writePersistedCustomPresets(nextCustom);
    setState((prev) => ({
      ...prev,
      customPresets: nextCustom,
      selectedPresetId: candidate.id,
      draftPreset: cloneCreativePreset(candidate),
      isDraftDirty: false,
      statusMessage: `独自マクロ「${candidate.name}」を保存しました`,
      lastError: null,
    }));

    if (ipcBridge?.saveCustomPreset) {
      void ipcBridge.saveCustomPreset(candidate).catch(() => {});
    }

    return { ok: true, value: candidate };
  },

  updateSelectedCustomMacro(): PresetActionResult<CreativePreset> {
    const targetId = state.selectedPresetId;
    if (isBuiltinPresetId(targetId)) {
      const error = `標準プリセット (${targetId}) は上書き保護されています。「独自マクロとして保存」を使ってください`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "BUILTIN_PROTECTED", error };
    }
    const existing = state.customPresets.find((item) => item.id === targetId);
    if (!existing) {
      const error = `更新対象の独自マクロが見つかりません: ${targetId}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "NOT_FOUND", error };
    }
    const updated: CreativePreset = {
      ...cloneCreativePreset(state.draftPreset),
      id: targetId,
      is_builtin: false,
    };
    const validationErr = validateCreativePreset(updated);
    if (validationErr) {
      setState((prev) => ({ ...prev, lastError: validationErr }));
      return { ok: false, code: "INVALID_SPEC", error: validationErr };
    }

    const nextCustom = upsertCustomPresetList(state.customPresets, updated);
    writePersistedCustomPresets(nextCustom);
    setState((prev) => ({
      ...prev,
      customPresets: nextCustom,
      draftPreset: cloneCreativePreset(updated),
      isDraftDirty: false,
      statusMessage: `独自マクロ「${updated.name}」を上書き保存しました`,
      lastError: null,
    }));

    if (ipcBridge?.saveCustomPreset) {
      void ipcBridge.saveCustomPreset(updated).catch(() => {});
    }

    return { ok: true, value: updated };
  },

  duplicatePreset(
    sourceId: string,
    options?: { newId?: string; newName?: string },
  ): PresetActionResult<CreativePreset> {
    const source = findPresetInState(sourceId, state);
    if (!source) {
      const error = `複製元プリセットが見つかりません: ${sourceId}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "NOT_FOUND", error };
    }

    const newName = options?.newName?.trim() || `${source.name} (コピー)`;
    const candidateId =
      options?.newId?.trim() ||
      `${source.id.replace(/^builtin_/, "custom_")}_copy_${Date.now().toString(36).slice(-4)}`;

    if (isBuiltinPresetId(candidateId)) {
      const error = `標準プリセット ID (${candidateId}) は複製先として指定できません`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "BUILTIN_PROTECTED", error };
    }

    const idErr = validatePresetId(candidateId);
    if (idErr) {
      setState((prev) => ({ ...prev, lastError: idErr }));
      return { ok: false, code: "INVALID_SPEC", error: idErr };
    }

    if (state.customPresets.some((item) => item.id === candidateId)) {
      const error = `複製先 ID が既に存在します: ${candidateId}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "ALREADY_EXISTS", error };
    }

    const duplicated = cloneCreativePreset(source);
    duplicated.id = candidateId;
    duplicated.name = newName;
    duplicated.is_builtin = false;
    if (!duplicated.source_preset_ids.includes(source.id)) {
      duplicated.source_preset_ids.push(source.id);
    }

    const validationErr = validateCreativePreset(duplicated);
    if (validationErr) {
      setState((prev) => ({ ...prev, lastError: validationErr }));
      return { ok: false, code: "INVALID_SPEC", error: validationErr };
    }

    const nextCustom = upsertCustomPresetList(state.customPresets, duplicated);
    writePersistedCustomPresets(nextCustom);
    setState((prev) => ({
      ...prev,
      customPresets: nextCustom,
      selectedPresetId: duplicated.id,
      draftPreset: cloneCreativePreset(duplicated),
      isDraftDirty: false,
      statusMessage: `「${duplicated.name}」へ複製しました`,
      lastError: null,
    }));

    if (ipcBridge?.duplicatePreset) {
      void ipcBridge.duplicatePreset(sourceId, duplicated.id, duplicated.name).catch(() => {});
    }

    return { ok: true, value: duplicated };
  },

  deletePreset(id: string): PresetActionResult<string> {
    if (isBuiltinPresetId(id)) {
      const error = `標準プリセット (${id}) は削除保護されているため削除できません`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "BUILTIN_PROTECTED", error };
    }

    const exists = state.customPresets.some((item) => item.id === id);
    if (!exists) {
      const error = `削除対象の独自マクロが見つかりません: ${id}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "NOT_FOUND", error };
    }

    const nextCustom = state.customPresets.filter((item) => item.id !== id);
    writePersistedCustomPresets(nextCustom);

    const nextSelected =
      state.selectedPresetId === id
        ? getInitialDraft()
        : (findPresetInState(state.selectedPresetId, state) ?? getInitialDraft());

    setState((prev) => ({
      ...prev,
      customPresets: nextCustom,
      selectedPresetId: nextSelected.id,
      draftPreset:
        prev.selectedPresetId === id ? cloneCreativePreset(nextSelected) : prev.draftPreset,
      isDraftDirty: prev.selectedPresetId === id ? false : prev.isDraftDirty,
      statusMessage: `独自マクロ (${id}) を削除しました`,
      lastError: null,
    }));

    if (ipcBridge?.deletePreset) {
      void ipcBridge.deletePreset(id).catch(() => {});
    }

    return { ok: true, value: id };
  },

  exportPresetJson(id: string): PresetActionResult<string> {
    const preset =
      state.selectedPresetId === id && state.isDraftDirty
        ? cloneCreativePreset(state.draftPreset)
        : findPresetInState(id, state);
    if (!preset) {
      const error = `書き出し対象のプリセットが見つかりません: ${id}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "NOT_FOUND", error };
    }
    const json = JSON.stringify(preset, null, 2);
    setState((prev) => ({
      ...prev,
      statusMessage: `「${preset.name}」の JSON を生成しました`,
      lastError: null,
    }));
    return { ok: true, value: json };
  },

  importPresetJson(
    rawJson: string,
    options?: { overrideId?: string; overwrite?: boolean },
  ): PresetActionResult<CreativePreset> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      const error = "JSON の構文が正しくありません";
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "PARSE_ERROR", error };
    }

    const normalized = normalizeIncomingPreset(parsed);
    if (!normalized) {
      const error = "プリセット JSON に必須フィールド (id, name, category) が不足しています";
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "INVALID_SPEC", error };
    }

    if (options?.overrideId?.trim()) {
      normalized.id = options.overrideId.trim();
    }
    normalized.is_builtin = false;

    if (isBuiltinPresetId(normalized.id)) {
      const error = `標準プリセット ID (${normalized.id}) へのインポートは保護されています。別 ID を指定してください`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "BUILTIN_PROTECTED", error };
    }

    const validationErr = validateCreativePreset(normalized);
    if (validationErr) {
      setState((prev) => ({ ...prev, lastError: validationErr }));
      return { ok: false, code: "INVALID_SPEC", error: validationErr };
    }

    if (!options?.overwrite && state.customPresets.some((item) => item.id === normalized.id)) {
      const error = `同じ ID の独自マクロが既に存在します: ${normalized.id}`;
      setState((prev) => ({ ...prev, lastError: error }));
      return { ok: false, code: "ALREADY_EXISTS", error };
    }

    const nextCustom = upsertCustomPresetList(state.customPresets, normalized);
    writePersistedCustomPresets(nextCustom);
    setState((prev) => ({
      ...prev,
      customPresets: nextCustom,
      selectedPresetId: normalized.id,
      draftPreset: cloneCreativePreset(normalized),
      isDraftDirty: false,
      statusMessage: `JSON から「${normalized.name}」を読み込みました`,
      lastError: null,
    }));

    if (ipcBridge?.importPresetJson) {
      void ipcBridge
        .importPresetJson(rawJson, options?.overrideId, options?.overwrite)
        .catch(() => {});
    }

    return { ok: true, value: normalized };
  },

  applyPreset(
    preset: CreativePreset,
    onApply?: (preset: CreativePreset) => void | Promise<void>,
  ): CreativePreset {
    const cloned = cloneCreativePreset(preset);
    setState((prev) => ({
      ...prev,
      lastAppliedPreset: cloned,
      statusMessage: `「${cloned.name}」を適用しました`,
      lastError: null,
    }));
    if (onApply) {
      void onApply(cloned);
    }
    return cloned;
  },

  resetPresetStore(): void {
    ipcBridge = null;
    if (typeof globalThis.localStorage !== "undefined") {
      try {
        globalThis.localStorage.removeItem(LOCAL_STORAGE_KEY);
      } catch {
        // Ignore storage errors in tests
      }
    }
    state = createInitialState(false);
    emit();
  },
};
