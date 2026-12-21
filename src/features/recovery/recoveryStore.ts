import { useSyncExternalStore } from "react";
import {
  inferAspectPresetFromCanvas,
  type MediaPoolItem,
  PROJECT_ASPECT_PRESETS,
} from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  ProjectSnapshotDto_Serialize,
  TimelineSnapshotDto_Serialize,
  WorkspaceModeDto,
} from "../../generated/bindings";

export const AUTOSAVE_STORAGE_KEY = "shitateya.autosave.draft.v1";
export const AUTOSAVE_INTERVAL_MS = 30_000;
export const AUTOSAVE_DEBOUNCE_MS = 1_500;
export const MAX_VISIBLE_TOASTS = 4;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RecoveryDraftSnapshot {
  version: 1;
  savedAtIso: string;
  workspace: WorkspaceModeDto;
  playheadMs: number;
  project: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize | null;
}

export interface RecoveryRestoreSummary {
  projectName: string;
  restoredLayers: number;
  restoredClips: number;
  restoredSubtitles: number;
  restoredWorkspace: WorkspaceModeDto;
}

export type GuardedActionKind = "new_project" | "open_project" | "close_window";

export interface PendingGuardedAction {
  kind: GuardedActionKind;
  title: string;
  description: string;
  confirmDiscardLabel: string;
  onSaveAndContinue: () => Promise<void> | void;
  onDiscardAndContinue: () => Promise<void> | void;
}

export type ToastSeverity = "error" | "warning" | "success" | "info";

export interface StudioToast {
  id: string;
  severity: ToastSeverity;
  title: string;
  message: string;
  createdAtMs: number;
  autoDismissMs: number | null;
}

export interface PushToastInput {
  severity: ToastSeverity;
  title: string;
  message: string;
  autoDismissMs?: number | null;
}

export interface StudioShortcutEntry {
  keys: readonly string[];
  description: string;
}

export interface StudioShortcutGroup {
  id: "general" | "photo" | "timeline" | "audio" | "scene3d";
  label: string;
  entries: readonly StudioShortcutEntry[];
}

export const STUDIO_SHORTCUT_GROUPS: readonly StudioShortcutGroup[] = [
  {
    id: "general",
    label: "ファイル・共通操作",
    entries: [
      { keys: ["Cmd/Ctrl", "O"], description: "プロジェクト (.sht) を開く" },
      { keys: ["Cmd/Ctrl", "S"], description: "上書き保存" },
      { keys: ["Cmd/Ctrl", "Shift", "S"], description: "名前を付けて保存" },
      { keys: ["Cmd/Ctrl", "E"], description: "書き出し設定・レンダーキューを開く" },
      { keys: ["Cmd/Ctrl", "Z"], description: "元に戻す (Undo)" },
      { keys: ["Cmd/Ctrl", "Shift", "Z"], description: "やり直す (Redo / Cmd/Ctrl+Y も可)" },
      { keys: ["Alt", "1"], description: "Photo / Composite ワークスペースへ切替" },
      { keys: ["Alt", "2"], description: "Timeline / Edit ワークスペースへ切替" },
      { keys: ["Alt", "3"], description: "Audio / Fairlight ワークスペースへ切替" },
      { keys: ["Alt", "4"], description: "3D / Fusion ワークスペースへ切替" },
      { keys: ["Shift", "P"], description: "プリセット / 独自マクロパネルを開閉" },
      { keys: ["?"], description: "キーボードショートカット一覧を開閉" },
      { keys: ["Esc"], description: "モーダル・ドロワー・選択状態を解除" },
    ],
  },
  {
    id: "photo",
    label: "Photo / Composite ワークスペース",
    entries: [
      { keys: ["V"], description: "選択・移動ツール" },
      { keys: ["R"], description: "範囲選択（Shift+R で矩形 / 楕円切替）" },
      { keys: ["L"], description: "自由なげなわツール（Shift+L で多角形なげなわ切替）" },
      { keys: ["W"], description: "マジックワンド（自動選択・背景切り抜き）" },
      { keys: ["Shift", "クリック"], description: "自動選択（マジックワンド）の基準点を連続指定" },
      { keys: ["Esc (指定中)"], description: "自動選択（マジックワンド）の基準点指定を解除" },
      { keys: ["C"], description: "クロップ・傾き補正ツール" },
      { keys: ["J"], description: "スポット修復ブラシ" },
      { keys: ["S"], description: "コピースタンプツール（Alt+クリックで参照元指定）" },
      { keys: ["B"], description: "ブラシツール" },
      { keys: ["M"], description: "マスク塗りツール" },
      { keys: ["I"], description: "スポイトツール" },
      { keys: ["P"], description: "ペンツール（ベジェパス作成・Enter で確定）" },
      { keys: ["T"], description: "テキストツール" },
      { keys: ["U"], description: "シェイプ（図形）ツール" },
      { keys: ["H"], description: "手のひらツール（パン）" },
      { keys: ["Z"], description: "ズームツール" },
      { keys: ["Space (長押し)"], description: "一時的にキャンバスをパン移動" },
      { keys: ["[", "]"], description: "ブラシ・修復・スタンプ・マスクの半径を縮小 / 拡大" },
      { keys: ["Cmd/Ctrl", "D"], description: "選択範囲を解除" },
      { keys: ["Cmd/Ctrl", "Shift", "I"], description: "選択範囲を反転" },
      { keys: ["X"], description: "前景色と背景色を入れ替え" },
      { keys: ["D"], description: "前景色 / 背景色を初期色へリセット" },
      { keys: ["\\ (長押し)"], description: "補正前 / 補正後の比較プレビュー" },
      { keys: ["Tab"], description: "右ドックパネルの表示 / 非表示" },
      { keys: ["Cmd/Ctrl", "0"], description: "キャンバスを画面にフィット" },
      { keys: ["Cmd/Ctrl", "1"], description: "100% 等倍表示" },
      { keys: ["+", "-"], description: "キャンバスをズームイン / ズームアウト" },
    ],
  },
  {
    id: "timeline",
    label: "Timeline / Edit ワークスペース",
    entries: [
      { keys: ["Space"], description: "再生 / 一時停止" },
      { keys: ["J", "K", "L"], description: "逆再生 / 停止 / 倍速再生（シャトル）" },
      { keys: [",", "."], description: "1 フレーム戻る / 進む（← / →・Shift で 10 フレーム）" },
      { keys: ["Home", "End"], description: "タイムライン先頭 / 末尾へ移動" },
      {
        keys: ["1", "2", "3", "4"],
        description: "マルチカム 2×2 ライブ切替（カメラ 1〜4 へ即時カット）",
      },
      { keys: ["V"], description: "選択ツール" },
      { keys: ["B"], description: "プレイヘッド位置でクリップ分割（Cmd/Ctrl+B も可）" },
      { keys: ["R"], description: "ロール編集（隣接クリップの切れ目を移動・総尺維持）" },
      { keys: ["Y"], description: "スリップ編集（位置と尺を固定し素材区間を移動）" },
      { keys: ["U"], description: "スライド編集（前後クリップを自動調整して移動）" },
      { keys: ["T"], description: "リップルトリム（端トリムに合わせて後続を自動で詰める）" },
      { keys: ["S"], description: "マグネティックスナップのオン / オフ" },
      { keys: ["I", "O"], description: "イン点 / アウト点レンジを設定" },
      { keys: ["Alt", "X"], description: "I/O レンジを解除" },
      { keys: ["M"], description: "現在位置へマーカーを追加" },
      { keys: ["Delete"], description: "選択クリップを削除" },
      { keys: ["Shift", "Delete"], description: "リップル削除（後続クリップを自動で詰める）" },
      { keys: ["+", "-"], description: "タイムラインの表示倍率を拡大 / 縮小" },
    ],
  },
  {
    id: "audio",
    label: "音声 (Fairlight) ワークスペース",
    entries: [
      { keys: ["↑", "↓"], description: "選択フェーダー音量を微調整（Shift で大きく調整）" },
      { keys: ["←", "→"], description: "パン定位を左右調整 / EQ バンドの周波数を微調整" },
      { keys: ["0"], description: "音量フェーダーを 0 dB / パンを中央へリセット" },
      { keys: ["Home", "End"], description: "選択フェーダーを最大 / 最小 (-∞) へ移動" },
      {
        keys: ["ダブルクリック"],
        description: "EQ バンド・フェーダーを初期値へリセット（ラウドネス／音質仕上げ）",
      },
      { keys: ["ホイール"], description: "フェーダー音量・パンノブをスクロールで微調整" },
    ],
  },
  {
    id: "scene3d",
    label: "3D スタジオ ワークスペース",
    entries: [
      { keys: ["Space"], description: "3D アニメーションを再生 / 一時停止" },
      {
        keys: ["R"],
        description: "3D カメラ視点を初期位置へリセット（ビューポートのダブルクリックも可）",
      },
      { keys: ["ドラッグ"], description: "3D カメラを周回回転（オービット）" },
      {
        keys: ["Shift", "ドラッグ"],
        description: "3D カメラを平行移動（パン / 右・中ドラッグも可）",
      },
      { keys: ["ホイール"], description: "3D カメラをズームイン / ズームアウト" },
    ],
  },
];

export interface RecoveryStoreState {
  pendingRecoveryDraft: RecoveryDraftSnapshot | null;
  restoringDraft: boolean;
  lastAutosavedAtIso: string | null;
  pendingGuard: PendingGuardedAction | null;
  guardBusy: boolean;
  toasts: StudioToast[];
  shortcutsModalOpen: boolean;
}

const INITIAL_STATE: RecoveryStoreState = {
  pendingRecoveryDraft: null,
  restoringDraft: false,
  lastAutosavedAtIso: null,
  pendingGuard: null,
  guardBusy: false,
  toasts: [],
  shortcutsModalOpen: false,
};

let state: RecoveryStoreState = { ...INITIAL_STATE };
let toastCounter = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function updateState(patch: Partial<RecoveryStoreState>): void {
  state = { ...state, ...patch };
  emit();
}

function resolveDefaultStorage(): StorageLike | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function serializeRecoveryDraft(draft: RecoveryDraftSnapshot): string {
  return JSON.stringify(draft);
}

export function parseRecoveryDraft(raw: string | null): RecoveryDraftSnapshot | null {
  if (!raw || raw.trim() === "") return null;
  try {
    const parsed = JSON.parse(raw) as Partial<RecoveryDraftSnapshot>;
    if (
      parsed.version !== 1 ||
      typeof parsed.savedAtIso !== "string" ||
      (parsed.workspace !== "photo" && parsed.workspace !== "timeline") ||
      typeof parsed.playheadMs !== "number" ||
      !parsed.project ||
      typeof parsed.project !== "object" ||
      typeof parsed.project.id !== "string" ||
      typeof parsed.project.name !== "string" ||
      !Array.isArray(parsed.project.layers)
    ) {
      return null;
    }
    return {
      version: 1,
      savedAtIso: parsed.savedAtIso,
      workspace: parsed.workspace,
      playheadMs: Math.max(0, parsed.playheadMs),
      project: parsed.project,
      timeline: parsed.timeline ?? null,
    };
  } catch {
    return null;
  }
}

export function readAutosaveDraftFromStorage(
  storage: StorageLike | null = resolveDefaultStorage(),
): RecoveryDraftSnapshot | null {
  if (!storage) return null;
  try {
    return parseRecoveryDraft(storage.getItem(AUTOSAVE_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeAutosaveDraftToStorage(
  draft: RecoveryDraftSnapshot,
  storage: StorageLike | null = resolveDefaultStorage(),
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(AUTOSAVE_STORAGE_KEY, serializeRecoveryDraft(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearAutosaveDraftFromStorage(
  storage: StorageLike | null = resolveDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(AUTOSAVE_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors in restricted environments
  }
}

export function summarizeRecoveryDraft(draft: RecoveryDraftSnapshot): {
  layerCount: number;
  clipCount: number;
  subtitleCount: number;
} {
  const layerCount = draft.project.layers.length;
  let clipCount = 0;
  let subtitleCount = 0;
  if (draft.timeline) {
    for (const track of draft.timeline.tracks) {
      clipCount += track.clips.length;
      subtitleCount += track.subtitleCues.length;
    }
  }
  return { layerCount, clipCount, subtitleCount };
}

export function formatDraftClockLabel(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function buildGuardedActionCopy(
  kind: GuardedActionKind,
  projectName?: string | null,
): { title: string; description: string; confirmDiscardLabel: string } {
  const label = projectName?.trim() || "現在のプロジェクト";
  if (kind === "new_project") {
    return {
      title: "未保存の変更があります",
      description: `「${label}」に保存されていない変更があります。新規プロジェクトを作成する前に保存しますか？`,
      confirmDiscardLabel: "破棄して新規作成",
    };
  }
  if (kind === "open_project") {
    return {
      title: "未保存の変更があります",
      description: `「${label}」に保存されていない変更があります。別のプロジェクトを開く前に保存しますか？`,
      confirmDiscardLabel: "破棄して開く",
    };
  }
  return {
    title: "未保存の変更があります",
    description: `「${label}」に保存されていない変更があります。ウィンドウを閉じる前に保存しますか？`,
    confirmDiscardLabel: "破棄して閉じる",
  };
}

export function runWithUnsavedGuard(params: {
  isDirty: boolean;
  kind: GuardedActionKind;
  projectName?: string | null;
  onSave: () => Promise<void> | void;
  onProceed: () => Promise<void> | void;
}): "executed" | "guarded" {
  if (!params.isDirty) {
    void params.onProceed();
    return "executed";
  }

  const copy = buildGuardedActionCopy(params.kind, params.projectName);
  recoveryStoreActions.requestUnsavedGuard({
    kind: params.kind,
    title: copy.title,
    description: copy.description,
    confirmDiscardLabel: copy.confirmDiscardLabel,
    onSaveAndContinue: async () => {
      await params.onSave();
      recoveryStoreActions.clearAutosaveDraft();
      await params.onProceed();
    },
    onDiscardAndContinue: async () => {
      recoveryStoreActions.clearAutosaveDraft();
      await params.onProceed();
    },
  });
  return "guarded";
}

export interface BeforeUnloadEventLike {
  preventDefault(): void;
  returnValue?: string | boolean;
}

export function handleStudioBeforeUnload(
  event: BeforeUnloadEventLike,
  snapshot: {
    isDirty: boolean;
    project: ProjectSnapshotDto_Serialize | null;
    timeline: TimelineSnapshotDto_Serialize | null;
    workspace: WorkspaceModeDto;
    playheadMs: number;
  },
  storage: StorageLike | null = resolveDefaultStorage(),
): boolean {
  if (!snapshot.isDirty || !snapshot.project) {
    return false;
  }
  recoveryStoreActions.saveAutosaveDraft(
    {
      project: snapshot.project,
      timeline: snapshot.timeline,
      workspace: snapshot.workspace,
      playheadMs: snapshot.playheadMs,
    },
    storage,
  );
  event.preventDefault();
  event.returnValue = "";
  return true;
}

export async function restoreDraftIntoStudio(
  draft: RecoveryDraftSnapshot,
  studio: StudioStateController,
  storage: StorageLike | null = resolveDefaultStorage(),
): Promise<RecoveryRestoreSummary> {
  updateState({ restoringDraft: true });
  try {
    const presetId = inferAspectPresetFromCanvas(
      draft.project.canvas.width,
      draft.project.canvas.height,
    );
    const preset =
      PROJECT_ASPECT_PRESETS.find((item) => item.id === presetId) ?? PROJECT_ASPECT_PRESETS[0];

    const needsRecreate =
      !studio.project ||
      studio.project.canvas.width !== draft.project.canvas.width ||
      studio.project.canvas.height !== draft.project.canvas.height ||
      studio.project.layers.length > 0 ||
      studio.project.name !== draft.project.name;

    if (needsRecreate) {
      await studio.createNewProject(preset, draft.project.name);
    }

    if (draft.project.mediaPool.length > 0) {
      await studio.addMediaAssetsFromPaths(draft.project.mediaPool.map((asset) => asset.path));
    }

    let restoredLayers = 0;
    for (const layer of draft.project.layers) {
      await studio.addLayerOfKind(layer.kind, layer.name);
      restoredLayers += 1;
    }

    await studio.applyMasterAdjustment(draft.project.masterAdjustment);
    if (draft.project.crop) {
      await studio.applyCrop(draft.project.crop);
    }

    let restoredClips = 0;
    let restoredSubtitles = 0;
    if (draft.timeline) {
      await studio.setAudioMixPreset(draft.timeline.activeMixPreset);

      for (const rule of draft.timeline.duckingRules) {
        await studio.upsertDuckingRule(rule);
      }

      for (const track of draft.timeline.tracks) {
        if (track.kind === "subtitle") {
          for (const cue of track.subtitleCues) {
            await studio.upsertSubtitleCue(cue);
            restoredSubtitles += 1;
          }
          continue;
        }

        for (const clip of track.clips) {
          const itemKind: MediaPoolItem["kind"] =
            track.kind === "video"
              ? clip.sourcePath.toLowerCase().endsWith(".png") ||
                clip.sourcePath.toLowerCase().endsWith(".jpg") ||
                clip.sourcePath.toLowerCase().endsWith(".jpeg") ||
                clip.sourcePath.toLowerCase().endsWith(".webp")
                ? "photo"
                : "video"
              : "audio";
          const mediaItem: MediaPoolItem = {
            id: clip.id,
            name: clip.name,
            kind: itemKind,
            sourcePath: clip.sourcePath,
            durationMs: clip.durationMs,
            suggestedTrackKind: track.kind,
            accentHex: track.kind === "video" ? "#3b82c4" : "#3da072",
          };
          await studio.addMediaItemToTimeline(mediaItem);
          restoredClips += 1;
        }
      }

      studio.setPlayheadMs(draft.playheadMs);
    }

    if (studio.workspace !== draft.workspace) {
      await studio.switchWorkspace(draft.workspace);
    }

    clearAutosaveDraftFromStorage(storage);
    updateState({
      pendingRecoveryDraft: null,
      restoringDraft: false,
    });

    const summary: RecoveryRestoreSummary = {
      projectName: draft.project.name,
      restoredLayers,
      restoredClips,
      restoredSubtitles,
      restoredWorkspace: draft.workspace,
    };

    recoveryStoreActions.pushToast({
      severity: "success",
      title: "自動保存ドラフトを復元しました",
      message: `「${summary.projectName}」を復元しました（レイヤー ${restoredLayers} 件 / クリップ ${restoredClips} 件 / 字幕 ${restoredSubtitles} 件）。必要に応じて手動保存してください。`,
      autoDismissMs: 5000,
    });

    return summary;
  } catch (err) {
    updateState({ restoringDraft: false });
    const message = err instanceof Error ? err.message : "自動保存ドラフトの復元に失敗しました";
    recoveryStoreActions.pushToast({
      severity: "error",
      title: "ドラフト復元エラー",
      message,
      autoDismissMs: null,
    });
    throw err;
  }
}

export const recoveryStoreActions = {
  hydratePendingRecoveryDraft(
    storage: StorageLike | null = resolveDefaultStorage(),
  ): RecoveryDraftSnapshot | null {
    const draft = readAutosaveDraftFromStorage(storage);
    updateState({ pendingRecoveryDraft: draft });
    return draft;
  },

  saveAutosaveDraft(
    params: {
      project: ProjectSnapshotDto_Serialize;
      timeline: TimelineSnapshotDto_Serialize | null;
      workspace: WorkspaceModeDto;
      playheadMs: number;
      nowIso?: string;
    },
    storage: StorageLike | null = resolveDefaultStorage(),
  ): RecoveryDraftSnapshot | null {
    const draft: RecoveryDraftSnapshot = {
      version: 1,
      savedAtIso: params.nowIso ?? new Date().toISOString(),
      workspace: params.workspace,
      playheadMs: Math.max(0, Math.round(params.playheadMs)),
      project: params.project,
      timeline: params.timeline,
    };
    const saved = writeAutosaveDraftToStorage(draft, storage);
    if (!saved) return null;
    updateState({ lastAutosavedAtIso: draft.savedAtIso });
    return draft;
  },

  clearAutosaveDraft(storage: StorageLike | null = resolveDefaultStorage()): void {
    clearAutosaveDraftFromStorage(storage);
    if (state.lastAutosavedAtIso !== null || state.pendingRecoveryDraft !== null) {
      updateState({
        lastAutosavedAtIso: null,
        pendingRecoveryDraft: null,
      });
    }
  },

  discardPendingRecoveryDraft(storage: StorageLike | null = resolveDefaultStorage()): void {
    clearAutosaveDraftFromStorage(storage);
    updateState({ pendingRecoveryDraft: null });
    recoveryStoreActions.pushToast({
      severity: "info",
      title: "自動保存ドラフトを破棄しました",
      message: "前回の編集途中ドラフトを削除し、新しい作業状態を開始します。",
      autoDismissMs: 3500,
    });
  },

  requestUnsavedGuard(action: PendingGuardedAction): void {
    updateState({ pendingGuard: action, guardBusy: false });
  },

  cancelUnsavedGuard(): void {
    if (state.guardBusy) return;
    updateState({ pendingGuard: null, guardBusy: false });
  },

  async confirmSaveAndContinue(): Promise<void> {
    const guard = state.pendingGuard;
    if (!guard || state.guardBusy) return;
    updateState({ guardBusy: true });
    try {
      await guard.onSaveAndContinue();
      updateState({ pendingGuard: null, guardBusy: false });
    } catch (err) {
      updateState({ guardBusy: false });
      recoveryStoreActions.pushToast({
        severity: "error",
        title: "保存して続行できませんでした",
        message: err instanceof Error ? err.message : "保存処理に失敗しました",
        autoDismissMs: null,
      });
    }
  },

  async confirmDiscardAndContinue(): Promise<void> {
    const guard = state.pendingGuard;
    if (!guard || state.guardBusy) return;
    updateState({ guardBusy: true });
    try {
      await guard.onDiscardAndContinue();
      updateState({ pendingGuard: null, guardBusy: false });
    } catch (err) {
      updateState({ guardBusy: false });
      recoveryStoreActions.pushToast({
        severity: "error",
        title: "操作を続行できませんでした",
        message: err instanceof Error ? err.message : "処理に失敗しました",
        autoDismissMs: null,
      });
    }
  },

  pushToast(input: PushToastInput): string {
    const trimmedMessage = input.message.trim();
    const duplicate = state.toasts.find(
      (item) =>
        item.severity === input.severity &&
        item.title === input.title &&
        item.message === trimmedMessage,
    );
    if (duplicate) {
      return duplicate.id;
    }

    toastCounter += 1;
    const id = `toast_${toastCounter}`;
    const defaultDismiss =
      input.severity === "error" ? null : input.severity === "warning" ? 7000 : 4000;
    const nextToast: StudioToast = {
      id,
      severity: input.severity,
      title: input.title,
      message: trimmedMessage,
      createdAtMs: Date.now(),
      autoDismissMs: input.autoDismissMs === undefined ? defaultDismiss : input.autoDismissMs,
    };
    const nextQueue = [...state.toasts, nextToast].slice(-MAX_VISIBLE_TOASTS);
    updateState({ toasts: nextQueue });
    return id;
  },

  dismissToast(id: string): void {
    const next = state.toasts.filter((item) => item.id !== id);
    if (next.length !== state.toasts.length) {
      updateState({ toasts: next });
    }
  },

  clearToasts(): void {
    if (state.toasts.length > 0) {
      updateState({ toasts: [] });
    }
  },

  setShortcutsModalOpen(open: boolean): void {
    if (state.shortcutsModalOpen !== open) {
      updateState({ shortcutsModalOpen: open });
    }
  },

  toggleShortcutsModal(): void {
    updateState({ shortcutsModalOpen: !state.shortcutsModalOpen });
  },
};

export function getRecoveryState(): RecoveryStoreState {
  return state;
}

export function resetRecoveryStore(
  storage: StorageLike | null = resolveDefaultStorage(),
  options?: { clearStorage?: boolean },
): void {
  if (options?.clearStorage) {
    clearAutosaveDraftFromStorage(storage);
  }
  toastCounter = 0;
  state = { ...INITIAL_STATE };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRecoveryState(): RecoveryStoreState {
  return useSyncExternalStore(subscribe, getRecoveryState, getRecoveryState);
}
