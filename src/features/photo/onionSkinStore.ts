/**
 * オニオンスキン・連番セル列・筆圧/線補正ストローク・元絵比較・Undo/Redo・
 * localStorage 永続化を管理するプロジェクト単位ストア（Issue #494）。
 */

import { useSyncExternalStore } from "react";
import { dodgeBurnActions } from "./dodgeBurnStore";
import {
  appendStrokeToCurrentDrawingOnly,
  clampOnionSkinNumber,
  createDefaultOnionSkinConfig,
  createDefaultOnionSkinPenSettings,
  createDefaultOnionSkinProjectState,
  createPressureStroke,
  createTurnaroundSampleOnionSkinState,
  findAdjacentDrawingFrameIndex,
  normalizeOnionSkinHex,
  ONION_SKIN_COUNT_MAX,
  ONION_SKIN_COUNT_MIN,
  ONION_SKIN_DEFAULT_AFTER_COLOR,
  ONION_SKIN_DEFAULT_BEFORE_COLOR,
  ONION_SKIN_DEFAULT_MIN_WIDTH_RATIO,
  ONION_SKIN_OPACITY_MAX,
  ONION_SKIN_OPACITY_MIN,
  ONION_SKIN_PEN_WIDTH_MAX,
  ONION_SKIN_PEN_WIDTH_MIN,
  ONION_SKIN_STABILIZATION_MAX,
  ONION_SKIN_STABILIZATION_MIN,
  ONION_SKIN_STEP_OPACITY_MAX,
  ONION_SKIN_STEP_OPACITY_MIN,
  type OnionSkinConfig,
  type OnionSkinDirection,
  type OnionSkinDrawing,
  type OnionSkinFrameSlot,
  type OnionSkinPenSettings,
  type OnionSkinProjectState,
  type PressureStroke,
  type PressureStrokePoint,
  resolveCurrentDrawing,
  sanitizePressurePoint,
  smoothPressureStroke,
} from "./onionSkinEngine";
import { retouchHealActions } from "./retouchHealStore";
import { semanticPaintActions } from "./semanticPaintStore";

export const PHOTO_ONION_SKIN_STORAGE_KEY = "shitateya.photo.onionSkin.v1";
const DEFAULT_PROJECT_SCOPE = "__default__";
const MAX_HISTORY_ENTRIES = 50;

export interface OnionSkinHistoryEntry {
  readonly past: readonly OnionSkinProjectState[];
  readonly future: readonly OnionSkinProjectState[];
}

export interface OnionSkinStoreState {
  readonly byProject: Readonly<Record<string, OnionSkinProjectState>>;
  readonly historyByProject: Readonly<Record<string, OnionSkinHistoryEntry>>;
  /** キャンバス直接ドラッグで現在の絵へ筆圧ペン描画する一時セッション状態 */
  readonly penDrawActive: boolean;
  /** 前後の異なる絵を素早く往復して輪郭の揺れを確かめる自動フリップ状態 */
  readonly flipLoopActive: boolean;
}

const EMPTY_HISTORY: OnionSkinHistoryEntry = Object.freeze({
  past: [],
  future: [],
});

export const DEFAULT_ONION_SKIN_PROJECT_STATE: OnionSkinProjectState = Object.freeze(
  createDefaultOnionSkinProjectState(),
);

export function normalizeOnionSkinProjectScope(projectId?: string | null): string {
  return projectId && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PROJECT_SCOPE;
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function sanitizeStroke(raw: unknown): PressureStroke | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawPtsInput = Array.isArray(obj.rawPoints) ? obj.rawPoints : [];
  const rawPoints: PressureStrokePoint[] = [];
  for (const pt of rawPtsInput) {
    if (!pt || typeof pt !== "object") continue;
    const pObj = pt as Record<string, unknown>;
    const x = Number(pObj.x);
    const y = Number(pObj.y);
    const pressure = Number(pObj.pressure ?? 0.65);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    rawPoints.push(
      sanitizePressurePoint({
        x,
        y,
        pressure: Number.isFinite(pressure) ? pressure : 0.65,
        ...(typeof pObj.timestamp === "number" && Number.isFinite(pObj.timestamp)
          ? { timestamp: pObj.timestamp }
          : {}),
      }),
    );
  }
  if (rawPoints.length === 0) return null;

  const stabilization = clampOnionSkinNumber(
    Number(obj.stabilization ?? 45),
    ONION_SKIN_STABILIZATION_MIN,
    ONION_SKIN_STABILIZATION_MAX,
  );

  const smoothedInput = Array.isArray(obj.smoothedPoints) ? obj.smoothedPoints : [];
  const smoothedPoints: PressureStrokePoint[] = [];
  for (const pt of smoothedInput) {
    if (!pt || typeof pt !== "object") continue;
    const pObj = pt as Record<string, unknown>;
    const x = Number(pObj.x);
    const y = Number(pObj.y);
    const pressure = Number(pObj.pressure ?? 0.65);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    smoothedPoints.push(
      sanitizePressurePoint({
        x,
        y,
        pressure: Number.isFinite(pressure) ? pressure : 0.65,
      }),
    );
  }

  return {
    id:
      typeof obj.id === "string" && obj.id.trim().length > 0
        ? obj.id.trim()
        : `os_stroke_${Math.random().toString(36).slice(2, 8)}`,
    tool: obj.tool === "eraser" ? "eraser" : "pen",
    colorHex: normalizeOnionSkinHex(
      typeof obj.colorHex === "string" ? obj.colorHex : "#111827",
      "#111827",
    ),
    baseWidthPx: clampOnionSkinNumber(
      Number(obj.baseWidthPx ?? 5),
      ONION_SKIN_PEN_WIDTH_MIN,
      ONION_SKIN_PEN_WIDTH_MAX,
    ),
    opacity: clampOnionSkinNumber(Number(obj.opacity ?? 1), 0.05, 1),
    stabilization,
    pressureSensitivity: obj.pressureSensitivity !== false,
    minWidthRatio: clampOnionSkinNumber(
      Number(obj.minWidthRatio ?? ONION_SKIN_DEFAULT_MIN_WIDTH_RATIO),
      0.05,
      1,
    ),
    rawPoints,
    smoothedPoints:
      smoothedPoints.length > 0 ? smoothedPoints : smoothPressureStroke(rawPoints, stabilization),
  };
}

function sanitizeProjectState(raw: unknown): OnionSkinProjectState {
  const defaults = createDefaultOnionSkinProjectState();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawCfg = (obj.config && typeof obj.config === "object" ? obj.config : {}) as Record<
    string,
    unknown
  >;
  const defaultCfg = createDefaultOnionSkinConfig();
  const config: OnionSkinConfig = {
    enabled: Boolean(rawCfg.enabled),
    beforeCount: Math.round(
      clampOnionSkinNumber(
        Number(rawCfg.beforeCount ?? defaultCfg.beforeCount),
        ONION_SKIN_COUNT_MIN,
        ONION_SKIN_COUNT_MAX,
      ),
    ),
    afterCount: Math.round(
      clampOnionSkinNumber(
        Number(rawCfg.afterCount ?? defaultCfg.afterCount),
        ONION_SKIN_COUNT_MIN,
        ONION_SKIN_COUNT_MAX,
      ),
    ),
    beforeColor: normalizeOnionSkinHex(
      typeof rawCfg.beforeColor === "string" ? rawCfg.beforeColor : ONION_SKIN_DEFAULT_BEFORE_COLOR,
      ONION_SKIN_DEFAULT_BEFORE_COLOR,
    ),
    afterColor: normalizeOnionSkinHex(
      typeof rawCfg.afterColor === "string" ? rawCfg.afterColor : ONION_SKIN_DEFAULT_AFTER_COLOR,
      ONION_SKIN_DEFAULT_AFTER_COLOR,
    ),
    startOpacity: clampOnionSkinNumber(
      Number(rawCfg.startOpacity ?? defaultCfg.startOpacity),
      ONION_SKIN_OPACITY_MIN,
      ONION_SKIN_OPACITY_MAX,
    ),
    stepOpacity: clampOnionSkinNumber(
      Number(rawCfg.stepOpacity ?? defaultCfg.stepOpacity),
      ONION_SKIN_STEP_OPACITY_MIN,
      ONION_SKIN_STEP_OPACITY_MAX,
    ),
    skipHoldFrames: rawCfg.skipHoldFrames !== false,
    ignoreWhitePaper: rawCfg.ignoreWhitePaper !== false,
  };

  const frames: OnionSkinFrameSlot[] = [];
  if (Array.isArray(obj.frames)) {
    for (let i = 0; i < obj.frames.length; i += 1) {
      const f = obj.frames[i];
      if (!f || typeof f !== "object") continue;
      const fObj = f as Record<string, unknown>;
      const drawingId = typeof fObj.drawingId === "string" ? fObj.drawingId.trim() : "";
      if (!drawingId) continue;
      frames.push({
        frameId:
          typeof fObj.frameId === "string" && fObj.frameId.trim().length > 0
            ? fObj.frameId.trim()
            : `frame_${i + 1}`,
        drawingId,
        ...(typeof fObj.label === "string" && fObj.label.trim().length > 0
          ? { label: fObj.label.trim() }
          : { label: String(i + 1) }),
      });
    }
  }
  const resolvedFrames = frames.length > 0 ? frames : defaults.frames;

  const drawings: Record<string, OnionSkinDrawing> = {};
  if (obj.drawings && typeof obj.drawings === "object") {
    for (const [key, val] of Object.entries(obj.drawings as Record<string, unknown>)) {
      if (!val || typeof val !== "object") continue;
      const dObj = val as Record<string, unknown>;
      const drawingId =
        typeof dObj.drawingId === "string" && dObj.drawingId.trim().length > 0
          ? dObj.drawingId.trim()
          : key;
      const baseStrokes = Array.isArray(dObj.baseStrokes)
        ? dObj.baseStrokes.map(sanitizeStroke).filter((s): s is PressureStroke => s !== null)
        : [];
      const strokes = Array.isArray(dObj.strokes)
        ? dObj.strokes.map(sanitizeStroke).filter((s): s is PressureStroke => s !== null)
        : [];
      drawings[drawingId] = {
        drawingId,
        label:
          typeof dObj.label === "string" && dObj.label.trim().length > 0
            ? dObj.label.trim()
            : drawingId,
        baseStrokes,
        strokes,
      };
    }
  }
  for (const frame of resolvedFrames) {
    if (!drawings[frame.drawingId]) {
      drawings[frame.drawingId] = {
        drawingId: frame.drawingId,
        label: frame.drawingId,
        baseStrokes: [],
        strokes: [],
      };
    }
  }

  const rawPen = (obj.pen && typeof obj.pen === "object" ? obj.pen : {}) as Record<string, unknown>;
  const defaultPen = createDefaultOnionSkinPenSettings();
  const pen: OnionSkinPenSettings = {
    tool: rawPen.tool === "eraser" ? "eraser" : "pen",
    colorHex: normalizeOnionSkinHex(
      typeof rawPen.colorHex === "string" ? rawPen.colorHex : defaultPen.colorHex,
      defaultPen.colorHex,
    ),
    baseWidthPx: clampOnionSkinNumber(
      Number(rawPen.baseWidthPx ?? defaultPen.baseWidthPx),
      ONION_SKIN_PEN_WIDTH_MIN,
      ONION_SKIN_PEN_WIDTH_MAX,
    ),
    opacity: clampOnionSkinNumber(Number(rawPen.opacity ?? defaultPen.opacity), 0.05, 1),
    stabilization: clampOnionSkinNumber(
      Number(rawPen.stabilization ?? defaultPen.stabilization),
      ONION_SKIN_STABILIZATION_MIN,
      ONION_SKIN_STABILIZATION_MAX,
    ),
    pressureSensitivity: rawPen.pressureSensitivity !== false,
    minWidthRatio: clampOnionSkinNumber(
      Number(rawPen.minWidthRatio ?? defaultPen.minWidthRatio),
      0.05,
      1,
    ),
  };

  const currentFrameIndex = Math.max(
    0,
    Math.min(
      resolvedFrames.length - 1,
      Math.floor(Number(obj.currentFrameIndex ?? defaults.currentFrameIndex)),
    ),
  );

  return {
    config,
    frames: resolvedFrames,
    currentFrameIndex,
    drawings,
    pen,
    showOriginalComparison: Boolean(obj.showOriginalComparison),
  };
}

export function serializeOnionSkinProjectState(state: OnionSkinProjectState): string {
  return JSON.stringify(state);
}

export function deserializeOnionSkinProjectState(json: string): OnionSkinProjectState {
  try {
    return sanitizeProjectState(JSON.parse(json));
  } catch {
    return createDefaultOnionSkinProjectState();
  }
}

function readAllProjectsFromStorage(): Record<string, OnionSkinProjectState> {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(PHOTO_ONION_SKIN_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, OnionSkinProjectState> = {};
    for (const [scope, val] of Object.entries(parsed as Record<string, unknown>)) {
      result[scope] = sanitizeProjectState(val);
    }
    return result;
  } catch {
    return {};
  }
}

function writeAllProjectsToStorage(
  byProject: Readonly<Record<string, OnionSkinProjectState>>,
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(PHOTO_ONION_SKIN_STORAGE_KEY, JSON.stringify(byProject));
  } catch {
    // ストレージ容量超過時はメモリ状態を維持する
  }
}

let state: OnionSkinStoreState = {
  byProject: readAllProjectsFromStorage(),
  historyByProject: {},
  penDrawActive: false,
  flipLoopActive: false,
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getOnionSkinState(): OnionSkinStoreState {
  return state;
}

export function subscribeOnionSkinState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOnionSkinState(): OnionSkinStoreState {
  return useSyncExternalStore(subscribeOnionSkinState, getOnionSkinState, getOnionSkinState);
}

export function resolveProjectOnionSkin(
  storeState: OnionSkinStoreState,
  projectId?: string | null,
): OnionSkinProjectState {
  const scope = normalizeOnionSkinProjectScope(projectId);
  return storeState.byProject[scope] ?? DEFAULT_ONION_SKIN_PROJECT_STATE;
}

export function resolveProjectOnionSkinHistory(
  storeState: OnionSkinStoreState,
  projectId?: string | null,
): OnionSkinHistoryEntry {
  const scope = normalizeOnionSkinProjectScope(projectId);
  return storeState.historyByProject[scope] ?? EMPTY_HISTORY;
}

function updateProjectState(
  projectId: string | null | undefined,
  updater: (prev: OnionSkinProjectState) => OnionSkinProjectState,
  options?: { readonly recordHistory?: boolean },
): OnionSkinProjectState {
  const scope = normalizeOnionSkinProjectScope(projectId);
  const prev = state.byProject[scope] ?? createDefaultOnionSkinProjectState();
  const next = sanitizeProjectState(updater(prev));
  if (next === prev) return prev;

  const nextByProject = {
    ...state.byProject,
    [scope]: next,
  };

  let nextHistoryByProject = state.historyByProject;
  if (options?.recordHistory !== false) {
    const prevHistory = state.historyByProject[scope] ?? EMPTY_HISTORY;
    const past = [...prevHistory.past, prev].slice(-MAX_HISTORY_ENTRIES);
    nextHistoryByProject = {
      ...state.historyByProject,
      [scope]: { past, future: [] },
    };
  }

  state = {
    ...state,
    byProject: nextByProject,
    historyByProject: nextHistoryByProject,
  };
  writeAllProjectsToStorage(state.byProject);
  emit();
  return next;
}

export const onionSkinActions = {
  /** テストおよびプロジェクト再読込時のストレージ再ハイドレート */
  hydrateFromStorage(): void {
    state = {
      byProject: readAllProjectsFromStorage(),
      historyByProject: {},
      penDrawActive: false,
      flipLoopActive: false,
    };
    emit();
  },

  resetAllForTest(clearStorage = false): void {
    if (clearStorage) {
      getStorage()?.removeItem(PHOTO_ONION_SKIN_STORAGE_KEY);
    }
    state = {
      byProject: {},
      historyByProject: {},
      penDrawActive: false,
      flipLoopActive: false,
    };
    emit();
  },

  replaceProjectState(
    nextState: OnionSkinProjectState,
    projectId?: string | null,
    recordHistory = true,
  ): OnionSkinProjectState {
    return updateProjectState(projectId, () => nextState, { recordHistory });
  },

  loadTurnaroundSample(projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(projectId, () => createTurnaroundSampleOnionSkinState(), {
      recordHistory: true,
    });
  },

  updateConfig(patch: Partial<OnionSkinConfig>, projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(
      projectId,
      (prev) => ({
        ...prev,
        config: {
          ...prev.config,
          ...patch,
        },
      }),
      { recordHistory: false },
    );
  },

  toggleEnabled(projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(
      projectId,
      (prev) => ({
        ...prev,
        config: {
          ...prev.config,
          enabled: !prev.config.enabled,
        },
      }),
      { recordHistory: false },
    );
  },

  setCurrentFrameIndex(frameIndex: number, projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(
      projectId,
      (prev) => ({
        ...prev,
        currentFrameIndex: Math.max(0, Math.min(prev.frames.length - 1, Math.floor(frameIndex))),
      }),
      { recordHistory: false },
    );
  },

  stepDistinctDrawing(
    direction: OnionSkinDirection,
    projectId?: string | null,
  ): OnionSkinProjectState {
    return updateProjectState(
      projectId,
      (prev) => {
        const nextIndex = findAdjacentDrawingFrameIndex(
          prev.frames,
          prev.currentFrameIndex,
          direction,
          prev.config.skipHoldFrames,
        );
        if (nextIndex === prev.currentFrameIndex) return prev;
        return {
          ...prev,
          currentFrameIndex: nextIndex,
        };
      },
      { recordHistory: false },
    );
  },

  /** 現在のフレームの直後に同じ絵の止め区間を追加する */
  insertHoldFrameAfterCurrent(projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(projectId, (prev) => {
      const currentSlot = prev.frames[prev.currentFrameIndex];
      if (!currentSlot) return prev;
      const insertPos = prev.currentFrameIndex + 1;
      const newSlot: OnionSkinFrameSlot = {
        frameId: `frame_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        drawingId: currentSlot.drawingId,
        label: String(prev.frames.length + 1),
      };
      const frames = [
        ...prev.frames.slice(0, insertPos),
        newSlot,
        ...prev.frames.slice(insertPos),
      ].map((slot, idx) => ({ ...slot, label: String(idx + 1) }));
      return {
        ...prev,
        frames,
      };
    });
  },

  /** 現在のフレームの直後に新しい空の絵とコマを追加し、そのコマへ移動する */
  insertNewDrawingAfterCurrent(label?: string, projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(projectId, (prev) => {
      const existingCount = Object.keys(prev.drawings).length;
      const letter = String.fromCharCode(65 + (existingCount % 26));
      const suffix = existingCount >= 26 ? String(Math.floor(existingCount / 26) + 1) : "";
      const drawingId = `drawing_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
      const drawingLabel = label?.trim() || `絵 ${letter}${suffix}`;
      const insertPos = Math.min(prev.frames.length, prev.currentFrameIndex + 1);
      const newSlot: OnionSkinFrameSlot = {
        frameId: `frame_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        drawingId,
        label: String(insertPos + 1),
      };
      const frames = [
        ...prev.frames.slice(0, insertPos),
        newSlot,
        ...prev.frames.slice(insertPos),
      ].map((slot, idx) => ({ ...slot, label: String(idx + 1) }));
      return {
        ...prev,
        frames,
        currentFrameIndex: insertPos,
        drawings: {
          ...prev.drawings,
          [drawingId]: {
            drawingId,
            label: drawingLabel,
            baseStrokes: [],
            strokes: [],
          },
        },
      };
    });
  },

  /** 現在のフレームの絵を複製（独立した描画 ID で線画を引き継ぐ）して直後へ追加する */
  duplicateCurrentDrawingAfterCurrent(projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(projectId, (prev) => {
      const current = resolveCurrentDrawing(prev);
      if (!current) return prev;
      const suffixToken = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const drawingId = `drawing_${suffixToken}`;
      const baseLabel = current.label.replace(/複製\d*$/, "").trim() || current.label;
      let copyNum = 1;
      const existingLabels = new Set(Object.values(prev.drawings).map((d) => d.label));
      let nextLabel = `${baseLabel} 複製`;
      while (existingLabels.has(nextLabel)) {
        copyNum += 1;
        nextLabel = `${baseLabel} 複製${copyNum}`;
      }
      const cloneStroke = (stroke: PressureStroke, idx: number): PressureStroke => ({
        ...stroke,
        id: `${stroke.id}_cp_${suffixToken}_${idx}`,
        rawPoints: stroke.rawPoints.map((pt) => ({ ...pt })),
        smoothedPoints: stroke.smoothedPoints.map((pt) => ({ ...pt })),
      });
      const insertPos = Math.min(prev.frames.length, prev.currentFrameIndex + 1);
      const newSlot: OnionSkinFrameSlot = {
        frameId: `frame_${suffixToken}`,
        drawingId,
        label: String(insertPos + 1),
      };
      const frames = [
        ...prev.frames.slice(0, insertPos),
        newSlot,
        ...prev.frames.slice(insertPos),
      ].map((slot, idx) => ({ ...slot, label: String(idx + 1) }));
      return {
        ...prev,
        frames,
        currentFrameIndex: insertPos,
        drawings: {
          ...prev.drawings,
          [drawingId]: {
            drawingId,
            label: nextLabel,
            baseStrokes: current.baseStrokes.map(cloneStroke),
            strokes: current.strokes.map(cloneStroke),
          },
        },
      };
    });
  },

  /** 現在選択中のコマを削除する（残り 1 コマの場合は保護して無操作） */
  deleteCurrentFrame(projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(projectId, (prev) => {
      if (prev.frames.length <= 1) return prev;
      const idx = Math.max(0, Math.min(prev.frames.length - 1, prev.currentFrameIndex));
      const frames = prev.frames
        .filter((_, i) => i !== idx)
        .map((slot, i) => ({ ...slot, label: String(i + 1) }));
      const nextIndex = Math.max(0, Math.min(frames.length - 1, idx));
      return {
        ...prev,
        frames,
        currentFrameIndex: nextIndex,
      };
    });
  },

  /** 現在選択中のコマを前（-1）または後ろ（+1）のコマと入れ替える */
  moveCurrentFrame(direction: "prev" | "next", projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(projectId, (prev) => {
      const idx = prev.currentFrameIndex;
      const targetIdx = direction === "prev" ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.frames.length) return prev;
      const nextFrames = [...prev.frames];
      const temp = nextFrames[idx];
      nextFrames[idx] = nextFrames[targetIdx];
      nextFrames[targetIdx] = temp;
      const relabeled = nextFrames.map((slot, i) => ({ ...slot, label: String(i + 1) }));
      return {
        ...prev,
        frames: relabeled,
        currentFrameIndex: targetIdx,
      };
    });
  },

  updatePenSettings(
    patch: Partial<OnionSkinPenSettings>,
    projectId?: string | null,
  ): OnionSkinProjectState {
    return updateProjectState(
      projectId,
      (prev) => ({
        ...prev,
        pen: {
          ...prev.pen,
          ...patch,
        },
      }),
      { recordHistory: false },
    );
  },

  /**
   * 現在選択中の絵だけに筆圧・線補正ストロークを追記する。
   * 前後に透けている参照絵には絶対に書き込まない。
   */
  appendStrokeToCurrentDrawing(
    rawPoints: readonly PressureStrokePoint[],
    projectId?: string | null,
    strokeOverride?: Partial<Omit<PressureStroke, "rawPoints" | "smoothedPoints">>,
  ): OnionSkinProjectState {
    if (rawPoints.length === 0) {
      return resolveProjectOnionSkin(state, projectId);
    }
    return updateProjectState(projectId, (prev) => {
      const stroke = createPressureStroke({
        id: strokeOverride?.id,
        tool: strokeOverride?.tool ?? prev.pen.tool,
        colorHex: strokeOverride?.colorHex ?? prev.pen.colorHex,
        baseWidthPx: strokeOverride?.baseWidthPx ?? prev.pen.baseWidthPx,
        opacity: strokeOverride?.opacity ?? prev.pen.opacity,
        stabilization: strokeOverride?.stabilization ?? prev.pen.stabilization,
        pressureSensitivity: strokeOverride?.pressureSensitivity ?? prev.pen.pressureSensitivity,
        minWidthRatio: strokeOverride?.minWidthRatio ?? prev.pen.minWidthRatio,
        rawPoints,
      });
      return appendStrokeToCurrentDrawingOnly(
        {
          ...prev,
          // 新たに描き込んだら修正後表示に戻す
          showOriginalComparison: false,
        },
        stroke,
      );
    });
  },

  clearCurrentDrawingStrokes(projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(projectId, (prev) => {
      const current = resolveCurrentDrawing(prev);
      if (!current || current.strokes.length === 0) return prev;
      return {
        ...prev,
        drawings: {
          ...prev.drawings,
          [current.drawingId]: {
            ...current,
            strokes: [],
          },
        },
      };
    });
  },

  setShowOriginalComparison(
    showOriginal: boolean,
    projectId?: string | null,
  ): OnionSkinProjectState {
    return updateProjectState(
      projectId,
      (prev) => ({
        ...prev,
        showOriginalComparison: showOriginal,
      }),
      { recordHistory: false },
    );
  },

  toggleShowOriginalComparison(projectId?: string | null): OnionSkinProjectState {
    return updateProjectState(
      projectId,
      (prev) => ({
        ...prev,
        showOriginalComparison: !prev.showOriginalComparison,
      }),
      { recordHistory: false },
    );
  },

  setPenDrawActive(active: boolean): void {
    if (active) {
      retouchHealActions.setPaintActive(false);
      dodgeBurnActions.setPaintActive(false);
      semanticPaintActions.setBucketPaintActive(false);
    }
    if (state.penDrawActive === active) return;
    state = {
      ...state,
      penDrawActive: active,
    };
    emit();
  },

  togglePenDrawActive(): void {
    this.setPenDrawActive(!state.penDrawActive);
  },

  setFlipLoopActive(active: boolean): void {
    if (state.flipLoopActive === active) return;
    state = {
      ...state,
      flipLoopActive: active,
    };
    emit();
  },

  toggleFlipLoopActive(): void {
    this.setFlipLoopActive(!state.flipLoopActive);
  },

  undo(projectId?: string | null): boolean {
    const scope = normalizeOnionSkinProjectScope(projectId);
    const history = state.historyByProject[scope] ?? EMPTY_HISTORY;
    if (history.past.length === 0) return false;
    const current = state.byProject[scope] ?? createDefaultOnionSkinProjectState();
    const restored = history.past[history.past.length - 1];
    state = {
      ...state,
      byProject: {
        ...state.byProject,
        [scope]: restored,
      },
      historyByProject: {
        ...state.historyByProject,
        [scope]: {
          past: history.past.slice(0, -1),
          future: [current, ...history.future].slice(0, MAX_HISTORY_ENTRIES),
        },
      },
    };
    writeAllProjectsToStorage(state.byProject);
    emit();
    return true;
  },

  redo(projectId?: string | null): boolean {
    const scope = normalizeOnionSkinProjectScope(projectId);
    const history = state.historyByProject[scope] ?? EMPTY_HISTORY;
    if (history.future.length === 0) return false;
    const current = state.byProject[scope] ?? createDefaultOnionSkinProjectState();
    const restored = history.future[0];
    state = {
      ...state,
      byProject: {
        ...state.byProject,
        [scope]: restored,
      },
      historyByProject: {
        ...state.historyByProject,
        [scope]: {
          past: [...history.past, current].slice(-MAX_HISTORY_ENTRIES),
          future: history.future.slice(1),
        },
      },
    };
    writeAllProjectsToStorage(state.byProject);
    emit();
    return true;
  },
};
