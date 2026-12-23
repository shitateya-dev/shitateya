import {
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  LayoutGrid,
  Redo2,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ExportedVideoVariantResultDto,
  VideoAspectReframeModeDto,
  VideoVariantTargetSpecDto,
} from "../../generated/bindings";
import {
  buildMultiAspectVariantTargets,
  buildVariantPreviewFilename,
  DEFAULT_MULTI_ASPECT_PRESET_IDS,
  formatVariantFileSize,
  VIDEO_MULTI_ASPECT_PRESETS,
  VIDEO_REFRAME_MODE_OPTIONS,
  type VideoMultiAspectPresetId,
} from "./videoMultiAspectPlan";
import {
  BUILT_IN_MULTI_ASPECT_PLANS,
  computeMultiAspectDiff,
  createMultiAspectCustomPlan,
  createMultiAspectHistory,
  filterMultiAspectPlans,
  formatMultiAspectPackJson,
  formatMultiAspectPlanCsv,
  formatMultiAspectPlanMarkdown,
  importMultiAspectPackJson,
  loadMultiAspectCustomPlans,
  MULTI_ASPECT_HISTORY_MAX,
  type MultiAspectImportConflictPolicy,
  type MultiAspectPlanConfig,
  type MultiAspectPlanPreset,
  pushMultiAspectHistory,
  redoMultiAspectHistory,
  removeMultiAspectCustomPlan,
  saveMultiAspectCustomPlans,
  toggleMultiAspectPlanFavorite,
  undoMultiAspectHistory,
} from "./videoMultiAspectPlanStore";

export interface VideoMultiAspectSectionProps {
  baseFileName: string;
  projectWidth: number;
  projectHeight: number;
  disabled?: boolean;
  onExportVariants: (
    variants: VideoVariantTargetSpecDto[],
  ) => Promise<ExportedVideoVariantResultDto[] | null>;
}

type MultiAspectShareFormat = "markdown" | "csv" | "json";

function triggerPlanFileDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const DISABLED_BTN_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export function VideoMultiAspectSection({
  baseFileName,
  projectWidth,
  projectHeight,
  disabled = false,
  onExportVariants,
}: VideoMultiAspectSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [selectedIds, setSelectedIds] = useState<VideoMultiAspectPresetId[]>([
    ...DEFAULT_MULTI_ASPECT_PRESET_IDS,
  ]);
  const [reframeMode, setReframeMode] = useState<VideoAspectReframeModeDto>("blur_fill");
  const [subtitleSafeReflow, setSubtitleSafeReflow] = useState(true);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ExportedVideoVariantResultDto[] | null>(null);

  const currentConfig: MultiAspectPlanConfig = useMemo(
    () => ({ selectedIds, reframeMode, subtitleSafeReflow }),
    [selectedIds, reframeMode, subtitleSafeReflow],
  );

  const [history, setHistory] = useState(() => createMultiAspectHistory(currentConfig));
  const skipNextHistoryRef = useRef(false);
  useEffect(() => {
    if (skipNextHistoryRef.current) {
      skipNextHistoryRef.current = false;
      return;
    }
    setHistory((prev) => pushMultiAspectHistory(prev, currentConfig));
  }, [currentConfig]);

  const applyConfig = useCallback((next: MultiAspectPlanConfig, recordHistory: boolean) => {
    skipNextHistoryRef.current = true;
    if (recordHistory) {
      setHistory((prev) => pushMultiAspectHistory(prev, next));
    }
    setSelectedIds([...next.selectedIds]);
    setReframeMode(next.reframeMode);
    setSubtitleSafeReflow(next.subtitleSafeReflow);
  }, []);

  const [snapshotA, setSnapshotA] = useState<MultiAspectPlanConfig | null>(null);
  const [snapshotB, setSnapshotB] = useState<MultiAspectPlanConfig | null>(null);

  const [plansDrawerOpen, setPlansDrawerOpen] = useState(false);
  const [shareDrawerOpen, setShareDrawerOpen] = useState(false);

  const [customPlans, setCustomPlans] = useState<MultiAspectPlanPreset[]>(
    () => loadMultiAspectCustomPlans().plans,
  );
  const [corruptNotice, setCorruptNotice] = useState<string | null>(() => {
    const initial = loadMultiAspectCustomPlans();
    if (initial.storageCorrupt) {
      return "保存されていた独自展開プランが破損していたため、初期状態で読み込みました。";
    }
    if (initial.recoveredCorruptCount > 0) {
      return `破損していた項目 ${initial.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });

  const [planQuery, setPlanQuery] = useState("");
  const [planNameInput, setPlanNameInput] = useState("");
  const [planMemoInput, setPlanMemoInput] = useState("");
  const [planNotice, setPlanNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [shareFormat, setShareFormat] = useState<MultiAspectShareFormat>("markdown");
  const [shareNotice, setShareNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [importPolicy, setImportPolicy] = useState<MultiAspectImportConflictPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [importNotice, setImportNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  const selectedVariants = useMemo(
    () => buildMultiAspectVariantTargets(selectedIds, reframeMode, subtitleSafeReflow),
    [reframeMode, selectedIds, subtitleSafeReflow],
  );

  const activeReframeOption = useMemo(
    () =>
      VIDEO_REFRAME_MODE_OPTIONS.find((opt) => opt.id === reframeMode) ??
      VIDEO_REFRAME_MODE_OPTIONS[0],
    [reframeMode],
  );

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const handleUndo = () => {
    if (!canUndo) return;
    const next = undoMultiAspectHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    setHistory(next);
    applyConfig(target, false);
  };

  const handleRedo = () => {
    if (!canRedo) return;
    const next = redoMultiAspectHistory(history);
    const target = next.entries[next.index];
    if (!target) return;
    setHistory(next);
    applyConfig(target, false);
  };

  const abDiff = useMemo(
    () => computeMultiAspectDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );

  const allPlans = useMemo(() => [...BUILT_IN_MULTI_ASPECT_PLANS, ...customPlans], [customPlans]);
  const filteredPlans = useMemo(
    () => filterMultiAspectPlans(allPlans, planQuery),
    [allPlans, planQuery],
  );

  const jsonPackResult = useMemo(() => formatMultiAspectPackJson(customPlans), [customPlans]);
  const sharePreviewText = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatMultiAspectPlanMarkdown(baseFileName, currentConfig, customPlans);
    }
    if (shareFormat === "csv") {
      return formatMultiAspectPlanCsv(baseFileName, currentConfig, customPlans);
    }
    return jsonPackResult.ok ? jsonPackResult.json : "";
  }, [shareFormat, baseFileName, currentConfig, customPlans, jsonPackResult]);

  const togglePreset = (presetId: VideoMultiAspectPresetId) => {
    setSelectedIds((prev) =>
      prev.includes(presetId) ? prev.filter((id) => id !== presetId) : [...prev, presetId],
    );
  };

  const handleSaveCustomPlan = () => {
    const res = createMultiAspectCustomPlan(
      {
        label: planNameInput,
        memo: planMemoInput,
        ...currentConfig,
      },
      customPlans,
    );
    if (!res.ok) {
      setPlanNotice({ kind: "error", text: res.error });
      return;
    }
    saveMultiAspectCustomPlans(res.nextCustomPlans);
    setCustomPlans(res.nextCustomPlans);
    setPlanNameInput("");
    setPlanMemoInput("");
    setPlanNotice({ kind: "ok", text: `「${res.plan.label}」を保存しました。` });
  };

  const handleToggleFavorite = (planId: string) => {
    const next = toggleMultiAspectPlanFavorite(customPlans, planId);
    saveMultiAspectCustomPlans(next);
    setCustomPlans(next);
  };

  const handleDeletePlan = (plan: MultiAspectPlanPreset) => {
    if (plan.isBuiltIn) return;
    const next = removeMultiAspectCustomPlan(customPlans, plan.id);
    saveMultiAspectCustomPlans(next);
    setCustomPlans(next);
    setPlanNotice({ kind: "ok", text: `「${plan.label}」を削除しました。` });
  };

  const handleCopyShare = async () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setShareNotice({ kind: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreviewText);
        setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} をコピーしました。` });
      } else {
        setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
      }
    } catch {
      setShareNotice({ kind: "error", text: "クリップボードへコピーできませんでした。" });
    }
  };

  const handleDownloadShare = () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setShareNotice({ kind: "error", text: jsonPackResult.error ?? "JSON書き出しできません。" });
      return;
    }
    if (shareFormat === "markdown") {
      triggerPlanFileDownload(
        "multi-aspect-plan.md",
        sharePreviewText,
        "text/markdown;charset=utf-8",
      );
    } else if (shareFormat === "csv") {
      triggerPlanFileDownload("multi-aspect-plan.csv", sharePreviewText, "text/csv;charset=utf-8");
    } else {
      triggerPlanFileDownload(
        "multi-aspect-plans-pack.json",
        sharePreviewText,
        "application/json;charset=utf-8",
      );
    }
    setShareNotice({ kind: "ok", text: `${shareFormat.toUpperCase()} を書き出しました。` });
  };

  const handleImportJson = () => {
    const res = importMultiAspectPackJson(importJsonText, customPlans, importPolicy);
    if (!res.ok) {
      setImportNotice({ kind: "error", text: res.error ?? "取り込みに失敗しました。" });
      return;
    }
    saveMultiAspectCustomPlans(res.nextCustomPlans);
    setCustomPlans(res.nextCustomPlans);
    const { added, overwritten, renamed, skipped, rejected } = res.summary;
    setImportNotice({
      kind: "ok",
      text: `追加${added}・上書き${overwritten}・別名${renamed}・スキップ${skipped}・除外${rejected}`,
    });
    setImportJsonText("");
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        setImportNotice(null);
      }
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  const handleBatchExport = async () => {
    if (disabled || running || selectedVariants.length === 0) return;
    setRunning(true);
    setResults(null);
    try {
      const exported = await onExportVariants(selectedVariants);
      if (exported && exported.length > 0) {
        setResults(exported);
      }
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      data-testid="video-multiaspect-section"
      className="rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
    >
      <button
        type="button"
        data-testid="video-multiaspect-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
          )}
          <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">複数縦横比へ一括書き出し（ショート・SNS展開）</span>
        </span>
        <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-[var(--text-secondary)]">
          16:9 / 9:16 / 1:1 / 4:5
        </span>
      </button>

      {expanded && (
        <div
          data-testid="video-multiaspect-panel"
          className="space-y-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5"
        >
          <p className="m-0 text-[10px] leading-relaxed text-[var(--text-secondary)]">
            元の作品（{projectWidth}×{projectHeight}
            ）の編集や字幕設定を一切変更せず、選択した全サイズの MP4
            を自動リフレームしてまとめて書き出します。
          </p>

          {/* Compact History, A/B Comparison & Drawer Toggles */}
          <div
            data-testid="video-multiaspect-ops-toolbar"
            className="flex flex-wrap items-center gap-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
          >
            <button
              type="button"
              data-testid="multiaspect-undo-btn"
              disabled={!canUndo}
              onClick={handleUndo}
              className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              <Undo2 className="h-2.5 w-2.5" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="multiaspect-redo-btn"
              disabled={!canRedo}
              onClick={handleRedo}
              className={`inline-flex h-[22px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              <Redo2 className="h-2.5 w-2.5" />
              <span>進む</span>
            </button>
            <span
              data-testid="multiaspect-history-count"
              className="text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              履歴 {history.index + 1}/{MULTI_ASPECT_HISTORY_MAX}
            </span>

            <span className="mx-0.5 h-3 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="multiaspect-record-a-btn"
              onClick={() => setSnapshotA({ ...currentConfig, selectedIds: [...selectedIds] })}
              className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              案A記録
            </button>
            <button
              type="button"
              data-testid="multiaspect-apply-a-btn"
              disabled={!snapshotA}
              onClick={() => snapshotA && applyConfig(snapshotA, true)}
              className={`inline-flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              案A
            </button>
            <button
              type="button"
              data-testid="multiaspect-record-b-btn"
              onClick={() => setSnapshotB({ ...currentConfig, selectedIds: [...selectedIds] })}
              className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              案B記録
            </button>
            <button
              type="button"
              data-testid="multiaspect-apply-b-btn"
              disabled={!snapshotB}
              onClick={() => snapshotB && applyConfig(snapshotB, true)}
              className={`inline-flex h-[22px] items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              案B
            </button>
            {snapshotA && snapshotB && (
              <span
                data-testid="multiaspect-ab-diff-badge"
                title={`本数差: ${abDiff.variantCountDelta >= 0 ? "+" : ""}${abDiff.variantCountDelta}本`}
                className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
              >
                差分 {abDiff.count}項目
              </span>
            )}

            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                data-testid="multiaspect-plans-toggle"
                aria-expanded={plansDrawerOpen}
                onClick={() => setPlansDrawerOpen((prev) => !prev)}
                className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] ${
                  plansDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <BookmarkPlus className="h-3 w-3" />
                <span className="tabular-nums">展開プラン ({customPlans.length})</span>
              </button>
              <button
                type="button"
                data-testid="multiaspect-share-toggle"
                aria-expanded={shareDrawerOpen}
                onClick={() => setShareDrawerOpen((prev) => !prev)}
                className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-2 text-[10px] ${
                  shareDrawerOpen
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Share2 className="h-3 w-3" />
                <span>共有</span>
              </button>
            </div>
          </div>

          {/* Collapsible Custom Plans Drawer */}
          {plansDrawerOpen && (
            <div
              data-testid="multiaspect-plans-drawer"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
            >
              {corruptNotice && (
                <div
                  role="status"
                  data-testid="multiaspect-corrupt-notice"
                  className="flex items-start justify-between gap-2 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  <span>{corruptNotice}</span>
                  <button
                    type="button"
                    aria-label="復旧通知を閉じる"
                    onClick={() => setCorruptNotice(null)}
                    className="shrink-0 rounded-[2px] text-[var(--tone-amber-fg)] hover:opacity-80"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 gap-1 sm:grid-cols-[1fr_1fr_auto]">
                <input
                  type="text"
                  data-testid="multiaspect-plan-name"
                  value={planNameInput}
                  onChange={(e) => setPlanNameInput(e.target.value)}
                  placeholder="プラン名 (例: 新商品SNS展開)"
                  className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <input
                  type="text"
                  data-testid="multiaspect-plan-memo"
                  value={planMemoInput}
                  onChange={(e) => setPlanMemoInput(e.target.value)}
                  placeholder="任意メモ (用途・媒体)"
                  className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <button
                  type="button"
                  data-testid="multiaspect-plan-save-btn"
                  onClick={handleSaveCustomPlan}
                  className="inline-flex h-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  保存
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    data-testid="multiaspect-plan-search"
                    value={planQuery}
                    onChange={(e) => setPlanQuery(e.target.value)}
                    placeholder="プラン名・メモ・比率・本数で検索"
                    className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pl-5 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                </div>
                <span
                  data-testid="multiaspect-plan-filtered-count"
                  className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums"
                >
                  表示 {filteredPlans.length} / {allPlans.length} 件
                </span>
              </div>

              {planNotice && (
                <div
                  role={planNotice.kind === "error" ? "alert" : "status"}
                  data-testid="multiaspect-plan-notice"
                  className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                    planNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {planNotice.text}
                </div>
              )}

              <div
                data-testid="multiaspect-plan-list"
                className="max-h-32 space-y-1 overflow-y-auto"
              >
                {filteredPlans.map((plan) => (
                  <div
                    key={plan.id}
                    data-testid="multiaspect-plan-item"
                    className="flex items-start gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                  >
                    {!plan.isBuiltIn ? (
                      <button
                        type="button"
                        aria-label={`${plan.label} をお気に入り${plan.favorite ? "解除" : "登録"}`}
                        aria-pressed={plan.favorite}
                        onClick={() => handleToggleFavorite(plan.id)}
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${
                          plan.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--tone-amber-fg)]"
                        }`}
                      >
                        <Star
                          className="h-3 w-3"
                          fill={plan.favorite ? "currentColor" : "none"}
                          strokeWidth={1.7}
                        />
                      </button>
                    ) : (
                      <span className="mt-0.5 shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                        既定
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        applyConfig(plan, true);
                        setPlanNotice({ kind: "ok", text: `「${plan.label}」を適用しました。` });
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                          {plan.label}
                        </span>
                        <span className="shrink-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
                          {plan.selectedIds.length}本
                        </span>
                      </div>
                      {plan.memo && (
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {plan.memo}
                        </div>
                      )}
                    </button>
                    {!plan.isBuiltIn && (
                      <button
                        type="button"
                        aria-label={`${plan.label} を削除`}
                        onClick={() => handleDeletePlan(plan)}
                        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg-hover)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                ))}
                {filteredPlans.length === 0 && (
                  <p className="py-1.5 text-center text-[10px] text-[var(--text-secondary)]">
                    条件に一致する展開プランがありません。
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Collapsible 3-Format Share & Safe JSON Import Drawer */}
          {shareDrawerOpen && (
            <div
              data-testid="multiaspect-share-drawer"
              className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <div className="flex gap-1">
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      data-testid={`multiaspect-share-tab-${tab.id}`}
                      aria-pressed={shareFormat === tab.id}
                      onClick={() => {
                        setShareFormat(tab.id);
                        setShareNotice(null);
                      }}
                      className={`h-[22px] rounded-[2px] border px-2 text-[10px] ${
                        shareFormat === tab.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1">
                  <button
                    type="button"
                    data-testid="multiaspect-share-copy-btn"
                    onClick={() => void handleCopyShare()}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    data-testid="multiaspect-share-download-btn"
                    onClick={handleDownloadShare}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5" />
                    <span>書出</span>
                  </button>
                </div>
              </div>

              {shareFormat === "json" && !jsonPackResult.ok ? (
                <div
                  role="status"
                  data-testid="multiaspect-share-empty-guard"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {jsonPackResult.error}
                </div>
              ) : (
                <textarea
                  readOnly
                  aria-label="展開計画表プレビュー"
                  data-testid="multiaspect-share-preview"
                  rows={4}
                  value={sharePreviewText}
                  className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-[1.35] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
              )}

              {shareNotice && (
                <div
                  role={shareNotice.kind === "error" ? "alert" : "status"}
                  data-testid="multiaspect-share-notice"
                  className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                    shareNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {shareNotice.text}
                </div>
              )}

              <div className="h-[1px] bg-[var(--border-subtle)]" />

              <div className="flex flex-wrap items-center gap-1.5">
                <label
                  htmlFor="multiaspect-import-policy"
                  className="shrink-0 text-[10px] font-medium text-[var(--text-secondary)]"
                >
                  重複時の扱い:
                </label>
                <select
                  id="multiaspect-import-policy"
                  data-testid="multiaspect-import-policy"
                  value={importPolicy}
                  onChange={(e) =>
                    setImportPolicy(e.target.value as MultiAspectImportConflictPolicy)
                  }
                  className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  data-testid="multiaspect-import-file-btn"
                  onClick={() => fileInputRef.current?.click()}
                  className="ml-auto inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Upload className="h-2.5 w-2.5" />
                  <span>ファイル選択</span>
                </button>
                <button
                  type="button"
                  data-testid="multiaspect-import-btn"
                  onClick={handleImportJson}
                  className="inline-flex h-[22px] items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  取り込み
                </button>
              </div>

              <textarea
                data-testid="multiaspect-import-input"
                rows={2}
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
                placeholder="取り込む JSON 展開プランパックを貼り付け"
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
              />

              {importNotice && (
                <div
                  role={importNotice.kind === "error" ? "alert" : "status"}
                  data-testid="multiaspect-import-notice"
                  className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                    importNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {importNotice.text}
                </div>
              )}
            </div>
          )}

          {/* Target aspect ratio checkboxes */}
          <div className="space-y-1">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">
              書き出す縦横比ターゲット
            </span>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {VIDEO_MULTI_ASPECT_PRESETS.map((preset) => {
                const checked = selectedIds.includes(preset.id);
                return (
                  <label
                    key={preset.id}
                    data-multiaspect-target={preset.id}
                    className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-[3px] border px-2 py-1.5 text-[10.5px] ${
                      checked
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      data-testid={`video-multiaspect-check-${preset.id}`}
                      checked={checked}
                      onChange={() => togglePreset(preset.id)}
                      className="shrink-0 accent-[var(--accent-focus)]"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      <span className="block truncate font-medium text-[var(--text-primary)]">
                        {preset.shortLabel}
                      </span>
                      <span className="block truncate font-mono text-[10px] text-[var(--text-secondary)] tabular-nums">
                        {preset.width}×{preset.height} · {preset.aspectLabel}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Reframe mode selector & subtitle reflow toggle */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block min-w-0 space-y-1">
              <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                映像の収め方（自動リフレーム）
              </span>
              <select
                aria-label="複数縦横比の映像の収め方"
                data-testid="video-multiaspect-reframe-select"
                value={reframeMode}
                onChange={(e) => setReframeMode(e.target.value as VideoAspectReframeModeDto)}
                className="w-full rounded-[3px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 py-1 text-[11px] font-medium text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)]"
              >
                {VIDEO_REFRAME_MODE_OPTIONS.map((option) => (
                  <option
                    key={option.id}
                    value={option.id}
                    className="bg-[var(--select-option-bg)] text-[var(--select-option-fg)]"
                  >
                    {option.label}
                  </option>
                ))}
              </select>
              <span className="block text-[10px] leading-snug text-[var(--text-secondary)]">
                {activeReframeOption.description}
              </span>
            </label>

            <div className="flex flex-col justify-between gap-1.5">
              <label className="flex cursor-pointer items-start gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10.5px] text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  data-testid="video-multiaspect-subtitle-reflow"
                  checked={subtitleSafeReflow}
                  onChange={(e) => setSubtitleSafeReflow(e.target.checked)}
                  className="mt-0.5 shrink-0 accent-[var(--accent-focus)]"
                />
                <span className="min-w-0 leading-snug">
                  <span className="block font-medium">字幕を縦長・正方形の安全圏へ自動調整</span>
                  <span className="block text-[10px] text-[var(--text-secondary)]">
                    文字サイズと改行を横幅 86% の安全圏内へ自動収束させます
                  </span>
                </span>
              </label>
            </div>
          </div>

          {/* Generated filenames preview */}
          <div className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-medium text-[var(--text-secondary)]">
                生成されるファイル名（{selectedVariants.length} 本）
              </span>
              <span className="text-[10px] text-[var(--text-secondary)]">
                選択フォルダへ一括保存
              </span>
            </div>
            {selectedVariants.length === 0 ? (
              <p className="m-0 text-[10px] text-[var(--status-warn)]">
                書き出す縦横比を 1 つ以上選択してください。
              </p>
            ) : (
              <ul
                data-testid="video-multiaspect-filename-list"
                className="m-0 flex list-none flex-wrap gap-1 p-0"
              >
                {selectedVariants.map((variant) => (
                  <li
                    key={variant.id}
                    data-multiaspect-filename={variant.id}
                    className="max-w-full truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-primary)]"
                  >
                    {buildVariantPreviewFilename(baseFileName, variant.outputSuffix)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Action button */}
          <div className="flex items-center justify-end">
            <button
              type="button"
              data-testid="video-multiaspect-export-btn"
              disabled={disabled || running || selectedVariants.length === 0}
              onClick={() => void handleBatchExport()}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-[3px] border enabled:border-transparent bg-[var(--accent-focus)] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLS}`}
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span>
                {running
                  ? "複数縦横比を書き出し中..."
                  : `選択した ${selectedVariants.length} 本を一括書き出し`}
              </span>
            </button>
          </div>

          {/* Batch completion summary */}
          {results && results.length > 0 && (
            <div
              data-testid="video-multiaspect-results"
              className="space-y-1 rounded-[3px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2.5 py-2 text-[10px]"
            >
              <div className="flex items-center gap-1.5 font-semibold text-[var(--tone-emerald-fg)]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>{results.length} 本の一括書き出しが完了しました</span>
              </div>
              <ul className="m-0 space-y-0.5 pl-5 text-[var(--text-primary)]">
                {results.map((item) => (
                  <li key={item.variantId} className="truncate tabular-nums">
                    {item.width}×{item.height} · {item.outputPath} (
                    {formatVariantFileSize(item.fileSizeBytes)})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
