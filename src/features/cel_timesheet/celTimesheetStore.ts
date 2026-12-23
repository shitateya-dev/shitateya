import { useSyncExternalStore } from "react";
import { xdtsToCelTimesheet } from "./celXdtsBridge";

export interface CelExposureRunItem {
  readonly id: string;
  readonly startFrame: number;
  readonly durationFrames: number;
  /** null の場合は空セル（何も出さない区間）。 */
  readonly cellKey: string | null;
  readonly hold: boolean;
}

export interface CelSheetLayerItem {
  readonly id: string;
  readonly name: string;
  readonly zOrder: number;
  readonly cellLabels: Readonly<Record<string, string>>;
  readonly exposures: readonly CelExposureRunItem[];
}

export interface CelExposureClipboard {
  readonly sourceLayerId: string;
  readonly sourceLayerName: string;
  readonly cellKey: string | null;
  readonly cellLabel: string | null;
  readonly durationFrames: number;
  readonly hold: boolean;
}

export interface CelTimesheetState {
  readonly fps: number;
  readonly totalFrames: number;
  readonly speedFactor: number;
  readonly currentFrame: number;
  readonly layers: readonly CelSheetLayerItem[];
  readonly statusMessage: string;
  readonly initialized: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly clipboard: CelExposureClipboard | null;
}

interface CelTimesheetSnapshot {
  readonly fps: number;
  readonly totalFrames: number;
  readonly layers: readonly CelSheetLayerItem[];
}

export const CEL_TIMESHEET_STORAGE_KEY = "shitateya.cel_timesheet.v1";
export const MAX_CEL_HISTORY = 50;

export function createDefaultCelTimesheetState(): CelTimesheetState {
  return {
    fps: 24,
    totalFrames: 120,
    speedFactor: 1.0,
    currentFrame: 0,
    layers: [
      {
        id: "bg",
        name: "背景",
        zOrder: 0,
        cellLabels: { BG1: "港の夕方" },
        exposures: [{ id: "bg_0", startFrame: 0, durationFrames: 120, cellKey: "BG1", hold: true }],
      },
      {
        id: "body",
        name: "体",
        zOrder: 1,
        cellLabels: { B1: "立ち姿A（止め）" },
        exposures: [{ id: "b_0", startFrame: 0, durationFrames: 120, cellKey: "B1", hold: true }],
      },
      {
        id: "eye",
        name: "目",
        zOrder: 2,
        cellLabels: { E_open: "開眼", E_blink: "まばたき" },
        exposures: [
          { id: "e_0", startFrame: 0, durationFrames: 10, cellKey: "E_open", hold: false },
          { id: "e_1", startFrame: 10, durationFrames: 2, cellKey: "E_blink", hold: false },
          { id: "e_2", startFrame: 12, durationFrames: 108, cellKey: "E_open", hold: true },
        ],
      },
      {
        id: "mouth",
        name: "口",
        zOrder: 3,
        cellLabels: { M_a: "口A（あ）", M_b: "口B（い）" },
        exposures: [
          { id: "m_0", startFrame: 0, durationFrames: 3, cellKey: "M_a", hold: false },
          { id: "m_1", startFrame: 3, durationFrames: 3, cellKey: null, hold: false },
          { id: "m_2", startFrame: 6, durationFrames: 3, cellKey: "M_b", hold: false },
          { id: "m_3", startFrame: 12, durationFrames: 3, cellKey: "M_a", hold: false },
          { id: "m_4", startFrame: 60, durationFrames: 3, cellKey: "M_a", hold: false },
        ],
      },
    ],
    statusMessage: "24fps・120コマ（セル切替は補間なし・ステップ評価）",
    initialized: false,
    undoCount: 0,
    redoCount: 0,
    clipboard: null,
  };
}

let state: CelTimesheetState = createDefaultCelTimesheetState();
let undoStack: CelTimesheetSnapshot[] = [];
let redoStack: CelTimesheetSnapshot[] = [];
let nextRunSeq = 1;
const listeners = new Set<() => void>();

function cloneLayers(layers: readonly CelSheetLayerItem[]): CelSheetLayerItem[] {
  return layers.map((layer) => ({
    ...layer,
    cellLabels: { ...layer.cellLabels },
    exposures: layer.exposures.map((r) => ({ ...r })),
  }));
}

function captureSnapshot(src: CelTimesheetState): CelTimesheetSnapshot {
  return {
    fps: src.fps,
    totalFrames: src.totalFrames,
    layers: cloneLayers(src.layers),
  };
}

function pushHistory() {
  undoStack.push(captureSnapshot(state));
  if (undoStack.length > MAX_CEL_HISTORY) {
    undoStack = undoStack.slice(undoStack.length - MAX_CEL_HISTORY);
  }
  redoStack = [];
}

function withHistoryCounts(next: CelTimesheetState): CelTimesheetState {
  return {
    ...next,
    undoCount: undoStack.length,
    redoCount: redoStack.length,
  };
}

function hasOverlap(exposures: readonly CelExposureRunItem[]): boolean {
  const sorted = [...exposures].sort((a, b) => a.startFrame - b.startFrame);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].startFrame < sorted[i - 1].startFrame + sorted[i - 1].durationFrames) {
      return true;
    }
  }
  return false;
}

function sortExposures(exposures: readonly CelExposureRunItem[]): CelExposureRunItem[] {
  return [...exposures].sort((a, b) => a.startFrame - b.startFrame);
}

function generateRunId(layerId: string, existing: readonly CelExposureRunItem[]): string {
  const used = new Set(existing.map((r) => r.id));
  let candidate = `${layerId}_r${nextRunSeq}`;
  nextRunSeq += 1;
  while (used.has(candidate)) {
    candidate = `${layerId}_r${nextRunSeq}`;
    nextRunSeq += 1;
  }
  return candidate;
}

function getStorage(): Storage | null {
  return (globalThis as { localStorage?: Storage }).localStorage ?? null;
}
function emit() {
  for (const l of listeners) l();
}
function persist() {
  try {
    getStorage()?.setItem(
      CEL_TIMESHEET_STORAGE_KEY,
      JSON.stringify({
        fps: state.fps,
        totalFrames: state.totalFrames,
        speedFactor: state.speedFactor,
        currentFrame: state.currentFrame,
        layers: state.layers,
      }),
    );
  } catch {
    // ignore storage errors
  }
}
function ensureInitialized() {
  if (state.initialized) return;
  try {
    const raw = getStorage()?.getItem(CEL_TIMESHEET_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CelTimesheetState>;
      if (Array.isArray(parsed.layers) && parsed.layers.length > 0) {
        const totalFrames =
          typeof parsed.totalFrames === "number" && parsed.totalFrames > 0
            ? Math.floor(parsed.totalFrames)
            : 120;
        const currentFrame =
          typeof parsed.currentFrame === "number" && parsed.currentFrame >= 0
            ? Math.min(totalFrames - 1, Math.floor(parsed.currentFrame))
            : 0;
        state = {
          ...state,
          fps: typeof parsed.fps === "number" && parsed.fps > 0 ? parsed.fps : 24,
          totalFrames,
          speedFactor:
            typeof parsed.speedFactor === "number" && parsed.speedFactor > 0
              ? parsed.speedFactor
              : 1.0,
          currentFrame,
          layers: parsed.layers,
        };
      }
    }
  } catch {
    // ignore corrupt json
  }
  state = withHistoryCounts({ ...state, initialized: true });
}

export function subscribeCelTimesheet(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function getCelTimesheetState(): CelTimesheetState {
  ensureInitialized();
  return state;
}
export function useCelTimesheetState(): CelTimesheetState {
  return useSyncExternalStore(subscribeCelTimesheet, getCelTimesheetState, () => state);
}

/** 速度変更時も必ず整数コマへ切り下げ（補間・前後セル混在ゼロ）。 */
export function resolveSourceFrameAtOutput(
  outputFrame: number,
  speedFactor: number,
  totalFrames: number,
): number {
  const raw = Math.floor(outputFrame * speedFactor);
  return Math.max(0, Math.min(totalFrames - 1, raw));
}

export interface VisibleCelInfo {
  readonly cellKey: string | null;
  readonly label: string;
  readonly hold: boolean;
  readonly runId: string | null;
}

/** 指定層の指定コマで表示されるセル（補間なし・該当区間なしは空セル）。 */
export function resolveVisibleCellAtFrame(
  layer: CelSheetLayerItem,
  sourceFrame: number,
): VisibleCelInfo {
  for (const run of layer.exposures) {
    if (sourceFrame >= run.startFrame && sourceFrame < run.startFrame + run.durationFrames) {
      if (run.cellKey === null) {
        return { cellKey: null, label: "空セル（透過）", hold: run.hold, runId: run.id };
      }
      return {
        cellKey: run.cellKey,
        label: layer.cellLabels[run.cellKey] ?? run.cellKey,
        hold: run.hold,
        runId: run.id,
      };
    }
  }
  return { cellKey: null, label: "空セル（透過）", hold: false, runId: null };
}

export function countCellUsages(layer: CelSheetLayerItem, cellKey: string): number {
  return layer.exposures.filter((r) => r.cellKey === cellKey).length;
}

export interface ActionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly runId?: string;
}

export interface UpdateExposurePatch {
  readonly startFrame?: number;
  readonly durationFrames?: number;
  readonly cellKey?: string | null;
  readonly cellLabel?: string;
  readonly hold?: boolean;
}

export interface AddExposureInput {
  readonly startFrame: number;
  readonly durationFrames: number;
  readonly cellKey: string | null;
  readonly cellLabel?: string;
  readonly hold?: boolean;
}

export const celTimesheetActions = {
  resetForTest() {
    undoStack = [];
    redoStack = [];
    nextRunSeq = 1;
    state = { ...createDefaultCelTimesheetState(), initialized: true };
    try {
      getStorage()?.removeItem(CEL_TIMESHEET_STORAGE_KEY);
    } catch {
      // ignore
    }
    emit();
  },
  setSpeedFactor(speed: number) {
    ensureInitialized();
    if (!Number.isFinite(speed) || speed <= 0) return;
    state = {
      ...state,
      speedFactor: speed,
      statusMessage: `再生速度 ${speed}x（補間なし・単一セル切り下げ評価）`,
    };
    persist();
    emit();
  },
  setCurrentFrame(frame: number) {
    ensureInitialized();
    if (!Number.isFinite(frame)) return;
    const clamped = Math.max(0, Math.min(state.totalFrames - 1, Math.floor(frame)));
    state = { ...state, currentFrame: clamped };
    persist();
    emit();
  },
  /** 同一セル絵の名前・差し替えを全使用箇所へ一括反映。 */
  updateCellLabel(layerId: string, cellKey: string, nextLabel: string): ActionResult {
    ensureInitialized();
    const trimmed = nextLabel.trim();
    if (!trimmed) return { ok: false, error: "セルの絵名を入力してください" };
    const layer = state.layers.find((l) => l.id === layerId);
    if (!layer || !(cellKey in layer.cellLabels)) {
      return { ok: false, error: "対象のセルが見つかりません" };
    }
    const usages = countCellUsages(layer, cellKey);
    pushHistory();
    const nextLayers = state.layers.map((l) =>
      l.id === layerId ? { ...l, cellLabels: { ...l.cellLabels, [cellKey]: trimmed } } : l,
    );
    state = withHistoryCounts({
      ...state,
      layers: nextLayers,
      statusMessage: `「${layer.name}」の絵を更新し、使用箇所 ${usages} 件すべてに反映しました`,
    });
    persist();
    emit();
    return { ok: true };
  },
  /** 指定層の露出 1 件のみを独立して前後へ移動（他層は不変）。 */
  shiftExposure(layerId: string, exposureId: string, delta: number): ActionResult {
    ensureInitialized();
    const layerIdx = state.layers.findIndex((l) => l.id === layerId);
    if (layerIdx < 0) return { ok: false, error: "対象の層が見つかりません" };
    const layer = state.layers[layerIdx];
    const runIdx = layer.exposures.findIndex((r) => r.id === exposureId);
    if (runIdx < 0) return { ok: false, error: "対象の露出が見つかりません" };
    const target = layer.exposures[runIdx];
    const nextStart = target.startFrame + delta;
    if (nextStart < 0 || nextStart + target.durationFrames > state.totalFrames) {
      return { ok: false, error: `${state.totalFrames} コマの範囲外へ移動できません` };
    }
    const nextExposures = layer.exposures.map((r, i) =>
      i === runIdx ? { ...r, startFrame: nextStart } : r,
    );
    if (hasOverlap(nextExposures)) {
      return { ok: false, error: "同じ層内の別露出と重なるため移動を停止しました" };
    }
    pushHistory();
    const nextLayers = state.layers.slice();
    nextLayers[layerIdx] = { ...layer, exposures: sortExposures(nextExposures) };
    state = withHistoryCounts({
      ...state,
      layers: nextLayers,
      statusMessage: `「${layer.name}」の露出を ${delta > 0 ? `+${delta}` : delta} コマ移動しました（他層は不変）`,
    });
    persist();
    emit();
    return { ok: true };
  },
  /** 任意層の任意区間を直接編集（開始コマ・尺・絵キー・ラベル・空セル・止め）。 */
  updateExposure(layerId: string, exposureId: string, patch: UpdateExposurePatch): ActionResult {
    ensureInitialized();
    const layerIdx = state.layers.findIndex((l) => l.id === layerId);
    if (layerIdx < 0) return { ok: false, error: "対象の層が見つかりません" };
    const layer = state.layers[layerIdx];
    const runIdx = layer.exposures.findIndex((r) => r.id === exposureId);
    if (runIdx < 0) return { ok: false, error: "対象の区間が見つかりません" };
    const target = layer.exposures[runIdx];

    const startFrame =
      patch.startFrame !== undefined ? Math.floor(patch.startFrame) : target.startFrame;
    const durationFrames =
      patch.durationFrames !== undefined ? Math.floor(patch.durationFrames) : target.durationFrames;
    if (!Number.isFinite(startFrame) || !Number.isFinite(durationFrames)) {
      return { ok: false, error: "開始コマと尺は整数で指定してください" };
    }
    if (durationFrames < 1) {
      return { ok: false, error: "尺は 1 コマ以上で指定してください" };
    }
    if (startFrame < 0 || startFrame + durationFrames > state.totalFrames) {
      return {
        ok: false,
        error: `開始コマ・尺が総コマ数（${state.totalFrames} コマ）の範囲外です`,
      };
    }

    let nextCellKey = target.cellKey;
    const nextCellLabels = { ...layer.cellLabels };
    if (patch.cellKey !== undefined) {
      if (patch.cellKey === null || patch.cellKey.trim() === "") {
        nextCellKey = null;
      } else {
        const key = patch.cellKey.trim();
        nextCellKey = key;
        const label = patch.cellLabel?.trim();
        if (label) {
          nextCellLabels[key] = label;
        } else if (!(key in nextCellLabels)) {
          nextCellLabels[key] = key;
        }
      }
    } else if (patch.cellLabel !== undefined && nextCellKey !== null) {
      const label = patch.cellLabel.trim();
      if (label) nextCellLabels[nextCellKey] = label;
    }

    const nextHold = patch.hold !== undefined ? patch.hold : target.hold;
    const nextRun: CelExposureRunItem = {
      ...target,
      startFrame,
      durationFrames,
      cellKey: nextCellKey,
      hold: nextHold,
    };
    const nextExposures = layer.exposures.map((r, i) => (i === runIdx ? nextRun : r));
    if (hasOverlap(nextExposures)) {
      return { ok: false, error: "同じ層内の別区間と重なるため変更できません" };
    }

    pushHistory();
    const nextLayers = state.layers.slice();
    nextLayers[layerIdx] = {
      ...layer,
      cellLabels: nextCellLabels,
      exposures: sortExposures(nextExposures),
    };
    const labelText = nextCellKey === null ? "空セル（透過）" : nextCellLabels[nextCellKey];
    state = withHistoryCounts({
      ...state,
      layers: nextLayers,
      statusMessage: `「${layer.name}」コマ ${startFrame + 1}〜${startFrame + durationFrames}（${nextHold ? "止め" : `${durationFrames}コマ打ち`}・${labelText}）に更新しました`,
    });
    persist();
    emit();
    return { ok: true, runId: nextRun.id };
  },
  /** 1/2/3 コマ打ちクイック切替（止め解除オプション付き）。 */
  setExposureDurationPreset(
    layerId: string,
    exposureId: string,
    durationFrames: 1 | 2 | 3,
    hold = false,
  ): ActionResult {
    return this.updateExposure(layerId, exposureId, { durationFrames, hold });
  },
  /** 指定層に新しい区間を追加する。 */
  addExposure(layerId: string, input: AddExposureInput): ActionResult {
    ensureInitialized();
    const layerIdx = state.layers.findIndex((l) => l.id === layerId);
    if (layerIdx < 0) return { ok: false, error: "対象の層が見つかりません" };
    const layer = state.layers[layerIdx];
    const startFrame = Math.floor(input.startFrame);
    const durationFrames = Math.floor(input.durationFrames);
    if (!Number.isFinite(startFrame) || !Number.isFinite(durationFrames)) {
      return { ok: false, error: "開始コマと尺は整数で指定してください" };
    }
    if (durationFrames < 1) {
      return { ok: false, error: "尺は 1 コマ以上で指定してください" };
    }
    if (startFrame < 0 || startFrame + durationFrames > state.totalFrames) {
      return { ok: false, error: `${state.totalFrames} コマの範囲外へは追加できません` };
    }
    const nextCellLabels = { ...layer.cellLabels };
    let cellKey: string | null = null;
    if (input.cellKey !== null && input.cellKey.trim() !== "") {
      cellKey = input.cellKey.trim();
      const label = input.cellLabel?.trim();
      if (label) {
        nextCellLabels[cellKey] = label;
      } else if (!(cellKey in nextCellLabels)) {
        nextCellLabels[cellKey] = cellKey;
      }
    }
    const newRun: CelExposureRunItem = {
      id: generateRunId(layer.id, layer.exposures),
      startFrame,
      durationFrames,
      cellKey,
      hold: Boolean(input.hold),
    };
    const nextExposures = [...layer.exposures, newRun];
    if (hasOverlap(nextExposures)) {
      return { ok: false, error: "指定したコマ位置は既存の区間と重なるため追加できません" };
    }
    pushHistory();
    const nextLayers = state.layers.slice();
    nextLayers[layerIdx] = {
      ...layer,
      cellLabels: nextCellLabels,
      exposures: sortExposures(nextExposures),
    };
    state = withHistoryCounts({
      ...state,
      layers: nextLayers,
      statusMessage: `「${layer.name}」のコマ ${startFrame + 1}〜${startFrame + durationFrames} に区間を追加しました`,
    });
    persist();
    emit();
    return { ok: true, runId: newRun.id };
  },
  /** 指定区間を削除する。 */
  deleteExposure(layerId: string, exposureId: string): ActionResult {
    ensureInitialized();
    const layerIdx = state.layers.findIndex((l) => l.id === layerId);
    if (layerIdx < 0) return { ok: false, error: "対象の層が見つかりません" };
    const layer = state.layers[layerIdx];
    const target = layer.exposures.find((r) => r.id === exposureId);
    if (!target) return { ok: false, error: "対象の区間が見つかりません" };
    pushHistory();
    const nextLayers = state.layers.slice();
    nextLayers[layerIdx] = {
      ...layer,
      exposures: layer.exposures.filter((r) => r.id !== exposureId),
    };
    state = withHistoryCounts({
      ...state,
      layers: nextLayers,
      statusMessage: `「${layer.name}」のコマ ${target.startFrame + 1}〜${target.startFrame + target.durationFrames} の区間を削除しました`,
    });
    persist();
    emit();
    return { ok: true };
  },
  /** 指定区間の直後へ同じ内容で複製する。 */
  duplicateExposure(layerId: string, exposureId: string): ActionResult {
    ensureInitialized();
    const layer = state.layers.find((l) => l.id === layerId);
    if (!layer) return { ok: false, error: "対象の層が見つかりません" };
    const target = layer.exposures.find((r) => r.id === exposureId);
    if (!target) return { ok: false, error: "対象の区間が見つかりません" };
    const nextStart = target.startFrame + target.durationFrames;
    return this.addExposure(layerId, {
      startFrame: nextStart,
      durationFrames: target.durationFrames,
      cellKey: target.cellKey,
      cellLabel: target.cellKey ? layer.cellLabels[target.cellKey] : undefined,
      hold: target.hold,
    });
  },
  /** 指定区間をクリップボードへコピー（履歴は進めない）。 */
  copyExposure(layerId: string, exposureId: string): ActionResult {
    ensureInitialized();
    const layer = state.layers.find((l) => l.id === layerId);
    if (!layer) return { ok: false, error: "対象の層が見つかりません" };
    const target = layer.exposures.find((r) => r.id === exposureId);
    if (!target) return { ok: false, error: "対象の区間が見つかりません" };
    state = {
      ...state,
      clipboard: {
        sourceLayerId: layer.id,
        sourceLayerName: layer.name,
        cellKey: target.cellKey,
        cellLabel: target.cellKey ? (layer.cellLabels[target.cellKey] ?? target.cellKey) : null,
        durationFrames: target.durationFrames,
        hold: target.hold,
      },
      statusMessage: `「${layer.name}」のコマ ${target.startFrame + 1}〜${target.startFrame + target.durationFrames} をコピーしました`,
    };
    emit();
    return { ok: true };
  },
  /** クリップボードの区間を指定層・指定開始コマへ貼り付ける。 */
  pasteExposure(targetLayerId: string, targetStartFrame: number): ActionResult {
    ensureInitialized();
    if (!state.clipboard) {
      return { ok: false, error: "先に区間をコピーしてください" };
    }
    return this.addExposure(targetLayerId, {
      startFrame: targetStartFrame,
      durationFrames: state.clipboard.durationFrames,
      cellKey: state.clipboard.cellKey,
      cellLabel: state.clipboard.cellLabel ?? undefined,
      hold: state.clipboard.hold,
    });
  },
  /** 直前の操作を元に戻す（履歴が空なら無害に拒否）。 */
  undo(): ActionResult {
    ensureInitialized();
    if (undoStack.length === 0) {
      return { ok: false, error: "これ以上元に戻せません" };
    }
    const prev = undoStack.pop();
    if (!prev) return { ok: false, error: "これ以上元に戻せません" };
    redoStack.push(captureSnapshot(state));
    const currentFrame = Math.max(0, Math.min(prev.totalFrames - 1, state.currentFrame));
    state = withHistoryCounts({
      ...state,
      fps: prev.fps,
      totalFrames: prev.totalFrames,
      currentFrame,
      layers: cloneLayers(prev.layers),
      statusMessage: "直前の操作を元に戻しました",
    });
    persist();
    emit();
    return { ok: true };
  },
  /** 元に戻した操作をやり直す（履歴が空なら無害に拒否）。 */
  redo(): ActionResult {
    ensureInitialized();
    if (redoStack.length === 0) {
      return { ok: false, error: "やり直す操作がありません" };
    }
    const next = redoStack.pop();
    if (!next) return { ok: false, error: "やり直す操作がありません" };
    undoStack.push(captureSnapshot(state));
    const currentFrame = Math.max(0, Math.min(next.totalFrames - 1, state.currentFrame));
    state = withHistoryCounts({
      ...state,
      fps: next.fps,
      totalFrames: next.totalFrames,
      currentFrame,
      layers: cloneLayers(next.layers),
      statusMessage: "操作をやり直しました",
    });
    persist();
    emit();
    return { ok: true };
  },
  /** 標準タイムシート（XDTS）文字列から取り込む（不正時は既存データを壊さない）。 */
  importFromXdtsText(rawText: string): ActionResult {
    ensureInitialized();
    const res = xdtsToCelTimesheet(rawText);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    pushHistory();
    const currentFrame = Math.max(0, Math.min(res.totalFrames - 1, state.currentFrame));
    state = withHistoryCounts({
      ...state,
      fps: res.fps,
      totalFrames: res.totalFrames,
      currentFrame,
      layers: cloneLayers(res.layers),
      statusMessage: `XDTS から ${res.layers.length} 層・${res.totalFrames} コマを取り込みました`,
    });
    persist();
    emit();
    return { ok: true };
  },
  /** すべてのセル編集・速度倍率・表示位置を初期状態へ戻し永続化する。 */
  resetToDefault(): void {
    undoStack = [];
    redoStack = [];
    state = {
      ...createDefaultCelTimesheetState(),
      initialized: true,
      statusMessage: "初期状態に戻しました（24fps・120コマ・補間なし）",
    };
    persist();
    emit();
  },
};
