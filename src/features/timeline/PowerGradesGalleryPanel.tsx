import {
  BookmarkPlus,
  Copy,
  CopyPlus,
  Download,
  Layers,
  Redo2,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import { readLutTextFileSafely } from "../color/LutBrowserPanel";
import {
  DEFAULT_GRADE_PASTE_MASK,
  type GradePasteMask,
  getPowerGradeCategoryLabel,
  hasAnyGradePasteMaskSelected,
  POWER_GRADE_CATEGORIES,
  type PowerGradeCategory,
  type PowerGradeStill,
  serializePowerGradesJson,
} from "./powerGradesEngine";
import {
  countPowerGradeSnapshotDiffs,
  createPowerGradeHistory,
  extractPowerGradeSnapshot,
  filterAndSortPowerGradeStills,
  formatPowerGradesCsv,
  formatPowerGradesJsonPack,
  formatPowerGradesMarkdown,
  listPowerGradeSnapshotDiffLabels,
  loadFavoritePowerGradeIds,
  loadPowerGradeAbSlots,
  type PowerGradeAbSlot,
  type PowerGradeAbState,
  type PowerGradeDuplicatePolicy,
  type PowerGradeExportFormat,
  type PowerGradeHistoryState,
  type PowerGradeSnapshot,
  planPowerGradesPackImport,
  pushPowerGradeHistory,
  redoPowerGradeHistory,
  saveFavoritePowerGradeIds,
  savePowerGradeAbSlots,
  toggleFavoritePowerGradeId,
  undoPowerGradeHistory,
} from "./powerGradesPresetStore";

export type PowerGradeFilterCategory = "all" | PowerGradeCategory;

export interface PowerGradesGalleryPanelProps {
  selectedClip: TimelineClipDto_Serialize | null;
  trackLabel?: string | null;
  trackClipCount: number;
  stills: readonly PowerGradeStill[];
  pasteMask: GradePasteMask;
  initialCategory?: PowerGradeFilterCategory;
  statusMessage?: string | null;
  importError?: string | null;
  /** Optional clip/track/project scope identifier to reset clip-local drafts, notifications, and apply history. */
  clipScopeKey?: string;
  onGrabStill: (name: string, category: PowerGradeCategory) => void;
  onBatchApplyCurrentToTrack: () => void;
  onApplyStill: (still: PowerGradeStill) => void;
  onApplyStillToTrack: (still: PowerGradeStill) => void;
  onDuplicateStill: (still: PowerGradeStill) => void;
  onDeleteStill: (stillId: string) => void;
  onExportJson?: (json: string) => void;
  onImportJsonText: (rawJson: string) => { readonly ok: boolean; readonly error?: string };
}

const FILTER_TABS: readonly { readonly id: PowerGradeFilterCategory; readonly label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "cinema", label: "シネマ" },
  { id: "portrait", label: "人物" },
  { id: "night", label: "夜景" },
  { id: "vlog", label: "Vlog" },
  { id: "custom", label: "カスタム" },
] as const;

const MASK_PILLS: readonly {
  readonly key: keyof GradePasteMask;
  readonly label: string;
  readonly title: string;
}[] = [
  { key: "wheels", label: "ホイール", title: "Lift / Gamma / Gain ホイールを貼り付け" },
  { key: "tone", label: "トーン", title: "露出・コントラスト・彩度を貼り付け" },
  { key: "whiteBalance", label: "WB", title: "色温度・ティント・自動ホワイトバランスを貼り付け" },
  { key: "lut", label: "LUT", title: "3D LUT (.cube) と適用強度を貼り付け" },
] as const;

function formatMaskSummary(mask: GradePasteMask): string {
  const active = MASK_PILLS.filter((pill) => mask[pill.key]).map((pill) => pill.label);
  if (active.length === MASK_PILLS.length) return "全項目";
  if (active.length === 0) return "未選択";
  return active.join("+");
}

function triggerJsonFileDownload(jsonText: string, fileName: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    return;
  }
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

export function PowerGradesGalleryPanel({
  selectedClip,
  trackLabel,
  trackClipCount,
  stills,
  pasteMask = DEFAULT_GRADE_PASTE_MASK,
  initialCategory = "all",
  statusMessage,
  importError,
  clipScopeKey,
  onGrabStill,
  onBatchApplyCurrentToTrack,
  onApplyStill,
  onApplyStillToTrack,
  onDuplicateStill,
  onDeleteStill,
  onExportJson,
  onImportJsonText,
}: PowerGradesGalleryPanelProps) {
  const [stillName, setStillName] = useState("");
  const [stillCategory, setStillCategory] = useState<PowerGradeCategory>("custom");
  const [activeFilter, setActiveFilter] = useState<PowerGradeFilterCategory>(initialCategory);
  const [searchQuery, setSearchQuery] = useState("");
  const [favoriteIds, setFavoriteIds] = useState<readonly string[]>(() =>
    loadFavoritePowerGradeIds(),
  );
  const [abState, setAbState] = useState<PowerGradeAbState>(() => loadPowerGradeAbSlots());
  const [historyState, setHistoryState] = useState<PowerGradeHistoryState>(() =>
    createPowerGradeHistory(null),
  );
  const [shareOpen, setShareOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<PowerGradeExportFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<PowerGradeDuplicatePolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [localFeedback, setLocalFeedback] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const prevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const renderPrevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeKeyRef.current !== clipScopeKey) {
    renderPrevScopeKeyRef.current = clipScopeKey;
    scopeEpochRef.current += 1;
  }
  const fileAbortRef = useRef<AbortController | null>(null);
  const fileTokenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fileTokenRef.current += 1;
      fileAbortRef.current?.abort();
      fileAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (prevScopeKeyRef.current === clipScopeKey) return;
    prevScopeKeyRef.current = clipScopeKey;
    fileTokenRef.current += 1;
    fileAbortRef.current?.abort();
    fileAbortRef.current = null;
    setStillName("");
    setStillCategory("custom");
    setActiveFilter(initialCategory);
    setSearchQuery("");
    setShareOpen(false);
    setExportFormat("markdown");
    setImportPolicy("skip");
    setImportJsonText("");
    setLocalFeedback(null);
    setLocalError(null);
    setHistoryState(createPowerGradeHistory(null));
  }, [clipScopeKey, initialCategory]);

  const maskHasAny = hasAnyGradePasteMaskSelected(pasteMask);
  const maskSummary = formatMaskSummary(pasteMask);

  const filteredResult = useMemo(
    () => filterAndSortPowerGradeStills(stills, activeFilter, favoriteIds, searchQuery),
    [stills, activeFilter, favoriteIds, searchQuery],
  );
  const filteredStills = filteredResult.items;
  const customStills = useMemo(() => stills.filter((s) => !s.builtIn), [stills]);
  const abDiffCount = useMemo(
    () => countPowerGradeSnapshotDiffs(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );
  const abDiffLabels = useMemo(
    () => listPowerGradeSnapshotDiffLabels(abState.slotA, abState.slotB),
    [abState.slotA, abState.slotB],
  );
  const canUndo = historyState.past.length > 0;
  const canRedo = historyState.future.length > 0;

  const sharePreview = useMemo(() => {
    if (exportFormat === "markdown") {
      return {
        text: formatPowerGradesMarkdown({ stills, customOnly: customStills, favoriteIds }),
        canExport: stills.length > 0,
        guardReason: stills.length === 0 ? "書き出すスチルがありません。" : null,
      };
    }
    if (exportFormat === "csv") {
      return {
        text: formatPowerGradesCsv({ stills, customOnly: customStills, favoriteIds }),
        canExport: stills.length > 0,
        guardReason: stills.length === 0 ? "書き出すスチルがありません。" : null,
      };
    }
    const jsonRes = formatPowerGradesJsonPack(customStills, favoriteIds);
    if (!jsonRes.ok) {
      return { text: "", canExport: false, guardReason: jsonRes.error };
    }
    return { text: jsonRes.text, canExport: true, guardReason: null as string | null };
  }, [customStills, exportFormat, favoriteIds, stills]);

  const applySnapshotIfMatched = (snap: PowerGradeSnapshot): boolean => {
    const matched =
      stills.find((s) => s.id === snap.stillId) ??
      stills.find((s) => s.name.toLowerCase() === snap.name.toLowerCase());
    if (!matched) return false;
    onApplyStill(matched);
    return true;
  };

  const handleApplyWithHistory = (still: PowerGradeStill) => {
    const snap = extractPowerGradeSnapshot(still);
    setHistoryState((prev) => pushPowerGradeHistory(prev, snap));
    onApplyStill(still);
  };

  const handleToggleFavorite = (stillId: string) => {
    const next = toggleFavoritePowerGradeId(favoriteIds, stillId);
    setFavoriteIds(next);
    saveFavoritePowerGradeIds(next);
  };

  const handleRecordAb = (slot: PowerGradeAbSlot, still: PowerGradeStill) => {
    const snap = extractPowerGradeSnapshot(still);
    const next: PowerGradeAbState =
      slot === "A"
        ? { ...abState, slotA: snap, activeSlot: "A" }
        : { ...abState, slotB: snap, activeSlot: "B" };
    setAbState(next);
    savePowerGradeAbSlots(next);
    setLocalError(null);
    setLocalFeedback(`${slot}案に「${still.name}」を記録しました`);
  };

  const handleSwitchAb = (slot: PowerGradeAbSlot) => {
    const target = slot === "A" ? abState.slotA : abState.slotB;
    if (!target) return;
    setHistoryState((prev) => pushPowerGradeHistory(prev, target));
    const next: PowerGradeAbState = { ...abState, activeSlot: slot };
    setAbState(next);
    savePowerGradeAbSlots(next);
    const applied = applySnapshotIfMatched(target);
    setLocalError(null);
    setLocalFeedback(
      applied
        ? `${slot}案「${target.name}」を適用しました`
        : `${slot}案「${target.name}」を選択しました`,
    );
  };

  const handleUndo = () => {
    if (!canUndo) return;
    const nextHist = undoPowerGradeHistory(historyState);
    setHistoryState(nextHist);
    if (nextHist.present) applySnapshotIfMatched(nextHist.present);
    setLocalError(null);
    setLocalFeedback(`履歴を1段階戻しました（残り ${nextHist.past.length} 段）`);
  };

  const handleRedo = () => {
    if (!canRedo) return;
    const nextHist = redoPowerGradeHistory(historyState);
    setHistoryState(nextHist);
    if (nextHist.present) applySnapshotIfMatched(nextHist.present);
    setLocalError(null);
    setLocalFeedback("履歴をやり直しました");
  };

  const handleCopyShareText = async () => {
    if (!sharePreview.canExport || !sharePreview.text) {
      setLocalError(sharePreview.guardReason ?? "書き出す内容がありません。");
      return;
    }
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      setLocalFeedback(null);
      setLocalError("この環境ではクリップボードへのコピーに対応していません。");
      return;
    }
    const startEpoch = scopeEpochRef.current;
    try {
      await navigator.clipboard.writeText(sharePreview.text);
      if (!mountedRef.current || scopeEpochRef.current !== startEpoch) return;
      setLocalError(null);
      setLocalFeedback(
        `${exportFormat === "markdown" ? "Markdown" : exportFormat.toUpperCase()} をコピーしました`,
      );
    } catch {
      if (!mountedRef.current || scopeEpochRef.current !== startEpoch) return;
      setLocalFeedback(null);
      setLocalError("クリップボードへのコピーに失敗しました。");
    }
  };

  const handleDownloadShareText = () => {
    if (!sharePreview.canExport || !sharePreview.text) {
      setLocalError(sharePreview.guardReason ?? "書き出す内容がありません。");
      return;
    }
    const ext = exportFormat === "markdown" ? "md" : exportFormat;
    const mime =
      exportFormat === "csv"
        ? "text/csv;charset=utf-8"
        : exportFormat === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8";
    if (typeof document !== "undefined" && typeof URL !== "undefined" && URL.createObjectURL) {
      const blob = new Blob([sharePreview.text], { type: mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `shitateya-powergrades.${ext}`;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    }
    setLocalError(null);
    setLocalFeedback(`カラー設計表（${ext.toUpperCase()}）を書き出しました`);
  };

  const handleImportPackText = () => {
    const plan = planPowerGradesPackImport(importJsonText, stills, importPolicy);
    if (!plan.ok) {
      setLocalError(plan.error ?? "JSON の取り込みに失敗しました。");
      return;
    }
    if (plan.importedJsonForEngine) {
      const outcome = onImportJsonText(plan.importedJsonForEngine);
      if (!outcome.ok) {
        setLocalError(outcome.error ?? "スチルの取り込みに失敗しました。");
        return;
      }
    }
    setImportJsonText("");
    setLocalError(null);
    const parts = [
      `追加 ${plan.addedCount}`,
      plan.overwrittenCount > 0 ? `上書き ${plan.overwrittenCount}` : null,
      plan.renamedCount > 0 ? `別名 ${plan.renamedCount}` : null,
      plan.skippedCount > 0 ? `スキップ ${plan.skippedCount}` : null,
      plan.builtinProtectedCount > 0 ? `既定保護 ${plan.builtinProtectedCount}` : null,
      plan.sanitizedCount > 0 ? `補正 ${plan.sanitizedCount}` : null,
    ].filter(Boolean);
    setLocalFeedback(`JSON を取り込みました（${parts.join("・")}）`);
  };

  const visibleStatus = statusMessage ?? localFeedback;
  const visibleError = importError ?? localError;
  const effectiveTrackBadge =
    trackClipCount > 0 ? `${trackLabel ? `${trackLabel} · ` : ""}${trackClipCount}件` : "0件";

  const handleGrabClick = () => {
    if (!selectedClip) return;
    const resolvedName = stillName.trim() || `${selectedClip.name} スチル`;
    onGrabStill(resolvedName, stillCategory);
    setStillName("");
    setLocalError(null);
    setLocalFeedback(`スチル「${resolvedName}」を保存しました`);
  };

  const handleExportClick = () => {
    const customOnly = stills.filter((s) => !s.builtIn);
    const json = serializePowerGradesJson(customOnly.length > 0 ? customOnly : stills, {
      includeBuiltIns: customOnly.length === 0,
    });
    triggerJsonFileDownload(json, "shitateya-powergrades.json");
    onExportJson?.(json);
    setLocalError(null);
    setLocalFeedback(
      customOnly.length > 0
        ? `カスタムスチル ${customOnly.length} 件を JSON 書き出ししました`
        : `PowerGrades ${stills.length} 件を JSON 書き出ししました`,
    );
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    fileAbortRef.current?.abort();
    const controller = new AbortController();
    fileAbortRef.current = controller;
    const token = ++fileTokenRef.current;
    const startEpoch = scopeEpochRef.current;
    try {
      const read = await readLutTextFileSafely(file, { signal: controller.signal });
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch
      ) {
        return;
      }
      if (!read.ok) {
        if (!read.aborted) {
          setLocalError(read.message);
        }
        return;
      }
      const outcome = onImportJsonText(read.text);
      if (outcome.ok) {
        setLocalError(null);
        setLocalFeedback(`「${file.name}」から PowerGrades を読み込みました`);
      } else {
        setLocalError(outcome.error ?? "PowerGrades JSON の読み込みに失敗しました。");
      }
    } catch {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        fileTokenRef.current !== token ||
        scopeEpochRef.current !== startEpoch
      ) {
        return;
      }
      setLocalError("PowerGrades JSON の読み込みに失敗しました。");
    } finally {
      if (fileAbortRef.current === controller) {
        fileAbortRef.current = null;
      }
    }
  };

  return (
    <div
      data-testid="powergrades-gallery-panel"
      className="flex min-w-0 flex-col gap-1.5 overflow-hidden text-[10px] text-[var(--text-primary)]"
    >
      {/* Grab Still Compact Form (Editable Name + Category) */}
      <div className="flex min-w-0 items-center gap-1">
        <input
          type="text"
          value={stillName}
          disabled={!selectedClip}
          data-testid="powergrades-still-name-input"
          aria-label="保存するスチル名"
          placeholder={selectedClip ? `${selectedClip.name} スチル` : "スチル名を入力"}
          onChange={(e) => setStillName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && selectedClip) {
              e.preventDefault();
              handleGrabClick();
            }
          }}
          className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:placeholder:text-[var(--select-fg-disabled)] disabled:opacity-100"
        />
        <select
          value={stillCategory}
          disabled={!selectedClip}
          data-testid="powergrades-still-category-select"
          aria-label="スチルカテゴリ"
          onChange={(e) => setStillCategory(e.target.value as PowerGradeCategory)}
          className="h-[22px] w-[68px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {POWER_GRADE_CATEGORIES.map((cat) => (
            <option key={cat.id} value={cat.id}>
              {cat.label}
            </option>
          ))}
        </select>
      </div>

      {/* Primary Still Action (Copy/Paste is unified in the top Color bar) */}
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          disabled={!selectedClip}
          data-testid="powergrades-grab-still-btn"
          onClick={handleGrabClick}
          title="現在のクリップの色調・LUT・WB をスチル保存"
          className="flex h-[24px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <BookmarkPlus className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span>スチル保存</span>
        </button>
      </div>

      {/* Batch Apply Current Clip Grade to Entire Active Track */}
      <button
        type="button"
        disabled={!selectedClip || trackClipCount === 0 || !maskHasAny}
        data-testid="powergrades-batch-track-btn"
        onClick={onBatchApplyCurrentToTrack}
        title={`現在のクリップの色調 (${maskSummary}) を同トラック全 ${trackClipCount} クリップへ一括適用`}
        className="flex h-[24px] w-full min-w-0 items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
      >
        <span className="flex min-w-0 items-center gap-1">
          <Layers className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="whitespace-nowrap">トラック全体へ適用</span>
        </span>
        <span
          data-testid="powergrades-track-clip-count"
          className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--bg-panel)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
        >
          {effectiveTrackBadge}
        </span>
      </button>

      {/* Compact History / A-B Compare / Share Bar */}
      <div className="min-w-0 max-w-full space-y-1">
        <div className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1.25fr)_minmax(0,0.9fr)] gap-1">
          <button
            type="button"
            data-testid="powergrades-undo-btn"
            aria-label="履歴を1段階戻す"
            disabled={!canUndo}
            onClick={handleUndo}
            className="flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="powergrades-redo-btn"
            aria-label="履歴をやり直す"
            disabled={!canRedo}
            onClick={handleRedo}
            className="flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span>やり直し</span>
          </button>
          <button
            type="button"
            data-testid="powergrades-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((prev) => !prev)}
            className={`flex h-[22px] min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-0.5 text-[10px] ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有</span>
          </button>
        </div>

        <div
          data-testid="powergrades-ab-bar"
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1"
        >
          <button
            type="button"
            data-testid="powergrades-ab-apply-a"
            disabled={!abState.slotA}
            onClick={() => handleSwitchAb("A")}
            title={abState.slotA ? `A案: ${abState.slotA.name}` : "カードの A で記録"}
            className={`flex h-[22px] min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              abState.activeSlot === "A" && abState.slotA
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {abState.slotA ? "A案" : "A案 未記録"}
          </button>
          <button
            type="button"
            data-testid="powergrades-ab-apply-b"
            disabled={!abState.slotB}
            onClick={() => handleSwitchAb("B")}
            title={abState.slotB ? `B案: ${abState.slotB.name}` : "カードの B で記録"}
            className={`flex h-[22px] min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 text-[10px] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              abState.activeSlot === "B" && abState.slotB
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-semibold text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {abState.slotB ? "B案" : "B案 未記録"}
          </button>
          <span
            data-testid="powergrades-ab-diff-badge"
            title={
              abDiffLabels.length > 0 ? `差分項目: ${abDiffLabels.join(" / ")}` : "A/B 差分なし"
            }
            className={`flex h-[22px] shrink-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium tabular-nums ${
              abDiffCount > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {abDiffCount}
          </span>
        </div>
      </div>

      {/* Status / Confirmation Feedback */}
      {visibleStatus && (
        <div
          data-testid="powergrades-status"
          className="truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)]"
          title={visibleStatus}
        >
          {visibleStatus}
        </div>
      )}

      {/* Import Error Alert */}
      {visibleError && (
        <div
          role="alert"
          data-testid="powergrades-import-error"
          className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
        >
          {visibleError}
        </div>
      )}

      {/* Category Filter Pills */}
      <fieldset
        data-testid="powergrades-category-filter"
        className="m-0 flex flex-wrap gap-1 border-0 p-0 pt-0.5"
        aria-label="PowerGrades カテゴリ絞り込み"
      >
        {FILTER_TABS.map((tab) => {
          const active = activeFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={active}
              data-testid={`powergrades-filter-${tab.id}`}
              onClick={() => setActiveFilter(tab.id)}
              className={`h-[20px] rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </fieldset>

      {/* Search & Count */}
      <div className="flex min-w-0 items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
          <input
            type="text"
            data-testid="powergrades-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="スチルを検索"
            aria-label="スチルを検索"
            className="h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-5 pl-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              data-testid="powergrades-search-clear"
              aria-label="検索をクリア"
              onClick={() => setSearchQuery("")}
              className="absolute top-1/2 right-1 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
        <span
          data-testid="powergrades-count"
          className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)] tabular-nums"
        >
          表示 {filteredStills.length} / {filteredResult.totalInCategory} 件
        </span>
      </div>

      {/* 2-Column Gallery Grid of PowerGrade Still Cards */}
      {filteredStills.length === 0 ? (
        <div
          data-testid="powergrades-empty-state"
          className="rounded-[3px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-3 text-center text-[10px] text-[var(--text-secondary)]"
        >
          一致するスチルはありません。「スチル保存」で現在のルックを登録できます。
        </div>
      ) : (
        <div data-testid="powergrades-gallery-grid" className="grid min-w-0 grid-cols-2 gap-1.5">
          {filteredStills.map((still) => {
            const isFav = favoriteIds.includes(still.id);
            return (
              <div
                key={still.id}
                data-testid={`powergrade-card-${still.id}`}
                data-built-in={still.builtIn ? "true" : "false"}
                data-category={still.category}
                className="flex min-w-0 flex-col overflow-hidden rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
              >
                {/* 3-Stop Lift / Gamma / Gain Flat Color Swatch Bar */}
                <div
                  role="img"
                  data-testid={`powergrade-swatches-${still.id}`}
                  className="grid h-[14px] w-full grid-cols-3 border-b border-[var(--border-subtle)]"
                  aria-label={`${still.name} カラーパレット`}
                >
                  <span
                    title={`暗部 Lift (${still.swatches[0]})`}
                    style={{ backgroundColor: still.swatches[0] }}
                    className="block h-full w-full border-r border-[var(--border-subtle)]"
                  />
                  <span
                    title={`中間 Gamma (${still.swatches[1]})`}
                    style={{ backgroundColor: still.swatches[1] }}
                    className="block h-full w-full border-r border-[var(--border-subtle)]"
                  />
                  <span
                    title={`明部 Gain (${still.swatches[2]})`}
                    style={{ backgroundColor: still.swatches[2] }}
                    className="block h-full w-full"
                  />
                </div>

                {/* Still Metadata & Actions */}
                <div className="flex min-w-0 flex-1 flex-col gap-1 p-1.5">
                  <div className="flex min-w-0 items-start gap-1">
                    <button
                      type="button"
                      data-testid={`powergrade-fav-${still.id}`}
                      aria-label={`${still.name}をお気に入り${isFav ? "解除" : "登録"}`}
                      aria-pressed={isFav}
                      onClick={() => handleToggleFavorite(still.id)}
                      className={`mt-0.5 shrink-0 rounded-[2px] ${
                        isFav
                          ? "text-[var(--tone-amber-fg)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                    </button>
                    <div
                      className="line-clamp-2 min-w-0 flex-1 break-words text-[10px] font-medium leading-tight text-[var(--text-primary)]"
                      title={still.name}
                    >
                      {still.name}
                    </div>
                  </div>

                  <div className="flex min-w-0 items-center justify-between gap-1">
                    <span className="truncate whitespace-nowrap rounded-[2px] bg-[var(--bg-surface)] px-1 py-[1px] text-[10px] text-[var(--text-secondary)]">
                      {getPowerGradeCategoryLabel(still.category)}
                    </span>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        data-testid={`powergrade-record-a-${still.id}`}
                        aria-label={`${still.name} を A案へ記録`}
                        onClick={() => handleRecordAb("A", still)}
                        className="flex h-4 w-4 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                      >
                        A
                      </button>
                      <button
                        type="button"
                        data-testid={`powergrade-record-b-${still.id}`}
                        aria-label={`${still.name} を B案へ記録`}
                        onClick={() => handleRecordAb("B", still)}
                        className="flex h-4 w-4 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                      >
                        B
                      </button>
                      <button
                        type="button"
                        data-testid={`powergrade-duplicate-${still.id}`}
                        onClick={() => onDuplicateStill(still)}
                        title={`「${still.name}」をカスタムとして複製`}
                        aria-label={`${still.name} を複製`}
                        className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <CopyPlus className="h-2.5 w-2.5" />
                      </button>

                      {!still.builtIn && (
                        <button
                          type="button"
                          data-testid={`powergrade-delete-${still.id}`}
                          onClick={() => onDeleteStill(still.id)}
                          title={`「${still.name}」を削除`}
                          aria-label={`${still.name} を削除`}
                          className="flex h-4 w-4 items-center justify-center rounded-[2px] border border-transparent text-[var(--btn-danger-fg)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)]"
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-auto grid grid-cols-[2fr_3fr] gap-1 pt-0.5">
                    <button
                      type="button"
                      disabled={!selectedClip || !maskHasAny}
                      data-testid={`powergrade-apply-${still.id}`}
                      onClick={() => handleApplyWithHistory(still)}
                      title={`「${still.name}」を選択クリップへ適用 (${maskSummary})`}
                      className="h-[20px] min-w-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={trackClipCount === 0 || !maskHasAny}
                      data-testid={`powergrade-apply-track-${still.id}`}
                      onClick={() => onApplyStillToTrack(still)}
                      title={`「${still.name}」をアクティブトラック全 ${trackClipCount} クリップへ適用`}
                      className="h-[20px] min-w-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      全体適用
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 3-Format Color Sheet & Share Drawer */}
      {shareOpen && (
        <div
          data-testid="powergrades-share-drawer"
          className="min-w-0 max-w-full space-y-1.5 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5"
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
                data-testid={`powergrades-share-fmt-${fmt}`}
                aria-pressed={exportFormat === fmt}
                onClick={() => setExportFormat(fmt)}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border text-[10px] font-medium ${
                  exportFormat === fmt
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {sharePreview.guardReason ? (
            <p
              role="alert"
              data-testid="powergrades-share-guard"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {sharePreview.guardReason}
            </p>
          ) : (
            <textarea
              readOnly
              rows={4}
              data-testid="powergrades-share-preview"
              aria-label="書き出しプレビュー"
              value={sharePreview.text}
              className="w-full min-w-0 resize-none rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          )}

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              data-testid="powergrades-share-copy-btn"
              disabled={!sharePreview.canExport}
              onClick={() => void handleCopyShareText()}
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Copy className="h-3 w-3 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              data-testid="powergrades-share-download-btn"
              disabled={!sharePreview.canExport}
              onClick={handleDownloadShareText}
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Download className="h-3 w-3 shrink-0" />
              <span>書出</span>
            </button>
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div
              data-testid="powergrades-import-policy-row"
              className="flex min-w-0 items-center justify-between gap-1.5"
            >
              <label
                htmlFor="powergrades-import-policy"
                className="shrink-0 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id="powergrades-import-policy"
                data-testid="powergrades-import-policy-select"
                value={importPolicy}
                onChange={(e) => setImportPolicy(e.target.value as PowerGradeDuplicatePolicy)}
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
            </div>

            <textarea
              rows={2}
              data-testid="powergrades-import-textarea"
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder="取り込む JSON パックを貼り付け"
              aria-label="取り込む JSON データ"
              className="w-full min-w-0 resize-none rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            <button
              type="button"
              data-testid="powergrades-import-apply-btn"
              onClick={handleImportPackText}
              className="flex h-[22px] w-full items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              取込実行
            </button>
          </div>
        </div>
      )}

      {/* Compact JSON Export / Import Share Row */}
      <div
        data-testid="powergrades-json-actions"
        className="flex min-w-0 items-center justify-between gap-1 border-t border-[var(--border-subtle)] pt-1.5"
      >
        <span className="truncate text-[10px] text-[var(--text-secondary)]">ルック共有 (JSON)</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="powergrades-export-json-btn"
            onClick={handleExportClick}
            title="PowerGrades を JSON ファイルとして書き出し"
            className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            <Download className="h-2.5 w-2.5" />
            <span>書き出し</span>
          </button>

          <button
            type="button"
            data-testid="powergrades-import-json-btn"
            onClick={() => fileInputRef.current?.click()}
            title="JSON ファイルから PowerGrades を読み込み"
            className="flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
          >
            <Upload className="h-2.5 w-2.5" />
            <span>読み込み</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            data-testid="powergrades-import-file-input"
            aria-label="PowerGrades JSON ファイル読み込み"
            onChange={handleFileChange}
            className="hidden"
          />
        </div>
      </div>
    </div>
  );
}
