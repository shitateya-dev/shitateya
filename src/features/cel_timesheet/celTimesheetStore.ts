import { useSyncExternalStore } from "react";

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

export interface CelTimesheetState {
  readonly fps: number;
  readonly totalFrames: number;
  readonly speedFactor: number;
  readonly currentFrame: number;
  readonly layers: readonly CelSheetLayerItem[];
  readonly statusMessage: string;
  readonly initialized: boolean;
}

export const CEL_TIMESHEET_STORAGE_KEY = "shitateya.cel_timesheet.v1";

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
  };
}

let state: CelTimesheetState = createDefaultCelTimesheetState();
const listeners = new Set<() => void>();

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
        state = {
          ...state,
          fps: typeof parsed.fps === "number" && parsed.fps > 0 ? parsed.fps : 24,
          totalFrames:
            typeof parsed.totalFrames === "number" && parsed.totalFrames > 0
              ? parsed.totalFrames
              : 120,
          speedFactor:
            typeof parsed.speedFactor === "number" && parsed.speedFactor > 0
              ? parsed.speedFactor
              : 1.0,
          currentFrame:
            typeof parsed.currentFrame === "number" && parsed.currentFrame >= 0
              ? parsed.currentFrame
              : 0,
          layers: parsed.layers,
        };
      }
    }
  } catch {
    // ignore corrupt json
  }
  state = { ...state, initialized: true };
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

export function countCellUsages(layer: CelSheetLayerItem, cellKey: string): number {
  return layer.exposures.filter((r) => r.cellKey === cellKey).length;
}

export const celTimesheetActions = {
  resetForTest() {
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
    const clamped = Math.max(0, Math.min(state.totalFrames - 1, Math.floor(frame)));
    state = { ...state, currentFrame: clamped };
    persist();
    emit();
  },
  /** 同一セル絵の名前・差し替えを全使用箇所へ一括反映。 */
  updateCellLabel(
    layerId: string,
    cellKey: string,
    nextLabel: string,
  ): { ok: boolean; error?: string } {
    ensureInitialized();
    const trimmed = nextLabel.trim();
    if (!trimmed) return { ok: false, error: "セルの絵名を入力してください" };
    const layer = state.layers.find((l) => l.id === layerId);
    if (!layer || !(cellKey in layer.cellLabels)) {
      return { ok: false, error: "対象のセルが見つかりません" };
    }
    const usages = countCellUsages(layer, cellKey);
    const nextLayers = state.layers.map((l) =>
      l.id === layerId ? { ...l, cellLabels: { ...l.cellLabels, [cellKey]: trimmed } } : l,
    );
    state = {
      ...state,
      layers: nextLayers,
      statusMessage: `「${layer.name}」の絵を更新し、使用箇所 ${usages} 件すべてに反映しました`,
    };
    persist();
    emit();
    return { ok: true };
  },
  /** 指定層の露出 1 件のみを独立して前後へ移動（他層は不変）。 */
  shiftExposure(
    layerId: string,
    exposureId: string,
    delta: number,
  ): { ok: boolean; error?: string } {
    ensureInitialized();
    const layerIdx = state.layers.findIndex((l) => l.id === layerId);
    if (layerIdx < 0) return { ok: false, error: "対象の層が見つかりません" };
    const layer = state.layers[layerIdx];
    const runIdx = layer.exposures.findIndex((r) => r.id === exposureId);
    if (runIdx < 0) return { ok: false, error: "対象の露出が見つかりません" };
    const target = layer.exposures[runIdx];
    const nextStart = target.startFrame + delta;
    if (nextStart < 0 || nextStart + target.durationFrames > state.totalFrames) {
      return { ok: false, error: "120 コマの範囲外へ移動できません" };
    }
    // 隣接する通常露出と干渉する場合は相手側だけを調整せず安全拒否。
    const nextExposures = layer.exposures.map((r, i) =>
      i === runIdx ? { ...r, startFrame: nextStart } : r,
    );
    const sorted = [...nextExposures].sort((a, b) => a.startFrame - b.startFrame);
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i].startFrame < sorted[i - 1].startFrame + sorted[i - 1].durationFrames) {
        return { ok: false, error: "同じ層内の別露出と重なるため移動を停止しました" };
      }
    }
    const nextLayers = state.layers.slice();
    nextLayers[layerIdx] = { ...layer, exposures: nextExposures };
    state = {
      ...state,
      layers: nextLayers,
      statusMessage: `「${layer.name}」の露出を ${delta > 0 ? `+${delta}` : delta} コマ移動しました（他層は不変）`,
    };
    persist();
    emit();
    return { ok: true };
  },
  /** すべてのセル編集・速度倍率・表示位置を初期状態へ戻し永続化する。 */
  resetToDefault(): void {
    state = {
      ...createDefaultCelTimesheetState(),
      initialized: true,
      statusMessage: "初期状態に戻しました（24fps・120コマ・補間なし）",
    };
    persist();
    emit();
  },
};
