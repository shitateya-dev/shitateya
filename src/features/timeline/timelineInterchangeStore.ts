/**
 * Project-scoped store for EDL / FCPXML Interchange Presets, Settings, History & 50-step Undo/Redo.
 *
 * - Complete `projectId` isolation.
 * - Built-in presets for DaVinci Resolve, Premiere Pro, Final Cut Pro, and Broadcast DF.
 * - Custom presets capped at 64 entries per project.
 * - Exchange history capped at 100 entries per project (prevents localStorage bloat; no raw content).
 * - Dedicated 50-step Undo/Redo for settings & presets (strictly separated from native timeline Undo).
 * - Read-back verified localStorage persistence with full rollback (memory + history + storage) on failure.
 */

import { useSyncExternalStore } from "react";
import type { TimelineInterchangeFormatDto } from "../../generated/bindings";
import {
  type InterchangeExportConfig,
  type InterchangeHistoryEntry,
  sanitizePublicPathText,
} from "./timelineInterchangeEngine";

export const INTERCHANGE_STORAGE_KEY_PREFIX = "shitateya:timeline-interchange:v1";
export const MAX_CUSTOM_INTERCHANGE_PRESETS = 64;
export const MAX_INTERCHANGE_HISTORY_ENTRIES = 100;
export const MAX_INTERCHANGE_UNDO_DEPTH = 50;
export const MAX_PRESET_NAME_LENGTH = 80;

export interface InterchangePreset {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  favorite: boolean;
  createdAt: string;
  config: Omit<InterchangeExportConfig, "title" | "filename">;
}

export const BUILTIN_INTERCHANGE_PRESETS: readonly InterchangePreset[] = [
  {
    id: "builtin_davinci_fcpxml",
    name: "DaVinci Resolve（FCPXML 1.11）",
    description: "複数トラック・マーカー・時間基準を忠実に引き渡す標準構成",
    builtin: true,
    favorite: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    config: {
      format: "fcpxml",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      targetTrackIds: null,
      fpsNumOverride: null,
      fpsDenOverride: null,
      dropFrameOverride: null,
    },
  },
  {
    id: "builtin_davinci_edl",
    name: "DaVinci Resolve（CMX 3600 EDL）",
    description: "補助コメント付きでカット・音声・マーカーを往復交換",
    builtin: true,
    favorite: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    config: {
      format: "edl",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      targetTrackIds: null,
      fpsNumOverride: null,
      fpsDenOverride: null,
      dropFrameOverride: null,
    },
  },
  {
    id: "builtin_premiere_edl",
    name: "Premiere Pro（EDL・29.97 DF 互換）",
    description: "29.97fps ドロップフレームで音声・マーカー込み出力",
    builtin: true,
    favorite: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    config: {
      format: "edl",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      targetTrackIds: null,
      fpsNumOverride: 30_000,
      fpsDenOverride: 1_001,
      dropFrameOverride: true,
    },
  },
  {
    id: "builtin_fcp_fcpxml",
    name: "Final Cut Pro（FCPXML 1.11・23.976）",
    description: "映画／ドラマ向けの 23.976fps NDF 往復設定",
    builtin: true,
    favorite: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    config: {
      format: "fcpxml",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 0,
      targetTrackIds: null,
      fpsNumOverride: 24_000,
      fpsDenOverride: 1_001,
      dropFrameOverride: false,
    },
  },
  {
    id: "builtin_broadcast_df_edl",
    name: "放送納品（EDL・29.97 DF・01:00:00;00）",
    description: "1 時間目開始 TC（107892f）付きの放送向け構成",
    builtin: true,
    favorite: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    config: {
      format: "edl",
      includeAudio: true,
      includeMarkers: true,
      startTimecodeFrame: 107_892,
      targetTrackIds: null,
      fpsNumOverride: 30_000,
      fpsDenOverride: 1_001,
      dropFrameOverride: true,
    },
  },
];

export interface PersistedInterchangePayload {
  version: 1;
  exportConfig: InterchangeExportConfig;
  customPresets: InterchangePreset[];
  history: InterchangeHistoryEntry[];
}

export interface InterchangeSettingsSnapshot {
  exportConfig: InterchangeExportConfig;
  customPresets: InterchangePreset[];
}

export interface ProjectInterchangeState {
  projectId: string;
  exportConfig: InterchangeExportConfig;
  customPresets: InterchangePreset[];
  history: InterchangeHistoryEntry[];
  past: InterchangeSettingsSnapshot[];
  future: InterchangeSettingsSnapshot[];
  recoveredFromCorruption: boolean;
  lastStorageError: string | null;
}

export interface StoreMutationResult {
  ok: boolean;
  error?: string;
}

const DEFAULT_EXPORT_CONFIG: InterchangeExportConfig = {
  format: "fcpxml",
  title: "Shitateya Sequence",
  includeAudio: true,
  includeMarkers: true,
  startTimecodeFrame: 0,
  filename: "sequence_interchange.fcpxml",
  targetTrackIds: null,
  fpsNumOverride: null,
  fpsDenOverride: null,
  dropFrameOverride: null,
};

const projectStates = new Map<string, ProjectInterchangeState>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const l of listeners) {
    l();
  }
}

function storageKeyFor(projectId: string): string {
  const safeId = projectId.trim() || "default";
  return `${INTERCHANGE_STORAGE_KEY_PREFIX}:${safeId}`;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function cloneExportConfig(cfg: InterchangeExportConfig): InterchangeExportConfig {
  return {
    ...cfg,
    targetTrackIds: cfg.targetTrackIds ? [...cfg.targetTrackIds] : null,
  };
}

function clonePreset(p: InterchangePreset): InterchangePreset {
  return {
    ...p,
    config: {
      ...p.config,
      targetTrackIds: p.config.targetTrackIds ? [...p.config.targetTrackIds] : null,
    },
  };
}

function cloneSnapshot(state: ProjectInterchangeState): InterchangeSettingsSnapshot {
  return {
    exportConfig: cloneExportConfig(state.exportConfig),
    customPresets: state.customPresets.map(clonePreset),
  };
}

function normalizeFormat(raw: unknown): TimelineInterchangeFormatDto {
  return raw === "edl" ? "edl" : "fcpxml";
}

function parsePersistedPayload(raw: string): PersistedInterchangePayload | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1) return null;

    const rawCfg = obj.exportConfig;
    if (!rawCfg || typeof rawCfg !== "object") return null;
    const c = rawCfg as Record<string, unknown>;

    const exportConfig: InterchangeExportConfig = {
      format: normalizeFormat(c.format),
      title: typeof c.title === "string" && c.title.trim() ? c.title : DEFAULT_EXPORT_CONFIG.title,
      includeAudio: typeof c.includeAudio === "boolean" ? c.includeAudio : true,
      includeMarkers: typeof c.includeMarkers === "boolean" ? c.includeMarkers : true,
      startTimecodeFrame:
        typeof c.startTimecodeFrame === "number" &&
        Number.isInteger(c.startTimecodeFrame) &&
        c.startTimecodeFrame >= 0
          ? c.startTimecodeFrame
          : 0,
      filename:
        typeof c.filename === "string" && c.filename.trim()
          ? c.filename
          : DEFAULT_EXPORT_CONFIG.filename,
      targetTrackIds: Array.isArray(c.targetTrackIds)
        ? c.targetTrackIds.filter((id): id is string => typeof id === "string")
        : null,
      fpsNumOverride:
        typeof c.fpsNumOverride === "number" &&
        Number.isFinite(c.fpsNumOverride) &&
        c.fpsNumOverride > 0
          ? Math.round(c.fpsNumOverride)
          : null,
      fpsDenOverride:
        typeof c.fpsDenOverride === "number" &&
        Number.isFinite(c.fpsDenOverride) &&
        c.fpsDenOverride > 0
          ? Math.round(c.fpsDenOverride)
          : null,
      dropFrameOverride: typeof c.dropFrameOverride === "boolean" ? c.dropFrameOverride : null,
    };

    const customPresets: InterchangePreset[] = [];
    if (Array.isArray(obj.customPresets)) {
      for (const item of obj.customPresets) {
        if (!item || typeof item !== "object") continue;
        const p = item as Record<string, unknown>;
        if (
          typeof p.id !== "string" ||
          typeof p.name !== "string" ||
          !p.config ||
          typeof p.config !== "object"
        ) {
          continue;
        }
        const pc = p.config as Record<string, unknown>;
        customPresets.push({
          id: p.id,
          name: p.name.slice(0, MAX_PRESET_NAME_LENGTH),
          description: typeof p.description === "string" ? p.description : "",
          builtin: false,
          favorite: Boolean(p.favorite),
          createdAt: typeof p.createdAt === "string" ? p.createdAt : new Date().toISOString(),
          config: {
            format: normalizeFormat(pc.format),
            includeAudio: typeof pc.includeAudio === "boolean" ? pc.includeAudio : true,
            includeMarkers: typeof pc.includeMarkers === "boolean" ? pc.includeMarkers : true,
            startTimecodeFrame:
              typeof pc.startTimecodeFrame === "number" &&
              Number.isInteger(pc.startTimecodeFrame) &&
              pc.startTimecodeFrame >= 0
                ? pc.startTimecodeFrame
                : 0,
            targetTrackIds: Array.isArray(pc.targetTrackIds)
              ? pc.targetTrackIds.filter((id): id is string => typeof id === "string")
              : null,
            fpsNumOverride:
              typeof pc.fpsNumOverride === "number" &&
              Number.isFinite(pc.fpsNumOverride) &&
              pc.fpsNumOverride > 0
                ? Math.round(pc.fpsNumOverride)
                : null,
            fpsDenOverride:
              typeof pc.fpsDenOverride === "number" &&
              Number.isFinite(pc.fpsDenOverride) &&
              pc.fpsDenOverride > 0
                ? Math.round(pc.fpsDenOverride)
                : null,
            dropFrameOverride:
              typeof pc.dropFrameOverride === "boolean" ? pc.dropFrameOverride : null,
          },
        });
        if (customPresets.length >= MAX_CUSTOM_INTERCHANGE_PRESETS) break;
      }
    }

    const history: InterchangeHistoryEntry[] = [];
    if (Array.isArray(obj.history)) {
      for (const item of obj.history) {
        if (!item || typeof item !== "object") continue;
        const h = item as Record<string, unknown>;
        if (
          typeof h.id !== "string" ||
          typeof h.timestamp !== "string" ||
          (h.action !== "export" && h.action !== "import") ||
          (h.outcome !== "ok" && h.outcome !== "error" && h.outcome !== "noop")
        ) {
          continue;
        }
        history.push({
          id: h.id,
          timestamp: h.timestamp,
          action: h.action,
          outcome: h.outcome,
          format: normalizeFormat(h.format),
          title: sanitizePublicPathText(typeof h.title === "string" ? h.title : ""),
          modeLabel: typeof h.modeLabel === "string" ? h.modeLabel : "",
          clipCount:
            typeof h.clipCount === "number" && Number.isFinite(h.clipCount) ? h.clipCount : 0,
          markerCount:
            typeof h.markerCount === "number" && Number.isFinite(h.markerCount) ? h.markerCount : 0,
          transitionCount:
            typeof h.transitionCount === "number" && Number.isFinite(h.transitionCount)
              ? h.transitionCount
              : 0,
          warningCount:
            typeof h.warningCount === "number" && Number.isFinite(h.warningCount)
              ? h.warningCount
              : 0,
          summaryText: sanitizePublicPathText(
            typeof h.summaryText === "string" ? h.summaryText : "",
          ),
        });
        if (history.length >= MAX_INTERCHANGE_HISTORY_ENTRIES) break;
      }
    }

    return { version: 1, exportConfig, customPresets, history };
  } catch {
    return null;
  }
}

function loadProjectState(projectId: string): ProjectInterchangeState {
  const safeId = projectId.trim() || "default";
  const storage = getSafeStorage();
  const key = storageKeyFor(safeId);
  let recoveredFromCorruption = false;

  if (storage) {
    try {
      const raw = storage.getItem(key);
      if (raw !== null) {
        const parsed = parsePersistedPayload(raw);
        if (parsed) {
          return {
            projectId: safeId,
            exportConfig: parsed.exportConfig,
            customPresets: parsed.customPresets,
            history: parsed.history,
            past: [],
            future: [],
            recoveredFromCorruption: false,
            lastStorageError: null,
          };
        }
        recoveredFromCorruption = true;
      }
    } catch {
      recoveredFromCorruption = true;
    }
  }

  return {
    projectId: safeId,
    exportConfig: cloneExportConfig(DEFAULT_EXPORT_CONFIG),
    customPresets: [],
    history: [],
    past: [],
    future: [],
    recoveredFromCorruption,
    lastStorageError: null,
  };
}

export function getInterchangeStateForProject(projectId: string): ProjectInterchangeState {
  const safeId = projectId.trim() || "default";
  let state = projectStates.get(safeId);
  if (!state) {
    state = loadProjectState(safeId);
    projectStates.set(safeId, state);
  }
  return state;
}

/**
 * Commits a state mutation with read-back verified persistence.
 * On any storage failure or verification mismatch, rolls back memory, history, AND storage completely.
 */
function commitWithRollback(
  projectId: string,
  mutator: (prev: ProjectInterchangeState) => ProjectInterchangeState,
): StoreMutationResult {
  const safeId = projectId.trim() || "default";
  const prev = getInterchangeStateForProject(safeId);
  const next = mutator(prev);

  const storage = getSafeStorage();
  const key = storageKeyFor(safeId);
  if (storage) {
    let previousRaw: string | null = null;
    try {
      previousRaw = storage.getItem(key);
    } catch {
      // Ignore read failure before write; attempt write below
    }

    const payload: PersistedInterchangePayload = {
      version: 1,
      exportConfig: next.exportConfig,
      customPresets: next.customPresets,
      history: next.history.slice(0, MAX_INTERCHANGE_HISTORY_ENTRIES),
    };
    const serialized = JSON.stringify(payload);

    try {
      storage.setItem(key, serialized);
      const readBack = storage.getItem(key);
      if (readBack !== serialized) {
        throw new Error("保存内容の読み戻し検証に失敗しました");
      }
    } catch (err) {
      // Full rollback of storage to previous exact raw value (or remove)
      try {
        if (previousRaw === null) storage.removeItem(key);
        else storage.setItem(key, previousRaw);
      } catch {
        // Best-effort storage restore
      }
      const message =
        err instanceof Error
          ? `設定を保存できなかったため変更をロールバックしました: ${err.message}`
          : "設定を保存できなかったため変更をロールバックしました";
      projectStates.set(safeId, {
        ...prev,
        lastStorageError: message,
      });
      notifyListeners();
      return { ok: false, error: message };
    }
  }

  projectStates.set(safeId, {
    ...next,
    lastStorageError: null,
  });
  notifyListeners();
  return { ok: true };
}

function pushHistorySnapshot(
  prev: ProjectInterchangeState,
  snap: InterchangeSettingsSnapshot,
): InterchangeSettingsSnapshot[] {
  const nextPast = [...prev.past, snap];
  if (nextPast.length > MAX_INTERCHANGE_UNDO_DEPTH) {
    return nextPast.slice(nextPast.length - MAX_INTERCHANGE_UNDO_DEPTH);
  }
  return nextPast;
}

export const timelineInterchangeStoreActions = {
  getState(projectId: string): ProjectInterchangeState {
    return getInterchangeStateForProject(projectId);
  },

  updateExportConfig(
    projectId: string,
    patch: Partial<InterchangeExportConfig>,
    recordUndo = true,
  ): StoreMutationResult {
    return commitWithRollback(projectId, (prev) => {
      const nextCfg: InterchangeExportConfig = {
        ...cloneExportConfig(prev.exportConfig),
        ...patch,
      };
      if (patch.targetTrackIds !== undefined) {
        nextCfg.targetTrackIds = patch.targetTrackIds ? [...patch.targetTrackIds] : null;
      }
      return {
        ...prev,
        exportConfig: nextCfg,
        past: recordUndo ? pushHistorySnapshot(prev, cloneSnapshot(prev)) : prev.past,
        future: recordUndo ? [] : prev.future,
      };
    });
  },

  applyPreset(projectId: string, preset: InterchangePreset): StoreMutationResult {
    return commitWithRollback(projectId, (prev) => {
      const ext = preset.config.format === "edl" ? ".edl" : ".fcpxml";
      const baseFilename =
        prev.exportConfig.filename.replace(/\.(edl|fcpxml|xml)$/i, "") || "sequence_interchange";
      const nextCfg: InterchangeExportConfig = {
        ...cloneExportConfig(prev.exportConfig),
        format: preset.config.format,
        includeAudio: preset.config.includeAudio,
        includeMarkers: preset.config.includeMarkers,
        startTimecodeFrame: preset.config.startTimecodeFrame,
        targetTrackIds: preset.config.targetTrackIds ? [...preset.config.targetTrackIds] : null,
        fpsNumOverride: preset.config.fpsNumOverride ?? null,
        fpsDenOverride: preset.config.fpsDenOverride ?? null,
        dropFrameOverride: preset.config.dropFrameOverride ?? null,
        filename: `${baseFilename}${ext}`,
      };
      return {
        ...prev,
        exportConfig: nextCfg,
        past: pushHistorySnapshot(prev, cloneSnapshot(prev)),
        future: [],
      };
    });
  },

  saveCustomPreset(
    projectId: string,
    name: string,
    description = "",
  ): StoreMutationResult & { presetId?: string } {
    const trimmedName = name.trim();
    if (!trimmedName) {
      return { ok: false, error: "プリセット名を入力してください" };
    }
    if (trimmedName.length > MAX_PRESET_NAME_LENGTH) {
      return {
        ok: false,
        error: `プリセット名は ${MAX_PRESET_NAME_LENGTH} 文字以内で入力してください`,
      };
    }
    const prev = getInterchangeStateForProject(projectId);
    if (prev.customPresets.length >= MAX_CUSTOM_INTERCHANGE_PRESETS) {
      return {
        ok: false,
        error: `カスタムプリセットは最大 ${MAX_CUSTOM_INTERCHANGE_PRESETS} 件まで保存できます`,
      };
    }
    if (prev.customPresets.some((p) => p.name === trimmedName)) {
      return { ok: false, error: `同名のプリセット「${trimmedName}」が既に存在します` };
    }

    const id = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const newPreset: InterchangePreset = {
      id,
      name: trimmedName,
      description: description.trim() || "カスタム交換設定",
      builtin: false,
      favorite: false,
      createdAt: new Date().toISOString(),
      config: {
        format: prev.exportConfig.format,
        includeAudio: prev.exportConfig.includeAudio,
        includeMarkers: prev.exportConfig.includeMarkers,
        startTimecodeFrame: prev.exportConfig.startTimecodeFrame,
        targetTrackIds: prev.exportConfig.targetTrackIds
          ? [...prev.exportConfig.targetTrackIds]
          : null,
        fpsNumOverride: prev.exportConfig.fpsNumOverride ?? null,
        fpsDenOverride: prev.exportConfig.fpsDenOverride ?? null,
        dropFrameOverride: prev.exportConfig.dropFrameOverride ?? null,
      },
    };
    const res = commitWithRollback(projectId, (p) => ({
      ...p,
      customPresets: [...p.customPresets, newPreset],
      past: pushHistorySnapshot(p, cloneSnapshot(p)),
      future: [],
    }));
    return res.ok ? { ok: true, presetId: id } : res;
  },

  togglePresetFavorite(projectId: string, presetId: string): StoreMutationResult {
    return commitWithRollback(projectId, (prev) => ({
      ...prev,
      customPresets: prev.customPresets.map((p) =>
        p.id === presetId ? { ...p, favorite: !p.favorite } : p,
      ),
      past: pushHistorySnapshot(prev, cloneSnapshot(prev)),
      future: [],
    }));
  },

  deleteCustomPreset(projectId: string, presetId: string): StoreMutationResult {
    return commitWithRollback(projectId, (prev) => ({
      ...prev,
      customPresets: prev.customPresets.filter((p) => p.id !== presetId),
      past: pushHistorySnapshot(prev, cloneSnapshot(prev)),
      future: [],
    }));
  },

  undoSettings(projectId: string): StoreMutationResult {
    const prev = getInterchangeStateForProject(projectId);
    if (prev.past.length === 0) {
      return { ok: false, error: "取り消せる設定変更はありません" };
    }
    const target = prev.past[prev.past.length - 1];
    return commitWithRollback(projectId, (p) => ({
      ...p,
      exportConfig: cloneExportConfig(target.exportConfig),
      customPresets: target.customPresets.map(clonePreset),
      past: p.past.slice(0, -1),
      future: [...p.future, cloneSnapshot(p)],
    }));
  },

  redoSettings(projectId: string): StoreMutationResult {
    const prev = getInterchangeStateForProject(projectId);
    if (prev.future.length === 0) {
      return { ok: false, error: "やり直せる設定変更はありません" };
    }
    const target = prev.future[prev.future.length - 1];
    return commitWithRollback(projectId, (p) => ({
      ...p,
      exportConfig: cloneExportConfig(target.exportConfig),
      customPresets: target.customPresets.map(clonePreset),
      past: pushHistorySnapshot(p, cloneSnapshot(p)),
      future: p.future.slice(0, -1),
    }));
  },

  appendHistory(
    projectId: string,
    entry: Omit<InterchangeHistoryEntry, "id" | "timestamp">,
  ): StoreMutationResult {
    const sanitized: InterchangeHistoryEntry = {
      ...entry,
      id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      title: sanitizePublicPathText(entry.title),
      summaryText: sanitizePublicPathText(entry.summaryText),
    };
    return commitWithRollback(projectId, (prev) => ({
      ...prev,
      history: [sanitized, ...prev.history].slice(0, MAX_INTERCHANGE_HISTORY_ENTRIES),
    }));
  },

  clearHistory(projectId: string): StoreMutationResult {
    return commitWithRollback(projectId, (prev) => ({
      ...prev,
      history: [],
    }));
  },

  dismissStorageError(projectId: string): void {
    const safeId = projectId.trim() || "default";
    const prev = getInterchangeStateForProject(safeId);
    if (!prev.lastStorageError) return;
    projectStates.set(safeId, { ...prev, lastStorageError: null });
    notifyListeners();
  },

  resetAllForTests(): void {
    projectStates.clear();
    notifyListeners();
  },
};

export function useTimelineInterchangeState(projectId: string): ProjectInterchangeState {
  const safeId = projectId.trim() || "default";
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => getInterchangeStateForProject(safeId),
    () => getInterchangeStateForProject(safeId),
  );
}
