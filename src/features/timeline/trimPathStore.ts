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
import {
  applyTrimPathSettings,
  cloneTrimPathSpec,
  createTrimPathHistory,
  generateUniqueTrimPathName,
  recordTrimPathHistory,
  redoTrimPathHistory,
  type TrimPathHistorySnapshot,
  type TrimPathHistoryState,
  type TrimPathRecipeSettings,
  trimPathListSignature,
  undoTrimPathHistory,
} from "./trimPathPresetStore";

export interface TrimPathIpcBridge {
  upsertTrimPath?: (overlay: TrimPathOverlaySpec) => Promise<void>;
  removeTrimPath?: (trimPathId: string) => Promise<void>;
}

export interface TrimPathStoreSnapshot {
  trimPaths: TrimPathOverlaySpec[];
  selectedId: string | null;
  selectedAnchorIndex: number | null;
  /** 元に戻せる編集の件数（専用 Undo 履歴）。 */
  undoDepth: number;
  /** やり直せる編集の件数（専用 Redo 履歴）。 */
  redoDepth: number;
}

export type TrimPathPresetKind = "l_route" | "s_curve" | "callout";

let state: TrimPathStoreSnapshot = {
  trimPaths: [],
  selectedId: null,
  selectedAnchorIndex: null,
  undoDepth: 0,
  redoDepth: 0,
};

let ipcBridge: TrimPathIpcBridge | null = null;
const listeners = new Set<() => void>();

/** 経路編集専用の元に戻す・やり直す履歴。 */
let history: TrimPathHistoryState = createTrimPathHistory();
/** 自分が送出した直近の経路一覧の指紋。作品側からの再読込が自分の編集かの判定に使う。 */
let recentSignatures: string[] = [];
const RECENT_SIGNATURE_LIMIT = 24;
let duplicateSeq = 1;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function rememberSignature(list: readonly TrimPathOverlaySpec[]): void {
  const signature = trimPathListSignature(list);
  recentSignatures = [signature, ...recentSignatures.filter((s) => s !== signature)].slice(
    0,
    RECENT_SIGNATURE_LIMIT,
  );
}

function currentHistorySnapshot(): TrimPathHistorySnapshot {
  return { trimPaths: state.trimPaths, selectedId: state.selectedId };
}

/** 経路一覧を変える編集を確定し、履歴へ積んで通知する。 */
function commitMutation(
  next: {
    trimPaths: TrimPathOverlaySpec[];
    selectedId: string | null;
    selectedAnchorIndex: number | null;
  },
  coalesceKey: string | null,
): void {
  history = recordTrimPathHistory(
    history,
    currentHistorySnapshot(),
    { trimPaths: next.trimPaths, selectedId: next.selectedId },
    coalesceKey,
  );
  rememberSignature(next.trimPaths);
  state = { ...next, undoDepth: history.past.length, redoDepth: history.future.length };
  emit();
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

function uniqueRouteName(base: string): string {
  const taken = new Set(state.trimPaths.map((tp) => tp.name.trim().toLocaleLowerCase("ja")));
  const clean = base.trim().slice(0, 56) || "自作ルート";
  if (!taken.has(clean.toLocaleLowerCase("ja"))) return clean;
  let suffix = 2;
  while (taken.has(`${clean} ${suffix}`.toLocaleLowerCase("ja"))) suffix += 1;
  return `${clean} ${suffix}`;
}

/** 履歴の復元。画面の経路一覧を置き換え、差分の経路だけをバックエンドへ再送する。 */
function restoreSnapshot(target: TrimPathHistorySnapshot): void {
  const before = state.trimPaths;
  const nextList = target.trimPaths.map(cloneTrimPathSpec);
  // 画像プレビュー（ブラウザ専用）は復元元に含まれない場合があるため、同じ経路から引き継ぐ。
  const previewById = new Map(before.map((tp) => [tp.id, tp.marker.imagePreviewUrl ?? null]));
  for (const tp of nextList) {
    if (!tp.marker.imagePreviewUrl) {
      const preview = previewById.get(tp.id);
      if (preview) tp.marker.imagePreviewUrl = preview;
    }
  }
  const selectedId =
    target.selectedId && nextList.some((tp) => tp.id === target.selectedId)
      ? target.selectedId
      : (nextList[0]?.id ?? null);
  rememberSignature(nextList);
  state = {
    trimPaths: nextList,
    selectedId,
    selectedAnchorIndex: null,
    undoDepth: history.past.length,
    redoDepth: history.future.length,
  };
  emit();

  const nextIds = new Set(nextList.map((tp) => tp.id));
  const beforeById = new Map(before.map((tp) => [tp.id, tp]));
  for (const tp of before) {
    if (!nextIds.has(tp.id)) void ipcBridge?.removeTrimPath?.(tp.id);
  }
  // 再送の順序は「削除 → 更新 → 追加（復活）」。
  const updated: TrimPathOverlaySpec[] = [];
  const revived: TrimPathOverlaySpec[] = [];
  for (const tp of nextList) {
    const prev = beforeById.get(tp.id);
    if (!prev) revived.push(tp);
    else if (trimPathListSignature([prev]) !== trimPathListSignature([tp])) updated.push(tp);
  }
  for (const tp of [...updated, ...revived]) syncUpsert(tp);
}

export const trimPathStoreActions = {
  setIpcBridge(bridge: TrimPathIpcBridge | null): void {
    ipcBridge = bridge;
  },

  reset(): void {
    history = createTrimPathHistory();
    recentSignatures = [];
    state = {
      trimPaths: [],
      selectedId: null,
      selectedAnchorIndex: null,
      undoDepth: 0,
      redoDepth: 0,
    };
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
    // 自分の編集が同期されて戻ってきただけなら履歴を保ち、外部から内容が変わったときだけ破棄する。
    const incoming = trimPathListSignature(nextList);
    const isOwnEdit =
      incoming === trimPathListSignature(state.trimPaths) || recentSignatures.includes(incoming);
    if (!isOwnEdit) {
      history = createTrimPathHistory();
      recentSignatures = [incoming];
    }
    state = {
      trimPaths: nextList,
      selectedId,
      selectedAnchorIndex: state.selectedAnchorIndex,
      undoDepth: history.past.length,
      redoDepth: history.future.length,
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
    commitMutation({ trimPaths: nextList, selectedId: spec.id, selectedAnchorIndex: 1 }, null);
    syncUpsert(spec);
    return spec;
  },

  /**
   * 自作レシピなどの設定一式から新しい経路を追加する。
   * 名前が既存と重なる場合は連番を付けて一意にする。
   */
  addFromSettings(
    settings: TrimPathRecipeSettings,
    startMs: number,
    name: string,
  ): TrimPathOverlaySpec {
    const base = createPresetTrimPath("l_route", startMs, state.trimPaths.length + 1);
    const seeded: TrimPathOverlaySpec = {
      ...base,
      id: `trim_path_${Date.now().toString(36)}_r${duplicateSeq}`,
      name: uniqueRouteName(name),
    };
    duplicateSeq += 1;
    const spec = normalizeOverlay(applyTrimPathSettings(seeded, settings));
    const nextList = [...state.trimPaths, spec].sort((a, b) => a.startMs - b.startMs);
    commitMutation({ trimPaths: nextList, selectedId: spec.id, selectedAnchorIndex: null }, null);
    syncUpsert(spec);
    return spec;
  },

  /** 選択した経路をそのまま複製し、新しい識別子と一意な名前を付けて選択する。 */
  duplicateTrimPath(id: string): TrimPathOverlaySpec | null {
    const source = state.trimPaths.find((tp) => tp.id === id);
    if (!source) return null;
    const copy = normalizeOverlay({
      ...cloneTrimPathSpec(source),
      id: `trim_path_${Date.now().toString(36)}_d${duplicateSeq}`,
      name: generateUniqueTrimPathName(
        source.name,
        state.trimPaths.map((tp) => tp.name),
      ),
    });
    duplicateSeq += 1;
    const nextList = [...state.trimPaths, copy].sort((a, b) => a.startMs - b.startMs);
    commitMutation({ trimPaths: nextList, selectedId: copy.id, selectedAnchorIndex: null }, null);
    syncUpsert(copy);
    return copy;
  },

  /** 名前・表示切替・開始時刻を保ったまま、設定一式だけを経路へ写す。 */
  applySettingsToTrimPath(id: string, settings: TrimPathRecipeSettings): void {
    trimPathStoreActions.updateTrimPath(id, (prev) => applyTrimPathSettings(prev, settings));
  },

  upsertTrimPath(spec: TrimPathOverlaySpec, coalesceKey: string | null = null): void {
    const normalized = normalizeOverlay(spec);
    const exists = state.trimPaths.some((tp) => tp.id === normalized.id);
    const nextList = exists
      ? state.trimPaths.map((tp) => (tp.id === normalized.id ? normalized : tp))
      : [...state.trimPaths, normalized];
    nextList.sort((a, b) => a.startMs - b.startMs);
    commitMutation(
      {
        trimPaths: nextList,
        selectedId: state.selectedId ?? normalized.id,
        selectedAnchorIndex: state.selectedAnchorIndex,
      },
      coalesceKey,
    );
    syncUpsert(normalized);
  },

  removeTrimPath(id: string): void {
    const nextList = state.trimPaths.filter((tp) => tp.id !== id);
    const selectedId = state.selectedId === id ? (nextList[0]?.id ?? null) : state.selectedId;
    commitMutation({ trimPaths: nextList, selectedId, selectedAnchorIndex: null }, null);
    void ipcBridge?.removeTrimPath?.(id);
  },

  /**
   * 経路を更新する。同じ coalesceKey の編集が連続した場合は 1 つの取り消し単位にまとめる。
   */
  updateTrimPath(
    id: string,
    updater: (prev: TrimPathOverlaySpec) => TrimPathOverlaySpec,
    coalesceKey: string | null = null,
  ): void {
    const current = state.trimPaths.find((tp) => tp.id === id);
    if (!current) return;
    const updated = normalizeOverlay(updater(current));
    if (trimPathListSignature([current]) === trimPathListSignature([updated])) return;
    trimPathStoreActions.upsertTrimPath(updated, coalesceKey ? `${id}:${coalesceKey}` : null);
  },

  /** 直前の経路一覧へ戻す。戻せる履歴が無ければ false。 */
  undo(): boolean {
    const res = undoTrimPathHistory(history, currentHistorySnapshot());
    if (!res.snapshot) return false;
    history = res.history;
    restoreSnapshot(res.snapshot);
    return true;
  },

  /** 戻した操作をやり直す。やり直せる履歴が無ければ false。 */
  redo(): boolean {
    const res = redoTrimPathHistory(history, currentHistorySnapshot());
    if (!res.snapshot) return false;
    history = res.history;
    restoreSnapshot(res.snapshot);
    return true;
  },

  updateAnchor(id: string, index: number, patch: Partial<TrimPathAnchorSpec>): void {
    trimPathStoreActions.updateTrimPath(
      id,
      (prev) => ({
        ...prev,
        anchors: prev.anchors.map((a, idx) => (idx === index ? { ...a, ...patch } : a)),
      }),
      `anchor-${index}-${Object.keys(patch).join("")}`,
    );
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
    trimPathStoreActions.updateTrimPath(
      id,
      (prev) => ({
        ...prev,
        marker: { ...prev.marker, ...patch },
      }),
      `marker-${Object.keys(patch).join("")}`,
    );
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
