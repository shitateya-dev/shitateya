import { useSyncExternalStore } from "react";
import type {
  ApplySceneCompositionPresetInput_Deserialize,
  ApplySceneCompositionPresetResultDto_Serialize,
  ApplySubtitleDefaultPresetInput_Deserialize,
  ApplySubtitleDefaultPresetResultDto_Serialize,
  CaptureTimelineRangeAsScenePresetInput_Deserialize,
  SceneCompositionPresetDto_Deserialize,
  SceneCompositionPresetDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import {
  type BrowserSceneApplyContext,
  type BrowserSubtitleApplyContext,
  cloneSceneCompositionPreset,
  createDefaultScenePresetsClient,
  getBuiltinSceneCompositionPresets,
  type ScenePresetsClient,
} from "./scenePresetsClient";

export interface ScenePresetsStoreState {
  readonly presets: readonly SceneCompositionPresetDto_Serialize[];
  readonly selectedPresetId: string;
  readonly searchText: string;
  readonly loading: boolean;
  readonly busyAction: string | null;
  readonly statusMessage: string | null;
  readonly lastError: string | null;
  readonly lastApplyResult: ApplySceneCompositionPresetResultDto_Serialize | null;
  readonly lastSubtitleDefaultResult: ApplySubtitleDefaultPresetResultDto_Serialize | null;
  readonly mode: "tauri" | "browser";
}

function createInitialState(mode: "tauri" | "browser"): ScenePresetsStoreState {
  const builtins = getBuiltinSceneCompositionPresets();
  return {
    presets: builtins,
    selectedPresetId: builtins[0]?.id ?? "",
    searchText: "",
    loading: false,
    busyAction: null,
    statusMessage: null,
    lastError: null,
    lastApplyResult: null,
    lastSubtitleDefaultResult: null,
    mode,
  };
}

let activeClient: ScenePresetsClient = createDefaultScenePresetsClient();
let state: ScenePresetsStoreState = createInitialState(activeClient.mode);
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: ScenePresetsStoreState) => ScenePresetsStoreState): void {
  state = updater(state);
  emit();
}

export function getScenePresetsState(): ScenePresetsStoreState {
  return state;
}

export function subscribeScenePresetsState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useScenePresetsState(): ScenePresetsStoreState {
  return useSyncExternalStore(
    subscribeScenePresetsState,
    getScenePresetsState,
    getScenePresetsState,
  );
}

export function filterScenePresets(
  presets: readonly SceneCompositionPresetDto_Serialize[],
  searchText: string,
): SceneCompositionPresetDto_Serialize[] {
  const query = searchText.trim().toLowerCase();
  if (!query) return [...presets];
  return presets.filter((preset) => {
    if (preset.name.toLowerCase().includes(query)) return true;
    if (preset.description.toLowerCase().includes(query)) return true;
    if (preset.tags.some((t) => t.toLowerCase().includes(query))) return true;
    return preset.slots.some((s) => s.label.toLowerCase().includes(query));
  });
}

export const scenePresetsStoreActions = {
  setClient(client: ScenePresetsClient): void {
    activeClient = client;
    setState((prev) => ({
      ...prev,
      mode: client.mode,
    }));
  },

  resetForTests(client?: ScenePresetsClient): void {
    activeClient = client ?? createDefaultScenePresetsClient();
    state = createInitialState(activeClient.mode);
    emit();
  },

  selectPreset(id: string): void {
    setState((prev) => ({
      ...prev,
      selectedPresetId: id,
      lastError: null,
    }));
  },

  setSearchText(searchText: string): void {
    setState((prev) => ({ ...prev, searchText }));
  },

  clearFeedback(): void {
    setState((prev) => ({ ...prev, statusMessage: null, lastError: null }));
  },

  async refreshPresets(): Promise<SceneCompositionPresetDto_Serialize[]> {
    setState((prev) => ({ ...prev, loading: true, lastError: null }));
    try {
      const list = await activeClient.listSceneCompositionPresets();
      const cloned = list.map(cloneSceneCompositionPreset);
      setState((prev) => {
        const hasSelected = cloned.some((p) => p.id === prev.selectedPresetId);
        return {
          ...prev,
          presets: cloned,
          selectedPresetId: hasSelected ? prev.selectedPresetId : (cloned[0]?.id ?? ""),
          loading: false,
          mode: activeClient.mode,
        };
      });
      return cloned;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "シーン構成プリセット一覧の取得に失敗しました";
      setState((prev) => ({ ...prev, loading: false, lastError: msg }));
      return [...state.presets];
    }
  },

  async savePreset(
    preset: SceneCompositionPresetDto_Deserialize,
  ): Promise<SceneCompositionPresetDto_Serialize | null> {
    setState((prev) => ({ ...prev, busyAction: "save", lastError: null }));
    try {
      const saved = await activeClient.saveSceneCompositionPreset(preset);
      const list = await activeClient.listSceneCompositionPresets();
      setState((prev) => ({
        ...prev,
        presets: list.map(cloneSceneCompositionPreset),
        selectedPresetId: saved.id,
        busyAction: null,
        statusMessage: `シーンプリセット「${saved.name}」（${saved.slots.length}スロット）を保存しました`,
        lastError: null,
      }));
      return saved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "シーンプリセットの保存に失敗しました";
      setState((prev) => ({ ...prev, busyAction: null, lastError: msg }));
      return null;
    }
  },

  async deletePreset(id: string): Promise<boolean> {
    setState((prev) => ({ ...prev, busyAction: "delete", lastError: null }));
    try {
      await activeClient.deleteSceneCompositionPreset(id);
      const list = await activeClient.listSceneCompositionPresets();
      const cloned = list.map(cloneSceneCompositionPreset);
      setState((prev) => ({
        ...prev,
        presets: cloned,
        selectedPresetId:
          prev.selectedPresetId === id ? (cloned[0]?.id ?? "") : prev.selectedPresetId,
        busyAction: null,
        statusMessage: "カスタムシーンプリセットを削除しました",
        lastError: null,
      }));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "シーンプリセットの削除に失敗しました";
      setState((prev) => ({ ...prev, busyAction: null, lastError: msg }));
      return false;
    }
  },

  async captureTimelineRange(
    input: CaptureTimelineRangeAsScenePresetInput_Deserialize,
    fallbackTimeline?: TimelineSnapshotDto_Serialize | null,
  ): Promise<SceneCompositionPresetDto_Serialize | null> {
    setState((prev) => ({ ...prev, busyAction: "capture", lastError: null }));
    try {
      const captured = await activeClient.captureTimelineRangeAsScenePreset(
        input,
        fallbackTimeline,
      );
      const list = await activeClient.listSceneCompositionPresets();
      setState((prev) => ({
        ...prev,
        presets: list.map(cloneSceneCompositionPreset),
        selectedPresetId: captured.id,
        busyAction: null,
        statusMessage: `タイムライン区間から「${captured.name}」（${captured.slots.length}スロット）を作成しました`,
        lastError: null,
      }));
      return captured;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "タイムライン区間のプリセット化に失敗しました";
      setState((prev) => ({ ...prev, busyAction: null, lastError: msg }));
      return null;
    }
  },

  async applyScenePreset(
    input: ApplySceneCompositionPresetInput_Deserialize,
    fallbackContext?: BrowserSceneApplyContext,
  ): Promise<ApplySceneCompositionPresetResultDto_Serialize | null> {
    setState((prev) => ({ ...prev, busyAction: "apply", lastError: null }));
    try {
      const result = await activeClient.applySceneCompositionPreset(input, fallbackContext);
      setState((prev) => ({
        ...prev,
        busyAction: null,
        lastApplyResult: result,
        statusMessage: `「${result.presetName}」をタイムラインへ展開しました（クリップ ${result.createdClipIds.length} 件${result.subtitleDefaultApplied ? "・字幕既定適用" : ""}）`,
        lastError: null,
      }));
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "シーンプリセットの展開に失敗しました";
      setState((prev) => ({ ...prev, busyAction: null, lastError: msg }));
      return null;
    }
  },

  async applySubtitleDefault(
    input: ApplySubtitleDefaultPresetInput_Deserialize,
    fallbackContext?: BrowserSubtitleApplyContext,
  ): Promise<ApplySubtitleDefaultPresetResultDto_Serialize | null> {
    setState((prev) => ({ ...prev, busyAction: "subtitle", lastError: null }));
    try {
      const result = await activeClient.applySubtitleDefaultPreset(input, fallbackContext);
      setState((prev) => ({
        ...prev,
        busyAction: null,
        lastSubtitleDefaultResult: result,
        statusMessage:
          result.updatedCueCount > 0
            ? `字幕トラックの既定デザインを「${result.presetName}」に設定し、既存字幕 ${result.updatedCueCount} 件へ反映しました`
            : `字幕トラックの既定デザインを「${result.presetName}」に設定しました`,
        lastError: null,
      }));
      return result;
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "字幕トラック既定デザインの設定に失敗しました";
      setState((prev) => ({ ...prev, busyAction: null, lastError: msg }));
      return null;
    }
  },
};
