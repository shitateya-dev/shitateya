import {
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Focus,
  Maximize2,
  Redo2,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import { CinemaRackFocusStudioPanel } from "./CinemaRackFocusStudioPanel";
import { DepthCameraStudioModal } from "./DepthCameraStudioModal";
import {
  computeDepthSnapshotDiff,
  createCustomDepthPreset,
  createDepthHistory,
  type DepthCameraInlinePreset,
  type DepthCameraInlineSnapshot,
  type DepthComparisonState,
  type DepthDuplicatePolicy,
  type DepthHistoryState,
  type DepthShareFormat,
  deleteDepthPreset,
  exportDepthCsv,
  exportDepthJson,
  exportDepthMarkdown,
  filterDepthPresets,
  formatDepthRoleKeyJa,
  importDepthJson,
  loadDepthPresets,
  MAX_DEPTH_NAME_LENGTH,
  MAX_DEPTH_NOTE_LENGTH,
  pushDepthHistory,
  redoDepthHistory,
  resolveDepthRoleFromZ,
  sanitizePublicDepthText,
  saveDepthPresets,
  toggleDepthFavorite,
  undoDepthHistory,
} from "./depthCameraInlinePresetStore";
import {
  DEPTH_PLANE_ROLE_PRESETS,
  evaluateDepthCameraAtMs,
  formatDepthRoleLabel,
} from "./depthCameraMath";
import { depthCameraStoreActions, useDepthCameraState } from "./depthCameraStore";

export interface DepthCameraPanelProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
}

/**
 * タイムライン「演出」タブ内の「多層カメラ（2.5D 奥行き・ピント移動）」セクション（Issue #496）。
 * 狭いサイドバーでは有効切替・選択素材の奥行きプリセット・状態要約だけに絞り、
 * 詳細な上面奥行きマップやカメラ＆ピント変化点の編集は広画面モーダルで快適に操作できる。
 */
export function DepthCameraPanel({ studio, selectedClip }: DepthCameraPanelProps) {
  const depthState = useDepthCameraState();
  const [open, setOpen] = useState(true);
  const [presetLoadState] = useState(() => loadDepthPresets());
  const [savedPresets, setSavedPresets] = useState<DepthCameraInlinePreset[]>(
    presetLoadState.presets,
  );
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetNoteDraft, setPresetNoteDraft] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [shareFormat, setShareFormat] = useState<DepthShareFormat>("markdown");
  const [duplicatePolicy, setDuplicatePolicy] = useState<DepthDuplicatePolicy>("skip");
  const [importJsonDraft, setImportJsonDraft] = useState("");
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(
    presetLoadState.recoveredFromCorruption
      ? {
          tone: "error",
          text: "保存済みのレシピが破損していたため、既定見本で復旧しました。",
        }
      : null,
  );
  const [historyState, setHistoryState] = useState<DepthHistoryState | null>(null);
  const [comparison, setComparison] = useState<DepthComparisonState>({
    slotA: null,
    slotB: null,
    activeSlot: null,
  });

  const timeline = studio.timeline;
  const activePlaneCount = useMemo(
    () => Object.values(depthState.clipPlanes).filter((p) => p.enabled).length,
    [depthState.clipPlanes],
  );
  const selectedPlane = selectedClip ? (depthState.clipPlanes[selectedClip.id] ?? null) : null;

  const evaluated = useMemo(
    () =>
      evaluateDepthCameraAtMs(
        depthState.camera,
        studio.playheadMs,
        depthState.clipPlanes,
        timeline?.width ?? 1280,
        timeline?.height ?? 720,
      ),
    [
      depthState.camera,
      depthState.clipPlanes,
      studio.playheadMs,
      timeline?.height,
      timeline?.width,
    ],
  );

  const safeFocusDistanceLabel = Number.isFinite(evaluated.focusDistance)
    ? evaluated.focusDistance.toFixed(1)
    : "—";
  const selectedDepthZ = selectedPlane?.depthZ;
  const hasFiniteSelectedDepth =
    typeof selectedDepthZ === "number" && Number.isFinite(selectedDepthZ);

  const currentSnapshot: DepthCameraInlineSnapshot = {
    enabled: depthState.camera.enabled,
    activePlaneCount,
    selectedClipLabel: selectedClip
      ? sanitizePublicDepthText(selectedClip.name || "選択中の素材", MAX_DEPTH_NAME_LENGTH)
      : "未選択",
    selectedPlaneEnabled: Boolean(selectedPlane?.enabled),
    selectedRole: hasFiniteSelectedDepth ? resolveDepthRoleFromZ(selectedDepthZ) : "custom",
    selectedDepthZ: hasFiniteSelectedDepth ? selectedDepthZ : null,
    focusDistance: Number.isFinite(evaluated.focusDistance) ? evaluated.focusDistance : null,
  };

  const pushNextSnapshot = (nextPatch: Partial<DepthCameraInlineSnapshot>) => {
    const nextSnap: DepthCameraInlineSnapshot = {
      ...currentSnapshot,
      ...nextPatch,
    };
    setHistoryState((prev) =>
      pushDepthHistory(prev ?? createDepthHistory(currentSnapshot), nextSnap),
    );
  };

  const applySnapshot = (
    snap: Pick<DepthCameraInlineSnapshot, "enabled" | "selectedPlaneEnabled" | "selectedDepthZ">,
    options?: { skipHistory?: boolean },
  ) => {
    depthCameraStoreActions.setEnabled(snap.enabled);
    if (selectedClip && snap.selectedPlaneEnabled && snap.selectedDepthZ !== null) {
      depthCameraStoreActions.setClipPlane(selectedClip.id, {
        enabled: true,
        depthZ: snap.selectedDepthZ,
      });
    }
    if (!options?.skipHistory) {
      pushNextSnapshot({
        enabled: snap.enabled,
        selectedPlaneEnabled: selectedClip
          ? snap.selectedPlaneEnabled
          : currentSnapshot.selectedPlaneEnabled,
        selectedDepthZ: selectedClip ? snap.selectedDepthZ : currentSnapshot.selectedDepthZ,
      });
    }
  };

  const handleSavePreset = () => {
    const created = createCustomDepthPreset({
      name: presetNameDraft,
      note: presetNoteDraft,
      snapshot: currentSnapshot,
      existingPresets: savedPresets,
    });
    if (!created.ok || !created.preset) {
      setNotice({ tone: "error", text: created.error ?? "保存できませんでした。" });
      return;
    }
    const next = [...savedPresets, created.preset];
    setSavedPresets(next);
    saveDepthPresets(next);
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setNotice({ tone: "ok", text: `「${created.preset.name}」を保存しました` });
  };

  const handleApplyPreset = (preset: DepthCameraInlinePreset) => {
    applySnapshot({
      enabled: preset.enabled,
      selectedPlaneEnabled: preset.enabled,
      selectedDepthZ: preset.depthZ,
    });
    setNotice({ tone: "ok", text: `「${preset.name}」を適用しました` });
  };

  const handleToggleFavorite = (presetId: string) => {
    const next = toggleDepthFavorite(savedPresets, presetId);
    setSavedPresets(next);
    saveDepthPresets(next);
  };

  const handleDeletePreset = (presetId: string) => {
    const target = savedPresets.find((p) => p.id === presetId);
    const res = deleteDepthPreset(savedPresets, presetId);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "削除できません。" });
      return;
    }
    setSavedPresets(res.presets);
    saveDepthPresets(res.presets);
    setNotice({
      tone: "ok",
      text: target ? `「${target.name}」を削除しました` : "レシピを削除しました",
    });
  };

  const handleUndo = () => {
    if (!historyState) return;
    const res = undoDepthHistory(historyState);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applySnapshot(res.snapshot, { skipHistory: true });
    setNotice({
      tone: "ok",
      text: `履歴を戻しました (${res.history.index + 1}/${res.history.entries.length})`,
    });
  };

  const handleRedo = () => {
    if (!historyState) return;
    const res = redoDepthHistory(historyState);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applySnapshot(res.snapshot, { skipHistory: true });
    setNotice({
      tone: "ok",
      text: `履歴をやり直しました (${res.history.index + 1}/${res.history.entries.length})`,
    });
  };

  const handleSlotAction = (slot: "A" | "B") => {
    const existing = slot === "A" ? comparison.slotA : comparison.slotB;
    if (!existing) {
      setComparison((prev) => ({
        ...prev,
        [slot === "A" ? "slotA" : "slotB"]: currentSnapshot,
        activeSlot: slot,
      }));
      setNotice({ tone: "ok", text: `${slot}案に現在の奥行き設定を記録しました` });
      return;
    }
    setComparison((prev) => ({ ...prev, activeSlot: slot }));
    applySnapshot(existing);
    setNotice({ tone: "ok", text: `${slot}案へ切り替えました` });
  };

  const handleOverwriteSlot = (slot: "A" | "B") => {
    setComparison((prev) => ({
      ...prev,
      [slot === "A" ? "slotA" : "slotB"]: currentSnapshot,
      activeSlot: slot,
    }));
    setNotice({ tone: "ok", text: `${slot}案を更新しました` });
  };

  const activeHistory = historyState ?? createDepthHistory(currentSnapshot);
  const canUndo = historyState !== null && historyState.index > 0;
  const canRedo = historyState !== null && historyState.index < historyState.entries.length - 1;
  const diffResult = computeDepthSnapshotDiff(comparison.slotA, comparison.slotB);
  const filteredPresets = filterDepthPresets(savedPresets, presetSearch);

  const exportResult =
    shareFormat === "markdown"
      ? exportDepthMarkdown(currentSnapshot, savedPresets)
      : shareFormat === "csv"
        ? exportDepthCsv(currentSnapshot, savedPresets)
        : exportDepthJson(savedPresets);

  const handleCopyExport = async () => {
    if (!exportResult.ok) {
      setNotice({ tone: "error", text: exportResult.error ?? "コピー対象がありません。" });
      return;
    }
    try {
      await navigator.clipboard.writeText(exportResult.content);
      setCopiedFlag(true);
      setNotice({ tone: "ok", text: `${shareFormat.toUpperCase()} をコピーしました` });
      window.setTimeout(() => setCopiedFlag(false), 1500);
    } catch {
      setNotice({ tone: "error", text: "クリップボードへコピーできませんでした。" });
    }
  };

  const handleDownloadExport = () => {
    if (!exportResult.ok) {
      setNotice({ tone: "error", text: exportResult.error ?? "書き出し対象がありません。" });
      return;
    }
    const ext = shareFormat === "markdown" ? "md" : shareFormat === "csv" ? "csv" : "json";
    const mime =
      shareFormat === "markdown"
        ? "text/markdown;charset=utf-8"
        : shareFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "application/json;charset=utf-8";
    const blob = new Blob([exportResult.content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `depth-camera-design.${ext}`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice({ tone: "ok", text: `配置設計表を書き出しました (.${ext})` });
  };

  const handleImportJson = () => {
    const res = importDepthJson(importJsonDraft, savedPresets, duplicatePolicy);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    setSavedPresets(res.presets);
    saveDepthPresets(res.presets);
    setImportJsonDraft("");
    setNotice({ tone: "ok", text: res.message });
  };

  return (
    <section
      data-testid="pro-depth-camera-section"
      className="border-b border-[var(--border-default)]"
    >
      <button
        type="button"
        data-testid="depth-camera-section-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
          )}
          <Camera className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">多層カメラ・ピント移動</span>
        </span>
        <span
          data-testid="depth-camera-status-badge"
          className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
            depthState.camera.enabled
              ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
          }`}
        >
          {depthState.camera.enabled ? `有効 · ${activePlaneCount} 層` : "平面"}
        </span>
      </button>

      {open && (
        <div className="space-y-2 bg-[var(--bg-panel)] px-2.5 py-2.5 text-[10.5px]">
          {/* Compact History + A/B Comparison + Drawer Toggles */}
          <div
            data-testid="depth-camera-ops-bar"
            className="flex flex-wrap items-center justify-between gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px]"
          >
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="depth-camera-undo-btn"
                aria-label="奥行き変更を戻す"
                disabled={!canUndo}
                onClick={handleUndo}
                title={`戻す (${activeHistory.index + 1}/${activeHistory.entries.length})`}
                className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-2.5 w-2.5" />
                <span>戻す</span>
              </button>
              <button
                type="button"
                data-testid="depth-camera-redo-btn"
                aria-label="奥行き変更をやり直し"
                disabled={!canRedo}
                onClick={handleRedo}
                title={`やり直し (${activeHistory.index + 1}/${activeHistory.entries.length})`}
                className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-2.5 w-2.5" />
                <span>やり直し</span>
              </button>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="depth-camera-recipes-toggle"
                aria-expanded={recipesOpen}
                onClick={() => {
                  setRecipesOpen((prev) => !prev);
                  setShareOpen(false);
                }}
                className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                  recipesOpen
                    ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Bookmark className="h-2.5 w-2.5" />
                <span>レシピ</span>
              </button>
              <button
                type="button"
                data-testid="depth-camera-share-toggle"
                aria-expanded={shareOpen}
                onClick={() => {
                  setShareOpen((prev) => !prev);
                  setRecipesOpen(false);
                }}
                className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                  shareOpen
                    ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-2.5 w-2.5" />
                <span>共有</span>
              </button>
            </div>
          </div>

          {/* A/B Depth Comparison Strip */}
          <div
            data-testid="depth-camera-ab-bar"
            className="grid grid-cols-[1fr_1fr_auto] items-center gap-1 text-[10px]"
          >
            <button
              type="button"
              data-testid="depth-camera-slot-a-btn"
              onClick={() => handleSlotAction("A")}
              onContextMenu={(e) => {
                e.preventDefault();
                handleOverwriteSlot("A");
              }}
              title="A案に現在の奥行き設定を記録／切替（右クリックで上書き）"
              className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                comparison.activeSlot === "A"
                  ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              A案{comparison.slotA ? "●" : ""}
            </button>
            <button
              type="button"
              data-testid="depth-camera-slot-b-btn"
              onClick={() => handleSlotAction("B")}
              onContextMenu={(e) => {
                e.preventDefault();
                handleOverwriteSlot("B");
              }}
              title="B案に現在の奥行き設定を記録／切替（右クリックで上書き）"
              className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                comparison.activeSlot === "B"
                  ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              B案{comparison.slotB ? "●" : ""}
            </button>
            <span
              data-testid="depth-camera-diff-badge"
              title={
                diffResult.details.length > 0
                  ? diffResult.details.join(" / ")
                  : "A案とB案を記録すると差分項目数を表示します"
              }
              className={`inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 font-timecode text-[10px] ${
                diffResult.count > 0
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              差分 {diffResult.count}
            </span>
          </div>

          {notice && (
            <div
              role={notice.tone === "error" ? "alert" : "status"}
              data-testid="depth-camera-notice"
              className={`flex items-center justify-between gap-1 rounded-[3px] border px-2 py-1 text-[10px] ${
                notice.tone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              }`}
            >
              <span className="min-w-0 truncate">{notice.text}</span>
              <button
                type="button"
                aria-label="通知を閉じる"
                onClick={() => setNotice(null)}
                className="shrink-0 rounded-[2px] border border-transparent p-0.5 hover:bg-[var(--bg-hover)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </div>
          )}

          {/* Collapsible Recipes Drawer */}
          {recipesOpen && (
            <div
              data-testid="depth-camera-recipes-drawer"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[10px]"
            >
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  data-testid="depth-camera-preset-name-input"
                  aria-label="保存する奥行きレシピ名"
                  maxLength={MAX_DEPTH_NAME_LENGTH}
                  placeholder="レシピ名 (例: 対談ボケ)"
                  value={presetNameDraft}
                  onChange={(e) => setPresetNameDraft(e.target.value)}
                  className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="depth-camera-preset-save-btn"
                  onClick={handleSavePreset}
                  className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                >
                  保存
                </button>
              </div>
              <input
                type="text"
                data-testid="depth-camera-preset-note-input"
                aria-label="奥行きレシピのメモ"
                maxLength={MAX_DEPTH_NOTE_LENGTH}
                placeholder="メモ（任意: ボケ狙いや用途）"
                value={presetNoteDraft}
                onChange={(e) => setPresetNoteDraft(e.target.value)}
                className="h-[20px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <div className="flex items-center gap-1">
                <div className="relative flex min-w-0 flex-1 items-center">
                  <Search className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    data-testid="depth-camera-preset-search-input"
                    aria-label="奥行きレシピを検索"
                    placeholder="レシピを検索"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    className="h-[20px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-5 pr-5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                  {presetSearch && (
                    <button
                      type="button"
                      aria-label="検索をクリア"
                      onClick={() => setPresetSearch("")}
                      className="absolute right-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
                <span
                  data-testid="depth-camera-preset-count"
                  className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]"
                >
                  表示 {filteredPresets.length} / {savedPresets.length} 件
                </span>
              </div>
              <div className="max-h-[168px] space-y-1 overflow-y-auto pr-0.5">
                {filteredPresets.length === 0 ? (
                  <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-center text-[10px] text-[var(--text-secondary)]">
                    該当するレシピはありません
                  </div>
                ) : (
                  filteredPresets.map((preset) => (
                    <div
                      key={preset.id}
                      data-testid={`depth-camera-preset-item-${preset.id}`}
                      className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
                    >
                      <button
                        type="button"
                        aria-label={`${preset.name}をお気に入り${preset.favorite ? "解除" : "登録"}`}
                        aria-pressed={preset.favorite}
                        onClick={() => handleToggleFavorite(preset.id)}
                        className={`shrink-0 rounded-[2px] border border-transparent p-0.5 hover:bg-[var(--bg-hover)] ${
                          preset.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        <Star
                          className="h-3 w-3"
                          fill={preset.favorite ? "currentColor" : "none"}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApplyPreset(preset)}
                        title={preset.note || preset.name}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                          <span className="truncate">{preset.name}</span>
                          <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                            {preset.builtIn ? "既定" : formatDepthRoleKeyJa(preset.role)}
                          </span>
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {preset.enabled ? `有効 · Z=${preset.depthZ.toFixed(1)}` : "平面"}
                          {preset.note ? ` · ${preset.note}` : ""}
                        </div>
                      </button>
                      {!preset.builtIn && (
                        <button
                          type="button"
                          data-testid={`depth-camera-preset-delete-${preset.id}`}
                          aria-label={`${preset.name}を削除`}
                          onClick={() => handleDeletePreset(preset.id)}
                          className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* Collapsible 3-Format Share & Import Drawer */}
          {shareOpen && (
            <div
              data-testid="depth-camera-share-drawer"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 text-[10px]"
            >
              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    ["markdown", "Markdown"],
                    ["csv", "CSV"],
                    ["json", "JSON"],
                  ] as const
                ).map(([fmt, label]) => (
                  <button
                    key={fmt}
                    type="button"
                    data-testid={`depth-camera-share-tab-${fmt}`}
                    onClick={() => setShareFormat(fmt)}
                    className={`h-[20px] rounded-[2px] border text-[10px] font-medium ${
                      shareFormat === fmt
                        ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {exportResult.ok ? (
                <textarea
                  readOnly
                  aria-label="書き出しプレビュー"
                  data-testid="depth-camera-share-preview"
                  value={exportResult.content}
                  className="h-[74px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none"
                />
              ) : (
                <div
                  data-testid="depth-camera-share-empty-guard"
                  className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
                >
                  {exportResult.error}
                </div>
              )}
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="depth-camera-share-copy-btn"
                  onClick={() => void handleCopyExport()}
                  className="inline-flex h-[20px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {copiedFlag ? (
                    <Check className="h-2.5 w-2.5" />
                  ) : (
                    <Copy className="h-2.5 w-2.5" />
                  )}
                  <span>{copiedFlag ? "コピー済" : "コピー"}</span>
                </button>
                <button
                  type="button"
                  data-testid="depth-camera-share-download-btn"
                  onClick={handleDownloadExport}
                  className="inline-flex h-[20px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-2.5 w-2.5" />
                  <span>書出</span>
                </button>
              </div>
              <div
                data-testid="depth-camera-duplicate-policy-row"
                className="flex items-center gap-1.5"
              >
                <label
                  htmlFor="depth-camera-dup-policy"
                  className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                >
                  重複時
                </label>
                <select
                  id="depth-camera-dup-policy"
                  data-testid="depth-camera-duplicate-policy-select"
                  value={duplicatePolicy}
                  onChange={(e) => setDuplicatePolicy(e.target.value as DepthDuplicatePolicy)}
                  className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
              </div>
              <textarea
                data-testid="depth-camera-import-textarea"
                aria-label="取り込むJSONパック"
                placeholder="取り込む奥行きレシピ JSON パックを貼り付け"
                value={importJsonDraft}
                onChange={(e) => setImportJsonDraft(e.target.value)}
                className="h-[46px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                data-testid="depth-camera-import-btn"
                onClick={handleImportJson}
                className="inline-flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-2.5 w-2.5" />
                <span>取込実行</span>
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <label className="flex min-w-0 cursor-pointer items-center gap-1.5 font-medium text-[var(--text-primary)]">
              <input
                type="checkbox"
                data-testid="depth-camera-enable-checkbox"
                checked={depthState.camera.enabled}
                onChange={(e) => {
                  pushNextSnapshot({ enabled: e.target.checked });
                  depthCameraStoreActions.setEnabled(e.target.checked);
                }}
              />
              <span className="truncate">多層カメラを有効にする</span>
            </label>
            <span className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-secondary)] tabular-nums">
              <Focus className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
              <span>距離 {safeFocusDistanceLabel}</span>
            </span>
          </div>

          {selectedClip ? (
            <div className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="min-w-0 truncate font-medium text-[var(--text-primary)]">
                  {selectedClip.name.trim() || "選択中の素材"}
                </span>
                <span className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                  {selectedPlane?.enabled && hasFiniteSelectedDepth
                    ? `${formatDepthRoleLabel(selectedDepthZ)} (Z=${selectedDepthZ.toFixed(1)})`
                    : selectedPlane?.enabled
                      ? "奥行き未定"
                      : "平面合成"}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {DEPTH_PLANE_ROLE_PRESETS.map((preset) => {
                  const isActive =
                    Boolean(selectedPlane?.enabled) &&
                    hasFiniteSelectedDepth &&
                    Math.abs(selectedDepthZ - preset.depthZ) < 0.05;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`depth-quick-${preset.id}`}
                      aria-pressed={isActive}
                      onClick={() => {
                        if (isActive && depthState.camera.enabled) {
                          return;
                        }
                        pushNextSnapshot({
                          enabled: true,
                          selectedPlaneEnabled: true,
                          selectedDepthZ: preset.depthZ,
                        });
                        depthCameraStoreActions.setClipPlane(selectedClip.id, {
                          enabled: true,
                          depthZ: preset.depthZ,
                        });
                        if (!depthState.camera.enabled) {
                          depthCameraStoreActions.setEnabled(true);
                        }
                      }}
                      className={`min-h-[26px] rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {preset.id === "foreground"
                        ? "前景"
                        : preset.id === "subject"
                          ? "人物"
                          : "背景"}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <p className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
              前景・人物・背景の各素材に奥行きを付け、1 台の視点とピントで撮影できます。
            </p>
          )}

          <button
            type="button"
            data-testid="depth-camera-open-studio-btn"
            onClick={() => depthCameraStoreActions.setStudioModalOpen(true)}
            className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 py-1.5 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
          >
            <Maximize2 className="h-3.5 w-3.5 shrink-0" />
            <span>広画面で多層カメラスタジオを開く</span>
          </button>
        </div>
      )}

      <DepthCameraStudioModal
        studio={studio}
        open={depthState.studioModalOpen}
        onClose={() => depthCameraStoreActions.setStudioModalOpen(false)}
      />

      <CinemaRackFocusStudioPanel
        projectId={studio.project?.id ?? null}
        clipId={selectedClip?.id ?? null}
        clipDurationSec={
          selectedClip && Number.isFinite(selectedClip.durationMs) && selectedClip.durationMs > 0
            ? selectedClip.durationMs / 1000
            : undefined
        }
      />
    </section>
  );
}
