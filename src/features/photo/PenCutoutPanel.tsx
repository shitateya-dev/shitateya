import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  PenTool,
  Redo2,
  RotateCcw,
  Scissors,
  Share2,
  SplitSquareHorizontal,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyPenCutoutPreset,
  closePenCutoutPath,
  hasActivePenCutout,
  isDefaultPenCutoutConfig,
  PEN_CUTOUT_EXPAND_MAX,
  PEN_CUTOUT_EXPAND_MIN,
  PEN_CUTOUT_FEATHER_MAX,
  PEN_CUTOUT_FEATHER_MIN,
  PEN_CUTOUT_MIN_CLOSED_POINTS,
  PEN_CUTOUT_PRESETS,
  type PenCutoutConfig,
  type PenCutoutCurveMode,
  type PenCutoutPresetId,
  removeLastPenCutoutPoint,
  removePenCutoutPoint,
  reopenPenCutoutPath,
  resetPenCutoutConfig,
  togglePenCutoutBypass,
  togglePenCutoutEnabled,
  updatePenCutoutPoint,
} from "./penCutoutEngine";
import {
  applyPenCutoutParamsToConfig,
  arePenCutoutParamsEqual,
  countPenCutoutDiffs,
  createEmptyPenCutoutHistory,
  createEmptyPenCutoutPresetStore,
  deleteCustomPenCutoutRecipe,
  exportPenCutoutPackJson,
  extractPenCutoutParams,
  filterPenCutoutRecipes,
  formatPenCutoutParamsSummary,
  importPenCutoutPackJson,
  listAllPenCutoutRecipes,
  loadPenCutoutClipboard,
  loadPenCutoutPresetStore,
  type PenCutoutImportConflictPolicy,
  type PenCutoutRecipeParams,
  pushPenCutoutHistory,
  saveCustomPenCutoutRecipe,
  savePenCutoutClipboard,
  stepRedoPenCutoutHistory,
  stepUndoPenCutoutHistory,
  togglePenCutoutRecipeFavorite,
} from "./penCutoutPresetStore";
import { VectorBooleanOffsetStudioPanel } from "./VectorBooleanOffsetStudioPanel";

export interface PenCutoutPanelProps {
  config: PenCutoutConfig;
  layerName?: string;
  editActive: boolean;
  disabled?: boolean;
  onChange: (next: PenCutoutConfig) => void;
  onToggleEditActive: () => void;
  onReset?: () => void;
}

function formatPxValue(value: number, signed = false): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  if (signed && rounded > 0.04) return `+${text}px`;
  if (Math.abs(rounded) < 0.05) return "0px";
  return `${text}px`;
}

interface PenCutoutSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  bipolar?: boolean;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onChange: (value: number) => void;
}

function arePenCutoutConfigsEqual(a: PenCutoutConfig, b: PenCutoutConfig): boolean {
  if (
    a.enabled !== b.enabled ||
    a.bypassed !== b.bypassed ||
    a.closed !== b.closed ||
    a.invert !== b.invert ||
    a.curveMode !== b.curveMode ||
    a.presetId !== b.presetId ||
    Math.abs(a.featherPx - b.featherPx) > 1e-6 ||
    Math.abs(a.expandPx - b.expandPx) > 1e-6 ||
    a.points.length !== b.points.length
  ) {
    return false;
  }
  return a.points.every(
    (pt, i) => Math.abs(pt.x - b.points[i].x) < 1e-6 && Math.abs(pt.y - b.points[i].y) < 1e-6,
  );
}

function PenCutoutSlider({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  bipolar = false,
  disabled,
  sliderDrafts,
  onChange,
}: PenCutoutSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = Math.max(1e-6, max - min);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / span));
  const fillLeftPct = bipolar ? Math.min(50, ratio * 100) : 0;
  const fillWidthPct = bipolar ? Math.abs(ratio * 100 - 50) : ratio * 100;

  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (Math.abs(nextVal - value) > 1e-6) {
          onChange(nextVal);
        }
      });

  const handleResetZero = () => {
    if (disabled || Math.abs(value) < 1e-6) return;
    onChange(0);
  };

  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-[var(--text-secondary)]">{label}</span>
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-value`}
          onDoubleClick={handleResetZero}
          title="ダブルクリックで 0 に戻す"
          className="min-w-[46px] shrink-0 cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatPxValue(displayValue, bipolar)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          {bipolar && (
            <span
              aria-hidden="true"
              className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-secondary)]"
            />
          )}
          <span
            className="absolute top-0 h-[2px] bg-[var(--accent-focus)]"
            style={{ left: `${fillLeftPct}%`, width: `${fillWidthPct}%` }}
          />
        </div>
        <input
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={1}
          value={displayValue}
          disabled={disabled}
          {...binding}
          onChange={(e) => binding?.onChange(e)}
          onDoubleClick={handleResetZero}
          className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

const COMPACT_BTN_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const COMPACT_BTN_ACTIVE_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

/**
 * Compact Japanese Non-Destructive Pen / Polygonal Lasso & Smooth Bézier Cutout Mask Panel.
 */
export function PenCutoutPanel({
  config,
  layerName,
  editActive,
  disabled = false,
  onChange,
  onToggleEditActive,
  onReset,
}: PenCutoutPanelProps) {
  const isActive = hasActivePenCutout(config);
  const isDefault = isDefaultPenCutoutConfig(config);
  const controlsDisabled = disabled || !config.enabled;
  const pointCount = config.points.length;
  const canClose = !config.closed && pointCount >= PEN_CUTOUT_MIN_CLOSED_POINTS;
  const sliderDrafts = useStudioRangeSliderDrafts();

  const currentParams = useMemo(() => extractPenCutoutParams(config), [config]);

  const [presetStore, setPresetStore] = useState(createEmptyPenCutoutPresetStore);
  const [clipboardParams, setClipboardParams] = useState<PenCutoutRecipeParams | null>(null);
  const [history, setHistory] = useState(createEmptyPenCutoutHistory);
  const [slotA, setSlotA] = useState<PenCutoutRecipeParams | null>(null);
  const [slotB, setSlotB] = useState<PenCutoutRecipeParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipeQuery, setRecipeQuery] = useState("");
  const [newRecipeName, setNewRecipeName] = useState("");
  const [newRecipeMemo, setNewRecipeMemo] = useState("");
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const [conflictPolicy, setConflictPolicy] = useState<PenCutoutImportConflictPolicy>("skip");
  const [importText, setImportText] = useState("");
  const [shareNotice, setShareNotice] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPresetStore(loadPenCutoutPresetStore());
    setClipboardParams(loadPenCutoutClipboard());
  }, []);

  useEffect(() => {
    if (controlsDisabled) {
      sliderDrafts.cancelActive();
    }
  }, [controlsDisabled, sliderDrafts]);

  const statusText = config.bypassed
    ? "比較中"
    : !config.enabled
      ? "一時無効"
      : isActive
        ? `切抜中(${pointCount}点)`
        : editActive || pointCount > 0
          ? `描画中(${pointCount}点)`
          : "未作成";

  const commitWithHistory = (next: PenCutoutConfig) => {
    if (arePenCutoutConfigsEqual(config, next)) return;
    setHistory((prev) => pushPenCutoutHistory(prev, currentParams));
    setActiveSlot(null);
    onChange(next);
  };

  const applyParamsWithHistory = (target: PenCutoutRecipeParams, recordHistory: boolean) => {
    if (arePenCutoutParamsEqual(currentParams, target)) return;
    sliderDrafts.cancelActive();
    if (recordHistory) {
      setHistory((prev) => pushPenCutoutHistory(prev, currentParams));
    }
    onChange(applyPenCutoutParamsToConfig(config, target));
  };

  const handleReset = () => {
    if (disabled) return;
    setHistory((prev) => pushPenCutoutHistory(prev, currentParams));
    setActiveSlot(null);
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetPenCutoutConfig(config.showPathOverlay));
  };

  const handleApplyPreset = (presetId: PenCutoutPresetId) => {
    if (disabled) return;
    const next = applyPenCutoutPreset(presetId, config);
    commitWithHistory(next);
  };

  const handlePointCoordChange = (pointId: string, axis: "x" | "y", raw: string) => {
    if (controlsDisabled) return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const prevPt = config.points.find((p) => p.id === pointId);
    const next = updatePenCutoutPoint(config, pointId, { [axis]: parsed });
    const nextPt = next.points.find((p) => p.id === pointId);
    if (prevPt && nextPt && Math.abs(prevPt[axis] - nextPt[axis]) < 1e-9) return;
    commitWithHistory(next);
  };

  const handleUndoParams = () => {
    const stepped = stepUndoPenCutoutHistory(history, currentParams);
    if (!stepped) return;
    setHistory(stepped.history);
    setActiveSlot(null);
    applyParamsWithHistory(stepped.nextParams, false);
    setNotice({ kind: "info", text: "切り抜き設定を1つ戻しました。" });
  };

  const handleRedoParams = () => {
    const stepped = stepRedoPenCutoutHistory(history, currentParams);
    if (!stepped) return;
    setHistory(stepped.history);
    setActiveSlot(null);
    applyParamsWithHistory(stepped.nextParams, false);
    setNotice({ kind: "info", text: "切り抜き設定をやり直しました。" });
  };

  const handleCopySettings = () => {
    const saved = savePenCutoutClipboard(currentParams);
    setClipboardParams(saved);
    setNotice({ kind: "info", text: "現在の設定をコピーしました。" });
  };

  const handlePasteSettings = () => {
    if (!clipboardParams || controlsDisabled) return;
    setActiveSlot(null);
    applyParamsWithHistory(clipboardParams, true);
    setNotice({ kind: "info", text: "コピー済みの設定を貼り付けました。" });
  };

  const handleSaveSlot = (slot: "A" | "B") => {
    if (slot === "A") setSlotA(currentParams);
    else setSlotB(currentParams);
    setActiveSlot(slot);
    setNotice({ kind: "info", text: `${slot}案に現在の設定を記録しました。` });
  };

  const handleApplySlot = (slot: "A" | "B") => {
    const target = slot === "A" ? slotA : slotB;
    if (!target || controlsDisabled) return;
    setActiveSlot(slot);
    applyParamsWithHistory(target, true);
    setNotice({ kind: "info", text: `${slot}案の設定に切り替えました。` });
  };

  const handleSaveRecipe = () => {
    const res = saveCustomPenCutoutRecipe(presetStore, {
      label: newRecipeName,
      memo: newRecipeMemo,
      params: currentParams,
    });
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setNewRecipeName("");
    setNewRecipeMemo("");
    setNotice({ kind: "info", text: `「${res.recipe.label}」を保存しました。` });
  };

  const handleToggleFavorite = (recipeId: string) => {
    setPresetStore((prev) => togglePenCutoutRecipeFavorite(prev, recipeId));
  };

  const handleDeleteRecipe = (recipeId: string, label: string) => {
    const res = deleteCustomPenCutoutRecipe(presetStore, recipeId);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setNotice({ kind: "info", text: `「${label}」を削除しました。` });
  };

  const exportResult = useMemo(
    () => exportPenCutoutPackJson(presetStore.customRecipes),
    [presetStore.customRecipes],
  );

  const handleCopyJson = async () => {
    if (!exportResult.ok) {
      setShareNotice({ kind: "error", text: exportResult.error });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(exportResult.json);
        setShareNotice({
          kind: "info",
          text: `独自レシピ ${exportResult.count}件 をコピーしました。`,
        });
      } else {
        setShareNotice({ kind: "error", text: "クリップボードへ書き込めませんでした。" });
      }
    } catch {
      setShareNotice({ kind: "error", text: "クリップボードへのコピーに失敗しました。" });
    }
  };

  const handleDownloadJson = () => {
    if (!exportResult.ok) {
      setShareNotice({ kind: "error", text: exportResult.error });
      return;
    }
    try {
      const blob = new Blob([exportResult.json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "pen-cutout-recipes.json";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setShareNotice({
        kind: "info",
        text: `独自レシピ ${exportResult.count}件 を書き出しました。`,
      });
    } catch {
      setShareNotice({ kind: "error", text: "設定ファイルの書き出しに失敗しました。" });
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result : "";
      setImportText(text);
      setShareNotice({
        kind: "info",
        text: "ファイルを読み込みました。取り込みを押してください。",
      });
    };
    reader.onerror = () => {
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
    };
    reader.readAsText(file);
    event.target.value = "";
  };

  const handleImportJson = () => {
    const res = importPenCutoutPackJson(presetStore, importText, conflictPolicy);
    if (!res.ok) {
      setShareNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setShareNotice({ kind: "info", text: res.summary });
  };

  const allRecipes = useMemo(() => listAllPenCutoutRecipes(presetStore), [presetStore]);
  const filteredRecipes = useMemo(
    () => filterPenCutoutRecipes(allRecipes, recipeQuery),
    [allRecipes, recipeQuery],
  );
  const abDiffCount = useMemo(() => countPenCutoutDiffs(slotA, slotB), [slotA, slotB]);
  const customCount = presetStore.customRecipes.length;

  return (
    <section
      data-testid="pen-cutout-panel"
      aria-label="ペン切り抜き（自由輪郭パス）"
      className="min-w-0 max-w-full space-y-1.5 overflow-hidden px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Visibility Row */}
      <div className="flex min-w-0 items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive || editActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            <Scissors className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="pen-cutout-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium tabular-nums ${
              config.bypassed || !config.enabled
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive || editActive
                  ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            {statusText}
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="pen-cutout-master-toggle"
          aria-pressed={config.enabled}
          aria-label="ペン切り抜きの有効切替"
          title={config.enabled ? "ペン切り抜きを一時無効にする" : "ペン切り抜きを有効にする"}
          onClick={() => onChange(togglePenCutoutEnabled(config))}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.enabled
              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {config.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{config.enabled ? "有効" : "無効"}</span>
        </button>
      </div>

      {/* Primary Interactive Draw Toggle */}
      <button
        type="button"
        disabled={controlsDisabled}
        data-testid="pen-cutout-edit-toggle"
        aria-pressed={editActive}
        onClick={onToggleEditActive}
        className={`flex h-[26px] w-full min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
          editActive
            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]/50"
            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        <PenTool className="h-3 w-3 shrink-0" />
        <span className="truncate">
          {editActive ? "輪郭パス編集中（画面をクリック・ドラッグ）" : "画面上で輪郭を描く"}
        </span>
      </button>

      {/* Path Close / Undo Point Actions */}
      <div className="grid grid-cols-2 gap-1">
        {config.closed ? (
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="pen-cutout-reopen-btn"
            onClick={() => commitWithHistory(reopenPenCutoutPath(config))}
            className={COMPACT_BTN_CLASS}
          >
            <PenTool className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">パスを開いて編集</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={controlsDisabled || !canClose}
            data-testid="pen-cutout-close-btn"
            onClick={() => commitWithHistory(closePenCutoutPath(config))}
            className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              canClose
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            }`}
          >
            <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">パスを閉じて切り抜き</span>
          </button>
        )}

        <button
          type="button"
          disabled={controlsDisabled || pointCount === 0}
          data-testid="pen-cutout-undo-point-btn"
          onClick={() => commitWithHistory(removeLastPenCutoutPoint(config))}
          className={COMPACT_BTN_CLASS}
        >
          <Undo2 className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">最後の点を戻す</span>
        </button>
      </div>

      {(config.bypassed || !config.enabled) && (
        <div
          data-testid="pen-cutout-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          {config.bypassed
            ? "元画像と比較中 — 切り抜き前の画素を表示しています"
            : "一時無効中 — 切り抜き前の画素を表示しています"}
        </div>
      )}

      {/* Curve Mode & Inside/Outside Direction */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <label className="flex min-w-0 items-center justify-between gap-2 text-[10px]">
          <span className="shrink-0 text-[var(--text-secondary)]">輪郭モード</span>
          <select
            data-testid="pen-cutout-curve-mode-select"
            aria-label="輪郭モード"
            disabled={controlsDisabled}
            value={config.curveMode}
            onChange={(e) => {
              const nextMode = e.target.value as PenCutoutCurveMode;
              if (nextMode === config.curveMode) return;
              commitWithHistory({
                ...config,
                curveMode: nextMode,
              });
            }}
            className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <option value="polygon">直線（多角形パス）</option>
            <option value="smooth_bezier">滑らかな曲線（ベジェ）</option>
          </select>
        </label>

        <div className="space-y-1">
          <div className="text-[10px] font-medium text-[var(--text-secondary)]">切り抜き範囲</div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="pen-cutout-keep-inside-btn"
              aria-pressed={!config.invert}
              onClick={() => {
                if (!config.invert) return;
                commitWithHistory({ ...config, invert: false });
              }}
              className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                !config.invert
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              内側を残す
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="pen-cutout-keep-outside-btn"
              aria-pressed={config.invert}
              onClick={() => {
                if (config.invert) return;
                commitWithHistory({ ...config, invert: true });
              }}
              className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                config.invert
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              外側を残す
            </button>
          </div>
        </div>
      </div>

      {/* Feather & Edge Expand/Contract Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">境界の仕上げ</div>
        <PenCutoutSlider
          testId="pen-cutout-feather-slider"
          draftKey="featherPx"
          label="境界ぼかし（フェザー）"
          value={config.featherPx}
          min={PEN_CUTOUT_FEATHER_MIN}
          max={PEN_CUTOUT_FEATHER_MAX}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(featherPx) => commitWithHistory({ ...config, featherPx })}
        />
        <PenCutoutSlider
          testId="pen-cutout-expand-slider"
          draftKey="expandPx"
          label="輪郭の拡張・縮小"
          value={config.expandPx}
          min={PEN_CUTOUT_EXPAND_MIN}
          max={PEN_CUTOUT_EXPAND_MAX}
          bipolar
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(expandPx) => commitWithHistory({ ...config, expandPx })}
        />
      </div>

      {/* Built-in Japanese Presets (5 protected types) */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">切り抜きプリセット</span>
          <span
            data-testid="pen-cutout-active-preset"
            className="truncate text-[10px] text-[var(--text-secondary)]"
          >
            {config.presetId ? "プリセット適用中" : isActive ? "カスタムパス" : "標準"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {PEN_CUTOUT_PRESETS.map((preset) => {
            const selected = config.presetId === preset.id && config.enabled && !config.bypassed;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`pen-cutout-preset-${preset.id}`}
                data-pen-cutout-preset={preset.id}
                onClick={() => handleApplyPreset(preset.id)}
                className={`flex w-full min-w-0 items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{preset.label}</span>
                {selected && (
                  <span className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                    選択中
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Overlay Guide Toggle */}
      <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
          <span className="truncate">編集パス線をプレビューに表示（書出には非反映）</span>
          <input
            type="checkbox"
            data-testid="pen-cutout-overlay-toggle"
            aria-label="編集パス線をプレビューに表示"
            disabled={controlsDisabled}
            checked={config.showPathOverlay}
            onChange={(e) => {
              if (e.target.checked === config.showPathOverlay) return;
              onChange({ ...config, showPathOverlay: e.target.checked });
            }}
            className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Collapsible Vertex List & Numeric Fine-Tuning */}
      <details
        data-testid="pen-cutout-points-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
          <span>頂点座標を数値で微調整 ({pointCount}点)</span>
          <span className="text-[10px] text-[var(--text-secondary)]">開閉</span>
        </summary>
        <div
          data-testid="pen-cutout-points-list"
          className="max-h-36 space-y-1 overflow-y-auto border-t border-[var(--border-subtle)] p-1.5 font-mono text-[10px] tabular-nums"
        >
          {pointCount === 0 ? (
            <p className="font-sans text-[10px] text-[var(--text-secondary)]">
              「画面上で輪郭を描く」を押してキャンバス上をクリックすると頂点が追加されます。
            </p>
          ) : (
            config.points.map((pt, index) => (
              <div
                key={pt.id}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5"
              >
                <span className="w-5 shrink-0 font-sans text-[10px] font-semibold text-[var(--text-secondary)]">
                  #{index + 1}
                </span>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-secondary)]">X</span>
                  <input
                    type="number"
                    data-testid={`pen-cutout-point-${index}-x`}
                    aria-label={`頂点${index + 1} X座標`}
                    min={0}
                    max={1}
                    step={0.01}
                    value={pt.x}
                    disabled={controlsDisabled}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Escape" || e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.blur();
                      }
                    }}
                    onChange={(e) => handlePointCoordChange(pt.id, "x", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-secondary)]">Y</span>
                  <input
                    type="number"
                    data-testid={`pen-cutout-point-${index}-y`}
                    aria-label={`頂点${index + 1} Y座標`}
                    min={0}
                    max={1}
                    step={0.01}
                    value={pt.y}
                    disabled={controlsDisabled}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Escape" || e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.blur();
                      }
                    }}
                    onChange={(e) => handlePointCoordChange(pt.id, "y", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  data-testid={`pen-cutout-point-${index}-delete`}
                  aria-label={`頂点${index + 1}を削除`}
                  title="この頂点を削除"
                  onClick={() => commitWithHistory(removePenCutoutPoint(config, pt.id))}
                  className="shrink-0 rounded-[2px] border border-transparent p-0.5 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </details>

      {/* Compare Original & Reset Row */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={disabled || !config.closed || pointCount < PEN_CUTOUT_MIN_CLOSED_POINTS}
          data-testid="pen-cutout-bypass-btn"
          aria-pressed={config.bypassed}
          onClick={() => onChange(togglePenCutoutBypass(config))}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.bypassed
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">元画像と比較</span>
        </button>

        <button
          type="button"
          disabled={disabled || (isDefault && config.enabled && !config.bypassed)}
          data-testid="pen-cutout-reset-btn"
          onClick={handleReset}
          className="flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">リセット</span>
        </button>
      </div>

      {/* Workflow Ops: Bidirectional Undo/Redo, Copy/Paste, A/B Compare, Drawers */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={controlsDisabled || history.past.length === 0}
            data-testid="pen-cutout-param-undo-btn"
            title="切り抜き設定を1つ戻す"
            onClick={handleUndoParams}
            className={COMPACT_BTN_CLASS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">戻す</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || history.future.length === 0}
            data-testid="pen-cutout-param-redo-btn"
            title="切り抜き設定をやり直す"
            onClick={handleRedoParams}
            className={COMPACT_BTN_CLASS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">進む</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="pen-cutout-copy-btn"
            title="現在の切り抜き設定をコピー"
            onClick={handleCopySettings}
            className={COMPACT_BTN_CLASS}
          >
            <Copy className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">コピー</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !clipboardParams}
            data-testid="pen-cutout-paste-btn"
            title="コピー済みの切り抜き設定を貼り付け"
            onClick={handlePasteSettings}
            className={COMPACT_BTN_CLASS}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">貼付</span>
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="pen-cutout-slot-a-save-btn"
            onClick={() => handleSaveSlot("A")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">A記録</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !slotA}
            aria-pressed={activeSlot === "A"}
            data-testid="pen-cutout-slot-a-apply-btn"
            onClick={() => handleApplySlot("A")}
            className={activeSlot === "A" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">A案</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="pen-cutout-slot-b-save-btn"
            onClick={() => handleSaveSlot("B")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">B記録</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !slotB}
            aria-pressed={activeSlot === "B"}
            data-testid="pen-cutout-slot-b-apply-btn"
            onClick={() => handleApplySlot("B")}
            className={activeSlot === "B" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">B案</span>
          </button>
        </div>

        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            aria-expanded={recipesOpen}
            data-testid="pen-cutout-recipes-toggle-btn"
            onClick={() => setRecipesOpen((prev) => !prev)}
            className={`flex-1 ${recipesOpen ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}`}
          >
            <Bookmark className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">レシピ ({allRecipes.length})</span>
            {recipesOpen ? (
              <ChevronUp className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <ChevronDown className="h-2.5 w-2.5 shrink-0" />
            )}
          </button>
          <button
            type="button"
            aria-expanded={shareOpen}
            data-testid="pen-cutout-share-toggle-btn"
            onClick={() => setShareOpen((prev) => !prev)}
            className={`flex-1 ${shareOpen ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">共有</span>
            {shareOpen ? (
              <ChevronUp className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <ChevronDown className="h-2.5 w-2.5 shrink-0" />
            )}
          </button>
          <span
            data-testid="pen-cutout-ab-diff-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium tabular-nums ${
              abDiffCount > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {abDiffCount}
          </span>
        </div>

        {(notice || presetStore.warning) && (
          <div
            data-testid="pen-cutout-workflow-notice"
            className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              notice?.kind === "error" || (!notice && presetStore.warning)
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
            }`}
          >
            {notice?.text ?? presetStore.warning}
          </div>
        )}
      </div>

      {/* Collapsible Recipe Library Drawer */}
      {recipesOpen && (
        <div
          data-testid="pen-cutout-recipe-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={recipeQuery}
              data-testid="pen-cutout-recipe-search-input"
              aria-label="レシピ検索"
              placeholder="レシピ名・メモを検索"
              onChange={(e) => setRecipeQuery(e.target.value)}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {recipeQuery && (
              <button
                type="button"
                aria-label="検索をクリア"
                data-testid="pen-cutout-recipe-search-clear-btn"
                onClick={() => setRecipeQuery("")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div
            data-testid="pen-cutout-recipe-count"
            className="text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            表示 {filteredRecipes.length} / {allRecipes.length} 件（独自 {customCount}件）
          </div>

          <div
            data-testid="pen-cutout-recipe-list"
            className="max-h-48 space-y-1 overflow-y-auto pr-0.5"
          >
            {filteredRecipes.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                該当するレシピがありません。
              </div>
            ) : (
              filteredRecipes.map((recipe) => (
                <div
                  key={recipe.id}
                  data-testid={`pen-cutout-recipe-row-${recipe.label}`}
                  className="flex min-w-0 items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                >
                  <button
                    type="button"
                    aria-pressed={recipe.favorite}
                    aria-label={`${recipe.label}をお気に入りに切替`}
                    data-testid={`pen-cutout-recipe-fav-${recipe.label}`}
                    onClick={() => handleToggleFavorite(recipe.id)}
                    className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                      recipe.favorite
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Star
                      className="h-2.5 w-2.5"
                      fill={recipe.favorite ? "currentColor" : "none"}
                    />
                  </button>
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    data-testid={`pen-cutout-recipe-apply-${recipe.label}`}
                    onClick={() => {
                      setActiveSlot(null);
                      applyParamsWithHistory(recipe.params, true);
                      setNotice({ kind: "info", text: `「${recipe.label}」を適用しました。` });
                    }}
                    className="min-w-0 flex-1 rounded-[2px] px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {recipe.label}
                      </span>
                      {recipe.isBuiltIn && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-secondary)]">
                      {formatPenCutoutParamsSummary(recipe.params)}
                    </div>
                    {recipe.memo && (
                      <div className="truncate text-[10px] text-[var(--text-secondary)]">
                        {recipe.memo}
                      </div>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={recipe.isBuiltIn}
                    aria-label={
                      recipe.isBuiltIn
                        ? `${recipe.label}は既定のため削除不可`
                        : `${recipe.label}を削除`
                    }
                    title={recipe.isBuiltIn ? "既定見本は削除できません" : "削除"}
                    data-testid={`pen-cutout-recipe-delete-${recipe.label}`}
                    onClick={() => handleDeleteRecipe(recipe.id, recipe.label)}
                    className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <input
              type="text"
              value={newRecipeName}
              maxLength={40}
              data-testid="pen-cutout-recipe-name-input"
              aria-label="保存するレシピ名"
              placeholder="新しいレシピ名（例: EC商品ソフト）"
              onChange={(e) => setNewRecipeName(e.target.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <input
              type="text"
              value={newRecipeMemo}
              maxLength={120}
              data-testid="pen-cutout-recipe-memo-input"
              aria-label="保存するレシピのメモ"
              placeholder="メモ（任意）"
              onChange={(e) => setNewRecipeMemo(e.target.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="pen-cutout-recipe-save-btn"
              onClick={handleSaveRecipe}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              <span>現在設定を保存</span>
            </button>
          </div>
        </div>
      )}

      {/* Collapsible JSON Pack Share Drawer */}
      {shareOpen && (
        <div
          data-testid="pen-cutout-share-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">設定データの共有</span>
            <span className="tabular-nums">独自 {customCount}件</span>
          </div>

          <pre
            data-testid="pen-cutout-export-preview"
            className="max-h-28 w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
          >
            {exportResult.ok ? exportResult.json : exportResult.error}
          </pre>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="pen-cutout-export-copy-btn"
              onClick={() => void handleCopyJson()}
              className={COMPACT_BTN_CLASS}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">コピー</span>
            </button>
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="pen-cutout-export-download-btn"
              onClick={handleDownloadJson}
              className={COMPACT_BTN_CLASS}
            >
              <Download className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">書き出し</span>
            </button>
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <label
                htmlFor="pen-cutout-import-policy"
                className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id="pen-cutout-import-policy"
                data-testid="pen-cutout-import-policy-select"
                value={conflictPolicy}
                onChange={(e) => setConflictPolicy(e.target.value as PenCutoutImportConflictPolicy)}
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
              <button
                type="button"
                data-testid="pen-cutout-import-file-btn"
                onClick={() => fileInputRef.current?.click()}
                className={`${COMPACT_BTN_CLASS} shrink-0 px-1.5`}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>読込</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={handleFileChange}
              />
            </div>

            <textarea
              rows={3}
              value={importText}
              data-testid="pen-cutout-import-textarea"
              aria-label="取り込む設定データ"
              placeholder="JSON形式のレシピデータを貼り付け"
              onChange={(e) => setImportText(e.target.value)}
              className="w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            <button
              type="button"
              data-testid="pen-cutout-import-apply-btn"
              onClick={handleImportJson}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>取り込み</span>
            </button>
          </div>

          {shareNotice && (
            <div
              data-testid="pen-cutout-share-notice"
              className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                shareNotice.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              }`}
            >
              {shareNotice.text}
            </div>
          )}
        </div>
      )}
      <VectorBooleanOffsetStudioPanel layerName={layerName} disabled={disabled} />
    </section>
  );
}
