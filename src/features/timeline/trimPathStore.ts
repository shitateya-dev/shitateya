import { useSyncExternalStore } from "react";
import type {
  EasingKindDto,
  TrimPathOverlayDto_Deserialize,
  TrimPathOverlayDto_Serialize,
} from "../../generated/bindings";
import type {
  TrimPathAnchorSpec,
  TrimPathEasingPreset,
  TrimPathMarkerSpec,
  TrimPathOverlaySpec,
} from "./trimPathMath";

export interface TrimPathIpcBridge {
  upsertTrimPath?: (overlay: TrimPathOverlaySpec) => Promise<void>;
  removeTrimPath?: (trimPathId: string) => Promise<void>;
}

export interface TrimPathStoreSnapshot {
  trimPaths: TrimPathOverlaySpec[];
  selectedId: string | null;
  selectedAnchorIndex: number | null;
}

export type TrimPathPresetKind = "l_route" | "s_curve" | "callout";

let state: TrimPathStoreSnapshot = {
  trimPaths: [],
  selectedId: null,
  selectedAnchorIndex: null,
};

let ipcBridge: TrimPathIpcBridge | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function normalizeAnchor(a: TrimPathAnchorSpec): TrimPathAnchorSpec {
  return {
    x: clamp(a.x, -0.5, 1.5),
    y: clamp(a.y, -0.5, 1.5),
    handleInX: a.handleInX != null ? clamp(a.handleInX, -0.5, 1.5) : null,
    handleInY: a.handleInY != null ? clamp(a.handleInY, -0.5, 1.5) : null,
    handleOutX: a.handleOutX != null ? clamp(a.handleOutX, -0.5, 1.5) : null,
    handleOutY: a.handleOutY != null ? clamp(a.handleOutY, -0.5, 1.5) : null,
  };
}

function normalizeOverlay(spec: TrimPathOverlaySpec): TrimPathOverlaySpec {
  const durationMs = Math.max(100, Math.round(spec.durationMs));
  const drawDurationMs =
    spec.drawDurationMs != null ? clamp(Math.round(spec.drawDurationMs), 50, durationMs) : null;
  const trimStartPct = clamp(spec.trimStartPct, 0, 1);
  const trimEndPct = clamp(spec.trimEndPct, trimStartPct, 1);
  return {
    ...spec,
    startMs: Math.max(0, Math.round(spec.startMs)),
    durationMs,
    drawDurationMs,
    trimStartPct,
    trimEndPct,
    strokeWidthPx: clamp(spec.strokeWidthPx, 1, 200),
    opacity: clamp(spec.opacity, 0, 1),
    dashLengthPx: clamp(spec.dashLengthPx, 2, 200),
    dashGapPx: clamp(spec.dashGapPx, 2, 200),
    anchors: spec.anchors.map(normalizeAnchor),
    marker: {
      ...spec.marker,
      sizePx: clamp(spec.marker.sizePx, 4, 512),
      rotationOffsetDeg: Number.isFinite(spec.marker.rotationOffsetDeg)
        ? spec.marker.rotationOffsetDeg
        : 0,
    },
  };
}

function mapDtoEasing(easing: EasingKindDto): TrimPathEasingPreset {
  if (typeof easing === "string") {
    if (
      easing === "linear" ||
      easing === "ease_in" ||
      easing === "ease_out" ||
      easing === "ease_in_out" ||
      easing === "hold"
    ) {
      return easing;
    }
  }
  return "ease_in_out";
}

export function trimPathSpecToDto(spec: TrimPathOverlaySpec): TrimPathOverlayDto_Deserialize {
  return {
    id: spec.id,
    name: spec.name,
    enabled: spec.enabled,
    startMs: spec.startMs,
    durationMs: spec.durationMs,
    drawDurationMs: spec.drawDurationMs ?? null,
    trimStartPct: spec.trimStartPct,
    trimEndPct: spec.trimEndPct,
    easing: spec.easing,
    anchors: spec.anchors.map((a) => ({
      x: a.x,
      y: a.y,
      handleInX: a.handleInX ?? null,
      handleInY: a.handleInY ?? null,
      handleOutX: a.handleOutX ?? null,
      handleOutY: a.handleOutY ?? null,
    })),
    closed: spec.closed,
    strokeColorHex: spec.strokeColorHex,
    strokeWidthPx: spec.strokeWidthPx,
    lineCap: spec.lineCap,
    lineJoin: spec.lineJoin,
    opacity: spec.opacity,
    dashed: spec.dashed,
    dashLengthPx: spec.dashLengthPx,
    dashGapPx: spec.dashGapPx,
    marker: {
      kind: spec.marker.kind,
      sizePx: spec.marker.sizePx,
      colorHex: spec.marker.colorHex,
      borderColorHex: spec.marker.borderColorHex ?? null,
      imagePath: spec.marker.imagePath ?? null,
      orientToPath: spec.marker.orientToPath,
      rotationOffsetDeg: spec.marker.rotationOffsetDeg,
      visibleAtStart: spec.marker.visibleAtStart,
    },
  };
}

export function trimPathDtoToSpec(
  dto: TrimPathOverlayDto_Serialize | TrimPathOverlayDto_Deserialize,
  prevPreviewUrl?: string | null,
): TrimPathOverlaySpec {
  return {
    id: dto.id,
    name: dto.name,
    enabled: dto.enabled,
    startMs: dto.startMs,
    durationMs: dto.durationMs,
    drawDurationMs: dto.drawDurationMs ?? null,
    trimStartPct: dto.trimStartPct ?? 0,
    trimEndPct: dto.trimEndPct ?? 1,
    easing: mapDtoEasing(dto.easing),
    anchors: dto.anchors.map((a) => ({
      x: a.x ?? 0,
      y: a.y ?? 0,
      handleInX: a.handleInX ?? null,
      handleInY: a.handleInY ?? null,
      handleOutX: a.handleOutX ?? null,
      handleOutY: a.handleOutY ?? null,
    })),
    closed: dto.closed,
    strokeColorHex: dto.strokeColorHex,
    strokeWidthPx: dto.strokeWidthPx ?? 8,
    lineCap: dto.lineCap,
    lineJoin: dto.lineJoin,
    opacity: dto.opacity ?? 1,
    dashed: dto.dashed,
    dashLengthPx: dto.dashLengthPx ?? 18,
    dashGapPx: dto.dashGapPx ?? 12,
    marker: {
      kind: dto.marker.kind,
      sizePx: dto.marker.sizePx ?? 28,
      colorHex: dto.marker.colorHex,
      borderColorHex: dto.marker.borderColorHex ?? null,
      imagePath: dto.marker.imagePath ?? null,
      imagePreviewUrl: prevPreviewUrl ?? null,
      orientToPath: dto.marker.orientToPath,
      rotationOffsetDeg: dto.marker.rotationOffsetDeg ?? 0,
      visibleAtStart: dto.marker.visibleAtStart,
    },
  };
}

export function createPresetTrimPath(
  preset: TrimPathPresetKind,
  startMs: number,
  index: number,
): TrimPathOverlaySpec {
  const id = `trim_path_${Date.now().toString(36)}_${index}`;
  if (preset === "s_curve") {
    return {
      id,
      name: `曲線ルート ${index}`,
      enabled: true,
      startMs: Math.max(0, Math.round(startMs)),
      durationMs: 3000,
      drawDurationMs: 2000,
      trimStartPct: 0,
      trimEndPct: 1,
      easing: "ease_in_out",
      anchors: [
        { x: 0.14, y: 0.28, handleOutX: 0.3, handleOutY: 0.28 },
        { x: 0.48, y: 0.72, handleInX: 0.28, handleInY: 0.72, handleOutX: 0.68, handleOutY: 0.72 },
        { x: 0.84, y: 0.3, handleInX: 0.68, handleInY: 0.3 },
      ],
      closed: false,
      strokeColorHex: "#38bdf8",
      strokeWidthPx: 8,
      lineCap: "round",
      lineJoin: "round",
      opacity: 1,
      dashed: false,
      dashLengthPx: 18,
      dashGapPx: 12,
      marker: {
        kind: "pin",
        sizePx: 28,
        colorHex: "#f97316",
        borderColorHex: "#ffffff",
        imagePath: null,
        imagePreviewUrl: null,
        orientToPath: true,
        rotationOffsetDeg: 0,
        visibleAtStart: true,
      },
    };
  }
  if (preset === "callout") {
    return {
      id,
      name: `注釈ライン ${index}`,
      enabled: true,
      startMs: Math.max(0, Math.round(startMs)),
      durationMs: 2400,
      drawDurationMs: 1400,
      trimStartPct: 0,
      trimEndPct: 1,
      easing: "ease_out",
      anchors: [
        { x: 0.22, y: 0.72 },
        { x: 0.42, y: 0.42 },
        { x: 0.78, y: 0.42 },
      ],
      closed: false,
      strokeColorHex: "#f59e0b",
      strokeWidthPx: 6,
      lineCap: "round",
      lineJoin: "round",
      opacity: 1,
      dashed: false,
      dashLengthPx: 18,
      dashGapPx: 12,
      marker: {
        kind: "circle",
        sizePx: 22,
        colorHex: "#ef4444",
        borderColorHex: "#ffffff",
        imagePath: null,
        imagePreviewUrl: null,
        orientToPath: false,
        rotationOffsetDeg: 0,
        visibleAtStart: true,
      },
    };
  }
  return {
    id,
    name: `道順ルート ${index}`,
    enabled: true,
    startMs: Math.max(0, Math.round(startMs)),
    durationMs: 2600,
    drawDurationMs: 1800,
    trimStartPct: 0,
    trimEndPct: 1,
    easing: "linear",
    anchors: [
      { x: 0.16, y: 0.28 },
      { x: 0.64, y: 0.28 },
      { x: 0.64, y: 0.76 },
    ],
    closed: false,
    strokeColorHex: "#38bdf8",
    strokeWidthPx: 8,
    lineCap: "round",
    lineJoin: "round",
    opacity: 1,
    dashed: false,
    dashLengthPx: 18,
    dashGapPx: 12,
    marker: {
      kind: "arrow",
      sizePx: 28,
      colorHex: "#f97316",
      borderColorHex: "#ffffff",
      imagePath: null,
      imagePreviewUrl: null,
      orientToPath: true,
      rotationOffsetDeg: 0,
      visibleAtStart: true,
    },
  };
}

function syncUpsert(spec: TrimPathOverlaySpec): void {
  const canSyncImage =
    spec.marker.kind !== "image" || (spec.marker.imagePath?.trim().length ?? 0) > 0;
  if (canSyncImage) {
    void ipcBridge?.upsertTrimPath?.(spec);
  }
}

export const trimPathStoreActions = {
  setIpcBridge(bridge: TrimPathIpcBridge | null): void {
    ipcBridge = bridge;
  },

  reset(): void {
    state = { trimPaths: [], selectedId: null, selectedAnchorIndex: null };
    emit();
  },

  hydrateFromTimeline(dtos: TrimPathOverlayDto_Serialize[] | null | undefined): void {
    if (!dtos) return;
    const prevUrls = new Map(
      state.trimPaths.map((tp) => [tp.id, tp.marker.imagePreviewUrl ?? null]),
    );
    const nextList = dtos.map((dto) => trimPathDtoToSpec(dto, prevUrls.get(dto.id)));
    const selectedId =
      state.selectedId && nextList.some((tp) => tp.id === state.selectedId)
        ? state.selectedId
        : (nextList[0]?.id ?? null);
    state = {
      trimPaths: nextList,
      selectedId,
      selectedAnchorIndex: state.selectedAnchorIndex,
    };
    emit();
  },

  selectTrimPath(id: string | null): void {
    state = { ...state, selectedId: id, selectedAnchorIndex: null };
    emit();
  },

  selectAnchor(index: number | null): void {
    state = { ...state, selectedAnchorIndex: index };
    emit();
  },

  addPreset(preset: TrimPathPresetKind, startMs = 0): TrimPathOverlaySpec {
    const spec = normalizeOverlay(
      createPresetTrimPath(preset, startMs, state.trimPaths.length + 1),
    );
    const nextList = [...state.trimPaths, spec].sort((a, b) => a.startMs - b.startMs);
    state = {
      trimPaths: nextList,
      selectedId: spec.id,
      selectedAnchorIndex: 1,
    };
    emit();
    syncUpsert(spec);
    return spec;
  },

  upsertTrimPath(spec: TrimPathOverlaySpec): void {
    const normalized = normalizeOverlay(spec);
    const exists = state.trimPaths.some((tp) => tp.id === normalized.id);
    const nextList = exists
      ? state.trimPaths.map((tp) => (tp.id === normalized.id ? normalized : tp))
      : [...state.trimPaths, normalized];
    nextList.sort((a, b) => a.startMs - b.startMs);
    state = {
      ...state,
      trimPaths: nextList,
      selectedId: state.selectedId ?? normalized.id,
    };
    emit();
    syncUpsert(normalized);
  },

  removeTrimPath(id: string): void {
    const nextList = state.trimPaths.filter((tp) => tp.id !== id);
    const selectedId = state.selectedId === id ? (nextList[0]?.id ?? null) : state.selectedId;
    state = {
      trimPaths: nextList,
      selectedId,
      selectedAnchorIndex: null,
    };
    emit();
    void ipcBridge?.removeTrimPath?.(id);
  },

  updateTrimPath(id: string, updater: (prev: TrimPathOverlaySpec) => TrimPathOverlaySpec): void {
    const current = state.trimPaths.find((tp) => tp.id === id);
    if (!current) return;
    const updated = normalizeOverlay(updater(current));
    trimPathStoreActions.upsertTrimPath(updated);
  },

  updateAnchor(id: string, index: number, patch: Partial<TrimPathAnchorSpec>): void {
    trimPathStoreActions.updateTrimPath(id, (prev) => ({
      ...prev,
      anchors: prev.anchors.map((a, idx) => (idx === index ? { ...a, ...patch } : a)),
    }));
  },

  addAnchor(id: string, anchor?: TrimPathAnchorSpec): void {
    trimPathStoreActions.updateTrimPath(id, (prev) => {
      const last = prev.anchors[prev.anchors.length - 1] ?? { x: 0.5, y: 0.5 };
      const nextAnchor: TrimPathAnchorSpec = anchor ?? {
        x: clamp(last.x + 0.12, 0.08, 0.92),
        y: clamp(last.y + (last.y > 0.5 ? -0.14 : 0.14), 0.1, 0.9),
      };
      return {
        ...prev,
        anchors: [...prev.anchors, nextAnchor],
      };
    });
  },

  removeAnchor(id: string, index: number): void {
    trimPathStoreActions.updateTrimPath(id, (prev) => {
      if (prev.anchors.length <= 2) return prev;
      return {
        ...prev,
        anchors: prev.anchors.filter((_, idx) => idx !== index),
      };
    });
  },

  toggleAnchorSmoothCurve(id: string, index: number): void {
    trimPathStoreActions.updateTrimPath(id, (prev) => {
      const anchors = prev.anchors.map((a) => ({ ...a }));
      const cur = anchors[index];
      if (!cur) return prev;
      const isCurved =
        cur.handleInX != null ||
        cur.handleInY != null ||
        cur.handleOutX != null ||
        cur.handleOutY != null;
      if (isCurved) {
        cur.handleInX = null;
        cur.handleInY = null;
        cur.handleOutX = null;
        cur.handleOutY = null;
      } else {
        const prevAnchor = anchors[index - 1] ?? cur;
        const nextAnchor = anchors[index + 1] ?? cur;
        const tx = (nextAnchor.x - prevAnchor.x) * 0.25;
        const ty = (nextAnchor.y - prevAnchor.y) * 0.25;
        const fallbackX = Math.hypot(tx, ty) < 1e-4 ? 0.12 : tx;
        const fallbackY = Math.hypot(tx, ty) < 1e-4 ? 0.0 : ty;
        cur.handleInX = clamp(cur.x - fallbackX, -0.5, 1.5);
        cur.handleInY = clamp(cur.y - fallbackY, -0.5, 1.5);
        cur.handleOutX = clamp(cur.x + fallbackX, -0.5, 1.5);
        cur.handleOutY = clamp(cur.y + fallbackY, -0.5, 1.5);
      }
      return { ...prev, anchors };
    });
  },

  updateMarker(id: string, patch: Partial<TrimPathMarkerSpec>): void {
    trimPathStoreActions.updateTrimPath(id, (prev) => ({
      ...prev,
      marker: { ...prev.marker, ...patch },
    }));
  },

  getSnapshot(): TrimPathStoreSnapshot {
    return state;
  },
};

export function useTrimPathState(): TrimPathStoreSnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}
