import {
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FolderArchive,
  Link2,
  Redo2,
  Search,
  Settings2,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  computePortableSnapshotDiff,
  createCustomPortablePreset,
  createPortableHistory,
  deletePortablePreset,
  exportPortableCsv,
  exportPortableJson,
  exportPortableMarkdown,
  filterMissingItemsByPolicy,
  filterPortablePresets,
  formatUsageKindFilterLabel,
  importPortableJson,
  loadPortablePresets,
  MAX_PORTABLE_NAME_LENGTH,
  MAX_PORTABLE_NOTE_LENGTH,
  MAX_REL_FOLDER_LENGTH,
  type PortableAssetPolicyPreset,
  type PortableAssetPolicySnapshot,
  type PortableDuplicatePolicy,
  type PortablePolicyComparisonState,
  type PortablePolicyHistoryState,
  type PortableShareFormat,
  pushPortableHistory,
  redoPortableHistory,
  savePortablePresets,
  togglePortableFavorite,
  USAGE_KIND_FILTER_OPTIONS,
  type UsageKindFilter,
  undoPortableHistory,
  validateRelativeFolderRule,
} from "./portableAssetsPresetStore";
import {
  type PortableMissingAssetItem,
  portableAssetsActions,
  usePortableAssetsState,
} from "./portableAssetsStore";

export interface PortableAssetsModalProps {
  open: boolean;
  onClose: () => void;
  busy?: boolean;
}

const USAGE_KIND_LABEL_JA: Record<PortableMissingAssetItem["usages"][number]["kind"], string> = {
  layer: "レイヤー",
  media_asset: "素材プール",
  timeline_clip: "クリップ",
  audio_split_edit: "別音声",
};

export function PortableAssetsModal({ open, onClose, busy = false }: PortableAssetsModalProps) {
  const assets = usePortableAssetsState();
  const [draftTargetByKey, setDraftTargetByKey] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [presetLoadState] = useState(() => loadPortablePresets());
  const [presets, setPresets] = useState<PortableAssetPolicyPreset[]>(presetLoadState.presets);
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [usageKindFilter, setUsageKindFilter] = useState<UsageKindFilter>("all");
  const [relinkBaseFolder, setRelinkBaseFolder] = useState("archive/media");
  const [excludeUnused, setExcludeUnused] = useState(true);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetNoteDraft, setPresetNoteDraft] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [shareFormat, setShareFormat] = useState<PortableShareFormat>("markdown");
  const [duplicatePolicy, setDuplicatePolicy] = useState<PortableDuplicatePolicy>("skip");
  const [importJsonDraft, setImportJsonDraft] = useState("");
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [policyNotice, setPolicyNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(
    presetLoadState.recoveredFromCorruption
      ? {
          tone: "error",
          text: "保存済みの収集方針が破損していたため、既定方針で復旧しました。",
        }
      : null,
  );
  const [historyState, setHistoryState] = useState<PortablePolicyHistoryState | null>(null);
  const [comparison, setComparison] = useState<PortablePolicyComparisonState>({
    slotA: null,
    slotB: null,
    activeSlot: null,
  });

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const relinkingRef = useRef(false);
  const backdropMouseDownRef = useRef(false);

  const backdropGuardRef = useRef(
    createDualBackdropCloseGuard({
      isBusy: () => busyRef.current || relinkingRef.current,
      onClose: () => {
        if (!busyRef.current && !relinkingRef.current) onCloseRef.current();
      },
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    }),
  );

  useEffect(() => {
    const guard = backdropGuardRef.current;
    return () => {
      guard.reset();
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setFeedback(null);
      setDraftTargetByKey({});
      setPolicyNotice(null);
      setPresetNameDraft("");
      setPresetNoteDraft("");
      setPresetSearch("");
      setImportJsonDraft("");
      setPresetsOpen(false);
      setShareOpen(false);
      backdropGuardRef.current.reset();
      return;
    }
    return registerModalEscapeHandler(() => {
      if (busyRef.current || relinkingRef.current) return;
      if (blurFocusedTextEntryInModal(dialogRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  if (!open) return null;

  const activeMissing = assets.missingItems.filter((item) => item.relinkedTo === null);
  const visibleMissing = filterMissingItemsByPolicy(activeMissing, usageKindFilter);
  const restoredItems = assets.missingItems.filter((item) => item.relinkedTo !== null);

  const currentPolicy: PortableAssetPolicySnapshot = {
    usageKindFilter,
    relinkBaseFolder,
    excludeUnused,
    visibleMissingCount: visibleMissing.length,
    totalMissingCount: activeMissing.length,
  };

  const applyPolicyState = (
    next: Pick<
      PortableAssetPolicySnapshot,
      "usageKindFilter" | "relinkBaseFolder" | "excludeUnused"
    >,
    options?: { skipHistory?: boolean },
  ) => {
    const nextVisible = filterMissingItemsByPolicy(activeMissing, next.usageKindFilter);
    const nextSnap: PortableAssetPolicySnapshot = {
      ...next,
      visibleMissingCount: nextVisible.length,
      totalMissingCount: activeMissing.length,
    };
    setUsageKindFilter(next.usageKindFilter);
    setRelinkBaseFolder(next.relinkBaseFolder);
    setExcludeUnused(next.excludeUnused);
    if (!options?.skipHistory) {
      setHistoryState((prev) =>
        pushPortableHistory(prev ?? createPortableHistory(currentPolicy), nextSnap),
      );
    }
  };

  const handleSavePreset = () => {
    const created = createCustomPortablePreset({
      name: presetNameDraft,
      note: presetNoteDraft,
      policy: currentPolicy,
      existingPresets: presets,
    });
    if (!created.ok || !created.preset) {
      setPolicyNotice({ tone: "error", text: created.error ?? "方針を保存できませんでした。" });
      return;
    }
    const next = [...presets, created.preset];
    setPresets(next);
    savePortablePresets(next);
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setPolicyNotice({ tone: "ok", text: `「${created.preset.name}」を保存しました` });
  };

  const handleApplyPreset = (preset: PortableAssetPolicyPreset) => {
    applyPolicyState({
      usageKindFilter: preset.usageKindFilter,
      relinkBaseFolder: preset.relinkBaseFolder,
      excludeUnused: preset.excludeUnused,
    });
    setPolicyNotice({ tone: "ok", text: `「${preset.name}」を適用しました` });
  };

  const handleToggleFavorite = (presetId: string) => {
    const next = togglePortableFavorite(presets, presetId);
    setPresets(next);
    savePortablePresets(next);
  };

  const handleDeletePreset = (presetId: string) => {
    const target = presets.find((p) => p.id === presetId);
    const res = deletePortablePreset(presets, presetId);
    if (!res.ok) {
      setPolicyNotice({ tone: "error", text: res.error ?? "削除できません。" });
      return;
    }
    setPresets(res.presets);
    savePortablePresets(res.presets);
    setPolicyNotice({
      tone: "ok",
      text: target ? `「${target.name}」を削除しました` : "収集方針を削除しました",
    });
  };

  const handleUndo = () => {
    if (!historyState) return;
    const res = undoPortableHistory(historyState);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applyPolicyState(res.snapshot, { skipHistory: true });
    setPolicyNotice({
      tone: "ok",
      text: `方針履歴を戻しました (${res.history.index + 1}/${res.history.entries.length})`,
    });
  };

  const handleRedo = () => {
    if (!historyState) return;
    const res = redoPortableHistory(historyState);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    applyPolicyState(res.snapshot, { skipHistory: true });
    setPolicyNotice({
      tone: "ok",
      text: `方針履歴をやり直しました (${res.history.index + 1}/${res.history.entries.length})`,
    });
  };

  const handleSlotAction = (slot: "A" | "B") => {
    const existing = slot === "A" ? comparison.slotA : comparison.slotB;
    if (!existing) {
      setComparison((prev) => ({
        ...prev,
        [slot === "A" ? "slotA" : "slotB"]: currentPolicy,
        activeSlot: slot,
      }));
      setPolicyNotice({ tone: "ok", text: `${slot}案に現在の収集方針を記録しました` });
      return;
    }
    setComparison((prev) => ({ ...prev, activeSlot: slot }));
    applyPolicyState(existing);
    setPolicyNotice({ tone: "ok", text: `${slot}案へ切り替えました` });
  };

  const handleOverwriteSlot = (slot: "A" | "B") => {
    setComparison((prev) => ({
      ...prev,
      [slot === "A" ? "slotA" : "slotB"]: currentPolicy,
      activeSlot: slot,
    }));
    setPolicyNotice({ tone: "ok", text: `${slot}案を更新しました` });
  };

  const handleFolderBlur = () => {
    const res = validateRelativeFolderRule(relinkBaseFolder);
    if (!res.ok) {
      setPolicyNotice({ tone: "error", text: res.error ?? "相対フォルダ規則が不正です。" });
      return;
    }
    if (res.value !== relinkBaseFolder) {
      applyPolicyState({ usageKindFilter, relinkBaseFolder: res.value, excludeUnused });
    }
  };

  const activeHistory = historyState ?? createPortableHistory(currentPolicy);
  const canUndo = historyState !== null && historyState.index > 0;
  const canRedo = historyState !== null && historyState.index < historyState.entries.length - 1;
  const diffResult = computePortableSnapshotDiff(comparison.slotA, comparison.slotB);
  const filteredPresets = filterPortablePresets(presets, presetSearch);

  const exportResult =
    shareFormat === "markdown"
      ? exportPortableMarkdown(currentPolicy, activeMissing, restoredItems, presets)
      : shareFormat === "csv"
        ? exportPortableCsv(currentPolicy, activeMissing, restoredItems, presets)
        : exportPortableJson(presets);

  const handleCopyExport = async () => {
    if (!exportResult.ok) {
      setPolicyNotice({ tone: "error", text: exportResult.error ?? "コピー対象がありません。" });
      return;
    }
    try {
      await navigator.clipboard.writeText(exportResult.content);
      setCopiedFlag(true);
      setPolicyNotice({ tone: "ok", text: `${shareFormat.toUpperCase()} をコピーしました` });
      window.setTimeout(() => setCopiedFlag(false), 1500);
    } catch {
      setPolicyNotice({ tone: "error", text: "クリップボードへコピーできませんでした。" });
    }
  };

  const handleDownloadExport = () => {
    if (!exportResult.ok) {
      setPolicyNotice({ tone: "error", text: exportResult.error ?? "書き出し対象がありません。" });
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
    a.download = `portable-assets-report.${ext}`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setPolicyNotice({ tone: "ok", text: `検品台帳を書き出しました (.${ext})` });
  };

  const handleImportJson = () => {
    const res = importPortableJson(importJsonDraft, presets, duplicatePolicy);
    if (!res.ok) {
      setPolicyNotice({ tone: "error", text: res.message });
      return;
    }
    setPresets(res.presets);
    savePortablePresets(res.presets);
    setImportJsonDraft("");
    setPolicyNotice({ tone: "ok", text: res.message });
  };

  const handleRelink = (item: PortableMissingAssetItem) => {
    if (busyRef.current || relinkingRef.current) return;
    relinkingRef.current = true;
    try {
      const candidate = draftTargetByKey[item.key] ?? "";
      const res = portableAssetsActions.relinkItem(item.key, candidate);
      if (!res.ok) {
        setFeedback(res.error ?? "つなぎ直しに失敗しました");
      } else {
        setFeedback(null);
        setDraftTargetByKey((prev) => {
          const next = { ...prev };
          delete next[item.key];
          return next;
        });
      }
    } finally {
      relinkingRef.current = false;
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="素材収集・不足確認"
      data-testid="portable-assets-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4"
      onPointerDown={(event) => {
        backdropGuardRef.current.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropGuardRef.current.pointerCancel(event.pointerId);
      }}
      onMouseDown={(event) => {
        const isBackdrop = event.target === event.currentTarget;
        backdropMouseDownRef.current =
          event.button === 0 && isBackdrop && !busyRef.current && !relinkingRef.current;
        backdropGuardRef.current.mouseDown({
          button: event.button,
          isBackdropTarget: isBackdrop,
        });
      }}
      onMouseUp={(event) => {
        backdropMouseDownRef.current = false;
        backdropGuardRef.current.mouseUp({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
    >
      <div
        ref={dialogRef}
        className="flex max-h-[88vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-4 py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <FolderArchive className="h-4 w-4 text-[var(--accent-focus)]" />
            <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
              素材収集・不足確認
            </h2>
            {activeMissing.length > 0 ? (
              <span
                data-testid="portable-assets-missing-badge"
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums text-[var(--btn-danger-fg)]"
              >
                <AlertTriangle className="h-3 w-3" />
                <span>不足 {activeMissing.length} 件</span>
              </span>
            ) : (
              <span
                data-testid="portable-assets-ok-badge"
                className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--text-primary)]"
              >
                <CheckCircle2 className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>不足 0 件</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              data-testid="portable-policy-toggle"
              aria-expanded={presetsOpen}
              onClick={() => {
                setPresetsOpen((prev) => !prev);
                setShareOpen(false);
              }}
              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10.5px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                presetsOpen
                  ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Bookmark className="h-3 w-3" />
              <span>収集方針</span>
            </button>
            <button
              type="button"
              disabled={busy}
              data-testid="portable-share-toggle"
              aria-expanded={shareOpen}
              onClick={() => {
                setShareOpen((prev) => !prev);
                setPresetsOpen(false);
              }}
              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10.5px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                shareOpen
                  ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Share2 className="h-3 w-3" />
              <span>台帳共有</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!busy && !relinkingRef.current) onClose();
              }}
              aria-label="閉じる"
              data-testid="portable-assets-close-btn"
              className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Compact Policy History + A/B Comparison Bar */}
        <div
          data-testid="portable-policy-ops-bar"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-1.5 text-[10px]"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="portable-undo-btn"
              aria-label="収集方針の変更を戻す"
              disabled={busy || !canUndo}
              onClick={handleUndo}
              title={`戻す (${activeHistory.index + 1}/${activeHistory.entries.length})`}
              className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="portable-redo-btn"
              aria-label="収集方針の変更をやり直し"
              disabled={busy || !canRedo}
              onClick={handleRedo}
              title={`やり直し (${activeHistory.index + 1}/${activeHistory.entries.length})`}
              className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
              <span>やり直し</span>
            </button>
            <span className="ml-1 whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]">
              履歴 {activeHistory.index + 1}/{activeHistory.entries.length}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={busy}
              data-testid="portable-slot-a-btn"
              onClick={() => handleSlotAction("A")}
              onContextMenu={(e) => {
                e.preventDefault();
                handleOverwriteSlot("A");
              }}
              title="A案に現在の収集方針を記録／切替（右クリックで上書き）"
              className={`h-[22px] whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                comparison.activeSlot === "A"
                  ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              A案{comparison.slotA ? "●" : ""}
            </button>
            <button
              type="button"
              disabled={busy}
              data-testid="portable-slot-b-btn"
              onClick={() => handleSlotAction("B")}
              onContextMenu={(e) => {
                e.preventDefault();
                handleOverwriteSlot("B");
              }}
              title="B案に現在の収集方針を記録／切替（右クリックで上書き）"
              className={`h-[22px] whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                comparison.activeSlot === "B"
                  ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              B案{comparison.slotB ? "●" : ""}
            </button>
            <span
              data-testid="portable-diff-badge"
              title={
                diffResult.details.length > 0
                  ? diffResult.details.join(" / ")
                  : "A案とB案を記録すると差分項目数を表示します"
              }
              className={`inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border px-2 font-timecode text-[10px] ${
                diffResult.count > 0
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              差分 {diffResult.count}
            </span>
          </div>
        </div>

        {/* Body */}
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 text-[11.5px]">
          <div
            data-testid="portable-assets-status"
            className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 text-[var(--text-secondary)]"
          >
            {assets.statusMessage}
          </div>

          {feedback && (
            <div
              role="alert"
              data-testid="portable-assets-alert"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-3 py-2 text-[var(--btn-danger-fg)]"
            >
              {feedback}
            </div>
          )}

          {/* Collection Summary */}
          {assets.lastSummary && (
            <section
              data-testid="portable-assets-summary"
              className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3"
            >
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">収集結果</div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">複写</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {assets.lastSummary.copiedCount}
                  </div>
                </div>
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">再利用</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {assets.lastSummary.reusedCount}
                  </div>
                </div>
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">同名別名</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {assets.lastSummary.renamedCollisionCount}
                  </div>
                </div>
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--text-secondary)]">不足</div>
                  <div className="text-[14px] font-semibold tabular-nums text-[var(--text-primary)]">
                    {activeMissing.length}
                  </div>
                </div>
              </div>

              {(assets.lastSummary.manifestIncluded ||
                assets.lastSummary.adoptedVersions.length > 0 ||
                assets.lastSummary.cutOverrideLabels.length > 0) && (
                <div
                  data-testid="portable-assets-settings-summary"
                  className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2 text-[10.5px] text-[var(--text-secondary)]"
                >
                  <Settings2 className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                  <span className="font-medium text-[var(--text-primary)]">同梱した設定情報:</span>
                  {assets.lastSummary.adoptedVersions.map((ver) => (
                    <span
                      key={ver}
                      className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    >
                      採用版 {ver}
                    </span>
                  ))}
                  {assets.lastSummary.cutOverrideLabels.map((label) => (
                    <span
                      key={label}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                    >
                      例外: {label}
                    </span>
                  ))}
                </div>
              )}
            </section>
          )}

          {policyNotice && (
            <div
              role={policyNotice.tone === "error" ? "alert" : "status"}
              data-testid="portable-policy-notice"
              className={`flex items-center justify-between gap-2 rounded-[3px] border px-3 py-1.5 text-[10.5px] ${
                policyNotice.tone === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
              }`}
            >
              <span className="min-w-0 truncate">{policyNotice.text}</span>
              <button
                type="button"
                aria-label="方針通知を閉じる"
                onClick={() => setPolicyNotice(null)}
                className="shrink-0 rounded-[2px] border border-transparent p-0.5 hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {/* Collapsible Collection Policy Presets Drawer */}
          {presetsOpen && (
            <section
              data-testid="portable-policy-drawer"
              className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[10.5px]"
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] text-[var(--text-secondary)]">
                    再リンク先の相対フォルダ規則
                  </span>
                  <input
                    type="text"
                    disabled={busy}
                    data-testid="portable-rel-folder-input"
                    maxLength={MAX_REL_FOLDER_LENGTH}
                    value={relinkBaseFolder}
                    onChange={(e) => setRelinkBaseFolder(e.target.value)}
                    onBlur={handleFolderBlur}
                    placeholder="例: archive/media"
                    className="h-[26px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
                <div className="flex items-end gap-2">
                  <label className="inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 text-[10.5px] text-[var(--text-primary)]">
                    <input
                      type="checkbox"
                      disabled={busy}
                      data-testid="portable-exclude-unused-checkbox"
                      checked={excludeUnused}
                      onChange={(e) =>
                        applyPolicyState({
                          usageKindFilter,
                          relinkBaseFolder,
                          excludeUnused: e.target.checked,
                        })
                      }
                    />
                    <span>未使用素材を除外する</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                <input
                  type="text"
                  disabled={busy}
                  data-testid="portable-preset-name-input"
                  aria-label="保存する収集方針名"
                  maxLength={MAX_PORTABLE_NAME_LENGTH}
                  placeholder="方針名 (例: 外部編集パッケージ)"
                  value={presetNameDraft}
                  onChange={(e) => setPresetNameDraft(e.target.value)}
                  className="h-[26px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <input
                  type="text"
                  disabled={busy}
                  data-testid="portable-preset-note-input"
                  aria-label="収集方針のメモ"
                  maxLength={MAX_PORTABLE_NOTE_LENGTH}
                  placeholder="メモ（任意: 引き渡し規則など）"
                  value={presetNoteDraft}
                  onChange={(e) => setPresetNoteDraft(e.target.value)}
                  className="h-[26px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  disabled={busy}
                  data-testid="portable-preset-save-btn"
                  onClick={handleSavePreset}
                  className="h-[26px] shrink-0 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-3 text-[10.5px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  方針を保存
                </button>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative flex min-w-0 flex-1 items-center">
                  <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    data-testid="portable-preset-search-input"
                    aria-label="収集方針を検索"
                    placeholder="方針を検索（名前・メモ・フォルダ規則）"
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-6 text-[10.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                  {presetSearch && (
                    <button
                      type="button"
                      aria-label="検索をクリア"
                      onClick={() => setPresetSearch("")}
                      className="absolute right-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
                <span
                  data-testid="portable-preset-count"
                  className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]"
                >
                  表示 {filteredPresets.length} / {presets.length} 件
                </span>
              </div>

              <div className="grid max-h-[168px] grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                {filteredPresets.length === 0 ? (
                  <div className="col-span-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-2 text-center text-[10.5px] text-[var(--text-secondary)]">
                    該当する収集方針はありません
                  </div>
                ) : (
                  filteredPresets.map((preset) => (
                    <div
                      key={preset.id}
                      data-testid={`portable-preset-item-${preset.id}`}
                      className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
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
                        disabled={busy}
                        onClick={() => handleApplyPreset(preset)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1 truncate text-[10.5px] font-medium text-[var(--text-primary)]">
                          <span className="truncate">{preset.name}</span>
                          <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                            {preset.builtIn ? "既定" : preset.category}
                          </span>
                        </div>
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {formatUsageKindFilterLabel(preset.usageKindFilter)} ·{" "}
                          {preset.relinkBaseFolder || "相対指定なし"}
                          {preset.excludeUnused ? " · 未使用除外" : ""}
                        </div>
                      </button>
                      {!preset.builtIn && (
                        <button
                          type="button"
                          disabled={busy}
                          data-testid={`portable-preset-delete-${preset.id}`}
                          aria-label={`${preset.name}を削除`}
                          onClick={() => handleDeletePreset(preset.id)}
                          className="shrink-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-1 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {/* Collapsible 3-Format Safe Audit Ledger & Policy Pack Drawer */}
          {shareOpen && (
            <section
              data-testid="portable-share-drawer"
              className="flex flex-col gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-3 text-[10.5px]"
            >
              <div className="grid grid-cols-3 gap-1.5">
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
                    data-testid={`portable-share-tab-${fmt}`}
                    onClick={() => setShareFormat(fmt)}
                    className={`h-[24px] rounded-[2px] border text-[10.5px] font-medium ${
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
                  data-testid="portable-share-preview"
                  value={exportResult.content}
                  className="h-[88px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-timecode text-[10px] text-[var(--text-primary)] outline-none"
                />
              ) : (
                <div
                  data-testid="portable-share-empty-guard"
                  className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-2 text-[10.5px] text-[var(--btn-danger-fg)]"
                >
                  {exportResult.error}
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="portable-share-copy-btn"
                  onClick={() => void handleCopyExport()}
                  className="inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {copiedFlag ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{copiedFlag ? "コピー済" : "コピー"}</span>
                </button>
                <button
                  type="button"
                  data-testid="portable-share-download-btn"
                  onClick={handleDownloadExport}
                  className="inline-flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10.5px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3" />
                  <span>書出</span>
                </button>
              </div>

              <div
                data-testid="portable-duplicate-policy-row"
                className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2"
              >
                <label
                  htmlFor="portable-dup-policy"
                  className="shrink-0 whitespace-nowrap text-[10.5px] text-[var(--text-secondary)]"
                >
                  重複時
                </label>
                <select
                  id="portable-dup-policy"
                  data-testid="portable-duplicate-policy-select"
                  value={duplicatePolicy}
                  onChange={(e) => setDuplicatePolicy(e.target.value as PortableDuplicatePolicy)}
                  className="h-[24px] min-w-[140px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[10.5px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
              </div>

              <textarea
                data-testid="portable-import-textarea"
                aria-label="取り込むJSONパック"
                placeholder="取り込む収集方針 JSON パックを貼り付け"
                value={importJsonDraft}
                onChange={(e) => setImportJsonDraft(e.target.value)}
                className="h-[52px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                disabled={busy}
                data-testid="portable-import-btn"
                onClick={handleImportJson}
                className="inline-flex h-[26px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[10.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Upload className="h-3 w-3" />
                <span>取込実行</span>
              </button>
            </section>
          )}

          {/* Missing Assets List */}
          <section className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                場面別の不足素材（再リンクで全使用箇所を一括復旧）
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {USAGE_KIND_FILTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={busy}
                    data-testid={`portable-kind-filter-${opt.value}`}
                    aria-pressed={usageKindFilter === opt.value}
                    onClick={() =>
                      applyPolicyState({
                        usageKindFilter: opt.value,
                        relinkBaseFolder,
                        excludeUnused,
                      })
                    }
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      usageKindFilter === opt.value
                        ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {visibleMissing.length === 0 ? (
              <div className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-3 text-[var(--text-secondary)]">
                {activeMissing.length === 0
                  ? "現在、本編およびまとめた場面のすべてで不足している素材はありません。"
                  : "選択中の使用箇所種別に該当する不足素材はありません。"}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {visibleMissing.map((item) => (
                  <article
                    key={item.key}
                    data-testid="portable-missing-card"
                    className="flex flex-col gap-2 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--bg-surface)] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 text-[var(--btn-danger-fg)]" />
                        <span className="font-semibold text-[var(--text-primary)]">
                          {item.displayName}
                        </span>
                        <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--btn-danger-fg)]">
                          {item.usages.length} 箇所で使用中
                        </span>
                      </div>
                    </div>

                    <ul className="flex flex-col gap-1 pl-1 text-[10.5px] text-[var(--text-secondary)]">
                      {item.usages.map((u) => (
                        <li
                          key={`${item.key}-${u.kind}-${u.sceneName ?? "main"}-${u.name}`}
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]">
                            {u.sceneName ? `場面: ${u.sceneName}` : "本編タイムライン"}
                          </span>
                          <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                            {USAGE_KIND_LABEL_JA[u.kind]}
                          </span>
                          <span className="text-[var(--text-primary)]">{u.name}</span>
                        </li>
                      ))}
                    </ul>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <input
                        type="text"
                        disabled={busy}
                        value={draftTargetByKey[item.key] ?? ""}
                        onKeyDown={(e) => {
                          if (isImeComposingKeyEvent(e)) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleRelink(item);
                          }
                        }}
                        onChange={(e) =>
                          setDraftTargetByKey((prev) => ({
                            ...prev,
                            [item.key]: e.target.value,
                          }))
                        }
                        placeholder="正しい素材ファイル名または場所を入力"
                        aria-label={`${item.displayName} のつなぎ直し先`}
                        data-testid="portable-relink-input"
                        className="w-full min-w-0 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 sm:min-w-[200px] sm:flex-1"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        data-testid="portable-relink-btn"
                        onClick={() => handleRelink(item)}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        <span>一括でつなぎ直す</span>
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Restored Assets */}
          {restoredItems.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                復旧済みの素材
              </div>
              {restoredItems.map((item) => (
                <div
                  key={item.key}
                  data-testid="portable-restored-row"
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 py-1.5 text-[10.5px]"
                >
                  <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
                    <span>{item.displayName}</span>
                    <span className="text-[var(--text-secondary)]">
                      （{item.usages.length} 箇所すべて復旧）
                    </span>
                  </span>
                  <span className="text-[var(--text-secondary)]">先: {item.relinkedTo}</span>
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
