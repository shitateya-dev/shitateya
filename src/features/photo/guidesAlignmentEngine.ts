import { useSyncExternalStore } from "react";

export type PhotoGuideAxis = "vertical" | "horizontal";

export interface PhotoGuide {
  id: string;
  axis: PhotoGuideAxis;
  /** 0..1 normalized to canvas width (vertical) or height (horizontal) so guides scale cleanly on resize. */
  positionRatio: number;
  locked?: boolean;
}

export type PhotoGuidePresetId = "center_cross" | "rule_of_thirds" | "safe_margin_5";

export interface PhotoGuidePresetMeta {
  readonly id: PhotoGuidePresetId;
  readonly label: string;
  readonly description: string;
}

export const PHOTO_GUIDE_PRESETS: readonly PhotoGuidePresetMeta[] = [
  {
    id: "center_cross",
    label: "中央クロス",
    description: "縦 50%・横 50% の中央基準線",
  },
  {
    id: "rule_of_thirds",
    label: "三分割",
    description: "縦横 33.3% / 66.7% の三分割ガイド",
  },
  {
    id: "safe_margin_5",
    label: "余白5%",
    description: "上下左右 5% / 95% の安全余白ガイド",
  },
] as const;

export interface PhotoGuidesState {
  visible: boolean;
  snapEnabled: boolean;
  snapThresholdPx: number;
  guides: PhotoGuide[];
}

export type SnapLineKind = "center" | "guide" | "sibling";

export interface ActiveSnapLine {
  axis: PhotoGuideAxis;
  positionRatio: number;
  kind: SnapLineKind;
}

export interface SiblingLayerBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SnapLayerPositionResult {
  snappedX: number;
  snappedY: number;
  activeSnapLines: ActiveSnapLine[];
}

export type LayerAlignmentKind = "left" | "center_x" | "right" | "top" | "center_y" | "bottom";
export type LayerDistributeAxis = "horizontal" | "vertical";

export interface AlignableLayerBounds {
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  locked?: boolean;
}

export interface LayerPositionPlanItem {
  layerId: string;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

export interface LayerAlignmentOptionMeta {
  readonly id: LayerAlignmentKind;
  readonly label: string;
}

export interface LayerDistributeOptionMeta {
  readonly id: LayerDistributeAxis;
  readonly label: string;
}

export const LAYER_ALIGNMENT_OPTIONS: readonly LayerAlignmentOptionMeta[] = [
  { id: "left", label: "左揃え" },
  { id: "center_x", label: "水平中央" },
  { id: "right", label: "右揃え" },
  { id: "top", label: "上揃え" },
  { id: "center_y", label: "垂直中央" },
  { id: "bottom", label: "下揃え" },
] as const;

export const LAYER_DISTRIBUTE_OPTIONS: readonly LayerDistributeOptionMeta[] = [
  { id: "horizontal", label: "水平等間隔" },
  { id: "vertical", label: "垂直等間隔" },
] as const;

export const DEFAULT_SNAP_THRESHOLD_PX = 8;
export const MIN_SNAP_THRESHOLD_PX = 1;
export const MAX_SNAP_THRESHOLD_PX = 48;
export const PHOTO_GUIDES_STORAGE_PREFIX = "shitateya:photoGuides:v1:";

const DEFAULT_PROJECT_CACHE_KEY = "__default__";
const QUICK_ADD_RATIOS = [0.5, 0.25, 0.75, 0.1, 0.9, 0.3333, 0.6667] as const;

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function roundCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return normalizeZero(Math.round(value * 1000) / 1000);
}

export function clampGuideRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5;
  const clamped = Math.max(0, Math.min(1, ratio));
  return normalizeZero(Math.round(clamped * 10000) / 10000);
}

export function clampSnapThresholdPx(thresholdPx: number): number {
  if (!Number.isFinite(thresholdPx)) return DEFAULT_SNAP_THRESHOLD_PX;
  return Math.max(MIN_SNAP_THRESHOLD_PX, Math.min(MAX_SNAP_THRESHOLD_PX, Math.round(thresholdPx)));
}

export function getPhotoGuidesStorageKey(projectId: string): string {
  return `${PHOTO_GUIDES_STORAGE_PREFIX}${projectId}`;
}

export function createDefaultPhotoGuidesState(): PhotoGuidesState {
  return {
    visible: true,
    snapEnabled: true,
    snapThresholdPx: DEFAULT_SNAP_THRESHOLD_PX,
    guides: [],
  };
}

export function createPresetGuides(presetId: PhotoGuidePresetId): PhotoGuide[] {
  switch (presetId) {
    case "center_cross":
      return [
        { id: "preset_center_cross_v_5000", axis: "vertical", positionRatio: 0.5 },
        { id: "preset_center_cross_h_5000", axis: "horizontal", positionRatio: 0.5 },
      ];
    case "rule_of_thirds":
      return [
        { id: "preset_rule_of_thirds_v_3333", axis: "vertical", positionRatio: 0.3333 },
        { id: "preset_rule_of_thirds_v_6667", axis: "vertical", positionRatio: 0.6667 },
        { id: "preset_rule_of_thirds_h_3333", axis: "horizontal", positionRatio: 0.3333 },
        { id: "preset_rule_of_thirds_h_6667", axis: "horizontal", positionRatio: 0.6667 },
      ];
    case "safe_margin_5":
      return [
        { id: "preset_safe_margin_5_v_0500", axis: "vertical", positionRatio: 0.05 },
        { id: "preset_safe_margin_5_v_9500", axis: "vertical", positionRatio: 0.95 },
        { id: "preset_safe_margin_5_h_0500", axis: "horizontal", positionRatio: 0.05 },
        { id: "preset_safe_margin_5_h_9500", axis: "horizontal", positionRatio: 0.95 },
      ];
  }
}

export function applyPhotoGuidePreset(
  state: PhotoGuidesState,
  presetId: PhotoGuidePresetId,
  mode: "replace" | "append" = "replace",
): PhotoGuidesState {
  const presetGuides = createPresetGuides(presetId);
  if (mode === "replace") {
    return {
      ...state,
      visible: true,
      guides: presetGuides,
    };
  }
  const merged = [...state.guides];
  for (const candidate of presetGuides) {
    const duplicate = merged.some(
      (existing) =>
        existing.axis === candidate.axis &&
        Math.abs(existing.positionRatio - candidate.positionRatio) < 0.0005,
    );
    if (!duplicate) {
      merged.push(candidate);
    }
  }
  return {
    ...state,
    visible: true,
    guides: merged,
  };
}

let nextGuideSequence = 1;

function pickNextQuickRatio(guides: readonly PhotoGuide[], axis: PhotoGuideAxis): number {
  const axisRatios = guides.filter((g) => g.axis === axis).map((g) => g.positionRatio);
  for (const candidate of QUICK_ADD_RATIOS) {
    if (!axisRatios.some((existing) => Math.abs(existing - candidate) < 0.005)) {
      return candidate;
    }
  }
  return 0.5;
}

export function addPhotoGuide(
  state: PhotoGuidesState,
  axis: PhotoGuideAxis,
  positionRatio?: number,
  customId?: string,
): PhotoGuidesState {
  const ratio =
    positionRatio !== undefined
      ? clampGuideRatio(positionRatio)
      : pickNextQuickRatio(state.guides, axis);
  const id =
    customId && customId.trim().length > 0
      ? customId.trim()
      : `guide_${axis}_${Math.round(ratio * 10000)}_${nextGuideSequence++}`;
  return {
    ...state,
    visible: true,
    guides: [
      ...state.guides,
      {
        id,
        axis,
        positionRatio: ratio,
      },
    ],
  };
}

export function removePhotoGuide(state: PhotoGuidesState, guideId: string): PhotoGuidesState {
  return {
    ...state,
    guides: state.guides.filter((guide) => guide.id !== guideId),
  };
}

export function clearPhotoGuides(state: PhotoGuidesState): PhotoGuidesState {
  return {
    ...state,
    guides: [],
  };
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

function sanitizeGuideEntry(raw: unknown, index: number): PhotoGuide | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const axis = record.axis;
  if (axis !== "vertical" && axis !== "horizontal") return null;
  const positionRatio = record.positionRatio;
  if (typeof positionRatio !== "number" || !Number.isFinite(positionRatio)) return null;
  const id =
    typeof record.id === "string" && record.id.trim().length > 0
      ? record.id.trim()
      : `guide_${axis}_${index}`;
  const locked = typeof record.locked === "boolean" ? record.locked : undefined;
  return {
    id,
    axis,
    positionRatio: clampGuideRatio(positionRatio),
    ...(locked !== undefined ? { locked } : {}),
  };
}

export function sanitizePhotoGuidesState(raw: unknown): PhotoGuidesState {
  const fallback = createDefaultPhotoGuidesState();
  if (!raw || typeof raw !== "object") return fallback;
  const record = raw as Record<string, unknown>;
  const visible = typeof record.visible === "boolean" ? record.visible : fallback.visible;
  const snapEnabled =
    typeof record.snapEnabled === "boolean" ? record.snapEnabled : fallback.snapEnabled;
  const snapThresholdPx =
    typeof record.snapThresholdPx === "number"
      ? clampSnapThresholdPx(record.snapThresholdPx)
      : fallback.snapThresholdPx;
  const guides: PhotoGuide[] = [];
  if (Array.isArray(record.guides)) {
    const seenIds = new Set<string>();
    for (let i = 0; i < record.guides.length; i += 1) {
      const sanitized = sanitizeGuideEntry(record.guides[i], i);
      if (sanitized && !seenIds.has(sanitized.id)) {
        seenIds.add(sanitized.id);
        guides.push(sanitized);
      }
    }
  }
  return {
    visible,
    snapEnabled,
    snapThresholdPx,
    guides,
  };
}

export function loadPhotoGuides(projectId: string | null | undefined): PhotoGuidesState {
  if (!projectId || projectId.trim().length === 0) {
    return createDefaultPhotoGuidesState();
  }
  const storage = getStorage();
  if (!storage) {
    return createDefaultPhotoGuidesState();
  }
  try {
    const raw = storage.getItem(getPhotoGuidesStorageKey(projectId));
    if (!raw) return createDefaultPhotoGuidesState();
    const parsed: unknown = JSON.parse(raw);
    return sanitizePhotoGuidesState(parsed);
  } catch {
    return createDefaultPhotoGuidesState();
  }
}

export function savePhotoGuides(
  projectId: string | null | undefined,
  state: PhotoGuidesState,
): void {
  if (!projectId || projectId.trim().length === 0) return;
  const storage = getStorage();
  if (!storage) return;
  try {
    const sanitized = sanitizePhotoGuidesState(state);
    storage.setItem(getPhotoGuidesStorageKey(projectId), JSON.stringify(sanitized));
  } catch {
    // Keep in-memory state when localStorage is unavailable or full.
  }
}

interface SnapTarget {
  targetPx: number;
  positionRatio: number;
  kind: SnapLineKind;
  priority: number;
}

interface SnapMatch {
  delta: number;
  positionRatio: number;
  kind: SnapLineKind;
  priority: number;
}

function findBestAxisSnap(
  layerAnchors: readonly number[],
  targets: readonly SnapTarget[],
  thresholdPx: number,
): SnapMatch | null {
  let best: SnapMatch | null = null;
  for (const target of targets) {
    for (const anchor of layerAnchors) {
      const delta = target.targetPx - anchor;
      const dist = Math.abs(delta);
      if (dist > thresholdPx) continue;
      if (
        !best ||
        dist < Math.abs(best.delta) - 1e-6 ||
        (Math.abs(dist - Math.abs(best.delta)) <= 1e-6 && target.priority < best.priority)
      ) {
        best = {
          delta,
          positionRatio: target.positionRatio,
          kind: target.kind,
          priority: target.priority,
        };
      }
    }
  }
  return best;
}

/**
 * Snaps layer left/center/right X and top/middle/bottom Y to canvas center (0.5),
 * visible custom guides, and sibling layer edges/centers within `thresholdPx`.
 */
export function snapLayerPosition(
  candidateX: number,
  candidateY: number,
  layerWidth: number,
  layerHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  guides: readonly PhotoGuide[] = [],
  siblingBounds: readonly SiblingLayerBounds[] = [],
  thresholdPx: number = DEFAULT_SNAP_THRESHOLD_PX,
  snapEnabled = true,
): SnapLayerPositionResult {
  const safeCandidateX = Number.isFinite(candidateX) ? candidateX : 0;
  const safeCandidateY = Number.isFinite(candidateY) ? candidateY : 0;
  if (!snapEnabled || !Number.isFinite(thresholdPx) || thresholdPx <= 0) {
    return {
      snappedX: roundCoord(safeCandidateX),
      snappedY: roundCoord(safeCandidateY),
      activeSnapLines: [],
    };
  }

  const safeCanvasW = Math.max(1, Number.isFinite(canvasWidth) ? canvasWidth : 1);
  const safeCanvasH = Math.max(1, Number.isFinite(canvasHeight) ? canvasHeight : 1);
  const safeLayerW = Math.max(0, Number.isFinite(layerWidth) ? layerWidth : 0);
  const safeLayerH = Math.max(0, Number.isFinite(layerHeight) ? layerHeight : 0);

  const verticalTargets: SnapTarget[] = [
    {
      targetPx: safeCanvasW * 0.5,
      positionRatio: 0.5,
      kind: "center",
      priority: 0,
    },
  ];
  const horizontalTargets: SnapTarget[] = [
    {
      targetPx: safeCanvasH * 0.5,
      positionRatio: 0.5,
      kind: "center",
      priority: 0,
    },
  ];

  for (const guide of guides) {
    const ratio = clampGuideRatio(guide.positionRatio);
    if (guide.axis === "vertical") {
      verticalTargets.push({
        targetPx: ratio * safeCanvasW,
        positionRatio: ratio,
        kind: "guide",
        priority: 1,
      });
    } else if (guide.axis === "horizontal") {
      horizontalTargets.push({
        targetPx: ratio * safeCanvasH,
        positionRatio: ratio,
        kind: "guide",
        priority: 1,
      });
    }
  }

  for (const sibling of siblingBounds) {
    if (
      !Number.isFinite(sibling.x) ||
      !Number.isFinite(sibling.y) ||
      !Number.isFinite(sibling.width) ||
      !Number.isFinite(sibling.height)
    ) {
      continue;
    }
    const sibW = Math.max(0, sibling.width);
    const sibH = Math.max(0, sibling.height);
    const sibXs = [sibling.x, sibling.x + sibW / 2, sibling.x + sibW];
    for (const sx of sibXs) {
      verticalTargets.push({
        targetPx: sx,
        positionRatio: clampGuideRatio(sx / safeCanvasW),
        kind: "sibling",
        priority: 2,
      });
    }
    const sibYs = [sibling.y, sibling.y + sibH / 2, sibling.y + sibH];
    for (const sy of sibYs) {
      horizontalTargets.push({
        targetPx: sy,
        positionRatio: clampGuideRatio(sy / safeCanvasH),
        kind: "sibling",
        priority: 2,
      });
    }
  }

  const layerXAnchors = [
    safeCandidateX,
    safeCandidateX + safeLayerW / 2,
    safeCandidateX + safeLayerW,
  ];
  const layerYAnchors = [
    safeCandidateY,
    safeCandidateY + safeLayerH / 2,
    safeCandidateY + safeLayerH,
  ];

  const bestV = findBestAxisSnap(layerXAnchors, verticalTargets, thresholdPx);
  const bestH = findBestAxisSnap(layerYAnchors, horizontalTargets, thresholdPx);

  const activeSnapLines: ActiveSnapLine[] = [];
  let snappedX = safeCandidateX;
  let snappedY = safeCandidateY;

  if (bestV) {
    snappedX = safeCandidateX + bestV.delta;
    activeSnapLines.push({
      axis: "vertical",
      positionRatio: bestV.positionRatio,
      kind: bestV.kind,
    });
  }
  if (bestH) {
    snappedY = safeCandidateY + bestH.delta;
    activeSnapLines.push({
      axis: "horizontal",
      positionRatio: bestH.positionRatio,
      kind: bestH.kind,
    });
  }

  return {
    snappedX: roundCoord(snappedX),
    snappedY: roundCoord(snappedY),
    activeSnapLines,
  };
}

/**
 * Computes exact target coordinates for aligning 1+ unlocked layers.
 * Single layer aligns to canvas bounds; 2+ layers align to selection bounding box (or canvas when requested).
 */
export function computeAlignLayersPlan(
  targetLayers: readonly AlignableLayerBounds[],
  canvasWidth: number,
  canvasHeight: number,
  alignment: LayerAlignmentKind,
  reference: "auto" | "canvas" | "selection" = "auto",
): LayerPositionPlanItem[] {
  const unlocked = targetLayers.filter((layer) => !layer.locked);
  if (unlocked.length === 0) return [];

  const safeCanvasW = Math.max(1, Number.isFinite(canvasWidth) ? canvasWidth : 1);
  const safeCanvasH = Math.max(1, Number.isFinite(canvasHeight) ? canvasHeight : 1);

  const useCanvas = reference === "canvas" || (reference === "auto" && unlocked.length === 1);

  let refLeft = 0;
  let refTop = 0;
  let refRight = safeCanvasW;
  let refBottom = safeCanvasH;

  if (!useCanvas) {
    refLeft = Math.min(...unlocked.map((l) => l.x));
    refTop = Math.min(...unlocked.map((l) => l.y));
    refRight = Math.max(...unlocked.map((l) => l.x + Math.max(0, l.width)));
    refBottom = Math.max(...unlocked.map((l) => l.y + Math.max(0, l.height)));
  }

  const refCenterX = (refLeft + refRight) / 2;
  const refCenterY = (refTop + refBottom) / 2;

  return unlocked.map((layer) => {
    const w = Math.max(0, layer.width);
    const h = Math.max(0, layer.height);
    let nextX = layer.x;
    let nextY = layer.y;

    switch (alignment) {
      case "left":
        nextX = refLeft;
        break;
      case "center_x":
        nextX = refCenterX - w / 2;
        break;
      case "right":
        nextX = refRight - w;
        break;
      case "top":
        nextY = refTop;
        break;
      case "center_y":
        nextY = refCenterY - h / 2;
        break;
      case "bottom":
        nextY = refBottom - h;
        break;
    }

    const roundedX = roundCoord(nextX);
    const roundedY = roundCoord(nextY);
    return {
      layerId: layer.layerId,
      x: roundedX,
      y: roundedY,
      offsetX: roundCoord(roundedX + w / 2 - safeCanvasW / 2),
      offsetY: roundCoord(roundedY + h / 2 - safeCanvasH / 2),
    };
  });
}

/**
 * Sorts 3+ unlocked layers along the chosen axis and spaces gaps evenly between first and last layer.
 * Preserves first and last layer endpoints along the distributed axis.
 */
export function computeDistributeLayersPlan(
  targetLayers: readonly AlignableLayerBounds[],
  axis: LayerDistributeAxis,
  canvasWidth?: number,
  canvasHeight?: number,
): LayerPositionPlanItem[] {
  const unlocked = targetLayers
    .map((layer, index) => ({ layer, index }))
    .filter(({ layer }) => !layer.locked);
  if (unlocked.length < 3) return [];

  const safeCanvasW =
    canvasWidth !== undefined && Number.isFinite(canvasWidth) && canvasWidth > 0
      ? canvasWidth
      : null;
  const safeCanvasH =
    canvasHeight !== undefined && Number.isFinite(canvasHeight) && canvasHeight > 0
      ? canvasHeight
      : null;

  const sorted = [...unlocked].sort((a, b) => {
    if (axis === "horizontal") {
      const aCenter = a.layer.x + Math.max(0, a.layer.width) / 2;
      const bCenter = b.layer.x + Math.max(0, b.layer.width) / 2;
      if (aCenter !== bCenter) return aCenter - bCenter;
      if (a.layer.x !== b.layer.x) return a.layer.x - b.layer.x;
      return a.index - b.index;
    }
    const aCenter = a.layer.y + Math.max(0, a.layer.height) / 2;
    const bCenter = b.layer.y + Math.max(0, b.layer.height) / 2;
    if (aCenter !== bCenter) return aCenter - bCenter;
    if (a.layer.y !== b.layer.y) return a.layer.y - b.layer.y;
    return a.index - b.index;
  });

  const first = sorted[0].layer;
  const last = sorted[sorted.length - 1].layer;
  const gapCount = sorted.length - 1;

  if (axis === "horizontal") {
    const startEdge = first.x;
    const endEdge = last.x + Math.max(0, last.width);
    const totalWidths = sorted.reduce((acc, item) => acc + Math.max(0, item.layer.width), 0);
    const gap = (endEdge - startEdge - totalWidths) / gapCount;

    let cursor = startEdge;
    return sorted.map(({ layer }, idx) => {
      const w = Math.max(0, layer.width);
      const h = Math.max(0, layer.height);
      const nextX = idx === 0 ? first.x : idx === sorted.length - 1 ? last.x : roundCoord(cursor);
      cursor = nextX + w + gap;
      const roundedX = roundCoord(nextX);
      const roundedY = roundCoord(layer.y);
      return {
        layerId: layer.layerId,
        x: roundedX,
        y: roundedY,
        offsetX: safeCanvasW !== null ? roundCoord(roundedX + w / 2 - safeCanvasW / 2) : 0,
        offsetY: safeCanvasH !== null ? roundCoord(roundedY + h / 2 - safeCanvasH / 2) : 0,
      };
    });
  }

  const startEdge = first.y;
  const endEdge = last.y + Math.max(0, last.height);
  const totalHeights = sorted.reduce((acc, item) => acc + Math.max(0, item.layer.height), 0);
  const gap = (endEdge - startEdge - totalHeights) / gapCount;

  let cursor = startEdge;
  return sorted.map(({ layer }, idx) => {
    const w = Math.max(0, layer.width);
    const h = Math.max(0, layer.height);
    const nextY = idx === 0 ? first.y : idx === sorted.length - 1 ? last.y : roundCoord(cursor);
    cursor = nextY + h + gap;
    const roundedX = roundCoord(layer.x);
    const roundedY = roundCoord(nextY);
    return {
      layerId: layer.layerId,
      x: roundedX,
      y: roundedY,
      offsetX: safeCanvasW !== null ? roundCoord(roundedX + w / 2 - safeCanvasW / 2) : 0,
      offsetY: safeCanvasH !== null ? roundCoord(roundedY + h / 2 - safeCanvasH / 2) : 0,
    };
  });
}

// ============================================================================
// Lightweight Per-Project External Store (loop-free useSyncExternalStore sync)
// ============================================================================

const guidesStateCache = new Map<string, PhotoGuidesState>();
const guidesListeners = new Set<() => void>();

function resolveCacheKey(projectId: string | null | undefined): string {
  return projectId && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PROJECT_CACHE_KEY;
}

function emitGuidesListeners(): void {
  for (const listener of guidesListeners) {
    listener();
  }
}

export function getPhotoGuidesSnapshot(projectId: string | null | undefined): PhotoGuidesState {
  const key = resolveCacheKey(projectId);
  const cached = guidesStateCache.get(key);
  if (cached) return cached;
  const loaded =
    key === DEFAULT_PROJECT_CACHE_KEY
      ? createDefaultPhotoGuidesState()
      : loadPhotoGuides(projectId);
  guidesStateCache.set(key, loaded);
  return loaded;
}

function updatePhotoGuidesForProject(
  projectId: string | null | undefined,
  updater: (prev: PhotoGuidesState) => PhotoGuidesState,
  persist = true,
): PhotoGuidesState {
  const key = resolveCacheKey(projectId);
  const prev = getPhotoGuidesSnapshot(projectId);
  const next = sanitizePhotoGuidesState(updater(prev));
  guidesStateCache.set(key, next);
  if (persist && key !== DEFAULT_PROJECT_CACHE_KEY) {
    savePhotoGuides(projectId, next);
  }
  emitGuidesListeners();
  return next;
}

export function subscribePhotoGuides(listener: () => void): () => void {
  guidesListeners.add(listener);
  return () => {
    guidesListeners.delete(listener);
  };
}

export function usePhotoGuidesState(projectId: string | null | undefined): PhotoGuidesState {
  return useSyncExternalStore(
    subscribePhotoGuides,
    () => getPhotoGuidesSnapshot(projectId),
    () => getPhotoGuidesSnapshot(projectId),
  );
}

export const photoGuidesStoreActions = {
  setVisible(projectId: string | null | undefined, visible: boolean): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) => ({ ...prev, visible }));
  },

  toggleVisible(projectId: string | null | undefined): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) => ({
      ...prev,
      visible: !prev.visible,
    }));
  },

  setSnapEnabled(projectId: string | null | undefined, snapEnabled: boolean): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) => ({ ...prev, snapEnabled }));
  },

  toggleSnapEnabled(projectId: string | null | undefined): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) => ({
      ...prev,
      snapEnabled: !prev.snapEnabled,
    }));
  },

  setSnapThresholdPx(projectId: string | null | undefined, thresholdPx: number): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) => ({
      ...prev,
      snapThresholdPx: clampSnapThresholdPx(thresholdPx),
    }));
  },

  addGuide(
    projectId: string | null | undefined,
    axis: PhotoGuideAxis,
    positionRatio?: number,
    customId?: string,
  ): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) =>
      addPhotoGuide(prev, axis, positionRatio, customId),
    );
  },

  removeGuide(projectId: string | null | undefined, guideId: string): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) => removePhotoGuide(prev, guideId));
  },

  applyPreset(
    projectId: string | null | undefined,
    presetId: PhotoGuidePresetId,
    mode: "replace" | "append" = "replace",
  ): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) =>
      applyPhotoGuidePreset(prev, presetId, mode),
    );
  },

  clearGuides(projectId: string | null | undefined): PhotoGuidesState {
    return updatePhotoGuidesForProject(projectId, (prev) => clearPhotoGuides(prev));
  },

  reloadFromStorage(projectId: string | null | undefined): PhotoGuidesState {
    const key = resolveCacheKey(projectId);
    const loaded =
      key === DEFAULT_PROJECT_CACHE_KEY
        ? createDefaultPhotoGuidesState()
        : loadPhotoGuides(projectId);
    guidesStateCache.set(key, loaded);
    emitGuidesListeners();
    return loaded;
  },

  resetAll(options?: { readonly clearStorage?: boolean }): void {
    guidesStateCache.clear();
    if (options?.clearStorage) {
      const storage = getStorage();
      if (storage) {
        try {
          const keysToRemove: string[] = [];
          for (let i = 0; i < storage.length; i += 1) {
            const key = storage.key(i);
            if (key?.startsWith(PHOTO_GUIDES_STORAGE_PREFIX)) {
              keysToRemove.push(key);
            }
          }
          for (const key of keysToRemove) {
            storage.removeItem(key);
          }
        } catch {
          // Ignore storage errors
        }
      }
    }
    emitGuidesListeners();
  },
};
