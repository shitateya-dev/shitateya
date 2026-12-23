import {
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  Layers,
  Redo2,
  RotateCcw,
  Sparkles,
  SplitSquareHorizontal,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyGroundReflectionPreset,
  GROUND_CONTACT_TIGHTNESS_MAX,
  GROUND_CONTACT_TIGHTNESS_MIN,
  GROUND_OFFSET_PX_MAX,
  GROUND_OFFSET_PX_MIN,
  GROUND_REFLECTION_BLUR_MAX,
  GROUND_REFLECTION_BLUR_MIN,
  GROUND_REFLECTION_FADE_CURVE_MAX,
  GROUND_REFLECTION_FADE_CURVE_MIN,
  GROUND_REFLECTION_GAP_MAX,
  GROUND_REFLECTION_GAP_MIN,
  GROUND_REFLECTION_HEIGHT_RATIO_MAX,
  GROUND_REFLECTION_HEIGHT_RATIO_MIN,
  GROUND_REFLECTION_OPACITY_MAX,
  GROUND_REFLECTION_OPACITY_MIN,
  GROUND_REFLECTION_PRESETS,
  GROUND_SHADOW_BLUR_MAX,
  GROUND_SHADOW_BLUR_MIN,
  GROUND_SHADOW_OPACITY_MAX,
  GROUND_SHADOW_OPACITY_MIN,
  GROUND_SHADOW_SCALE_Y_MAX,
  GROUND_SHADOW_SCALE_Y_MIN,
  GROUND_SHADOW_SKEW_MAX,
  GROUND_SHADOW_SKEW_MIN,
  type GroundReflectionConfig,
  type GroundReflectionPresetId,
  hasActiveGroundReflection,
  isDefaultGroundReflectionConfig,
  resetGroundReflectionConfig,
  toggleGroundReflectionBypass,
  toggleGroundReflectionEnabled,
  updateGroundReflectionParams,
} from "./groundReflectionEngine";
import {
  applyGroundReflectionValues,
  cloneGroundReflectionValues,
  computeGroundReflectionValuesSignature,
  countGroundReflectionDiffs,
  detectActiveGroundReflectionPresetId,
  extractGroundReflectionValues,
  type GroundReflectionConflictPolicy,
  type GroundReflectionCustomPreset,
  type GroundReflectionValues,
  groundReflectionPresetActions,
  groundReflectionValuesEqual,
  listFilteredGroundReflectionPresets,
  MAX_GROUND_REFLECTION_UNDO_HISTORY,
  useGroundReflectionClipboard,
  useGroundReflectionPresetState,
} from "./groundReflectionPresetStore";

export interface GroundReflectionPanelProps {
  config: GroundReflectionConfig;
  layerName?: string;
  scopeKey?: string;
  disabled?: boolean;
  onChange: (next: GroundReflectionConfig) => void;
  onReset?: () => void;
}

const ACTION_BTN_CLASS =
  "inline-flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const ACCENT_BTN_CLASS =
  "inline-flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const INPUT_CLASS =
  "h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

type FeedbackTone = "info" | "success" | "error";

interface PanelFeedback {
  tone: FeedbackTone;
  text: string;
}

function feedbackToneClass(tone: FeedbackTone): string {
  if (tone === "error") {
    return "border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] text-[var(--btn-danger-fg)]";
  }
  if (tone === "success") {
    return "border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] text-[var(--tone-emerald-fg)]";
  }
  return "border-[var(--tone-blue-border)] bg-[var(--toast-info-bg)] text-[var(--tone-blue-fg)]";
}

interface CompactSliderRowProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  formatDisplayValue: (value: number) => string;
  centeredZero?: boolean;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onCommit: (value: number) => void;
}

function CompactSliderRow({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  formatDisplayValue,
  centeredZero = false,
  disabled,
  sliderDrafts,
  onCommit,
}: CompactSliderRowProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = Math.max(1e-6, max - min);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / span));
  const fillLeftPct = centeredZero ? Math.min(50, ratio * 100) : 0;
  const fillWidthPct = centeredZero ? Math.abs(ratio * 100 - 50) : ratio * 100;

  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        if (Math.abs(nextVal - value) < 1e-6) return;
        onCommit(nextVal);
      });

  const handleResetDefault = () => {
    if (disabled || Math.abs(value - defaultValue) < 1e-6) return;
    sliderDrafts.cancelActive(undefined, false);
    onCommit(defaultValue);
  };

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
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-value`}
          onDoubleClick={handleResetDefault}
          title="ダブルクリックで初期値に戻す"
          className="min-w-[46px] shrink-0 cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatDisplayValue(displayValue)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          {centeredZero && (
            <span
              aria-hidden="true"
              className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
            />
          )}
          <span
            className={`absolute top-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
            }`}
            style={{ left: `${fillLeftPct}%`, width: `${fillWidthPct}%` }}
          />
        </div>
        <input
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={displayValue}
          disabled={disabled}
          onPointerDown={binding?.onPointerDown}
          onChange={binding?.onChange}
          onPointerUp={binding?.onPointerUp}
          onPointerCancel={binding?.onPointerCancel}
          onLostPointerCapture={binding?.onLostPointerCapture}
          onKeyDown={binding?.onKeyDown}
          onDoubleClick={handleResetDefault}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

function formatSignedDeg(deg: number): string {
  const rounded = Math.round(deg);
  return rounded > 0 ? `+${rounded}°` : `${rounded}°`;
}

function formatSignedPx(px: number): string {
  const rounded = Math.round(px);
  return rounded > 0 ? `+${rounded}px` : `${rounded}px`;
}

function formatPct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/**
 * Compact Japanese Non-Destructive Ground Cast Shadow & Glossy Floor Mirror Reflection Panel.
 */
export function GroundReflectionPanel({
  config,
  layerName,
  scopeKey,
  disabled = false,
  onChange,
  onReset,
}: GroundReflectionPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const presetState = useGroundReflectionPresetState();
  const clipboard = useGroundReflectionClipboard();

  const [recipeName, setRecipeName] = useState("");
  const [recipeNote, setRecipeNote] = useState("");
  const [recipeSearch, setRecipeSearch] = useState("");
  const [favOnly, setFavOnly] = useState(false);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangePolicy, setExchangePolicy] = useState<GroundReflectionConflictPolicy>("skip");
  const [exchangeText, setExchangeText] = useState("");
  const [feedback, setFeedback] = useState<PanelFeedback | null>(null);

  // 2-slot A/B compare (independent of config.bypassed "元画像と比較")
  const [slotA, setSlotA] = useState<GroundReflectionValues | null>(null);
  const [slotB, setSlotB] = useState<GroundReflectionValues | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Dedicated Undo/Redo (max 50 steps, separated from external layer/project switches)
  const [undoStack, setUndoStack] = useState<GroundReflectionValues[]>([]);
  const [redoStack, setRedoStack] = useState<GroundReflectionValues[]>([]);

  const effectiveScope = scopeKey ?? layerName ?? "__default__";
  const currentValues = useMemo(() => extractGroundReflectionValues(config), [config]);
  const currentSig = useMemo(
    () => computeGroundReflectionValuesSignature(currentValues),
    [currentValues],
  );

  const prevScopeRef = useRef(effectiveScope);
  const lastEmittedSigRef = useRef<string | null>(currentSig);

  useEffect(() => {
    if (prevScopeRef.current !== effectiveScope) {
      prevScopeRef.current = effectiveScope;
      lastEmittedSigRef.current = currentSig;
      setUndoStack([]);
      setRedoStack([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      return;
    }
    if (lastEmittedSigRef.current !== null && currentSig !== lastEmittedSigRef.current) {
      lastEmittedSigRef.current = currentSig;
      setUndoStack([]);
      setRedoStack([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
    }
  }, [effectiveScope, currentSig]);

  const isActive = hasActiveGroundReflection(config);
  const isDefault = isDefaultGroundReflectionConfig(config);
  const controlsDisabled = disabled || !config.enabled;
  const shadowControlsDisabled = controlsDisabled || !config.shadowEnabled;
  const reflectionControlsDisabled = controlsDisabled || !config.reflectionEnabled;

  const prevRef = useRef({
    layerName,
    shadowControlsDisabled,
    reflectionControlsDisabled,
    controlsDisabled,
    shadowOpacity: config.shadowOpacity,
    shadowSkewDeg: config.shadowSkewDeg,
    shadowScaleY: config.shadowScaleY,
    shadowBlurPx: config.shadowBlurPx,
    contactTightness: config.contactTightness,
    groundOffsetPx: config.groundOffsetPx,
    reflectionOpacity: config.reflectionOpacity,
    reflectionHeightRatio: config.reflectionHeightRatio,
    reflectionFadeCurve: config.reflectionFadeCurve,
    reflectionBlurPx: config.reflectionBlurPx,
    reflectionGapPx: config.reflectionGapPx,
  });

  useEffect(() => {
    const prev = prevRef.current;
    const disabledChanged =
      (controlsDisabled && !prev.controlsDisabled) ||
      (shadowControlsDisabled && !prev.shadowControlsDisabled) ||
      (reflectionControlsDisabled && !prev.reflectionControlsDisabled);
    const draggedChanged =
      prev.layerName !== layerName ||
      (sliderDrafts.isKeyDragging("shadowOpacity") &&
        prev.shadowOpacity !== config.shadowOpacity) ||
      (sliderDrafts.isKeyDragging("shadowSkewDeg") &&
        prev.shadowSkewDeg !== config.shadowSkewDeg) ||
      (sliderDrafts.isKeyDragging("shadowScaleY") && prev.shadowScaleY !== config.shadowScaleY) ||
      (sliderDrafts.isKeyDragging("shadowBlurPx") && prev.shadowBlurPx !== config.shadowBlurPx) ||
      (sliderDrafts.isKeyDragging("contactTightness") &&
        prev.contactTightness !== config.contactTightness) ||
      (sliderDrafts.isKeyDragging("groundOffsetPx") &&
        prev.groundOffsetPx !== config.groundOffsetPx) ||
      (sliderDrafts.isKeyDragging("reflectionOpacity") &&
        prev.reflectionOpacity !== config.reflectionOpacity) ||
      (sliderDrafts.isKeyDragging("reflectionHeightRatio") &&
        prev.reflectionHeightRatio !== config.reflectionHeightRatio) ||
      (sliderDrafts.isKeyDragging("reflectionFadeCurve") &&
        prev.reflectionFadeCurve !== config.reflectionFadeCurve) ||
      (sliderDrafts.isKeyDragging("reflectionBlurPx") &&
        prev.reflectionBlurPx !== config.reflectionBlurPx) ||
      (sliderDrafts.isKeyDragging("reflectionGapPx") &&
        prev.reflectionGapPx !== config.reflectionGapPx);
    if (disabledChanged || draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevRef.current = {
      layerName,
      shadowControlsDisabled,
      reflectionControlsDisabled,
      controlsDisabled,
      shadowOpacity: config.shadowOpacity,
      shadowSkewDeg: config.shadowSkewDeg,
      shadowScaleY: config.shadowScaleY,
      shadowBlurPx: config.shadowBlurPx,
      contactTightness: config.contactTightness,
      groundOffsetPx: config.groundOffsetPx,
      reflectionOpacity: config.reflectionOpacity,
      reflectionHeightRatio: config.reflectionHeightRatio,
      reflectionFadeCurve: config.reflectionFadeCurve,
      reflectionBlurPx: config.reflectionBlurPx,
      reflectionGapPx: config.reflectionGapPx,
    };
  }, [
    layerName,
    controlsDisabled,
    shadowControlsDisabled,
    reflectionControlsDisabled,
    config.shadowOpacity,
    config.shadowSkewDeg,
    config.shadowScaleY,
    config.shadowBlurPx,
    config.contactTightness,
    config.groundOffsetPx,
    config.reflectionOpacity,
    config.reflectionHeightRatio,
    config.reflectionFadeCurve,
    config.reflectionBlurPx,
    config.reflectionGapPx,
    sliderDrafts,
  ]);

  const emitTrackedChange = (next: GroundReflectionConfig, recordHistory = true) => {
    const nextValues = extractGroundReflectionValues(next);
    const nextSig = computeGroundReflectionValuesSignature(nextValues);
    if (recordHistory && !groundReflectionValuesEqual(currentValues, nextValues)) {
      setUndoStack((prev) =>
        [...prev, cloneGroundReflectionValues(currentValues)].slice(
          -MAX_GROUND_REFLECTION_UNDO_HISTORY,
        ),
      );
      setRedoStack([]);
    }
    lastEmittedSigRef.current = nextSig;
    onChange(next);
  };

  const statusText = config.bypassed
    ? "比較中"
    : !config.enabled
      ? "オフ"
      : isActive
        ? config.shadowEnabled && config.reflectionEnabled
          ? "影＋反射"
          : config.shadowEnabled
            ? "接地影"
            : "床反射"
        : "待機中";

  const detectedPresetId = useMemo(() => detectActiveGroundReflectionPresetId(config), [config]);
  const activePresetMeta = detectedPresetId
    ? (GROUND_REFLECTION_PRESETS.find((preset) => preset.id === detectedPresetId) ?? null)
    : null;

  const filteredRecipes = useMemo(
    () => listFilteredGroundReflectionPresets(presetState, recipeSearch, favOnly),
    [presetState, recipeSearch, favOnly],
  );
  const favSet = useMemo(() => new Set(presetState.favoriteIds), [presetState.favoriteIds]);

  const abDiffCount = useMemo(
    () => (slotA && slotB ? countGroundReflectionDiffs(slotA, slotB) : 0),
    [slotA, slotB],
  );

  const handleApplyPreset = (presetId: GroundReflectionPresetId) => {
    if (disabled) return;
    if (detectedPresetId === presetId && config.enabled && !config.bypassed) return;
    sliderDrafts.cancelActive(undefined, false);
    emitTrackedChange(applyGroundReflectionPreset(presetId));
  };

  const handleReset = () => {
    if (disabled) return;
    sliderDrafts.cancelActive(undefined, false);
    if (onReset) {
      const defValues = extractGroundReflectionValues(resetGroundReflectionConfig());
      if (!groundReflectionValuesEqual(currentValues, defValues)) {
        setUndoStack((prev) =>
          [...prev, cloneGroundReflectionValues(currentValues)].slice(
            -MAX_GROUND_REFLECTION_UNDO_HISTORY,
          ),
        );
        setRedoStack([]);
      }
      lastEmittedSigRef.current = computeGroundReflectionValuesSignature(defValues);
      onReset();
      return;
    }
    emitTrackedChange(resetGroundReflectionConfig());
  };

  const handleCopyValues = () => {
    const res = groundReflectionPresetActions.copyToClipboard(config);
    setFeedback({ tone: "info", text: res.message });
  };

  const handlePasteValues = () => {
    if (disabled || !clipboard) return;
    sliderDrafts.cancelActive(undefined, false);
    const next = applyGroundReflectionValues(config, clipboard.values, {
      forceEnable: true,
      preserveBypassed: false,
    });
    emitTrackedChange(next);
    setFeedback({ tone: "success", text: "コピー済みの接地影・床反射設定を貼り付けました。" });
  };

  const handleUndo = () => {
    if (disabled || undoStack.length === 0) return;
    sliderDrafts.cancelActive(undefined, false);
    const prevValues = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) =>
      [...prev, cloneGroundReflectionValues(currentValues)].slice(
        -MAX_GROUND_REFLECTION_UNDO_HISTORY,
      ),
    );
    const next = applyGroundReflectionValues(config, prevValues, {
      preserveBypassed: true,
    });
    emitTrackedChange(next, false);
    setFeedback({ tone: "info", text: "直前の接地影・床反射操作を取り消しました。" });
  };

  const handleRedo = () => {
    if (disabled || redoStack.length === 0) return;
    sliderDrafts.cancelActive(undefined, false);
    const nextValues = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) =>
      [...prev, cloneGroundReflectionValues(currentValues)].slice(
        -MAX_GROUND_REFLECTION_UNDO_HISTORY,
      ),
    );
    const next = applyGroundReflectionValues(config, nextValues, {
      preserveBypassed: true,
    });
    emitTrackedChange(next, false);
    setFeedback({ tone: "info", text: "取り消した接地影・床反射操作をやり直しました。" });
  };

  const handleSaveSlotA = () => {
    setSlotA(cloneGroundReflectionValues(currentValues));
    setActiveSlot("A");
    setFeedback({ tone: "info", text: "現在の設定を案Aに記録しました。" });
  };

  const handleSaveSlotB = () => {
    setSlotB(cloneGroundReflectionValues(currentValues));
    setActiveSlot("B");
    setFeedback({ tone: "info", text: "現在の設定を案Bに記録しました。" });
  };

  const handleSwitchSlot = (target: "A" | "B") => {
    if (disabled) return;
    const saved = target === "A" ? slotA : slotB;
    if (!saved) return;
    sliderDrafts.cancelActive(undefined, false);
    setActiveSlot(target);
    const next = applyGroundReflectionValues(config, saved, {
      preserveBypassed: true,
    });
    emitTrackedChange(next, true);
    setFeedback({ tone: "info", text: `案${target}へ切り替えました。` });
  };

  const handleSaveRecipe = () => {
    const res = groundReflectionPresetActions.savePreset(recipeName, recipeNote, config);
    if (res.ok) {
      setRecipeName("");
      setRecipeNote("");
      setFeedback({ tone: "success", text: res.message });
    } else {
      setFeedback({ tone: "error", text: res.message });
    }
  };

  const handleApplyRecipe = (recipe: GroundReflectionCustomPreset) => {
    if (disabled) return;
    sliderDrafts.cancelActive(undefined, false);
    const next = applyGroundReflectionValues(config, recipe.values, {
      forceEnable: true,
      preserveBypassed: false,
    });
    emitTrackedChange(next);
    setFeedback({ tone: "success", text: `スタジオレシピ「${recipe.name}」を適用しました。` });
  };

  const handleToggleFavoriteRecipe = (recipe: GroundReflectionCustomPreset) => {
    const isNowFav = groundReflectionPresetActions.toggleFavorite(recipe.id);
    setFeedback({
      tone: "info",
      text: isNowFav
        ? `「${recipe.name}」をお気に入りに固定しました。`
        : `「${recipe.name}」のお気に入りを解除しました。`,
    });
  };

  const handleDeleteRecipe = (recipe: GroundReflectionCustomPreset) => {
    const res = groundReflectionPresetActions.deletePreset(recipe.id);
    setFeedback({ tone: res.ok ? "info" : "error", text: res.message });
  };

  const handleExportPack = () => {
    const res = groundReflectionPresetActions.exportJson();
    if (!res.ok) {
      setFeedback({ tone: "error", text: res.message });
      return;
    }
    setExchangeText(res.json);
    setFeedback({ tone: "success", text: res.message });
  };

  const handleCopyExchangeText = async () => {
    if (exchangeText.trim().length === 0) {
      setFeedback({ tone: "error", text: "コピーする共有データがありません。" });
      return;
    }
    try {
      await navigator.clipboard.writeText(exchangeText);
      setFeedback({ tone: "success", text: "共有データをクリップボードへコピーしました。" });
    } catch {
      setFeedback({
        tone: "info",
        text: "共有データを表示しました。入力欄から選択してコピーできます。",
      });
    }
  };

  const handleImportPack = () => {
    const res = groundReflectionPresetActions.importJson(exchangeText, exchangePolicy);
    setFeedback({ tone: res.ok ? "success" : "error", text: res.message });
  };

  return (
    <section
      data-testid="ground-reflection-panel"
      aria-label="接地影・床面リフレクション"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Enable Row */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Layers className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="ground-reflection-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              config.bypassed
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive
                  ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {statusText}
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="ground-reflection-master-toggle"
          aria-pressed={config.enabled}
          aria-label="接地影・床面リフレクションの有効切替"
          title={config.enabled ? "接地影・床面反射をオフにする" : "接地影・床面反射を有効にする"}
          onClick={() => onChange(toggleGroundReflectionEnabled(config))}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.enabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          {config.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{config.enabled ? "有効" : "オフ"}</span>
        </button>
      </div>

      {config.bypassed && (
        <div
          data-testid="ground-reflection-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          元画像と比較中 — 接地影・床面反射の適用前を表示しています
        </div>
      )}

      {/* Quick Operations Bar: Copy/Paste, Dedicated Undo/Redo & 2-Slot A/B Compare */}
      <div
        data-testid="ground-reflection-ops-bar"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">操作・2案比較</span>
          {slotA && slotB && (
            <span
              data-testid="ground-reflection-ab-diff-badge"
              className="shrink-0 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-purple-fg)] tabular-nums"
            >
              差分 {abDiffCount}項目
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="ground-reflection-copy-btn"
            onClick={handleCopyValues}
            className={ACTION_BTN_CLASS}
          >
            <Copy className="h-3 w-3 shrink-0" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            disabled={disabled || !clipboard}
            data-testid="ground-reflection-paste-btn"
            onClick={handlePasteValues}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" />
            <span>貼付</span>
          </button>
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            data-testid="ground-reflection-undo-btn"
            onClick={handleUndo}
            className={ACTION_BTN_CLASS}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            data-testid="ground-reflection-redo-btn"
            onClick={handleRedo}
            className={ACTION_BTN_CLASS}
          >
            <Redo2 className="h-3 w-3 shrink-0" />
            <span>やり直す</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="ground-reflection-save-a-btn"
            onClick={handleSaveSlotA}
            className={ACTION_BTN_CLASS}
          >
            <span>案Aに記録</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="ground-reflection-save-b-btn"
            onClick={handleSaveSlotB}
            className={ACTION_BTN_CLASS}
          >
            <span>案Bに記録</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            aria-pressed={activeSlot === "A"}
            data-testid="ground-reflection-switch-a-btn"
            onClick={() => handleSwitchSlot("A")}
            className={activeSlot === "A" ? ACCENT_BTN_CLASS : ACTION_BTN_CLASS}
          >
            <span>{activeSlot === "A" ? "案A表示中" : "案Aを表示"}</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotB}
            aria-pressed={activeSlot === "B"}
            data-testid="ground-reflection-switch-b-btn"
            onClick={() => handleSwitchSlot("B")}
            className={activeSlot === "B" ? ACCENT_BTN_CLASS : ACTION_BTN_CLASS}
          >
            <span>{activeSlot === "B" ? "案B表示中" : "案Bを表示"}</span>
          </button>
        </div>

        {feedback && (
          <div
            role="status"
            data-testid="ground-reflection-feedback"
            className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${feedbackToneClass(feedback.tone)}`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* 1-Click Japanese Studio Presets (Protected Built-in 5) */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="flex items-center gap-1 font-medium text-[var(--text-secondary)]">
            <Sparkles className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
            <span>スタジオプリセット</span>
          </span>
          <span
            data-testid="ground-reflection-active-preset"
            className="truncate text-[10px] text-[var(--text-muted)]"
          >
            {activePresetMeta ? activePresetMeta.label : isActive ? "カスタム" : "未選択"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {GROUND_REFLECTION_PRESETS.map((preset) => {
            const selected = detectedPresetId === preset.id && config.enabled && !config.bypassed;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`ground-reflection-preset-${preset.id}`}
                data-ground-reflection-preset={preset.id}
                onClick={() => handleApplyPreset(preset.id)}
                className={`flex w-full items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{preset.label}</span>
                {selected && (
                  <span className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                    適用中
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Studio Recipes & Collapsible JSON Share Drawer */}
      <div
        data-testid="ground-reflection-custom-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="font-medium text-[var(--text-secondary)]">自作スタジオレシピ</span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-muted)] tabular-nums">
              {presetState.presets.length} 件
            </span>
          </div>
          <button
            type="button"
            disabled={disabled}
            aria-expanded={exchangeOpen}
            data-testid="ground-reflection-exchange-toggle"
            onClick={() => setExchangeOpen((v) => !v)}
            className={exchangeOpen ? ACCENT_BTN_CLASS : ACTION_BTN_CLASS}
          >
            共有・入出力
          </button>
        </div>

        <div className="space-y-1">
          <input
            type="text"
            disabled={disabled}
            aria-label="レシピ名"
            data-testid="ground-reflection-recipe-name-input"
            value={recipeName}
            maxLength={48}
            placeholder="名前（例：白背景EC定番）"
            onChange={(e) => setRecipeName(e.target.value)}
            className={INPUT_CLASS}
          />
          <div className="flex gap-1">
            <input
              type="text"
              disabled={disabled}
              aria-label="レシピのメモ"
              data-testid="ground-reflection-recipe-note-input"
              value={recipeNote}
              maxLength={120}
              placeholder="メモ（任意）"
              onChange={(e) => setRecipeNote(e.target.value)}
              className={INPUT_CLASS}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="ground-reflection-recipe-save-btn"
              onClick={handleSaveRecipe}
              className={`${ACCENT_BTN_CLASS} shrink-0 px-2`}
            >
              <BookmarkPlus className="h-3 w-3 shrink-0" />
              <span>保存</span>
            </button>
          </div>
        </div>

        {exchangeOpen && (
          <div
            data-testid="ground-reflection-exchange-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <label className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
              <span className="shrink-0">重複時の扱い</span>
              <select
                disabled={disabled}
                data-testid="ground-reflection-policy-select"
                value={exchangePolicy}
                onChange={(e) =>
                  setExchangePolicy(e.target.value as GroundReflectionConflictPolicy)
                }
                className="h-[24px] min-w-[104px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名追加</option>
              </select>
            </label>

            <textarea
              disabled={disabled}
              aria-label="スタジオレシピ共有データ"
              data-testid="ground-reflection-exchange-textarea"
              rows={4}
              value={exchangeText}
              onChange={(e) => setExchangeText(e.target.value)}
              placeholder="ここに共有データを貼り付けて取り込めます"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />

            <div className="grid grid-cols-3 gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="ground-reflection-export-btn"
                onClick={handleExportPack}
                className={ACTION_BTN_CLASS}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>書き出し</span>
              </button>
              <button
                type="button"
                disabled={disabled || exchangeText.trim().length === 0}
                data-testid="ground-reflection-export-copy-btn"
                onClick={() => void handleCopyExchangeText()}
                className={ACTION_BTN_CLASS}
              >
                <Copy className="h-3 w-3 shrink-0" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="ground-reflection-import-btn"
                onClick={handleImportPack}
                className={ACCENT_BTN_CLASS}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>取り込み</span>
              </button>
            </div>
          </div>
        )}

        <div className="flex gap-1">
          <input
            type="text"
            disabled={disabled}
            aria-label="自作レシピ検索"
            data-testid="ground-reflection-recipe-search-input"
            value={recipeSearch}
            placeholder="名前・メモで検索"
            onChange={(e) => setRecipeSearch(e.target.value)}
            className={INPUT_CLASS}
          />
          <button
            type="button"
            disabled={disabled}
            aria-pressed={favOnly}
            data-testid="ground-reflection-fav-filter-btn"
            onClick={() => setFavOnly((v) => !v)}
            className={`inline-flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              favOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" />
            <span>★のみ</span>
          </button>
        </div>

        {filteredRecipes.length === 0 ? (
          <p className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]">
            {presetState.presets.length === 0
              ? "まだ自作レシピがありません。調整した影・床反射を保存して再利用できます。"
              : "条件に一致する自作レシピがありません。"}
          </p>
        ) : (
          <div className="space-y-1">
            {filteredRecipes.map((recipe) => {
              const isFav = favSet.has(recipe.id);
              return (
                <div
                  key={recipe.id}
                  data-testid="ground-reflection-recipe-card"
                  className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1"
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-pressed={isFav}
                        aria-label={`「${recipe.name}」をお気に入り切替`}
                        onClick={() => handleToggleFavoriteRecipe(recipe)}
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          isFav
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className="h-3 w-3" fill={isFav ? "currentColor" : "none"} />
                      </button>
                      <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {recipe.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`「${recipe.name}」を適用`}
                        onClick={() => handleApplyRecipe(recipe)}
                        className={ACCENT_BTN_CLASS}
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`「${recipe.name}」を削除`}
                        onClick={() => handleDeleteRecipe(recipe)}
                        className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                  {recipe.note && (
                    <p className="truncate pl-6 text-[10px] text-[var(--text-secondary)]">
                      {recipe.note}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Ground Cast Shadow Section */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`text-[10px] font-semibold ${
              shadowControlsDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            接地影（パースキャストシャドウ）
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="ground-reflection-shadow-toggle"
            aria-pressed={config.shadowEnabled}
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              emitTrackedChange(
                updateGroundReflectionParams(config, { shadowEnabled: !config.shadowEnabled }),
              );
            }}
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.shadowEnabled && config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {config.shadowEnabled ? "オン" : "オフ"}
          </button>
        </div>

        <CompactSliderRow
          testId="ground-reflection-shadow-opacity"
          draftKey="shadowOpacity"
          label="影の濃さ"
          value={config.shadowOpacity}
          min={GROUND_SHADOW_OPACITY_MIN}
          max={GROUND_SHADOW_OPACITY_MAX}
          step={0.01}
          defaultValue={0.45}
          formatDisplayValue={formatPct}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowOpacity) =>
            emitTrackedChange(updateGroundReflectionParams(config, { shadowOpacity }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-shadow-skew"
          draftKey="shadowSkewDeg"
          label="影の傾き（角度）"
          value={config.shadowSkewDeg}
          min={GROUND_SHADOW_SKEW_MIN}
          max={GROUND_SHADOW_SKEW_MAX}
          step={1}
          defaultValue={22}
          formatDisplayValue={formatSignedDeg}
          centeredZero
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowSkewDeg) =>
            emitTrackedChange(updateGroundReflectionParams(config, { shadowSkewDeg }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-shadow-scale-y"
          draftKey="shadowScaleY"
          label="影の伸び・圧縮（縦）"
          value={config.shadowScaleY}
          min={GROUND_SHADOW_SCALE_Y_MIN}
          max={GROUND_SHADOW_SCALE_Y_MAX}
          step={0.02}
          defaultValue={0.38}
          formatDisplayValue={(v) => `${Math.round(v * 100)}%`}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowScaleY) =>
            emitTrackedChange(updateGroundReflectionParams(config, { shadowScaleY }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-shadow-blur"
          draftKey="shadowBlurPx"
          label="影のぼかし"
          value={config.shadowBlurPx}
          min={GROUND_SHADOW_BLUR_MIN}
          max={GROUND_SHADOW_BLUR_MAX}
          step={1}
          defaultValue={10}
          formatDisplayValue={(v) => `${Math.round(v)}px`}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowBlurPx) =>
            emitTrackedChange(updateGroundReflectionParams(config, { shadowBlurPx }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-contact-tightness"
          draftKey="contactTightness"
          label="足元の密着影（AO）"
          value={config.contactTightness}
          min={GROUND_CONTACT_TIGHTNESS_MIN}
          max={GROUND_CONTACT_TIGHTNESS_MAX}
          step={0.01}
          defaultValue={0.65}
          formatDisplayValue={formatPct}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(contactTightness) =>
            emitTrackedChange(updateGroundReflectionParams(config, { contactTightness }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-ground-offset"
          draftKey="groundOffsetPx"
          label="接地面の高さ調整"
          value={config.groundOffsetPx}
          min={GROUND_OFFSET_PX_MIN}
          max={GROUND_OFFSET_PX_MAX}
          step={1}
          defaultValue={0}
          formatDisplayValue={formatSignedPx}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(groundOffsetPx) =>
            emitTrackedChange(updateGroundReflectionParams(config, { groundOffsetPx }))
          }
        />

        <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px]">
          <label
            htmlFor="ground-reflection-shadow-color"
            className={`truncate ${
              shadowControlsDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            影の色
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="ground-reflection-shadow-color"
              data-testid="ground-reflection-shadow-color"
              type="color"
              value={config.shadowColorHex}
              disabled={shadowControlsDisabled}
              onChange={(e) => {
                if (
                  shadowControlsDisabled ||
                  e.target.value.toLowerCase() === config.shadowColorHex.toLowerCase()
                ) {
                  return;
                }
                emitTrackedChange(
                  updateGroundReflectionParams(config, { shadowColorHex: e.target.value }),
                );
              }}
              className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <span
              className={`font-mono text-[10px] uppercase ${
                shadowControlsDisabled
                  ? "text-[var(--select-fg-disabled)]"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {config.shadowColorHex}
            </span>
          </div>
        </div>
      </div>

      {/* Glossy Floor Mirror Reflection Section */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`text-[10px] font-semibold ${
              reflectionControlsDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            床面リフレクション（鏡面反射）
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="ground-reflection-mirror-toggle"
            aria-pressed={config.reflectionEnabled}
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              emitTrackedChange(
                updateGroundReflectionParams(config, {
                  reflectionEnabled: !config.reflectionEnabled,
                }),
              );
            }}
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.reflectionEnabled && config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {config.reflectionEnabled ? "オン" : "オフ"}
          </button>
        </div>

        <CompactSliderRow
          testId="ground-reflection-opacity"
          draftKey="reflectionOpacity"
          label="反射の濃さ"
          value={config.reflectionOpacity}
          min={GROUND_REFLECTION_OPACITY_MIN}
          max={GROUND_REFLECTION_OPACITY_MAX}
          step={0.01}
          defaultValue={0.48}
          formatDisplayValue={formatPct}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionOpacity) =>
            emitTrackedChange(updateGroundReflectionParams(config, { reflectionOpacity }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-height-ratio"
          draftKey="reflectionHeightRatio"
          label="反射フェード高さ"
          value={config.reflectionHeightRatio}
          min={GROUND_REFLECTION_HEIGHT_RATIO_MIN}
          max={GROUND_REFLECTION_HEIGHT_RATIO_MAX}
          step={0.01}
          defaultValue={0.55}
          formatDisplayValue={formatPct}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionHeightRatio) =>
            emitTrackedChange(updateGroundReflectionParams(config, { reflectionHeightRatio }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-fade-curve"
          draftKey="reflectionFadeCurve"
          label="減衰カーブ"
          value={config.reflectionFadeCurve}
          min={GROUND_REFLECTION_FADE_CURVE_MIN}
          max={GROUND_REFLECTION_FADE_CURVE_MAX}
          step={0.05}
          defaultValue={1.6}
          formatDisplayValue={(v) => v.toFixed(2)}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionFadeCurve) =>
            emitTrackedChange(updateGroundReflectionParams(config, { reflectionFadeCurve }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-blur"
          draftKey="reflectionBlurPx"
          label="反射のぼかし"
          value={config.reflectionBlurPx}
          min={GROUND_REFLECTION_BLUR_MIN}
          max={GROUND_REFLECTION_BLUR_MAX}
          step={1}
          defaultValue={2}
          formatDisplayValue={(v) => `${Math.round(v)}px`}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionBlurPx) =>
            emitTrackedChange(updateGroundReflectionParams(config, { reflectionBlurPx }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-gap"
          draftKey="reflectionGapPx"
          label="床面との隙間"
          value={config.reflectionGapPx}
          min={GROUND_REFLECTION_GAP_MIN}
          max={GROUND_REFLECTION_GAP_MAX}
          step={1}
          defaultValue={2}
          formatDisplayValue={formatSignedPx}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionGapPx) =>
            emitTrackedChange(updateGroundReflectionParams(config, { reflectionGapPx }))
          }
        />
      </div>

      {/* Compare Original (Bypass) & Reset Action Row */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={disabled || !config.enabled}
          data-testid="ground-reflection-bypass-toggle"
          aria-pressed={config.bypassed}
          onClick={() => onChange(toggleGroundReflectionBypass(config))}
          className={`flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.bypassed
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SplitSquareHorizontal className="h-3 w-3 shrink-0" />
          <span className="truncate">{config.bypassed ? "比較解除" : "元画像と比較"}</span>
        </button>

        <button
          type="button"
          disabled={disabled || isDefault}
          data-testid="ground-reflection-reset-btn"
          onClick={handleReset}
          className="flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span className="truncate">リセット</span>
        </button>
      </div>
    </section>
  );
}
