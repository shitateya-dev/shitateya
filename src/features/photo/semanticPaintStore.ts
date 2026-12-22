/**
 * 部位別セマンティック色見本パレット・塗りマップ・塗り残し検査・
 * Undo/Redo・localStorage 永続化を管理するプロジェクト単位ストア。
 */

import { useSyncExternalStore } from "react";
import { normalizeSwatchHex } from "./colorSwatchesEngine";
import { dodgeBurnActions } from "./dodgeBurnStore";
import { retouchHealActions } from "./retouchHealStore";
import {
  type CutColorOverride,
  clampSemanticAlpha,
  clampSemanticInt,
  computeGapClosingFloodFill,
  createDefaultSemanticPaintProjectState,
  createEmptySemanticPaintLayerMap,
  decodeRleToMask,
  detectUnpaintedRegions,
  type LayerApprovalStatus,
  type LineDetectionMode,
  SEMANTIC_EXPAND_PX_DEFAULT,
  SEMANTIC_EXPAND_PX_MAX,
  SEMANTIC_EXPAND_PX_MIN,
  SEMANTIC_GAP_CLOSE_DEFAULT,
  SEMANTIC_GAP_CLOSE_MAX,
  SEMANTIC_GAP_CLOSE_MIN,
  SEMANTIC_LINE_THRESHOLD_MAX,
  SEMANTIC_LINE_THRESHOLD_MIN,
  type SemanticColorSwatch,
  type SemanticExcludedRegion,
  type SemanticPaintLayerMap,
  type SemanticPaintProjectState,
  type SemanticPaintRegion,
  type SemanticPaletteState,
  type SemanticSettingReference,
  snapshotPaletteHexMap,
  subtractMaskFromRegions,
  type UnpaintedCandidate,
} from "./semanticPaintEngine";

export const PHOTO_SEMANTIC_PAINT_STORAGE_KEY = "shitateya.photo.semanticPaint.v1";
const DEFAULT_PROJECT_SCOPE = "__default__";
const MAX_HISTORY_ENTRIES = 50;

export interface SemanticPaintHistoryEntry {
  readonly past: readonly SemanticPaintProjectState[];
  readonly future: readonly SemanticPaintProjectState[];
}

export interface SemanticPaintInspectionSession {
  readonly active: boolean;
  readonly projectScope: string | null;
  readonly layerId: string | null;
  readonly width: number;
  readonly height: number;
  readonly candidates: readonly UnpaintedCandidate[];
  readonly activeIndex: number;
}

export interface SemanticPaintStoreState {
  readonly byProject: Readonly<Record<string, SemanticPaintProjectState>>;
  readonly historyByProject: Readonly<Record<string, SemanticPaintHistoryEntry>>;
  /** キャンバス直接クリックで隙間閉じバケツ塗りを行う一時セッション状態 */
  readonly bucketPaintActive: boolean;
  /** プレビュー専用の塗り残しハイライト状態（書き出し画素へは絶対に混入しない） */
  readonly inspection: SemanticPaintInspectionSession;
}

const EMPTY_HISTORY: SemanticPaintHistoryEntry = Object.freeze({
  past: [],
  future: [],
});

const EMPTY_INSPECTION: SemanticPaintInspectionSession = Object.freeze({
  active: false,
  projectScope: null,
  layerId: null,
  width: 0,
  height: 0,
  candidates: [],
  activeIndex: 0,
});

export const DEFAULT_SEMANTIC_PAINT_PROJECT_STATE: SemanticPaintProjectState = Object.freeze(
  createDefaultSemanticPaintProjectState(),
);

export function normalizeSemanticProjectScope(projectId?: string | null): string {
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

function sanitizeRle(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const clean: number[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const start = Number(raw[i]);
    const len = Number(raw[i + 1]);
    if (Number.isFinite(start) && Number.isFinite(len) && start >= 0 && len > 0) {
      clean.push(Math.floor(start), Math.floor(len));
    }
  }
  return clean;
}

function sanitizeSettingRef(raw: unknown): SemanticSettingReference | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.docTitle !== "string" || obj.docTitle.trim().length === 0) return null;
  return {
    docTitle: obj.docTitle.trim().slice(0, 64),
    revisionLabel:
      typeof obj.revisionLabel === "string" && obj.revisionLabel.trim().length > 0
        ? obj.revisionLabel.trim().slice(0, 32)
        : "第1版",
    syncedAt:
      typeof obj.syncedAt === "string" && obj.syncedAt.trim().length > 0
        ? obj.syncedAt
        : new Date(0).toISOString(),
  };
}

function sanitizeSwatch(raw: unknown, index: number): SemanticColorSwatch | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.hex !== "string" || obj.hex.trim().length === 0) return null;
  const colorId =
    typeof obj.colorId === "string" && obj.colorId.trim().length > 0
      ? obj.colorId.trim().slice(0, 64)
      : `sem_swatch_${index}`;
  const group =
    typeof obj.group === "string" && obj.group.trim().length > 0
      ? obj.group.trim().slice(0, 32)
      : "共通";
  const part =
    typeof obj.part === "string" && obj.part.trim().length > 0
      ? obj.part.trim().slice(0, 32)
      : `部位 ${index + 1}`;
  return {
    colorId,
    group,
    part,
    hex: normalizeSwatchHex(obj.hex, "#3B82F6"),
    alpha: clampSemanticAlpha(typeof obj.alpha === "number" ? obj.alpha : 1, 1),
    settingRef: sanitizeSettingRef(obj.settingRef),
  };
}

function sanitizeBounds(raw: unknown): { x: number; y: number; width: number; height: number } {
  if (!raw || typeof raw !== "object") return { x: 0, y: 0, width: 0, height: 0 };
  const obj = raw as Record<string, unknown>;
  return {
    x: clampSemanticInt(Number(obj.x ?? 0), 0, 16384, 0),
    y: clampSemanticInt(Number(obj.y ?? 0), 0, 16384, 0),
    width: clampSemanticInt(Number(obj.width ?? 0), 0, 16384, 0),
    height: clampSemanticInt(Number(obj.height ?? 0), 0, 16384, 0),
  };
}

function sanitizeRegion(raw: unknown, index: number): SemanticPaintRegion | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.colorId !== "string" || obj.colorId.trim().length === 0) return null;
  const maskRle = sanitizeRle(obj.maskRle);
  if (maskRle.length === 0) return null;
  return {
    regionId:
      typeof obj.regionId === "string" && obj.regionId.trim().length > 0
        ? obj.regionId.trim()
        : `reg_${index}`,
    colorId: obj.colorId.trim(),
    seedX: clampSemanticInt(Number(obj.seedX ?? 0), 0, 16384, 0),
    seedY: clampSemanticInt(Number(obj.seedY ?? 0), 0, 16384, 0),
    gapClosePx: clampSemanticInt(
      Number(obj.gapClosePx ?? SEMANTIC_GAP_CLOSE_DEFAULT),
      SEMANTIC_GAP_CLOSE_MIN,
      SEMANTIC_GAP_CLOSE_MAX,
      SEMANTIC_GAP_CLOSE_DEFAULT,
    ),
    expandPx: clampSemanticInt(
      Number(obj.expandPx ?? SEMANTIC_EXPAND_PX_DEFAULT),
      SEMANTIC_EXPAND_PX_MIN,
      SEMANTIC_EXPAND_PX_MAX,
      SEMANTIC_EXPAND_PX_DEFAULT,
    ),
    pixelCount: Math.max(1, clampSemanticInt(Number(obj.pixelCount ?? 1), 1, 67_108_864, 1)),
    bounds: sanitizeBounds(obj.bounds),
    maskRle,
  };
}

function sanitizeExcluded(raw: unknown, index: number): SemanticExcludedRegion | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const maskRle = sanitizeRle(obj.maskRle);
  if (maskRle.length === 0) return null;
  return {
    candidateId:
      typeof obj.candidateId === "string" && obj.candidateId.trim().length > 0
        ? obj.candidateId.trim()
        : `excl_${index}`,
    bounds: sanitizeBounds(obj.bounds),
    centroidX: clampSemanticInt(Number(obj.centroidX ?? 0), 0, 16384, 0),
    centroidY: clampSemanticInt(Number(obj.centroidY ?? 0), 0, 16384, 0),
    pixelCount: Math.max(1, clampSemanticInt(Number(obj.pixelCount ?? 1), 1, 67_108_864, 1)),
    reason:
      typeof obj.reason === "string" && obj.reason.trim().length > 0
        ? obj.reason.trim().slice(0, 48)
        : "意図した透明",
    maskRle,
  };
}

function sanitizeLayerMap(layerId: string, raw: unknown): SemanticPaintLayerMap | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const width = clampSemanticInt(Number(obj.width ?? 640), 1, 16384, 640);
  const height = clampSemanticInt(Number(obj.height ?? 360), 1, 16384, 360);
  const approvalStatus: LayerApprovalStatus =
    obj.approvalStatus === "approved" ? "approved" : "editing";

  const frozenColorHexById: Record<string, string> = {};
  if (obj.frozenColorHexById && typeof obj.frozenColorHexById === "object") {
    for (const [cid, hex] of Object.entries(obj.frozenColorHexById as Record<string, unknown>)) {
      if (typeof hex === "string" && cid.trim().length > 0) {
        frozenColorHexById[cid] = normalizeSwatchHex(hex, "#3B82F6");
      }
    }
  }

  const cutColorOverrides: Record<string, CutColorOverride> = {};
  if (obj.cutColorOverrides && typeof obj.cutColorOverrides === "object") {
    for (const [cid, val] of Object.entries(obj.cutColorOverrides as Record<string, unknown>)) {
      if (!val || typeof val !== "object" || cid.trim().length === 0) continue;
      const rec = val as Record<string, unknown>;
      if (typeof rec.hex !== "string") continue;
      cutColorOverrides[cid] = {
        hex: normalizeSwatchHex(rec.hex, "#9A7B56"),
        label:
          typeof rec.label === "string" && rec.label.trim().length > 0
            ? rec.label.trim().slice(0, 32)
            : "カット個別色",
      };
    }
  }

  const regions: SemanticPaintRegion[] = [];
  if (Array.isArray(obj.regions)) {
    for (let i = 0; i < obj.regions.length; i += 1) {
      const reg = sanitizeRegion(obj.regions[i], i);
      if (reg) regions.push(reg);
    }
  }

  const excludedRegions: SemanticExcludedRegion[] = [];
  if (Array.isArray(obj.excludedRegions)) {
    for (let i = 0; i < obj.excludedRegions.length; i += 1) {
      const excl = sanitizeExcluded(obj.excludedRegions[i], i);
      if (excl) excludedRegions.push(excl);
    }
  }

  return {
    layerId,
    width,
    height,
    enabled: obj.enabled !== false,
    showBeforeOriginal: Boolean(obj.showBeforeOriginal),
    approvalStatus,
    frozenColorHexById,
    cutColorOverrides,
    regions,
    excludedRegions,
  };
}

export function sanitizeSemanticPaintProjectState(raw: unknown): SemanticPaintProjectState {
  const defaults = createDefaultSemanticPaintProjectState();
  if (!raw || typeof raw !== "object") return defaults;
  const obj = raw as Record<string, unknown>;

  let palette: SemanticPaletteState = defaults.palette;
  if (obj.palette && typeof obj.palette === "object") {
    const pObj = obj.palette as Record<string, unknown>;
    const swatches: SemanticColorSwatch[] = [];
    if (Array.isArray(pObj.swatches)) {
      const seen = new Set<string>();
      for (let i = 0; i < pObj.swatches.length; i += 1) {
        const s = sanitizeSwatch(pObj.swatches[i], i);
        if (!s || seen.has(s.colorId)) continue;
        seen.add(s.colorId);
        swatches.push(s);
      }
    }
    const finalSwatches = swatches.length > 0 ? swatches : defaults.palette.swatches;
    const rawActive = typeof pObj.activeColorId === "string" ? pObj.activeColorId : "";
    const activeColorId = finalSwatches.some((s) => s.colorId === rawActive)
      ? rawActive
      : finalSwatches[0].colorId;
    palette = {
      swatches: finalSwatches,
      activeColorId,
      settingDocTitle:
        typeof pObj.settingDocTitle === "string" && pObj.settingDocTitle.trim().length > 0
          ? pObj.settingDocTitle.trim().slice(0, 64)
          : null,
      settingRevision:
        typeof pObj.settingRevision === "string" && pObj.settingRevision.trim().length > 0
          ? pObj.settingRevision.trim().slice(0, 32)
          : null,
    };
  }

  const layers: Record<string, SemanticPaintLayerMap> = {};
  if (obj.layers && typeof obj.layers === "object") {
    for (const [layerId, rawLayer] of Object.entries(obj.layers as Record<string, unknown>)) {
      if (!layerId.trim()) continue;
      const sanitized = sanitizeLayerMap(layerId, rawLayer);
      if (sanitized) layers[layerId] = sanitized;
    }
  }

  return {
    palette,
    layers,
    gapClosePx: clampSemanticInt(
      Number(obj.gapClosePx ?? defaults.gapClosePx),
      SEMANTIC_GAP_CLOSE_MIN,
      SEMANTIC_GAP_CLOSE_MAX,
      defaults.gapClosePx,
    ),
    expandPx: clampSemanticInt(
      Number(obj.expandPx ?? defaults.expandPx),
      SEMANTIC_EXPAND_PX_MIN,
      SEMANTIC_EXPAND_PX_MAX,
      defaults.expandPx,
    ),
    lineThreshold: clampSemanticInt(
      Number(obj.lineThreshold ?? defaults.lineThreshold),
      SEMANTIC_LINE_THRESHOLD_MIN,
      SEMANTIC_LINE_THRESHOLD_MAX,
      defaults.lineThreshold,
    ),
    preserveLineArt: obj.preserveLineArt !== false,
  };
}

function createEmptyStoreState(): SemanticPaintStoreState {
  return {
    byProject: {},
    historyByProject: {},
    bucketPaintActive: false,
    inspection: EMPTY_INSPECTION,
  };
}

function readPersistedState(): SemanticPaintStoreState {
  const storage = getStorage();
  if (!storage) return createEmptyStoreState();
  try {
    const raw = storage.getItem(PHOTO_SEMANTIC_PAINT_STORAGE_KEY);
    if (!raw) return createEmptyStoreState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyStoreState();
    const record = parsed as Record<string, unknown>;
    const rawByProject =
      record.byProject && typeof record.byProject === "object"
        ? (record.byProject as Record<string, unknown>)
        : {};
    const byProject: Record<string, SemanticPaintProjectState> = {};
    for (const [scope, projRaw] of Object.entries(rawByProject)) {
      if (!scope.trim()) continue;
      byProject[scope] = sanitizeSemanticPaintProjectState(projRaw);
    }
    return {
      byProject,
      historyByProject: {},
      bucketPaintActive: false,
      inspection: EMPTY_INSPECTION,
    };
  } catch {
    return createEmptyStoreState();
  }
}

function persistState(state: SemanticPaintStoreState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PHOTO_SEMANTIC_PAINT_STORAGE_KEY,
      JSON.stringify({
        byProject: state.byProject,
      }),
    );
  } catch {
    // ストレージ容量超過時はインメモリ状態のみ保持する
  }
}

let currentState: SemanticPaintStoreState = readPersistedState();
let idCounter = 1;
const listeners = new Set<() => void>();

function emit(next: SemanticPaintStoreState, persist = true): SemanticPaintStoreState {
  currentState = next;
  if (persist) {
    persistState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getSemanticPaintState(): SemanticPaintStoreState {
  return currentState;
}

export function subscribeSemanticPaintState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSemanticPaintState(): SemanticPaintStoreState {
  return useSyncExternalStore(
    subscribeSemanticPaintState,
    getSemanticPaintState,
    getSemanticPaintState,
  );
}

export function resolveProjectSemanticPaint(
  state: SemanticPaintStoreState,
  projectId?: string | null,
): SemanticPaintProjectState {
  const scope = normalizeSemanticProjectScope(projectId);
  return state.byProject[scope] ?? DEFAULT_SEMANTIC_PAINT_PROJECT_STATE;
}

export function resolveProjectSemanticHistory(
  state: SemanticPaintStoreState,
  projectId?: string | null,
): SemanticPaintHistoryEntry {
  const scope = normalizeSemanticProjectScope(projectId);
  return state.historyByProject[scope] ?? EMPTY_HISTORY;
}

function commitProjectState(
  projectId: string | null | undefined,
  nextProjectState: SemanticPaintProjectState,
  options?: {
    readonly recordHistory?: boolean;
    readonly nextInspection?: SemanticPaintInspectionSession;
  },
): SemanticPaintProjectState {
  const scope = normalizeSemanticProjectScope(projectId);
  const prevProjectState = resolveProjectSemanticPaint(currentState, projectId);
  const prevHistory = resolveProjectSemanticHistory(currentState, projectId);
  const recordHistory = options?.recordHistory ?? true;

  const nextHistory: SemanticPaintHistoryEntry = recordHistory
    ? {
        past: [...prevHistory.past, prevProjectState].slice(-MAX_HISTORY_ENTRIES),
        future: [],
      }
    : prevHistory;

  emit({
    ...currentState,
    byProject: {
      ...currentState.byProject,
      [scope]: nextProjectState,
    },
    historyByProject: {
      ...currentState.historyByProject,
      [scope]: nextHistory,
    },
    inspection: options?.nextInspection ?? currentState.inspection,
  });

  return nextProjectState;
}

function generateId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${idCounter}`;
}

function updateInspectionAfterCandidateConsumed(
  candidateId: string,
  layerId: string,
  projectScope: string,
): SemanticPaintInspectionSession {
  const cur = currentState.inspection;
  if (!cur.active || cur.layerId !== layerId || cur.projectScope !== projectScope) {
    return cur;
  }
  const remaining = cur.candidates.filter((c) => c.candidateId !== candidateId);
  const nextIndex = remaining.length === 0 ? 0 : Math.min(cur.activeIndex, remaining.length - 1);
  return {
    ...cur,
    candidates: remaining,
    activeIndex: nextIndex,
  };
}

export const semanticPaintActions = {
  setActiveColorId(colorId: string, projectId?: string | null): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    if (!prev.palette.swatches.some((s) => s.colorId === colorId)) return prev;
    if (prev.palette.activeColorId === colorId) return prev;
    return commitProjectState(
      projectId,
      {
        ...prev,
        palette: { ...prev.palette, activeColorId: colorId },
      },
      { recordHistory: false },
    );
  },

  addSwatch(
    input: {
      readonly colorId?: string;
      readonly group: string;
      readonly part: string;
      readonly hex: string;
      readonly alpha?: number;
      readonly settingRef?: SemanticSettingReference | null;
    },
    projectId?: string | null,
  ): SemanticColorSwatch {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const requestedId = input.colorId?.trim();
    const colorId =
      requestedId && !prev.palette.swatches.some((s) => s.colorId === requestedId)
        ? requestedId
        : generateId("sem");
    const created: SemanticColorSwatch = {
      colorId,
      group: input.group.trim().slice(0, 32) || "共通",
      part: input.part.trim().slice(0, 32) || "部位",
      hex: normalizeSwatchHex(input.hex, "#3B82F6"),
      alpha: clampSemanticAlpha(input.alpha ?? 1, 1),
      settingRef: input.settingRef ?? null,
    };
    commitProjectState(projectId, {
      ...prev,
      palette: {
        ...prev.palette,
        swatches: [...prev.palette.swatches, created],
        activeColorId: created.colorId,
      },
    });
    return created;
  },

  /**
   * 指定した `colorId` の色見本カラーを更新する。
   * 複数レイヤー上の同一 `colorId` 領域が一括更新され、
   * 同じ見た目 RGB を持つ別 `colorId` や、承認済み・カット個別指定レイヤーは変化しない。
   */
  updateSwatchColor(
    colorId: string,
    nextHex: string,
    projectId?: string | null,
    options?: { readonly revisionLabel?: string },
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const normalized = normalizeSwatchHex(nextHex, "#3B82F6");
    let changed = false;
    const nextSwatches = prev.palette.swatches.map((swatch) => {
      if (swatch.colorId !== colorId) return swatch;
      const nextSettingRef =
        options?.revisionLabel && swatch.settingRef
          ? {
              ...swatch.settingRef,
              revisionLabel:
                options.revisionLabel.trim().slice(0, 32) || swatch.settingRef.revisionLabel,
              syncedAt: new Date().toISOString(),
            }
          : swatch.settingRef;
      if (swatch.hex === normalized && nextSettingRef === swatch.settingRef) return swatch;
      changed = true;
      return {
        ...swatch,
        hex: normalized,
        settingRef: nextSettingRef,
      };
    });
    if (!changed) return prev;
    return commitProjectState(projectId, {
      ...prev,
      palette: {
        ...prev.palette,
        swatches: nextSwatches,
        settingRevision: options?.revisionLabel ?? prev.palette.settingRevision,
      },
    });
  },

  updateSwatchMetadata(
    colorId: string,
    patch: { readonly group?: string; readonly part?: string; readonly alpha?: number },
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const nextSwatches = prev.palette.swatches.map((swatch) => {
      if (swatch.colorId !== colorId) return swatch;
      return {
        ...swatch,
        group:
          patch.group !== undefined
            ? patch.group.trim().slice(0, 32) || swatch.group
            : swatch.group,
        part:
          patch.part !== undefined ? patch.part.trim().slice(0, 32) || swatch.part : swatch.part,
        alpha:
          patch.alpha !== undefined ? clampSemanticAlpha(patch.alpha, swatch.alpha) : swatch.alpha,
      };
    });
    return commitProjectState(projectId, {
      ...prev,
      palette: { ...prev.palette, swatches: nextSwatches },
    });
  },

  removeSwatch(colorId: string, projectId?: string | null): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    if (prev.palette.swatches.length <= 1) return prev;
    const nextSwatches = prev.palette.swatches.filter((s) => s.colorId !== colorId);
    if (nextSwatches.length === prev.palette.swatches.length) return prev;
    const nextActive =
      prev.palette.activeColorId === colorId ? nextSwatches[0].colorId : prev.palette.activeColorId;
    return commitProjectState(projectId, {
      ...prev,
      palette: { ...prev.palette, swatches: nextSwatches, activeColorId: nextActive },
    });
  },

  /**
   * 既存の色見本パレットを任意で作品設定資料の採用版へ関連付ける（解除も可）。
   */
  linkSettingDocument(
    docTitle: string | null,
    revisionLabel: string | null,
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const trimmedDoc = docTitle?.trim() || null;
    const trimmedRev = revisionLabel?.trim() || (trimmedDoc ? "採用版 v1" : null);
    const syncedAt = new Date().toISOString();
    const nextSwatches = prev.palette.swatches.map((swatch) => ({
      ...swatch,
      settingRef: trimmedDoc
        ? {
            docTitle: trimmedDoc.slice(0, 64),
            revisionLabel: (trimmedRev ?? "採用版 v1").slice(0, 32),
            syncedAt,
          }
        : null,
    }));
    return commitProjectState(projectId, {
      ...prev,
      palette: {
        ...prev.palette,
        swatches: nextSwatches,
        settingDocTitle: trimmedDoc ? trimmedDoc.slice(0, 64) : null,
        settingRevision: trimmedRev ? trimmedRev.slice(0, 32) : null,
      },
    });
  },

  setFillParams(
    patch: {
      readonly gapClosePx?: number;
      readonly expandPx?: number;
      readonly lineThreshold?: number;
      readonly preserveLineArt?: boolean;
    },
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    return commitProjectState(
      projectId,
      {
        ...prev,
        gapClosePx:
          patch.gapClosePx !== undefined
            ? clampSemanticInt(
                patch.gapClosePx,
                SEMANTIC_GAP_CLOSE_MIN,
                SEMANTIC_GAP_CLOSE_MAX,
                prev.gapClosePx,
              )
            : prev.gapClosePx,
        expandPx:
          patch.expandPx !== undefined
            ? clampSemanticInt(
                patch.expandPx,
                SEMANTIC_EXPAND_PX_MIN,
                SEMANTIC_EXPAND_PX_MAX,
                prev.expandPx,
              )
            : prev.expandPx,
        lineThreshold:
          patch.lineThreshold !== undefined
            ? clampSemanticInt(
                patch.lineThreshold,
                SEMANTIC_LINE_THRESHOLD_MIN,
                SEMANTIC_LINE_THRESHOLD_MAX,
                prev.lineThreshold,
              )
            : prev.lineThreshold,
        preserveLineArt:
          patch.preserveLineArt !== undefined
            ? Boolean(patch.preserveLineArt)
            : prev.preserveLineArt,
      },
      { recordHistory: false },
    );
  },

  /**
   * 対象レイヤーに隙間閉じバケツ塗りを実行し、結果マスクを指定 `colorId` に紐づけて保存する。
   */
  applyGapClosingFloodFill(
    params: {
      readonly layerId: string;
      readonly sourceRgba: Uint8ClampedArray | Uint8Array;
      readonly width: number;
      readonly height: number;
      readonly seedX: number;
      readonly seedY: number;
      readonly colorId?: string;
      readonly gapClosePx?: number;
      readonly expandPx?: number;
      readonly lineThreshold?: number;
      readonly lineDetectionMode?: LineDetectionMode;
      readonly colorTolerance?: number;
    },
    projectId?: string | null,
  ): SemanticPaintRegion | null {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const colorId = params.colorId ?? prev.palette.activeColorId;
    if (!prev.palette.swatches.some((s) => s.colorId === colorId)) return null;

    const gapClosePx = params.gapClosePx ?? prev.gapClosePx;
    const expandPx = params.expandPx ?? prev.expandPx;
    const lineThreshold = params.lineThreshold ?? prev.lineThreshold;

    const fill = computeGapClosingFloodFill(
      params.sourceRgba,
      params.width,
      params.height,
      params.seedX,
      params.seedY,
      {
        gapClosePx,
        expandPx,
        lineThreshold,
        lineDetectionMode: params.lineDetectionMode,
        colorTolerance: params.colorTolerance,
      },
    );

    if (fill.pixelCount <= 0) return null;

    const existingLayer =
      prev.layers[params.layerId] ??
      createEmptySemanticPaintLayerMap(params.layerId, params.width, params.height);
    const sameDims = existingLayer.width === params.width && existingLayer.height === params.height;
    const baseRegions = sameDims
      ? subtractMaskFromRegions(existingLayer.regions, fill.mask, params.width, params.height)
      : [];

    const createdRegion: SemanticPaintRegion = {
      regionId: generateId("reg"),
      colorId,
      seedX: Math.floor(params.seedX),
      seedY: Math.floor(params.seedY),
      gapClosePx,
      expandPx,
      pixelCount: fill.pixelCount,
      bounds: fill.bounds,
      maskRle: fill.maskRle,
    };

    const frozenColorHexById =
      existingLayer.approvalStatus === "approved"
        ? {
            ...existingLayer.frozenColorHexById,
            [colorId]:
              existingLayer.frozenColorHexById[colorId] ??
              prev.palette.swatches.find((s) => s.colorId === colorId)?.hex ??
              "#3B82F6",
          }
        : existingLayer.frozenColorHexById;

    const nextLayer: SemanticPaintLayerMap = {
      ...existingLayer,
      width: params.width,
      height: params.height,
      enabled: true,
      showBeforeOriginal: false,
      frozenColorHexById,
      regions: [...baseRegions, createdRegion],
    };

    commitProjectState(projectId, {
      ...prev,
      layers: {
        ...prev.layers,
        [params.layerId]: nextLayer,
      },
    });

    return createdRegion;
  },

  /**
   * 未着色（塗り残し）候補を検出し、プレビュー専用の順次検査セッションを開始する。
   */
  runUnpaintedInspection(
    params: {
      readonly layerId: string;
      readonly sourceRgba: Uint8ClampedArray | Uint8Array;
      readonly width: number;
      readonly height: number;
      readonly gapClosePx?: number;
      readonly lineThreshold?: number;
      readonly minAreaPx?: number;
    },
    projectId?: string | null,
  ): readonly UnpaintedCandidate[] {
    const scope = normalizeSemanticProjectScope(projectId);
    const projectState = resolveProjectSemanticPaint(currentState, projectId);
    const layerMap = projectState.layers[params.layerId];
    const candidates = detectUnpaintedRegions(
      params.sourceRgba,
      params.width,
      params.height,
      layerMap,
      {
        gapClosePx: params.gapClosePx ?? projectState.gapClosePx,
        lineThreshold: params.lineThreshold ?? projectState.lineThreshold,
        minAreaPx: params.minAreaPx,
      },
    );

    emit(
      {
        ...currentState,
        inspection: {
          active: true,
          projectScope: scope,
          layerId: params.layerId,
          width: params.width,
          height: params.height,
          candidates,
          activeIndex: 0,
        },
      },
      false,
    );

    return candidates;
  },

  stepUnpaintedCandidate(delta: number): SemanticPaintInspectionSession {
    const cur = currentState.inspection;
    if (!cur.active || cur.candidates.length === 0) return cur;
    const len = cur.candidates.length;
    const nextIndex = (((cur.activeIndex + delta) % len) + len) % len;
    const nextInspection: SemanticPaintInspectionSession = {
      ...cur,
      activeIndex: nextIndex,
    };
    emit({ ...currentState, inspection: nextInspection }, false);
    return nextInspection;
  },

  selectUnpaintedCandidate(index: number): SemanticPaintInspectionSession {
    const cur = currentState.inspection;
    if (!cur.active || cur.candidates.length === 0) return cur;
    const nextIndex = Math.max(0, Math.min(cur.candidates.length - 1, Math.floor(index)));
    const nextInspection: SemanticPaintInspectionSession = {
      ...cur,
      activeIndex: nextIndex,
    };
    emit({ ...currentState, inspection: nextInspection }, false);
    return nextInspection;
  },

  clearInspection(): void {
    if (!currentState.inspection.active) return;
    emit({ ...currentState, inspection: EMPTY_INSPECTION }, false);
  },

  /**
   * 検出した塗り残し候補を、現在選択中の部位色（または指定 `colorId`）で即座に着色する。
   */
  fillUnpaintedCandidate(
    params: {
      readonly layerId: string;
      readonly candidate: UnpaintedCandidate;
      readonly width: number;
      readonly height: number;
      readonly colorId?: string;
    },
    projectId?: string | null,
  ): SemanticPaintRegion | null {
    const scope = normalizeSemanticProjectScope(projectId);
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const colorId = params.colorId ?? prev.palette.activeColorId;
    if (!prev.palette.swatches.some((s) => s.colorId === colorId)) return null;

    const existingLayer =
      prev.layers[params.layerId] ??
      createEmptySemanticPaintLayerMap(params.layerId, params.width, params.height);
    const mask = decodeRleToMask(params.candidate.maskRle, params.width * params.height);
    const sameDims = existingLayer.width === params.width && existingLayer.height === params.height;
    const baseRegions = sameDims
      ? subtractMaskFromRegions(existingLayer.regions, mask, params.width, params.height)
      : [];

    const created: SemanticPaintRegion = {
      regionId: generateId("reg"),
      colorId,
      seedX: params.candidate.seedX,
      seedY: params.candidate.seedY,
      gapClosePx: prev.gapClosePx,
      expandPx: prev.expandPx,
      pixelCount: params.candidate.pixelCount,
      bounds: params.candidate.bounds,
      maskRle: params.candidate.maskRle,
    };

    const nextLayer: SemanticPaintLayerMap = {
      ...existingLayer,
      width: params.width,
      height: params.height,
      enabled: true,
      showBeforeOriginal: false,
      regions: [...baseRegions, created],
    };

    commitProjectState(
      projectId,
      {
        ...prev,
        layers: {
          ...prev.layers,
          [params.layerId]: nextLayer,
        },
      },
      {
        nextInspection: updateInspectionAfterCandidateConsumed(
          params.candidate.candidateId,
          params.layerId,
          scope,
        ),
      },
    );

    return created;
  },

  /**
   * 塗り残し候補を「意図した透明」として除外し、以後の検査対象から外す。
   */
  excludeUnpaintedCandidate(
    params: {
      readonly layerId: string;
      readonly candidate: UnpaintedCandidate;
      readonly width: number;
      readonly height: number;
      readonly reason?: string;
    },
    projectId?: string | null,
  ): SemanticExcludedRegion {
    const scope = normalizeSemanticProjectScope(projectId);
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const existingLayer =
      prev.layers[params.layerId] ??
      createEmptySemanticPaintLayerMap(params.layerId, params.width, params.height);

    const excluded: SemanticExcludedRegion = {
      candidateId: params.candidate.candidateId,
      bounds: params.candidate.bounds,
      centroidX: params.candidate.centroidX,
      centroidY: params.candidate.centroidY,
      pixelCount: params.candidate.pixelCount,
      reason: params.reason?.trim().slice(0, 48) || "意図した透明",
      maskRle: params.candidate.maskRle,
    };

    const nextExcluded = [
      ...existingLayer.excludedRegions.filter((e) => e.candidateId !== excluded.candidateId),
      excluded,
    ];

    const nextLayer: SemanticPaintLayerMap = {
      ...existingLayer,
      width: params.width,
      height: params.height,
      excludedRegions: nextExcluded,
    };

    commitProjectState(
      projectId,
      {
        ...prev,
        layers: {
          ...prev.layers,
          [params.layerId]: nextLayer,
        },
      },
      {
        nextInspection: updateInspectionAfterCandidateConsumed(
          params.candidate.candidateId,
          params.layerId,
          scope,
        ),
      },
    );

    return excluded;
  },

  restoreExcludedRegion(
    layerId: string,
    candidateId: string,
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const existingLayer = prev.layers[layerId];
    if (!existingLayer) return prev;
    const nextExcluded = existingLayer.excludedRegions.filter((e) => e.candidateId !== candidateId);
    if (nextExcluded.length === existingLayer.excludedRegions.length) return prev;
    return commitProjectState(projectId, {
      ...prev,
      layers: {
        ...prev.layers,
        [layerId]: {
          ...existingLayer,
          excludedRegions: nextExcluded,
        },
      },
    });
  },

  /**
   * 対象レイヤー（話・カット）の「承認済み（固定）」状態を切り替える。
   * 承認済みにした瞬間のパレット色を凍結し、以降の指定色改訂から完全に保護する。
   */
  setLayerApprovalStatus(
    layerId: string,
    status: LayerApprovalStatus,
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const existingLayer =
      prev.layers[layerId] ?? createEmptySemanticPaintLayerMap(layerId, 640, 360);
    if (existingLayer.approvalStatus === status) return prev;
    const nextLayer: SemanticPaintLayerMap = {
      ...existingLayer,
      approvalStatus: status,
      frozenColorHexById: status === "approved" ? snapshotPaletteHexMap(prev.palette) : {},
    };
    return commitProjectState(projectId, {
      ...prev,
      layers: {
        ...prev.layers,
        [layerId]: nextLayer,
      },
    });
  },

  /**
   * 対象レイヤー（例：回想シーンカット）に対して特定 `colorId` のカット固有色を指定する。
   * パレット本体の指定色を改訂しても、このカットの色は保持される。
   */
  setLayerCutColorOverride(
    layerId: string,
    colorId: string,
    override: CutColorOverride | null,
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const existingLayer =
      prev.layers[layerId] ?? createEmptySemanticPaintLayerMap(layerId, 640, 360);
    const nextOverrides = { ...existingLayer.cutColorOverrides };
    if (override) {
      nextOverrides[colorId] = {
        hex: normalizeSwatchHex(override.hex, "#9A7B56"),
        label: override.label.trim().slice(0, 32) || "回想用",
      };
    } else {
      delete nextOverrides[colorId];
    }
    return commitProjectState(projectId, {
      ...prev,
      layers: {
        ...prev.layers,
        [layerId]: {
          ...existingLayer,
          cutColorOverrides: nextOverrides,
        },
      },
    });
  },

  setLayerEnabled(
    layerId: string,
    enabled: boolean,
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const existingLayer = prev.layers[layerId];
    if (!existingLayer || existingLayer.enabled === enabled) return prev;
    return commitProjectState(projectId, {
      ...prev,
      layers: {
        ...prev.layers,
        [layerId]: { ...existingLayer, enabled },
      },
    });
  },

  setLayerShowBeforeOriginal(
    layerId: string,
    showBeforeOriginal: boolean,
    projectId?: string | null,
  ): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const existingLayer = prev.layers[layerId];
    if (!existingLayer || existingLayer.showBeforeOriginal === showBeforeOriginal) return prev;
    return commitProjectState(
      projectId,
      {
        ...prev,
        layers: {
          ...prev.layers,
          [layerId]: { ...existingLayer, showBeforeOriginal },
        },
      },
      { recordHistory: false },
    );
  },

  clearLayerPaint(layerId: string, projectId?: string | null): SemanticPaintProjectState {
    const prev = resolveProjectSemanticPaint(currentState, projectId);
    const existingLayer = prev.layers[layerId];
    if (!existingLayer) return prev;
    return commitProjectState(projectId, {
      ...prev,
      layers: {
        ...prev.layers,
        [layerId]: {
          ...existingLayer,
          regions: [],
          excludedRegions: [],
        },
      },
    });
  },

  setBucketPaintActive(active: boolean): SemanticPaintStoreState {
    if (active) {
      retouchHealActions.setPaintActive(false);
      dodgeBurnActions.setPaintActive(false);
    }
    if (currentState.bucketPaintActive === active) return currentState;
    return emit({ ...currentState, bucketPaintActive: active }, false);
  },

  toggleBucketPaintActive(): SemanticPaintStoreState {
    return this.setBucketPaintActive(!currentState.bucketPaintActive);
  },

  undo(projectId?: string | null): SemanticPaintProjectState | null {
    const scope = normalizeSemanticProjectScope(projectId);
    const history = resolveProjectSemanticHistory(currentState, projectId);
    if (history.past.length === 0) return null;

    const currentProject = resolveProjectSemanticPaint(currentState, projectId);
    const restored = history.past[history.past.length - 1];
    const nextPast = history.past.slice(0, -1);
    const nextFuture = [currentProject, ...history.future].slice(0, MAX_HISTORY_ENTRIES);

    emit({
      ...currentState,
      byProject: {
        ...currentState.byProject,
        [scope]: restored,
      },
      historyByProject: {
        ...currentState.historyByProject,
        [scope]: {
          past: nextPast,
          future: nextFuture,
        },
      },
    });

    return restored;
  },

  redo(projectId?: string | null): SemanticPaintProjectState | null {
    const scope = normalizeSemanticProjectScope(projectId);
    const history = resolveProjectSemanticHistory(currentState, projectId);
    if (history.future.length === 0) return null;

    const currentProject = resolveProjectSemanticPaint(currentState, projectId);
    const restored = history.future[0];
    const nextPast = [...history.past, currentProject].slice(-MAX_HISTORY_ENTRIES);
    const nextFuture = history.future.slice(1);

    emit({
      ...currentState,
      byProject: {
        ...currentState.byProject,
        [scope]: restored,
      },
      historyByProject: {
        ...currentState.historyByProject,
        [scope]: {
          past: nextPast,
          future: nextFuture,
        },
      },
    });

    return restored;
  },

  exportProjectSnapshot(projectId?: string | null): SemanticPaintProjectState {
    const state = resolveProjectSemanticPaint(currentState, projectId);
    return sanitizeSemanticPaintProjectState(JSON.parse(JSON.stringify(state)));
  },

  importProjectSnapshot(snapshot: unknown, projectId?: string | null): SemanticPaintProjectState {
    const sanitized = sanitizeSemanticPaintProjectState(snapshot);
    return commitProjectState(projectId, sanitized, { recordHistory: false });
  },

  hydrateFromStorage(): SemanticPaintStoreState {
    return emit(readPersistedState(), false);
  },

  resetStore(options?: { readonly clearStorage?: boolean }): SemanticPaintStoreState {
    if (options?.clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(PHOTO_SEMANTIC_PAINT_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }
    return emit(createEmptyStoreState(), false);
  },
};
