import {
  Bandage,
  Bookmark,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Paintbrush,
  Redo2,
  RotateCcw,
  Share2,
  Sparkles,
  SplitSquareHorizontal,
  Stamp,
  Star,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { BrushDynamicsStudioPanel } from "./BrushDynamicsStudioPanel";
import {
  hasActiveRetouchHeal,
  type LayerRetouchHealState,
  RETOUCH_BLEND_STRENGTH_MAX,
  RETOUCH_BLEND_STRENGTH_MIN,
  RETOUCH_HARDNESS_MAX,
  RETOUCH_HARDNESS_MIN,
  RETOUCH_OPACITY_MAX,
  RETOUCH_OPACITY_MIN,
  RETOUCH_RADIUS_PX_MAX,
  RETOUCH_RADIUS_PX_MIN,
  type RetouchMode,
} from "./retouchHealEngine";
import {
  areRetouchHealParamsEqual,
  countRetouchHealDiffs,
  createEmptyRetouchHealHistory,
  createEmptyRetouchHealPresetStore,
  deleteCustomRetouchHealRecipe,
  exportRetouchHealPackJson,
  extractRetouchHealParams,
  filterRetouchHealRecipes,
  formatRetouchHealParamsSummary,
  importRetouchHealPackJson,
  listAllRetouchHealRecipes,
  loadRetouchHealClipboard,
  loadRetouchHealPresetStore,
  pushRetouchHealHistory,
  type RetouchHealBrushRecipeParams,
  type RetouchHealImportConflictPolicy,
  saveCustomRetouchHealRecipe,
  saveRetouchHealClipboard,
  stepRedoRetouchHealHistory,
  stepUndoRetouchHealHistory,
  toggleRetouchHealRecipeFavorite,
} from "./retouchHealPresetStore";
import type { RetouchBrushParamsPatch } from "./retouchHealStore";

export interface RetouchHealPanelProps {
  state: LayerRetouchHealState;
  projectId?: string;
  layerName?: string;
  paintActive: boolean;
  pickingCloneSource: boolean;
  disabled?: boolean;
  onSetMode: (mode: RetouchMode) => void;
  onUpdateBrushParams: (patch: RetouchBrushParamsPatch) => void;
  onTogglePaintActive: () => void;
  onStartPickCloneSource: () => void;
  onToggleEnabled: () => void;
  onToggleShowBeforeOriginal: (showBefore: boolean) => void;
  onUndoLastStroke: () => void;
  onClearStrokes: () => void;
  onQuickDemoHeal: () => void;
}

interface CompactRetouchSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onCommit: (value: number) => void;
}

function CompactRetouchSlider({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  suffix,
  disabled,
  sliderDrafts,
  onCommit,
}: CompactRetouchSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / Math.max(1e-6, max - min)));
  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const rounded = Math.round(nextVal);
        if (rounded === Math.round(value)) return;
        onCommit(rounded);
      });
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span
          className={`truncate ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
          }`}
        >
          {label}
        </span>
        <span
          data-testid={`${testId}-value`}
          className={`min-w-[40px] shrink-0 rounded-[2px] border px-1 py-0 text-right font-mono text-[10px] tabular-nums ${
            disabled
              ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
              : "border-transparent bg-[var(--bg-panel)] text-[var(--text-primary)]"
          }`}
        >
          {Math.round(displayValue)}
          {suffix}
        </span>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span
            className={`absolute top-0 left-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
            }`}
            style={{ width: `${ratio * 100}%` }}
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
          onPointerDown={binding?.onPointerDown}
          onChange={binding?.onChange}
          onPointerUp={binding?.onPointerUp}
          onPointerCancel={binding?.onPointerCancel}
          onLostPointerCapture={binding?.onLostPointerCapture}
          onKeyDown={binding?.onKeyDown}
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
 * Compact Japanese Non-Destructive Spot Healing Brush & Clone Stamp Inspector Panel.
 */
export function RetouchHealPanel({
  state,
  projectId,
  layerName,
  paintActive,
  pickingCloneSource,
  disabled = false,
  onSetMode,
  onUpdateBrushParams,
  onTogglePaintActive,
  onStartPickCloneSource,
  onToggleEnabled,
  onToggleShowBeforeOriginal,
  onUndoLastStroke,
  onClearStrokes,
  onQuickDemoHeal,
}: RetouchHealPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const strokeCount = state.strokes.length;
  const spotHealCount = state.strokes.filter((s) => s.kind === "spot_heal").length;
  const cloneStampCount = strokeCount - spotHealCount;
  const isActive = hasActiveRetouchHeal(state);
  const controlsDisabled = disabled || !state.enabled;

  const currentParams = useMemo(
    () =>
      extractRetouchHealParams({
        activeMode: state.activeMode,
        radiusPx: state.radiusPx,
        hardness: state.hardness,
        opacity: state.opacity,
        blendStrength: state.blendStrength,
        aligned: state.aligned,
      }),
    [
      state.activeMode,
      state.radiusPx,
      state.hardness,
      state.opacity,
      state.blendStrength,
      state.aligned,
    ],
  );

  // Persistent recipe library & clipboard (hydrated in useEffect for SSR safety)
  const [presetStore, setPresetStore] = useState(createEmptyRetouchHealPresetStore);
  const [clipboardParams, setClipboardParams] = useState<RetouchHealBrushRecipeParams | null>(null);
  const [history, setHistory] = useState(createEmptyRetouchHealHistory);
  const [slotA, setSlotA] = useState<RetouchHealBrushRecipeParams | null>(null);
  const [slotB, setSlotB] = useState<RetouchHealBrushRecipeParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipeQuery, setRecipeQuery] = useState("");
  const [newRecipeName, setNewRecipeName] = useState("");
  const [newRecipeMemo, setNewRecipeMemo] = useState("");
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const [conflictPolicy, setConflictPolicy] = useState<RetouchHealImportConflictPolicy>("skip");
  const [importText, setImportText] = useState("");
  const [shareNotice, setShareNotice] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );
  const [brushDynamicsOpen, setBrushDynamicsOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPresetStore(loadRetouchHealPresetStore());
    setClipboardParams(loadRetouchHealClipboard());
  }, []);

  const prevValuesRef = useRef({
    layerName,
    activeMode: state.activeMode,
    radiusPx: state.radiusPx,
    hardness: state.hardness,
    opacity: state.opacity,
    blendStrength: state.blendStrength,
  });

  useEffect(() => {
    if (controlsDisabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [controlsDisabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevValuesRef.current;
    const contextChanged = prev.layerName !== layerName || prev.activeMode !== state.activeMode;
    const draggedValueChanged =
      (sliderDrafts.isKeyDragging("radius") && prev.radiusPx !== state.radiusPx) ||
      (sliderDrafts.isKeyDragging("hardness") && prev.hardness !== state.hardness) ||
      (sliderDrafts.isKeyDragging("opacity") && prev.opacity !== state.opacity) ||
      (sliderDrafts.isKeyDragging("blendStrength") && prev.blendStrength !== state.blendStrength);
    if (contextChanged || draggedValueChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevValuesRef.current = {
      layerName,
      activeMode: state.activeMode,
      radiusPx: state.radiusPx,
      hardness: state.hardness,
      opacity: state.opacity,
      blendStrength: state.blendStrength,
    };
  }, [
    layerName,
    state.activeMode,
    state.radiusPx,
    state.hardness,
    state.opacity,
    state.blendStrength,
    sliderDrafts,
  ]);

  const applyParamsWithHistory = (
    target: RetouchHealBrushRecipeParams,
    recordHistory: boolean,
  ): void => {
    if (areRetouchHealParamsEqual(currentParams, target)) return;
    sliderDrafts.cancelActive(undefined, false);
    if (recordHistory) {
      setHistory((prev) => pushRetouchHealHistory(prev, currentParams));
    }
    if (target.activeMode !== state.activeMode) onSetMode(target.activeMode);
    const patch: {
      radiusPx?: number;
      hardness?: number;
      opacity?: number;
      blendStrength?: number;
      aligned?: boolean;
    } = {};
    if (target.radiusPx !== Math.round(state.radiusPx)) {
      patch.radiusPx = target.radiusPx;
    }
    if (target.hardness !== Math.round(state.hardness)) {
      patch.hardness = target.hardness;
    }
    if (target.opacity !== Math.round(state.opacity)) {
      patch.opacity = target.opacity;
    }
    if (target.blendStrength !== Math.round(state.blendStrength)) {
      patch.blendStrength = target.blendStrength;
    }
    if (target.aligned !== Boolean(state.aligned)) {
      patch.aligned = target.aligned;
    }
    if (Object.keys(patch).length > 0) {
      onUpdateBrushParams(patch);
    }
  };

  const handleSetMode = (mode: RetouchMode) => {
    if (disabled || state.activeMode === mode) return;
    sliderDrafts.cancelActive(undefined, false);
    setHistory((prev) => pushRetouchHealHistory(prev, currentParams));
    setActiveSlot(null);
    onSetMode(mode);
  };

  const handleUpdateParams = (patch: RetouchBrushParamsPatch) => {
    setHistory((prev) => pushRetouchHealHistory(prev, currentParams));
    setActiveSlot(null);
    onUpdateBrushParams(patch);
  };

  const handleUndoParams = () => {
    const stepped = stepUndoRetouchHealHistory(history, currentParams);
    if (!stepped) return;
    setHistory(stepped.history);
    setActiveSlot(null);
    applyParamsWithHistory(stepped.nextParams, false);
    setNotice({ kind: "info", text: "修復設定を1つ戻しました。" });
  };

  const handleRedoParams = () => {
    const stepped = stepRedoRetouchHealHistory(history, currentParams);
    if (!stepped) return;
    setHistory(stepped.history);
    setActiveSlot(null);
    applyParamsWithHistory(stepped.nextParams, false);
    setNotice({ kind: "info", text: "修復設定をやり直しました。" });
  };

  const handleCopySettings = () => {
    const saved = saveRetouchHealClipboard(currentParams);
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
    const res = saveCustomRetouchHealRecipe(presetStore, {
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
    setPresetStore((prev) => toggleRetouchHealRecipeFavorite(prev, recipeId));
  };

  const handleDeleteRecipe = (recipeId: string, label: string) => {
    const res = deleteCustomRetouchHealRecipe(presetStore, recipeId);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setNotice({ kind: "info", text: `「${label}」を削除しました。` });
  };

  const exportResult = useMemo(
    () => exportRetouchHealPackJson(presetStore.customRecipes),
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
      anchor.download = "retouch-heal-recipes.json";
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
    const res = importRetouchHealPackJson(presetStore, importText, conflictPolicy);
    if (!res.ok) {
      setShareNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setShareNotice({ kind: "info", text: res.summary });
  };

  const allRecipes = useMemo(() => listAllRetouchHealRecipes(presetStore), [presetStore]);
  const filteredRecipes = useMemo(
    () => filterRetouchHealRecipes(allRecipes, recipeQuery),
    [allRecipes, recipeQuery],
  );
  const abDiffCount = useMemo(() => countRetouchHealDiffs(slotA, slotB), [slotA, slotB]);
  const customCount = presetStore.customRecipes.length;

  const statusText = state.showBeforeOriginal
    ? "元画像比較中"
    : !state.enabled
      ? "一時無効"
      : strokeCount > 0
        ? `${strokeCount}回適用`
        : "未適用";

  return (
    <section
      data-testid="retouch-heal-panel"
      aria-label="スポット修復・コピースタンプ"
      className="min-w-0 max-w-full space-y-1.5 overflow-hidden px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Visibility Row */}
      <div className="flex min-w-0 items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            {state.activeMode === "clone_stamp" ? (
              <Stamp className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : (
              <Bandage className="h-2.5 w-2.5" strokeWidth={1.85} />
            )}
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="retouch-heal-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1 py-0 text-[10px] font-medium ${
              state.showBeforeOriginal || !state.enabled
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive
                  ? "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            {statusText}
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="retouch-heal-master-toggle"
          aria-pressed={state.enabled}
          aria-label="レタッチの有効切替"
          title={state.enabled ? "レタッチを一時無効にする" : "レタッチを有効にする"}
          onClick={onToggleEnabled}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.enabled
              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {state.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{state.enabled ? "有効" : "無効"}</span>
        </button>
      </div>

      {/* Mode Switcher: Spot Heal / Clone Stamp */}
      <fieldset aria-label="レタッチ種別" className="m-0 grid grid-cols-2 gap-1 border-0 p-0">
        <button
          type="button"
          aria-pressed={state.activeMode === "spot_heal"}
          disabled={disabled}
          data-testid="retouch-mode-spot-heal"
          onClick={() => handleSetMode("spot_heal")}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.activeMode === "spot_heal"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Bandage className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">スポット修復</span>
        </button>
        <button
          type="button"
          aria-pressed={state.activeMode === "clone_stamp"}
          disabled={disabled}
          data-testid="retouch-mode-clone-stamp"
          onClick={() => handleSetMode("clone_stamp")}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.activeMode === "clone_stamp"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Stamp className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">コピースタンプ</span>
        </button>
      </fieldset>

      {/* Interactive Canvas Painting Toggle + Clone Source Picker */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-paint-toggle-btn"
            aria-pressed={paintActive}
            onClick={onTogglePaintActive}
            className={`flex min-w-[136px] grow items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              paintActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
            }`}
          >
            <Paintbrush className="h-3 w-3 shrink-0" strokeWidth={1.9} />
            <span className="truncate">
              {paintActive ? "レタッチ描画を終了" : "レタッチ描画を開始"}
            </span>
          </button>

          {state.activeMode === "clone_stamp" && (
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="retouch-pick-source-btn"
              aria-pressed={pickingCloneSource}
              onClick={onStartPickCloneSource}
              className={`flex shrink-0 grow items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors sm:grow-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                pickingCloneSource
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Crosshair className="h-3 w-3 shrink-0" />
              <span>基準点を指定</span>
            </button>
          )}
        </div>

        <div
          data-testid="retouch-mode-guide"
          className="text-[10px] leading-snug text-[var(--text-secondary)]"
        >
          {state.activeMode === "spot_heal" ? (
            "写真上のゴミやシミをクリック・ドラッグして周囲の質感へなじませます。"
          ) : pickingCloneSource ? (
            <span className="text-[var(--tone-cyan-fg)]">
              写真上のコピー元をクリックして基準点を決定してください。
            </span>
          ) : state.cloneSource ? (
            `コピー基準点: 横 ${Math.round(state.cloneSource.x * 100)}% / 縦 ${Math.round(state.cloneSource.y * 100)}%（Alt+クリックで再指定）`
          ) : (
            "Alt+クリックまたは「基準点を指定」でコピー元を選んでから描画します。"
          )}
        </div>
      </div>

      {/* Brush Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <CompactRetouchSlider
          testId="retouch-radius-slider"
          draftKey="radius"
          label="サイズ"
          value={state.radiusPx}
          min={RETOUCH_RADIUS_PX_MIN}
          max={RETOUCH_RADIUS_PX_MAX}
          suffix="px"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(radiusPx) => handleUpdateParams({ radiusPx })}
        />
        <CompactRetouchSlider
          testId="retouch-hardness-slider"
          draftKey="hardness"
          label="硬さ"
          value={state.hardness}
          min={RETOUCH_HARDNESS_MIN}
          max={RETOUCH_HARDNESS_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(hardness) => handleUpdateParams({ hardness })}
        />
        <CompactRetouchSlider
          testId="retouch-opacity-slider"
          draftKey="opacity"
          label="不透明度"
          value={state.opacity}
          min={RETOUCH_OPACITY_MIN}
          max={RETOUCH_OPACITY_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(opacity) => handleUpdateParams({ opacity })}
        />
        {state.activeMode === "spot_heal" ? (
          <CompactRetouchSlider
            testId="retouch-blend-strength-slider"
            draftKey="blendStrength"
            label="なじませ強さ"
            value={state.blendStrength}
            min={RETOUCH_BLEND_STRENGTH_MIN}
            max={RETOUCH_BLEND_STRENGTH_MAX}
            suffix="%"
            disabled={controlsDisabled}
            sliderDrafts={sliderDrafts}
            onCommit={(blendStrength) => handleUpdateParams({ blendStrength })}
          />
        ) : (
          <label
            className={`flex items-center justify-between gap-2 pt-0.5 text-[10px] ${
              controlsDisabled
                ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                : "cursor-pointer text-[var(--text-secondary)]"
            }`}
          >
            <span>基準点を連動</span>
            <input
              type="checkbox"
              data-testid="retouch-aligned-checkbox"
              checked={state.aligned}
              disabled={controlsDisabled}
              onChange={(e) => {
                if (controlsDisabled || e.target.checked === state.aligned) return;
                handleUpdateParams({ aligned: e.target.checked });
              }}
              className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
          </label>
        )}
      </div>

      {/* Before/After Compare + Undo / Clear + Quick Heal Helper */}
      <div className="space-y-1">
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="retouch-compare-btn"
            aria-pressed={state.showBeforeOriginal}
            onClick={() => onToggleShowBeforeOriginal(!state.showBeforeOriginal)}
            className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.showBeforeOriginal
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">元画像と比較</span>
          </button>

          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="retouch-undo-btn"
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              onUndoLastStroke();
            }}
            className={COMPACT_BTN_CLASS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">1つ戻す</span>
          </button>

          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="retouch-clear-btn"
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              onClearStrokes();
            }}
            className={COMPACT_BTN_CLASS}
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">すべて戻す</span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-1.5 text-[10px] text-[var(--text-secondary)]">
          <span data-testid="retouch-stroke-summary" className="truncate tabular-nums">
            履歴: {strokeCount}件（修復 {spotHealCount} / 複製 {cloneStampCount}）
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-quick-heal-btn"
            onClick={onQuickDemoHeal}
            title="中央の写り込みをワンクリックでスポット修復"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Sparkles className="h-2.5 w-2.5 shrink-0" />
            <span>中央を試し修復</span>
          </button>
        </div>
      </div>

      {/* Workflow Ops: Bidirectional Param Undo/Redo, Copy/Paste, A/B Compare, Drawers */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={controlsDisabled || history.past.length === 0}
            data-testid="retouch-param-undo-btn"
            title="修復設定を1つ戻す"
            onClick={handleUndoParams}
            className={COMPACT_BTN_CLASS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">戻す</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || history.future.length === 0}
            data-testid="retouch-param-redo-btn"
            title="修復設定をやり直す"
            onClick={handleRedoParams}
            className={COMPACT_BTN_CLASS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">進む</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-copy-btn"
            title="現在の修復設定をコピー"
            onClick={handleCopySettings}
            className={COMPACT_BTN_CLASS}
          >
            <Copy className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">コピー</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !clipboardParams}
            data-testid="retouch-paste-btn"
            title="コピー済みの修復設定を貼り付け"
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
            data-testid="retouch-slot-a-save-btn"
            onClick={() => handleSaveSlot("A")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">A記録</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !slotA}
            aria-pressed={activeSlot === "A"}
            data-testid="retouch-slot-a-apply-btn"
            onClick={() => handleApplySlot("A")}
            className={activeSlot === "A" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">A案</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-slot-b-save-btn"
            onClick={() => handleSaveSlot("B")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">B記録</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !slotB}
            aria-pressed={activeSlot === "B"}
            data-testid="retouch-slot-b-apply-btn"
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
            data-testid="retouch-recipes-toggle-btn"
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
            data-testid="retouch-share-toggle-btn"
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
            data-testid="retouch-ab-diff-badge"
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
            data-testid="retouch-workflow-notice"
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
          data-testid="retouch-recipe-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={recipeQuery}
              data-testid="retouch-recipe-search-input"
              aria-label="レシピ検索"
              placeholder="レシピ名・メモを検索"
              onChange={(e) => setRecipeQuery(e.target.value)}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {recipeQuery && (
              <button
                type="button"
                aria-label="検索をクリア"
                data-testid="retouch-recipe-search-clear-btn"
                onClick={() => setRecipeQuery("")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div
            data-testid="retouch-recipe-count"
            className="text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            表示 {filteredRecipes.length} / {allRecipes.length} 件（独自 {customCount}件）
          </div>

          <div
            data-testid="retouch-recipe-list"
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
                  data-testid={`retouch-recipe-row-${recipe.label}`}
                  className="flex min-w-0 items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                >
                  <button
                    type="button"
                    aria-pressed={recipe.favorite}
                    aria-label={`${recipe.label}をお気に入りに切替`}
                    data-testid={`retouch-recipe-fav-${recipe.label}`}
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
                    data-testid={`retouch-recipe-apply-${recipe.label}`}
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
                      {formatRetouchHealParamsSummary(recipe.params)}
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
                    title={recipe.isBuiltIn ? "既定レシピは削除できません" : "削除"}
                    data-testid={`retouch-recipe-delete-${recipe.label}`}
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
              data-testid="retouch-recipe-name-input"
              aria-label="保存するレシピ名"
              placeholder="新しいレシピ名（例: 糸くず除去）"
              onChange={(e) => setNewRecipeName(e.target.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <input
              type="text"
              value={newRecipeMemo}
              maxLength={120}
              data-testid="retouch-recipe-memo-input"
              aria-label="保存するレシピのメモ"
              placeholder="メモ（任意）"
              onChange={(e) => setNewRecipeMemo(e.target.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="retouch-recipe-save-btn"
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
          data-testid="retouch-share-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">設定データの共有</span>
            <span className="tabular-nums">独自 {customCount}件</span>
          </div>

          <pre
            data-testid="retouch-export-preview"
            className="max-h-28 w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
          >
            {exportResult.ok ? exportResult.json : exportResult.error}
          </pre>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="retouch-export-copy-btn"
              onClick={() => void handleCopyJson()}
              className={COMPACT_BTN_CLASS}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">コピー</span>
            </button>
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="retouch-export-download-btn"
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
                htmlFor="retouch-import-policy"
                className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id="retouch-import-policy"
                data-testid="retouch-import-policy-select"
                value={conflictPolicy}
                onChange={(e) =>
                  setConflictPolicy(e.target.value as RetouchHealImportConflictPolicy)
                }
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
              <button
                type="button"
                data-testid="retouch-import-file-btn"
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
              data-testid="retouch-import-textarea"
              aria-label="取り込む設定データ"
              placeholder="JSON形式のレシピデータを貼り付け"
              onChange={(e) => setImportText(e.target.value)}
              className="w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            <button
              type="button"
              data-testid="retouch-import-apply-btn"
              onClick={handleImportJson}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>取り込み</span>
            </button>
          </div>

          {shareNotice && (
            <div
              data-testid="retouch-share-notice"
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

      <details
        data-testid="brush-dynamics-studio-disclosure"
        open={brushDynamicsOpen}
        onToggle={(e) => setBrushDynamicsOpen((e.currentTarget as HTMLDetailsElement).open)}
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="cursor-pointer select-none break-words px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          ブラシ力学・手ぶれ補正スタジオ
        </summary>
        {brushDynamicsOpen && (
          <div className="p-1">
            <BrushDynamicsStudioPanel
              projectId={projectId}
              layerName={layerName}
              disabled={disabled}
              onRequestClose={() => setBrushDynamicsOpen(false)}
            />
          </div>
        )}
      </details>
    </section>
  );
}
