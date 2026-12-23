import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  Droplet,
  Droplets,
  Eye,
  EyeOff,
  Flame,
  Paintbrush,
  Redo2,
  RotateCcw,
  Share2,
  SplitSquareHorizontal,
  Star,
  Sun,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  DODGE_BURN_EXPOSURE_MAX,
  DODGE_BURN_EXPOSURE_MIN,
  DODGE_BURN_HARDNESS_MAX,
  DODGE_BURN_HARDNESS_MIN,
  DODGE_BURN_RADIUS_PX_MAX,
  DODGE_BURN_RADIUS_PX_MIN,
  type DodgeBurnToolMode,
  hasActiveDodgeBurn,
  type LayerDodgeBurnState,
  TONAL_RANGE_LABELS,
  type TonalRangeTarget,
} from "./dodgeBurnEngine";
import {
  areDodgeBurnParamsEqual,
  countDodgeBurnDiffs,
  createEmptyDodgeBurnHistory,
  createEmptyDodgeBurnPresetStore,
  type DodgeBurnBrushRecipeParams,
  type DodgeBurnImportConflictPolicy,
  deleteCustomDodgeBurnRecipe,
  exportDodgeBurnPackJson,
  extractDodgeBurnParams,
  filterDodgeBurnRecipes,
  formatDodgeBurnParamsSummary,
  importDodgeBurnPackJson,
  listAllDodgeBurnRecipes,
  loadDodgeBurnClipboard,
  loadDodgeBurnPresetStore,
  pushDodgeBurnHistory,
  saveCustomDodgeBurnRecipe,
  saveDodgeBurnClipboard,
  stepRedoDodgeBurnHistory,
  stepUndoDodgeBurnHistory,
  toggleDodgeBurnRecipeFavorite,
} from "./dodgeBurnPresetStore";
import type { DodgeBurnBrushParamsPatch } from "./dodgeBurnStore";

export interface DodgeBurnPanelProps {
  state: LayerDodgeBurnState;
  layerName?: string;
  paintActive: boolean;
  disabled?: boolean;
  onSetMode: (mode: DodgeBurnToolMode) => void;
  onSetRange: (range: TonalRangeTarget) => void;
  onUpdateBrushParams: (patch: DodgeBurnBrushParamsPatch) => void;
  onTogglePaintActive: () => void;
  onToggleEnabled: () => void;
  onToggleShowBeforeOriginal: (showBefore: boolean) => void;
  onUndoLastStroke: () => void;
  onClearStrokes: () => void;
}

interface CompactDodgeBurnSliderProps {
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

function CompactDodgeBurnSlider({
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
}: CompactDodgeBurnSliderProps) {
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

const TONAL_RANGE_OPTIONS: readonly TonalRangeTarget[] = ["shadows", "midtones", "highlights"];

const COMPACT_BTN_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const COMPACT_BTN_ACTIVE_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

/**
 * Compact Japanese Non-Destructive Dodge / Burn / Sponge Retouch Inspector Panel.
 */
export function DodgeBurnPanel({
  state,
  layerName,
  paintActive,
  disabled = false,
  onSetMode,
  onSetRange,
  onUpdateBrushParams,
  onTogglePaintActive,
  onToggleEnabled,
  onToggleShowBeforeOriginal,
  onUndoLastStroke,
  onClearStrokes,
}: DodgeBurnPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const strokeCount = state.strokes.length;
  const isActive = hasActiveDodgeBurn(state);
  const controlsDisabled = disabled || !state.enabled;
  const isSpongeMode = state.mode === "sponge_saturate" || state.mode === "sponge_desaturate";

  const currentParams = useMemo(
    () =>
      extractDodgeBurnParams({
        mode: state.mode,
        range: state.range,
        exposurePct: state.exposurePct,
        radiusPx: state.radiusPx,
        hardness: state.hardness,
        protectTones: state.protectTones,
      }),
    [
      state.mode,
      state.range,
      state.exposurePct,
      state.radiusPx,
      state.hardness,
      state.protectTones,
    ],
  );

  // Persistent recipe library & clipboard (hydrated in useEffect for SSR safety)
  const [presetStore, setPresetStore] = useState(createEmptyDodgeBurnPresetStore);
  const [clipboardParams, setClipboardParams] = useState<DodgeBurnBrushRecipeParams | null>(null);
  const [history, setHistory] = useState(createEmptyDodgeBurnHistory);
  const [slotA, setSlotA] = useState<DodgeBurnBrushRecipeParams | null>(null);
  const [slotB, setSlotB] = useState<DodgeBurnBrushRecipeParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipeQuery, setRecipeQuery] = useState("");
  const [newRecipeName, setNewRecipeName] = useState("");
  const [newRecipeMemo, setNewRecipeMemo] = useState("");
  const [notice, setNotice] = useState<{ kind: "info" | "error"; text: string } | null>(null);

  const [conflictPolicy, setConflictPolicy] = useState<DodgeBurnImportConflictPolicy>("skip");
  const [importText, setImportText] = useState("");
  const [shareNotice, setShareNotice] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPresetStore(loadDodgeBurnPresetStore());
    setClipboardParams(loadDodgeBurnClipboard());
  }, []);

  const prevValuesRef = useRef({
    exposurePct: state.exposurePct,
    radiusPx: state.radiusPx,
    hardness: state.hardness,
    layerName,
    mode: state.mode,
    range: state.range,
  });

  useEffect(() => {
    if (controlsDisabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [controlsDisabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevValuesRef.current;
    const contextChanged =
      prev.layerName !== layerName || prev.mode !== state.mode || prev.range !== state.range;
    const draggedValueChanged =
      (sliderDrafts.isKeyDragging("exposure") && prev.exposurePct !== state.exposurePct) ||
      (sliderDrafts.isKeyDragging("radius") && prev.radiusPx !== state.radiusPx) ||
      (sliderDrafts.isKeyDragging("hardness") && prev.hardness !== state.hardness);
    if (contextChanged || draggedValueChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevValuesRef.current = {
      exposurePct: state.exposurePct,
      radiusPx: state.radiusPx,
      hardness: state.hardness,
      layerName,
      mode: state.mode,
      range: state.range,
    };
  }, [
    layerName,
    state.mode,
    state.range,
    state.exposurePct,
    state.radiusPx,
    state.hardness,
    sliderDrafts,
  ]);

  const applyParamsWithHistory = (
    target: DodgeBurnBrushRecipeParams,
    recordHistory: boolean,
  ): void => {
    if (areDodgeBurnParamsEqual(currentParams, target)) return;
    sliderDrafts.cancelActive(undefined, false);
    if (recordHistory) {
      setHistory((prev) => pushDodgeBurnHistory(prev, currentParams));
    }
    if (target.mode !== state.mode) onSetMode(target.mode);
    if (target.range !== state.range) onSetRange(target.range);
    const patch: {
      exposurePct?: number;
      radiusPx?: number;
      hardness?: number;
      protectTones?: boolean;
    } = {};
    if (target.exposurePct !== Math.round(state.exposurePct)) {
      patch.exposurePct = target.exposurePct;
    }
    if (target.radiusPx !== Math.round(state.radiusPx)) {
      patch.radiusPx = target.radiusPx;
    }
    if (target.hardness !== Math.round(state.hardness)) {
      patch.hardness = target.hardness;
    }
    if (target.protectTones !== Boolean(state.protectTones)) {
      patch.protectTones = target.protectTones;
    }
    if (Object.keys(patch).length > 0) {
      onUpdateBrushParams(patch);
    }
  };

  const handleSetMode = (mode: DodgeBurnToolMode) => {
    if (disabled || state.mode === mode) return;
    sliderDrafts.cancelActive(undefined, false);
    setHistory((prev) => pushDodgeBurnHistory(prev, currentParams));
    setActiveSlot(null);
    onSetMode(mode);
  };

  const handleSetRange = (range: TonalRangeTarget) => {
    if (controlsDisabled || state.range === range) return;
    sliderDrafts.cancelActive(undefined, false);
    setHistory((prev) => pushDodgeBurnHistory(prev, currentParams));
    setActiveSlot(null);
    onSetRange(range);
  };

  const handleUpdateParams = (patch: DodgeBurnBrushParamsPatch) => {
    setHistory((prev) => pushDodgeBurnHistory(prev, currentParams));
    setActiveSlot(null);
    onUpdateBrushParams(patch);
  };

  const handleUndoParams = () => {
    const stepped = stepUndoDodgeBurnHistory(history, currentParams);
    if (!stepped) return;
    setHistory(stepped.history);
    setActiveSlot(null);
    applyParamsWithHistory(stepped.nextParams, false);
    setNotice({ kind: "info", text: "ブラシ設定を1つ戻しました。" });
  };

  const handleRedoParams = () => {
    const stepped = stepRedoDodgeBurnHistory(history, currentParams);
    if (!stepped) return;
    setHistory(stepped.history);
    setActiveSlot(null);
    applyParamsWithHistory(stepped.nextParams, false);
    setNotice({ kind: "info", text: "ブラシ設定をやり直しました。" });
  };

  const handleCopySettings = () => {
    const saved = saveDodgeBurnClipboard(currentParams);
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
    const res = saveCustomDodgeBurnRecipe(presetStore, {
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
    setPresetStore((prev) => toggleDodgeBurnRecipeFavorite(prev, recipeId));
  };

  const handleDeleteRecipe = (recipeId: string, label: string) => {
    const res = deleteCustomDodgeBurnRecipe(presetStore, recipeId);
    if (!res.ok) {
      setNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setNotice({ kind: "info", text: `「${label}」を削除しました。` });
  };

  const exportResult = useMemo(
    () => exportDodgeBurnPackJson(presetStore.customRecipes),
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
      anchor.download = "dodge-burn-recipes.json";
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
    const res = importDodgeBurnPackJson(presetStore, importText, conflictPolicy);
    if (!res.ok) {
      setShareNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setShareNotice({ kind: "info", text: res.summary });
  };

  const allRecipes = useMemo(() => listAllDodgeBurnRecipes(presetStore), [presetStore]);
  const filteredRecipes = useMemo(
    () => filterDodgeBurnRecipes(allRecipes, recipeQuery),
    [allRecipes, recipeQuery],
  );
  const abDiffCount = useMemo(() => countDodgeBurnDiffs(slotA, slotB), [slotA, slotB]);
  const customCount = presetStore.customRecipes.length;

  const statusText = state.showBeforeOriginal
    ? "元画像比較中"
    : !state.enabled
      ? "一時無効"
      : strokeCount > 0
        ? `${strokeCount}回適用`
        : "未適用";

  const dodgeCount = state.strokes.filter((s) => s.mode === "dodge").length;
  const burnCount = state.strokes.filter((s) => s.mode === "burn").length;
  const spongeCount = strokeCount - dodgeCount - burnCount;

  return (
    <section
      data-testid="dodge-burn-panel"
      aria-label="覆い焼き・焼き込み・スポンジ"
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
            {state.mode === "dodge" ? (
              <Sun className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : state.mode === "burn" ? (
              <Flame className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : state.mode === "sponge_saturate" ? (
              <Droplets className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : (
              <Droplet className="h-2.5 w-2.5" strokeWidth={1.85} />
            )}
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="dodge-burn-status-badge"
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
          data-testid="dodge-burn-master-toggle"
          aria-pressed={state.enabled}
          aria-label="覆い焼き・焼き込みの有効切替"
          title={
            state.enabled ? "覆い焼き・焼き込みを一時無効にする" : "覆い焼き・焼き込みを有効にする"
          }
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

      {/* Mode Switcher: 2x2 Grid */}
      <fieldset aria-label="ブラシ種別" className="m-0 grid grid-cols-2 gap-1 border-0 p-0">
        <button
          type="button"
          aria-pressed={state.mode === "dodge"}
          disabled={disabled}
          data-testid="dodge-burn-mode-dodge"
          onClick={() => handleSetMode("dodge")}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "dodge"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Sun className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">覆い焼き (明るく)</span>
        </button>
        <button
          type="button"
          aria-pressed={state.mode === "burn"}
          disabled={disabled}
          data-testid="dodge-burn-mode-burn"
          onClick={() => handleSetMode("burn")}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "burn"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Flame className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">焼き込み (暗く)</span>
        </button>
        <button
          type="button"
          aria-pressed={state.mode === "sponge_saturate"}
          disabled={disabled}
          data-testid="dodge-burn-mode-sponge-saturate"
          onClick={() => handleSetMode("sponge_saturate")}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "sponge_saturate"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Droplets className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">彩度アップ</span>
        </button>
        <button
          type="button"
          aria-pressed={state.mode === "sponge_desaturate"}
          disabled={disabled}
          data-testid="dodge-burn-mode-sponge-desaturate"
          onClick={() => handleSetMode("sponge_desaturate")}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "sponge_desaturate"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Droplet className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">彩度ダウン</span>
        </button>
      </fieldset>

      {/* Interactive Canvas Paint Toggle */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <button
          type="button"
          disabled={controlsDisabled}
          data-testid="dodge-burn-paint-toggle-btn"
          aria-pressed={paintActive}
          onClick={onTogglePaintActive}
          className={`flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            paintActive
              ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
              : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
          }`}
        >
          <Paintbrush className="h-3 w-3 shrink-0" strokeWidth={1.9} />
          <span>キャンバス上で描画</span>
          {paintActive && (
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] font-bold text-[var(--text-primary)]">
              描画中
            </span>
          )}
        </button>

        <div
          data-testid="dodge-burn-mode-guide"
          className="text-[10px] leading-snug text-[var(--text-secondary)]"
        >
          {state.mode === "dodge"
            ? "対象階調を保ちながら、なぞった部分だけを自然に明るく引き上げます。"
            : state.mode === "burn"
              ? "対象階調を保ちながら、なぞった部分の陰影を自然に引き締めます。"
              : state.mode === "sponge_saturate"
                ? "なぞった主役部分の彩度だけを滑らかに鮮やかへ引き上げます。"
                : "なぞった背景などの彩度だけを滑らかに抑えて視線を誘導します。"}
        </div>
      </div>

      {/* Tonal Range Target Selector */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="text-[var(--text-secondary)]">対象階調</span>
          <span className="truncate text-[10px] text-[var(--text-secondary)]">
            {isSpongeMode ? "スポンジは全階調に作用" : TONAL_RANGE_LABELS[state.range]}
          </span>
        </div>
        <fieldset aria-label="対象階調" className="m-0 grid grid-cols-3 gap-1 border-0 p-0">
          {TONAL_RANGE_OPTIONS.map((rangeOption) => {
            const selected = state.range === rangeOption;
            return (
              <button
                key={rangeOption}
                type="button"
                aria-pressed={selected}
                disabled={controlsDisabled}
                data-testid={`dodge-burn-range-${rangeOption}`}
                onClick={() => handleSetRange(rangeOption)}
                className={`flex min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{TONAL_RANGE_LABELS[rangeOption]}</span>
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Brush Sliders & Protect Tones */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <CompactDodgeBurnSlider
          testId="dodge-burn-exposure-slider"
          draftKey="exposure"
          label="強さ"
          value={state.exposurePct}
          min={DODGE_BURN_EXPOSURE_MIN}
          max={DODGE_BURN_EXPOSURE_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(exposurePct) => handleUpdateParams({ exposurePct })}
        />
        <CompactDodgeBurnSlider
          testId="dodge-burn-radius-slider"
          draftKey="radius"
          label="サイズ"
          value={state.radiusPx}
          min={DODGE_BURN_RADIUS_PX_MIN}
          max={DODGE_BURN_RADIUS_PX_MAX}
          suffix="px"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(radiusPx) => handleUpdateParams({ radiusPx })}
        />
        <CompactDodgeBurnSlider
          testId="dodge-burn-hardness-slider"
          draftKey="hardness"
          label="硬さ"
          value={state.hardness}
          min={DODGE_BURN_HARDNESS_MIN}
          max={DODGE_BURN_HARDNESS_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(hardness) => handleUpdateParams({ hardness })}
        />
        <label
          className={`flex items-center justify-between gap-2 pt-0.5 text-[10px] ${
            controlsDisabled
              ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
              : "cursor-pointer text-[var(--text-secondary)]"
          }`}
        >
          <span>色味を保護</span>
          <input
            type="checkbox"
            data-testid="dodge-burn-protect-tones-checkbox"
            checked={state.protectTones}
            disabled={controlsDisabled}
            onChange={(e) => {
              if (controlsDisabled || e.target.checked === state.protectTones) return;
              handleUpdateParams({ protectTones: e.target.checked });
            }}
            className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Compare / Undo / Reset Row (Strokes) */}
      <div className="space-y-1">
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="dodge-burn-compare-btn"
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
            data-testid="dodge-burn-undo-btn"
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
            data-testid="dodge-burn-clear-btn"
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
          <span data-testid="dodge-burn-stroke-summary" className="truncate tabular-nums">
            履歴: {strokeCount}件（覆い焼き {dodgeCount} / 焼き込み {burnCount} / スポンジ{" "}
            {spongeCount}）
          </span>
        </div>
      </div>

      {/* Workflow Ops: Bidirectional Param Undo/Redo, Copy/Paste, A/B Compare, Drawers */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={controlsDisabled || history.past.length === 0}
            data-testid="dodge-burn-param-undo-btn"
            title="ブラシ設定を1つ戻す"
            onClick={handleUndoParams}
            className={COMPACT_BTN_CLASS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">戻す</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || history.future.length === 0}
            data-testid="dodge-burn-param-redo-btn"
            title="ブラシ設定をやり直す"
            onClick={handleRedoParams}
            className={COMPACT_BTN_CLASS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">進む</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="dodge-burn-copy-btn"
            title="現在のブラシ設定をコピー"
            onClick={handleCopySettings}
            className={COMPACT_BTN_CLASS}
          >
            <Copy className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">コピー</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !clipboardParams}
            data-testid="dodge-burn-paste-btn"
            title="コピー済みのブラシ設定を貼り付け"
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
            data-testid="dodge-burn-slot-a-save-btn"
            onClick={() => handleSaveSlot("A")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">A記録</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !slotA}
            aria-pressed={activeSlot === "A"}
            data-testid="dodge-burn-slot-a-apply-btn"
            onClick={() => handleApplySlot("A")}
            className={activeSlot === "A" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">A案</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="dodge-burn-slot-b-save-btn"
            onClick={() => handleSaveSlot("B")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">B記録</span>
          </button>
          <button
            type="button"
            disabled={controlsDisabled || !slotB}
            aria-pressed={activeSlot === "B"}
            data-testid="dodge-burn-slot-b-apply-btn"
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
            data-testid="dodge-burn-recipes-toggle-btn"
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
            data-testid="dodge-burn-share-toggle-btn"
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
            data-testid="dodge-burn-ab-diff-badge"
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
            data-testid="dodge-burn-workflow-notice"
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
          data-testid="dodge-burn-recipe-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={recipeQuery}
              data-testid="dodge-burn-recipe-search-input"
              aria-label="レシピ検索"
              placeholder="レシピ名・メモを検索"
              onChange={(e) => setRecipeQuery(e.target.value)}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {recipeQuery && (
              <button
                type="button"
                aria-label="検索をクリア"
                data-testid="dodge-burn-recipe-search-clear-btn"
                onClick={() => setRecipeQuery("")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div
            data-testid="dodge-burn-recipe-count"
            className="text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            表示 {filteredRecipes.length} / {allRecipes.length} 件（独自 {customCount}件）
          </div>

          <div className="max-h-48 space-y-1 overflow-y-auto pr-0.5">
            {filteredRecipes.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                該当するレシピがありません。
              </div>
            ) : (
              filteredRecipes.map((recipe) => (
                <div
                  key={recipe.id}
                  data-testid={`dodge-burn-recipe-row-${recipe.label}`}
                  className="flex min-w-0 items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                >
                  <button
                    type="button"
                    aria-pressed={recipe.favorite}
                    aria-label={`${recipe.label}をお気に入りに切替`}
                    data-testid={`dodge-burn-recipe-fav-${recipe.label}`}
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
                    data-testid={`dodge-burn-recipe-apply-${recipe.label}`}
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
                      {formatDodgeBurnParamsSummary(recipe.params)}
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
                    data-testid={`dodge-burn-recipe-delete-${recipe.label}`}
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
              data-testid="dodge-burn-recipe-name-input"
              aria-label="保存するレシピ名"
              placeholder="新しいレシピ名（例: 瞳キャッチ）"
              onChange={(e) => setNewRecipeName(e.target.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <input
              type="text"
              value={newRecipeMemo}
              maxLength={120}
              data-testid="dodge-burn-recipe-memo-input"
              aria-label="保存するレシピのメモ"
              placeholder="メモ（任意）"
              onChange={(e) => setNewRecipeMemo(e.target.value)}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="dodge-burn-recipe-save-btn"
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
          data-testid="dodge-burn-share-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">設定データの共有</span>
            <span className="tabular-nums">独自 {customCount}件</span>
          </div>

          <pre
            data-testid="dodge-burn-export-preview"
            className="max-h-28 w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
          >
            {exportResult.ok ? exportResult.json : exportResult.error}
          </pre>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="dodge-burn-export-copy-btn"
              onClick={() => void handleCopyJson()}
              className={COMPACT_BTN_CLASS}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">コピー</span>
            </button>
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="dodge-burn-export-download-btn"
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
                htmlFor="dodge-burn-import-policy"
                className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id="dodge-burn-import-policy"
                data-testid="dodge-burn-import-policy-select"
                value={conflictPolicy}
                onChange={(e) => setConflictPolicy(e.target.value as DodgeBurnImportConflictPolicy)}
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
              <button
                type="button"
                data-testid="dodge-burn-import-file-btn"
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
              data-testid="dodge-burn-import-textarea"
              aria-label="取り込む設定データ"
              placeholder="JSON形式のレシピデータを貼り付け"
              onChange={(e) => setImportText(e.target.value)}
              className="w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            <button
              type="button"
              data-testid="dodge-burn-import-apply-btn"
              onClick={handleImportJson}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>取り込み</span>
            </button>
          </div>

          {shareNotice && (
            <div
              data-testid="dodge-burn-share-notice"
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
    </section>
  );
}
