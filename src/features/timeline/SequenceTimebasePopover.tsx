import {
  AlertTriangle,
  Bookmark,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Redo2,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  computeSequenceTimebaseSummary,
  type RationalFpsPreset,
  rationalFpsEquals,
  supportsDropFrame,
} from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";
import {
  computeTimebaseSnapshotDiff,
  createCustomTimebasePreset,
  createTimebaseHistory,
  deleteTimebasePreset,
  exportTimebaseCsv,
  exportTimebaseJson,
  exportTimebaseMarkdown,
  filterTimebasePresets,
  getSupportedRationalPresets,
  importTimebaseJson,
  loadTimebasePresets,
  MAX_TIMEBASE_NAME_LENGTH,
  MAX_TIMEBASE_NOTE_LENGTH,
  pushTimebaseHistory,
  redoTimebaseHistory,
  resolveDeliveryRateKey,
  type SequenceTimebasePreset,
  type SequenceTimebaseSnapshot,
  sanitizePublicTimebaseText,
  saveTimebasePresets,
  type TimebaseComparisonState,
  type TimebaseDuplicatePolicy,
  type TimebaseHistoryState,
  type TimebaseShareFormat,
  toggleTimebaseFavorite,
  undoTimebaseHistory,
} from "./sequenceTimebasePresetStore";

export interface SequenceTimebasePopoverProps {
  timeline: TimelineSnapshotDto_Serialize;
  onSelectDeliveryFps?: (options: {
    fps: number;
    fpsNum: number;
    fpsDen: number;
    dropFrameTimecode: boolean;
  }) => void | Promise<void>;
  /** テストや初期確認でポップオーバーを開いた状態にする場合に指定 */
  defaultOpen?: boolean;
}

export function SequenceTimebasePopover({
  timeline,
  onSelectDeliveryFps,
  defaultOpen = false,
}: SequenceTimebasePopoverProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [anchorRect, setAnchorRect] = useState<{
    left: number;
    top: number;
    bottom: number;
  } | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const summary = useMemo(() => computeSequenceTimebaseSummary(timeline), [timeline]);
  const presets = useMemo(() => getSupportedRationalPresets(), []);

  const [presetLoadState] = useState(() => loadTimebasePresets());
  const [savedPresets, setSavedPresets] = useState<SequenceTimebasePreset[]>(
    presetLoadState.presets,
  );
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetNoteDraft, setPresetNoteDraft] = useState("");
  const [presetSearch, setPresetSearch] = useState("");
  const [shareFormat, setShareFormat] = useState<TimebaseShareFormat>("markdown");
  const [duplicatePolicy, setDuplicatePolicy] = useState<TimebaseDuplicatePolicy>("skip");
  const [importJsonDraft, setImportJsonDraft] = useState("");
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [historyState, setHistoryState] = useState<TimebaseHistoryState | null>(null);
  const [comparison, setComparison] = useState<TimebaseComparisonState>({
    slotA: null,
    slotB: null,
    activeSlot: null,
  });

  useEffect(() => {
    if (presetLoadState.recoveredFromCorruption) {
      setNotice({
        tone: "error",
        text: "保存済みの時間基準が破損していたため、既定基準で復旧しました。",
      });
    }
  }, [presetLoadState.recoveredFromCorruption]);

  const currentSnapshot: SequenceTimebaseSnapshot = useMemo(
    () => ({
      fpsKey: resolveDeliveryRateKey(summary.sequenceFps.num, summary.sequenceFps.den),
      fps: summary.sequenceFps.num / summary.sequenceFps.den,
      fpsNum: summary.sequenceFps.num,
      fpsDen: summary.sequenceFps.den,
      dropFrameTimecode: summary.dropFrameTimecode,
      fractionLabel: summary.fractionLabel,
      displayLabel: summary.displayLabel,
      durationTimecode: summary.durationTimecode,
      totalFrames: summary.totalFrames,
      exactDurationSec: summary.exactDurationSec,
      frameDurationMs: summary.frameDurationMs,
      clipCount: summary.videoClips.length,
      mismatchedClipCount: summary.mismatchedClipCount,
      clips: summary.videoClips.map((entry) => ({
        clipLabel: sanitizePublicTimebaseText(entry.clipName, MAX_TIMEBASE_NAME_LENGTH),
        sourceFpsLabel: entry.sourceFpsLabel,
        matchesSequenceFps: entry.matchesSequenceFps,
      })),
    }),
    [summary],
  );

  // Sync external timeline changes into history only after user has started interacting
  useEffect(() => {
    setHistoryState((prev) => {
      if (!prev) return prev;
      return pushTimebaseHistory(prev, currentSnapshot);
    });
  }, [currentSnapshot]);

  const onCloseRef = useRef(() => {
    setOpen(false);
  });

  useEffect(() => {
    if (!open) return;
    const updateAnchor = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) {
        setAnchorRect({ left: rect.left, top: rect.top, bottom: rect.bottom });
      }
    };
    updateAnchor();
    const handlePointerDown = (event: MouseEvent) => {
      if (
        typeof document !== "undefined" &&
        document.querySelector('[role="dialog"][aria-modal="true"]')
      ) {
        return;
      }
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        onCloseRef.current();
      }
    };
    const unregisterEscape = registerModalEscapeHandler(() => {
      onCloseRef.current();
    });
    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", updateAnchor);
    return () => {
      unregisterEscape();
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", updateAnchor);
    };
  }, [open]);

  const canDropFrame = supportsDropFrame(summary.sequenceFps);

  const commitSelection = (
    next: {
      fps: number;
      fpsNum: number;
      fpsDen: number;
      dropFrameTimecode: boolean;
    },
    options?: { skipHistory?: boolean },
  ) => {
    if (!options?.skipHistory) {
      const matched = presets.find((p) => p.num === next.fpsNum && p.den === next.fpsDen);
      const nextSnap: SequenceTimebaseSnapshot = {
        ...currentSnapshot,
        fpsKey: matched
          ? (matched.key as SequenceTimebaseSnapshot["fpsKey"])
          : currentSnapshot.fpsKey,
        fps: next.fps,
        fpsNum: next.fpsNum,
        fpsDen: next.fpsDen,
        dropFrameTimecode: next.dropFrameTimecode,
      };
      setHistoryState((prev) =>
        pushTimebaseHistory(prev ?? createTimebaseHistory(currentSnapshot), nextSnap),
      );
    }
    void onSelectDeliveryFps?.(next);
  };

  const handleSelectPreset = (preset: RationalFpsPreset) => {
    const nextDf = preset.supportsDropFrame
      ? summary.dropFrameTimecode || preset.key === "29.97" || preset.key === "59.94"
      : false;
    commitSelection({
      fps: preset.fps,
      fpsNum: preset.num,
      fpsDen: preset.den,
      dropFrameTimecode: nextDf,
    });
  };

  const handleToggleDropFrame = (nextDf: boolean) => {
    if (!canDropFrame) return;
    commitSelection({
      fps: timeline.fps,
      fpsNum: summary.sequenceFps.num,
      fpsDen: summary.sequenceFps.den,
      dropFrameTimecode: nextDf,
    });
  };

  const handleApplySavedPreset = (preset: SequenceTimebasePreset) => {
    commitSelection({
      fps: preset.fps,
      fpsNum: preset.fpsNum,
      fpsDen: preset.fpsDen,
      dropFrameTimecode: preset.dropFrameTimecode,
    });
    setNotice({ tone: "ok", text: `「${preset.name}」を適用しました` });
  };

  const handleSavePreset = () => {
    const created = createCustomTimebasePreset({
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
    saveTimebasePresets(next);
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setNotice({ tone: "ok", text: `「${created.preset.name}」を保存しました` });
  };

  const handleToggleFavorite = (presetId: string) => {
    const next = toggleTimebaseFavorite(savedPresets, presetId);
    setSavedPresets(next);
    saveTimebasePresets(next);
  };

  const handleDeletePreset = (presetId: string) => {
    const target = savedPresets.find((p) => p.id === presetId);
    const res = deleteTimebasePreset(savedPresets, presetId);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.error ?? "削除できません。" });
      return;
    }
    setSavedPresets(res.presets);
    saveTimebasePresets(res.presets);
    setNotice({
      tone: "ok",
      text: target ? `「${target.name}」を削除しました` : "時間基準を削除しました",
    });
  };

  const handleUndo = () => {
    if (!historyState) return;
    const res = undoTimebaseHistory(historyState);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    commitSelection(
      {
        fps: res.snapshot.fps,
        fpsNum: res.snapshot.fpsNum,
        fpsDen: res.snapshot.fpsDen,
        dropFrameTimecode: res.snapshot.dropFrameTimecode,
      },
      { skipHistory: true },
    );
    setNotice({
      tone: "ok",
      text: `履歴を戻しました (${res.history.index + 1}/${res.history.entries.length})`,
    });
  };

  const handleRedo = () => {
    if (!historyState) return;
    const res = redoTimebaseHistory(historyState);
    if (!res.snapshot) return;
    setHistoryState(res.history);
    commitSelection(
      {
        fps: res.snapshot.fps,
        fpsNum: res.snapshot.fpsNum,
        fpsDen: res.snapshot.fpsDen,
        dropFrameTimecode: res.snapshot.dropFrameTimecode,
      },
      { skipHistory: true },
    );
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
      setNotice({ tone: "ok", text: `${slot}案に現在の時間基準を記録しました` });
      return;
    }
    setComparison((prev) => ({ ...prev, activeSlot: slot }));
    commitSelection({
      fps: existing.fps,
      fpsNum: existing.fpsNum,
      fpsDen: existing.fpsDen,
      dropFrameTimecode: existing.dropFrameTimecode,
    });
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

  const activeHistory = historyState ?? createTimebaseHistory(currentSnapshot);
  const canUndo = historyState !== null && historyState.index > 0;
  const canRedo = historyState !== null && historyState.index < historyState.entries.length - 1;
  const diffResult = computeTimebaseSnapshotDiff(comparison.slotA, comparison.slotB);
  const filteredSavedPresets = filterTimebasePresets(savedPresets, presetSearch);

  const exportResult =
    shareFormat === "markdown"
      ? exportTimebaseMarkdown(currentSnapshot, savedPresets)
      : shareFormat === "csv"
        ? exportTimebaseCsv(currentSnapshot, savedPresets)
        : exportTimebaseJson(savedPresets);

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
    a.download = `sequence-timebase.${ext}`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice({ tone: "ok", text: `時間基準ファイルを書き出しました (.${ext})` });
  };

  const handleImportJson = () => {
    const res = importTimebaseJson(importJsonDraft, savedPresets, duplicatePolicy);
    if (!res.ok) {
      setNotice({ tone: "error", text: res.message });
      return;
    }
    setSavedPresets(res.presets);
    saveTimebasePresets(res.presets);
    setImportJsonDraft("");
    setNotice({ tone: "ok", text: res.message });
  };

  const popoverStyle = useMemo(() => {
    if (!anchorRect || typeof window === "undefined") {
      return undefined;
    }
    const popoverWidth = 340;
    const maxLeft = Math.max(8, window.innerWidth - popoverWidth - 12);
    const left = Math.max(8, Math.min(anchorRect.left, maxLeft));
    const spaceAbove = anchorRect.top;
    const spaceBelow = window.innerHeight - anchorRect.bottom;
    if (spaceAbove >= 360 || spaceAbove > spaceBelow) {
      return {
        position: "fixed" as const,
        left: `${left}px`,
        bottom: `${Math.max(8, window.innerHeight - anchorRect.top + 6)}px`,
        maxHeight: `${Math.max(220, Math.min(620, anchorRect.top - 14))}px`,
      };
    }
    return {
      position: "fixed" as const,
      left: `${left}px`,
      top: `${Math.min(window.innerHeight - 12, anchorRect.bottom + 6)}px`,
      maxHeight: `${Math.max(220, Math.min(620, window.innerHeight - anchorRect.bottom - 14))}px`,
    };
  }, [anchorRect]);

  const popoverDialog = open ? (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="シーケンス時間基準と撮影速度同期"
      data-testid="sequence-timebase-popover"
      style={popoverStyle}
      className={`${
        popoverStyle ? "z-[45]" : "absolute left-0 top-[24px] z-[45]"
      } flex w-[340px] max-w-[92vw] flex-col overflow-y-auto rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5 text-[11px] text-[var(--text-primary)] shadow-lg`}
    >
      {/* Header */}
      <div className="mb-1.5 flex shrink-0 items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] pb-1.5">
        <div className="flex min-w-0 items-center gap-1 font-semibold text-[var(--text-primary)]">
          <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">納品フレームレート・時間基準</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="timebase-presets-toggle"
            aria-expanded={presetsOpen}
            onClick={() => {
              setPresetsOpen((prev) => !prev);
              setShareOpen(false);
            }}
            className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              presetsOpen
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Bookmark className="h-2.5 w-2.5" />
            <span>基準</span>
          </button>
          <button
            type="button"
            data-testid="timebase-share-toggle"
            aria-expanded={shareOpen}
            onClick={() => {
              setShareOpen((prev) => !prev);
              setPresetsOpen(false);
            }}
            className={`flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Share2 className="h-2.5 w-2.5" />
            <span>共有</span>
          </button>
          <button
            type="button"
            aria-label="時間基準設定を閉じる"
            onClick={() => setOpen(false)}
            className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Compact History + A/B Comparison Bar */}
      <div
        data-testid="timebase-ops-bar"
        className="mb-2 flex shrink-0 items-center justify-between gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px]"
      >
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="timebase-undo-btn"
            aria-label="時間基準変更を戻す"
            disabled={!canUndo}
            onClick={handleUndo}
            title={`戻す (${activeHistory.index + 1}/${activeHistory.entries.length})`}
            className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-2.5 w-2.5" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="timebase-redo-btn"
            aria-label="時間基準変更をやり直し"
            disabled={!canRedo}
            onClick={handleRedo}
            title={`やり直し (${activeHistory.index + 1}/${activeHistory.entries.length})`}
            className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-2.5 w-2.5" />
            <span>やり直し</span>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="timebase-slot-a-btn"
            onClick={() => handleSlotAction("A")}
            onContextMenu={(e) => {
              e.preventDefault();
              handleOverwriteSlot("A");
            }}
            title={
              comparison.slotA
                ? `A案 (${comparison.slotA.fpsKey} ${comparison.slotA.dropFrameTimecode ? "DF" : "NDF"}) へ切替`
                : "A案に現在の時間基準を記録"
            }
            className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              comparison.activeSlot === "A"
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            A案{comparison.slotA ? "●" : ""}
          </button>
          <button
            type="button"
            data-testid="timebase-slot-b-btn"
            onClick={() => handleSlotAction("B")}
            onContextMenu={(e) => {
              e.preventDefault();
              handleOverwriteSlot("B");
            }}
            title={
              comparison.slotB
                ? `B案 (${comparison.slotB.fpsKey} ${comparison.slotB.dropFrameTimecode ? "DF" : "NDF"}) へ切替`
                : "B案に現在の時間基準を記録"
            }
            className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              comparison.activeSlot === "B"
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            B案{comparison.slotB ? "●" : ""}
          </button>
          <span
            data-testid="timebase-diff-badge"
            title={
              diffResult.details.length > 0
                ? diffResult.details.join(" / ")
                : "A案とB案を記録すると差分項目数を表示します"
            }
            className={`flex h-[20px] items-center whitespace-nowrap rounded-[2px] border px-1.5 font-timecode text-[10px] ${
              diffResult.count > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {diffResult.count}
          </span>
        </div>
      </div>

      {notice && (
        <div
          role={notice.tone === "error" ? "alert" : "status"}
          data-testid="timebase-notice"
          className={`mb-2 flex shrink-0 items-center justify-between gap-1 rounded-[3px] border px-2 py-1 text-[10px] ${
            notice.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
          }`}
        >
          <span className="truncate">{notice.text}</span>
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

      {/* Collapsible Custom Timebase Presets Drawer */}
      {presetsOpen && (
        <div data-testid="timebase-presets-drawer" className="flex flex-col gap-1.5 text-[10px]">
          <div className="flex items-center gap-1">
            <input
              type="text"
              data-testid="timebase-preset-name-input"
              aria-label="保存する時間基準名"
              maxLength={MAX_TIMEBASE_NAME_LENGTH}
              placeholder="基準名 (例: 縦型SNS納品)"
              value={presetNameDraft}
              onChange={(e) => setPresetNameDraft(e.target.value)}
              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />
            <button
              type="button"
              data-testid="timebase-preset-save-btn"
              onClick={handleSavePreset}
              className="h-[22px] shrink-0 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110"
            >
              保存
            </button>
          </div>
          <input
            type="text"
            data-testid="timebase-preset-note-input"
            aria-label="時間基準のメモ"
            maxLength={MAX_TIMEBASE_NOTE_LENGTH}
            placeholder="メモ（任意: 納品先や許容ルール）"
            value={presetNoteDraft}
            onChange={(e) => setPresetNoteDraft(e.target.value)}
            className="h-[20px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          />
          <div className="flex items-center gap-1">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search className="pointer-events-none absolute left-1.5 h-2.5 w-2.5 text-[var(--text-secondary)]" />
              <input
                type="text"
                data-testid="timebase-preset-search-input"
                aria-label="時間基準を検索"
                placeholder="基準を検索"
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
              data-testid="timebase-preset-count"
              className="shrink-0 whitespace-nowrap font-timecode text-[10px] text-[var(--text-secondary)]"
            >
              表示 {filteredSavedPresets.length} / {savedPresets.length} 件
            </span>
          </div>
          <div className="max-h-[210px] space-y-1 overflow-y-auto pr-0.5">
            {filteredSavedPresets.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                該当する時間基準はありません
              </div>
            ) : (
              filteredSavedPresets.map((preset) => (
                <div
                  key={preset.id}
                  data-testid={`timebase-preset-item-${preset.id}`}
                  className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1"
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
                    <Star className="h-3 w-3" fill={preset.favorite ? "currentColor" : "none"} />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleApplySavedPreset(preset)}
                    title={preset.note || preset.name}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                      <span className="truncate">{preset.name}</span>
                      <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                        {preset.fpsKey} {preset.dropFrameTimecode ? "DF" : "NDF"}
                      </span>
                      {preset.builtIn && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    {preset.note && (
                      <div className="truncate text-[10px] text-[var(--text-secondary)]">
                        {preset.note}
                      </div>
                    )}
                  </button>
                  {!preset.builtIn && (
                    <button
                      type="button"
                      data-testid={`timebase-preset-delete-${preset.id}`}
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

      {/* Collapsible 3-Format Spec Share & Import Drawer */}
      {shareOpen && (
        <div data-testid="timebase-share-drawer" className="flex flex-col gap-1.5 text-[10px]">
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
                data-testid={`timebase-share-tab-${fmt}`}
                onClick={() => setShareFormat(fmt)}
                className={`h-[20px] rounded-[2px] border text-[10px] font-medium ${
                  shareFormat === fmt
                    ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
              data-testid="timebase-share-preview"
              value={exportResult.content}
              className="h-[88px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none"
            />
          ) : (
            <div
              data-testid="timebase-share-empty-guard"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {exportResult.error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="timebase-share-copy-btn"
              onClick={() => void handleCopyExport()}
              className="flex h-[20px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              {copiedFlag ? <Check className="h-2.5 w-2.5" /> : <Copy className="h-2.5 w-2.5" />}
              <span>{copiedFlag ? "コピー済" : "コピー"}</span>
            </button>
            <button
              type="button"
              data-testid="timebase-share-download-btn"
              onClick={handleDownloadExport}
              className="flex h-[20px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Download className="h-2.5 w-2.5" />
              <span>書出</span>
            </button>
          </div>

          <div data-testid="timebase-duplicate-policy-row" className="flex items-center gap-1.5">
            <label
              htmlFor="timebase-dup-policy"
              className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
            >
              重複時
            </label>
            <select
              id="timebase-dup-policy"
              data-testid="timebase-duplicate-policy-select"
              value={duplicatePolicy}
              onChange={(e) => setDuplicatePolicy(e.target.value as TimebaseDuplicatePolicy)}
              className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
            >
              <option value="skip">スキップ</option>
              <option value="overwrite">上書き</option>
              <option value="rename">別名保存</option>
            </select>
          </div>

          <textarea
            data-testid="timebase-import-textarea"
            aria-label="取り込むJSONパック"
            placeholder="取り込む時間基準 JSON パックを貼り付け"
            value={importJsonDraft}
            onChange={(e) => setImportJsonDraft(e.target.value)}
            className="h-[52px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          />
          <button
            type="button"
            data-testid="timebase-import-btn"
            onClick={handleImportJson}
            className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-2.5 w-2.5" />
            <span>取込実行</span>
          </button>
        </div>
      )}

      {/* Default View: Delivery FPS Presets + Summary + Mixed FPS Audit */}
      {!presetsOpen && !shareOpen && (
        <>
          {/* Delivery FPS Presets */}
          <div className="mb-2.5">
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span>採用する納品速度</span>
              <span data-testid="sequence-timebase-fraction" className="tabular-nums">
                有理数比 {summary.fractionLabel}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              {presets.map((preset) => {
                const active = rationalFpsEquals(summary.sequenceFps, {
                  num: preset.num,
                  den: preset.den,
                });
                return (
                  <button
                    key={preset.key}
                    type="button"
                    data-testid={`delivery-fps-option-${preset.key}`}
                    aria-pressed={active}
                    onClick={() => handleSelectPreset(preset)}
                    className={`flex flex-col items-start rounded-[3px] border px-2 py-1 text-left transition-colors ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="text-[10.5px] font-semibold tabular-nums">
                      {preset.shortLabel} fps
                    </span>
                    <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                      {preset.fractionLabel}
                    </span>
                  </button>
                );
              })}
            </div>

            {canDropFrame && (
              <div className="mt-1.5 flex items-center justify-between rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
                <span className="text-[10px] text-[var(--text-secondary)]">
                  タイムコード表記（NTSC）
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="timecode-mode-df"
                    aria-pressed={summary.dropFrameTimecode}
                    onClick={() => handleToggleDropFrame(true)}
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                      summary.dropFrameTimecode
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    DF (;)
                  </button>
                  <button
                    type="button"
                    data-testid="timecode-mode-ndf"
                    aria-pressed={!summary.dropFrameTimecode}
                    onClick={() => handleToggleDropFrame(false)}
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                      !summary.dropFrameTimecode
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    NDF (:)
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Finished Duration & Sync Precision Summary */}
          <div
            data-testid="sequence-timebase-summary"
            className="mb-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
          >
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-[var(--text-secondary)]">採用中の納品速度</span>
              <span
                data-testid="sequence-timebase-adopted-rate"
                className="font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {summary.displayLabel}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-[10px]">
              <span className="text-[var(--text-secondary)]">仕上がり尺（有理数計算）</span>
              <span
                data-testid="sequence-timebase-duration"
                className="font-semibold text-[var(--text-primary)] tabular-nums"
              >
                {summary.durationTimecode}（{summary.totalFrames} コマ ·{" "}
                {summary.exactDurationSec.toFixed(3)}秒）
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-[10px]">
              <span className="text-[var(--text-secondary)]">音・映像の同期許容（1 コマ）</span>
              <span className="text-[var(--text-secondary)] tabular-nums">
                {summary.frameDurationMs.toFixed(2)} ms 未満 · ドリフトゼロ
              </span>
            </div>
          </div>

          {/* Mixed Source FPS Audit */}
          <div>
            <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
              <span>素材の元の撮影速度</span>
              <span className="tabular-nums">{summary.videoClips.length} クリップ</span>
            </div>

            {summary.hasMixedFrameRates ? (
              <div
                data-testid="sequence-mixed-fps-warning"
                className="mb-1.5 flex items-start gap-1.5 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  納品速度と異なる撮影速度の素材が {summary.mismatchedClipCount}{" "}
                  件混在しています。有理数時間基準で出力 1 コマ未満の同期を保ちます。
                </span>
              </div>
            ) : (
              <div
                data-testid="sequence-uniform-fps-ok"
                className="mb-1.5 flex items-center gap-1.5 rounded-[3px] border border-[var(--status-ok)]/40 bg-[var(--status-ok)]/10 px-2 py-1 text-[10px] text-[var(--text-primary)]"
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                <span>撮影速度の混在はありません（納品速度と一致）</span>
              </div>
            )}

            {summary.videoClips.length > 0 && (
              <div
                data-testid="sequence-source-fps-list"
                className="max-h-[120px] space-y-1 overflow-y-auto pr-0.5"
              >
                {summary.videoClips.map((entry) => (
                  <div
                    key={entry.clipId}
                    className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
                  >
                    <span className="truncate text-[var(--text-primary)]">{entry.clipName}</span>
                    <span
                      className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                        entry.matchesSequenceFps
                          ? "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                          : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                      }`}
                    >
                      {entry.sourceFpsLabel}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  ) : null;

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        ref={buttonRef}
        type="button"
        data-testid="sequence-timebase-badge"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((prev) => !prev)}
        title={`シーケンス納品速度: ${summary.displayLabel} (${summary.fractionLabel}) · 仕上がり尺 ${summary.durationTimecode}${
          summary.hasMixedFrameRates ? ` · 撮影速度混在 ${summary.mismatchedClipCount} 件` : ""
        }`}
        className={`flex h-[18px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium tabular-nums transition-colors ${
          summary.hasMixedFrameRates
            ? "border-[var(--status-warn)]/60 bg-[var(--status-warn)]/12 text-[var(--text-primary)] hover:border-[var(--status-warn)]"
            : open
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        }`}
      >
        <Clock className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
        <span>{summary.compactLabel}</span>
        {summary.hasMixedFrameRates && (
          <span
            data-testid="sequence-timebase-mixed-dot"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
            aria-hidden="true"
          />
        )}
      </button>
      {popoverDialog &&
        (typeof document !== "undefined" && document.body
          ? createPortal(popoverDialog, document.body)
          : popoverDialog)}
    </div>
  );
}
