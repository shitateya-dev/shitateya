import {
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  Grid,
  Move,
  Redo2,
  RotateCcw,
  Scan,
  SplitSquareHorizontal,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyPerspectiveWarpPreset,
  hasActivePerspectiveWarp,
  isIdentityPerspectiveWarpConfig,
  PERSPECTIVE_CORNER_MAX,
  PERSPECTIVE_CORNER_META,
  PERSPECTIVE_CORNER_MIN,
  PERSPECTIVE_KEYSTONE_MAX,
  PERSPECTIVE_KEYSTONE_MIN,
  PERSPECTIVE_WARP_PRESETS,
  type PerspectiveCornerIndex,
  type PerspectiveInterpolationMode,
  type PerspectiveWarpConfig,
  type PerspectiveWarpPresetId,
  resetPerspectiveWarpConfig,
  togglePerspectiveWarpBypass,
  togglePerspectiveWarpEnabled,
  updatePerspectiveWarpCorner,
  updatePerspectiveWarpKeystone,
} from "./perspectiveWarpEngine";
import {
  applyPerspectiveWarpValues,
  clonePerspectiveWarpValues,
  computePerspectiveWarpValuesSignature,
  countPerspectiveWarpDiffs,
  detectActivePerspectiveWarpPresetId,
  extractPerspectiveWarpValues,
  listFilteredPerspectiveWarpPresets,
  MAX_PERSPECTIVE_WARP_UNDO_HISTORY,
  type PerspectiveWarpConflictPolicy,
  type PerspectiveWarpCustomPreset,
  type PerspectiveWarpValues,
  perspectiveWarpPresetActions,
  perspectiveWarpValuesEqual,
  usePerspectiveWarpClipboard,
  usePerspectiveWarpPresetState,
} from "./perspectiveWarpPresetStore";

export interface PerspectiveWarpPanelProps {
  config: PerspectiveWarpConfig;
  layerName?: string;
  scopeKey?: string;
  editActive: boolean;
  disabled?: boolean;
  onChange: (next: PerspectiveWarpConfig) => void;
  onToggleEditActive: () => void;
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

function formatSignedKeystone(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  if (rounded > 0.04) return `+${text}`;
  if (Math.abs(rounded) < 0.05) return "0";
  return text;
}

interface PerspectiveKeystoneSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onChange: (value: number) => void;
}

function areWarpConfigsCoreEqual(a: PerspectiveWarpConfig, b: PerspectiveWarpConfig): boolean {
  if (
    a.enabled !== b.enabled ||
    a.bypassed !== b.bypassed ||
    a.interpolation !== b.interpolation ||
    a.presetId !== b.presetId ||
    Math.abs(a.verticalKeystone - b.verticalKeystone) > 1e-6 ||
    Math.abs(a.horizontalKeystone - b.horizontalKeystone) > 1e-6
  ) {
    return false;
  }
  return a.corners.every(
    (pt, i) => Math.abs(pt.x - b.corners[i].x) < 1e-6 && Math.abs(pt.y - b.corners[i].y) < 1e-6,
  );
}

function PerspectiveKeystoneSlider({
  testId,
  draftKey,
  label,
  value,
  disabled,
  sliderDrafts,
  onChange,
}: PerspectiveKeystoneSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = PERSPECTIVE_KEYSTONE_MAX - PERSPECTIVE_KEYSTONE_MIN;
  const ratio = Math.max(
    0,
    Math.min(1, (displayValue - PERSPECTIVE_KEYSTONE_MIN) / Math.max(1e-6, span)),
  );
  const fillLeftPct = Math.min(50, ratio * 100);
  const fillWidthPct = Math.abs(ratio * 100 - 50);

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
          className="min-w-[42px] shrink-0 cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatSignedKeystone(displayValue)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span
            aria-hidden="true"
            className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
          />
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
          min={PERSPECTIVE_KEYSTONE_MIN}
          max={PERSPECTIVE_KEYSTONE_MAX}
          step={1}
          value={displayValue}
          disabled={disabled}
          {...binding}
          onChange={(e) => binding?.onChange(e)}
          onDoubleClick={handleResetZero}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

/**
 * Compact Japanese Non-Destructive 4-Corner Perspective Warp / Distort & Keystone Correction Panel.
 */
export function PerspectiveWarpPanel({
  config,
  layerName,
  scopeKey,
  editActive,
  disabled = false,
  onChange,
  onToggleEditActive,
  onReset,
}: PerspectiveWarpPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts();
  const presetState = usePerspectiveWarpPresetState();
  const clipboard = usePerspectiveWarpClipboard();

  const [recipeName, setRecipeName] = useState("");
  const [recipeNote, setRecipeNote] = useState("");
  const [recipeSearch, setRecipeSearch] = useState("");
  const [favOnly, setFavOnly] = useState(false);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangePolicy, setExchangePolicy] = useState<PerspectiveWarpConflictPolicy>("skip");
  const [exchangeText, setExchangeText] = useState("");
  const [feedback, setFeedback] = useState<PanelFeedback | null>(null);

  // 2-slot A/B compare (independent of config.bypassed "元画像と比較")
  const [slotA, setSlotA] = useState<PerspectiveWarpValues | null>(null);
  const [slotB, setSlotB] = useState<PerspectiveWarpValues | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Dedicated Undo/Redo (max 50 steps, separated from external layer/project switches)
  const [undoStack, setUndoStack] = useState<PerspectiveWarpValues[]>([]);
  const [redoStack, setRedoStack] = useState<PerspectiveWarpValues[]>([]);

  const effectiveScope = scopeKey ?? layerName ?? "__default__";
  const currentValues = useMemo(() => extractPerspectiveWarpValues(config), [config]);
  const currentSig = useMemo(
    () => computePerspectiveWarpValuesSignature(currentValues),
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

  const isActive = hasActivePerspectiveWarp(config);
  const isIdentity = isIdentityPerspectiveWarpConfig(config);
  const controlsDisabled = disabled || !config.enabled;

  useEffect(() => {
    if (controlsDisabled) {
      sliderDrafts.cancelActive();
    }
  }, [controlsDisabled, sliderDrafts]);

  const emitTrackedChange = (next: PerspectiveWarpConfig, recordHistory = true) => {
    const nextValues = extractPerspectiveWarpValues(next);
    const nextSig = computePerspectiveWarpValuesSignature(nextValues);
    if (recordHistory && !perspectiveWarpValuesEqual(currentValues, nextValues)) {
      setUndoStack((prev) =>
        [...prev, clonePerspectiveWarpValues(currentValues)].slice(
          -MAX_PERSPECTIVE_WARP_UNDO_HISTORY,
        ),
      );
      setRedoStack([]);
    }
    lastEmittedSigRef.current = nextSig;
    onChange(next);
  };

  const detectedPresetId = useMemo(() => detectActivePerspectiveWarpPresetId(config), [config]);
  const activePresetMeta = detectedPresetId
    ? (PERSPECTIVE_WARP_PRESETS.find((preset) => preset.id === detectedPresetId) ?? null)
    : null;

  const filteredRecipes = useMemo(
    () => listFilteredPerspectiveWarpPresets(presetState, recipeSearch, favOnly),
    [presetState, recipeSearch, favOnly],
  );
  const favSet = useMemo(() => new Set(presetState.favoriteIds), [presetState.favoriteIds]);

  const abDiffCount = useMemo(
    () => (slotA && slotB ? countPerspectiveWarpDiffs(slotA, slotB) : 0),
    [slotA, slotB],
  );

  const statusText = config.bypassed
    ? "比較中"
    : !config.enabled
      ? "一時無効"
      : editActive
        ? "編集中"
        : isActive
          ? "適用中"
          : "未適用";

  const handleApplyPreset = (presetId: PerspectiveWarpPresetId) => {
    if (disabled) return;
    if (presetId === "reset" && onReset) {
      const defValues = extractPerspectiveWarpValues(
        resetPerspectiveWarpConfig(config.showGridOverlay),
      );
      if (!perspectiveWarpValuesEqual(currentValues, defValues)) {
        setUndoStack((prev) =>
          [...prev, clonePerspectiveWarpValues(currentValues)].slice(
            -MAX_PERSPECTIVE_WARP_UNDO_HISTORY,
          ),
        );
        setRedoStack([]);
      }
      lastEmittedSigRef.current = computePerspectiveWarpValuesSignature(defValues);
      onReset();
      return;
    }
    const next = applyPerspectiveWarpPreset(presetId, config);
    if (areWarpConfigsCoreEqual(config, next)) return;
    emitTrackedChange(next);
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      const defValues = extractPerspectiveWarpValues(
        resetPerspectiveWarpConfig(config.showGridOverlay),
      );
      if (!perspectiveWarpValuesEqual(currentValues, defValues)) {
        setUndoStack((prev) =>
          [...prev, clonePerspectiveWarpValues(currentValues)].slice(
            -MAX_PERSPECTIVE_WARP_UNDO_HISTORY,
          ),
        );
        setRedoStack([]);
      }
      lastEmittedSigRef.current = computePerspectiveWarpValuesSignature(defValues);
      onReset();
      return;
    }
    emitTrackedChange(resetPerspectiveWarpConfig(config.showGridOverlay));
  };

  const handleCornerInput = (cornerIndex: PerspectiveCornerIndex, axis: "x" | "y", raw: string) => {
    if (controlsDisabled) return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const next = updatePerspectiveWarpCorner(config, cornerIndex, { [axis]: parsed });
    if (Math.abs(next.corners[cornerIndex][axis] - config.corners[cornerIndex][axis]) < 1e-9) {
      return;
    }
    emitTrackedChange(next);
  };

  const handleCopyValues = () => {
    const res = perspectiveWarpPresetActions.copyToClipboard(config);
    setFeedback({ tone: "info", text: res.message });
  };

  const handlePasteValues = () => {
    if (disabled || !clipboard) return;
    sliderDrafts.cancelActive();
    const next = applyPerspectiveWarpValues(config, clipboard.values, {
      forceEnable: true,
      preserveBypassed: false,
    });
    emitTrackedChange(next);
    setFeedback({ tone: "success", text: "コピー済みの透視変形・台形補正設定を貼り付けました。" });
  };

  const handleUndo = () => {
    if (disabled || undoStack.length === 0) return;
    sliderDrafts.cancelActive();
    const prevValues = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) =>
      [...prev, clonePerspectiveWarpValues(currentValues)].slice(
        -MAX_PERSPECTIVE_WARP_UNDO_HISTORY,
      ),
    );
    const next = applyPerspectiveWarpValues(config, prevValues, {
      preserveBypassed: true,
    });
    emitTrackedChange(next, false);
    setFeedback({ tone: "info", text: "直前の透視変形操作を取り消しました。" });
  };

  const handleRedo = () => {
    if (disabled || redoStack.length === 0) return;
    sliderDrafts.cancelActive();
    const nextValues = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) =>
      [...prev, clonePerspectiveWarpValues(currentValues)].slice(
        -MAX_PERSPECTIVE_WARP_UNDO_HISTORY,
      ),
    );
    const next = applyPerspectiveWarpValues(config, nextValues, {
      preserveBypassed: true,
    });
    emitTrackedChange(next, false);
    setFeedback({ tone: "info", text: "取り消した透視変形操作をやり直しました。" });
  };

  const handleSaveSlotA = () => {
    setSlotA(clonePerspectiveWarpValues(currentValues));
    setActiveSlot("A");
    setFeedback({ tone: "info", text: "現在の透視変形設定を案Aに記録しました。" });
  };

  const handleSaveSlotB = () => {
    setSlotB(clonePerspectiveWarpValues(currentValues));
    setActiveSlot("B");
    setFeedback({ tone: "info", text: "現在の透視変形設定を案Bに記録しました。" });
  };

  const handleSwitchSlot = (target: "A" | "B") => {
    if (disabled) return;
    const saved = target === "A" ? slotA : slotB;
    if (!saved) return;
    sliderDrafts.cancelActive();
    setActiveSlot(target);
    const next = applyPerspectiveWarpValues(config, saved, {
      preserveBypassed: true,
    });
    emitTrackedChange(next, true);
    setFeedback({ tone: "info", text: `案${target}へ切り替えました。` });
  };

  const handleSaveRecipe = () => {
    const res = perspectiveWarpPresetActions.savePreset(recipeName, recipeNote, config);
    if (res.ok) {
      setRecipeName("");
      setRecipeNote("");
      setFeedback({ tone: "success", text: res.message });
    } else {
      setFeedback({ tone: "error", text: res.message });
    }
  };

  const handleApplyRecipe = (recipe: PerspectiveWarpCustomPreset) => {
    if (disabled) return;
    sliderDrafts.cancelActive();
    const next = applyPerspectiveWarpValues(config, recipe.values, {
      forceEnable: true,
      preserveBypassed: false,
    });
    emitTrackedChange(next);
    setFeedback({ tone: "success", text: `透視レシピ「${recipe.name}」を適用しました。` });
  };

  const handleToggleFavoriteRecipe = (recipe: PerspectiveWarpCustomPreset) => {
    const isNowFav = perspectiveWarpPresetActions.toggleFavorite(recipe.id);
    setFeedback({
      tone: "info",
      text: isNowFav
        ? `「${recipe.name}」をお気に入りに固定しました。`
        : `「${recipe.name}」のお気に入りを解除しました。`,
    });
  };

  const handleDeleteRecipe = (recipe: PerspectiveWarpCustomPreset) => {
    const res = perspectiveWarpPresetActions.deletePreset(recipe.id);
    setFeedback({ tone: res.ok ? "info" : "error", text: res.message });
  };

  const handleExportPack = () => {
    const res = perspectiveWarpPresetActions.exportJson();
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
    const res = perspectiveWarpPresetActions.importJson(exchangeText, exchangePolicy);
    setFeedback({ tone: res.ok ? "success" : "error", text: res.message });
  };

  return (
    <section
      data-testid="perspective-warp-panel"
      aria-label="透視変形・台形補正"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Visibility Row */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive || editActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Scan className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="perspective-warp-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              config.bypassed || !config.enabled
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive || editActive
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
          data-testid="perspective-warp-master-toggle"
          aria-pressed={config.enabled}
          aria-label="透視変形・台形補正の有効切替"
          title={config.enabled ? "透視変形を一時無効にする" : "透視変形を有効にする"}
          onClick={() => onChange(togglePerspectiveWarpEnabled(config))}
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

      {/* Primary Interactive 4-Corner Drag Handle Toggle */}
      <button
        type="button"
        disabled={controlsDisabled}
        data-testid="perspective-warp-edit-toggle"
        aria-pressed={editActive}
        onClick={onToggleEditActive}
        className={`flex h-[26px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
          editActive
            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        <Move className="h-3 w-3 shrink-0" />
        <span>{editActive ? "四隅ドラッグ編集中（キャンバス上で移動）" : "四隅ドラッグ編集"}</span>
      </button>

      {(config.bypassed || !config.enabled) && (
        <div
          data-testid="perspective-warp-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          {config.bypassed
            ? "元画像と比較中 — 変形前の画素を表示しています"
            : "一時無効中 — 変形前の画素を表示しています"}
        </div>
      )}

      {/* Quick Operations Bar: Copy/Paste, Dedicated Undo/Redo & 2-Slot A/B Compare */}
      <div
        data-testid="perspective-warp-ops-bar"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">操作・2案比較</span>
          {slotA && slotB && (
            <span
              data-testid="perspective-warp-ab-diff-badge"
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
            data-testid="perspective-warp-copy-btn"
            onClick={handleCopyValues}
            className={ACTION_BTN_CLASS}
          >
            <Copy className="h-3 w-3 shrink-0" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            disabled={disabled || !clipboard}
            data-testid="perspective-warp-paste-btn"
            onClick={handlePasteValues}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardPaste className="h-3 w-3 shrink-0" />
            <span>貼付</span>
          </button>
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            data-testid="perspective-warp-undo-btn"
            onClick={handleUndo}
            className={ACTION_BTN_CLASS}
          >
            <Undo2 className="h-3 w-3 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            data-testid="perspective-warp-redo-btn"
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
            data-testid="perspective-warp-save-a-btn"
            onClick={handleSaveSlotA}
            className={ACTION_BTN_CLASS}
          >
            <span>案Aに記録</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="perspective-warp-save-b-btn"
            onClick={handleSaveSlotB}
            className={ACTION_BTN_CLASS}
          >
            <span>案Bに記録</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            aria-pressed={activeSlot === "A"}
            data-testid="perspective-warp-switch-a-btn"
            onClick={() => handleSwitchSlot("A")}
            className={activeSlot === "A" ? ACCENT_BTN_CLASS : ACTION_BTN_CLASS}
          >
            <span>{activeSlot === "A" ? "案A表示中" : "案Aを表示"}</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotB}
            aria-pressed={activeSlot === "B"}
            data-testid="perspective-warp-switch-b-btn"
            onClick={() => handleSwitchSlot("B")}
            className={activeSlot === "B" ? ACCENT_BTN_CLASS : ACTION_BTN_CLASS}
          >
            <span>{activeSlot === "B" ? "案B表示中" : "案Bを表示"}</span>
          </button>
        </div>

        {feedback && (
          <div
            role="status"
            data-testid="perspective-warp-feedback"
            className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${feedbackToneClass(feedback.tone)}`}
          >
            {feedback.text}
          </div>
        )}
      </div>

      {/* Built-in Japanese Presets (Protected Built-in 5) */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">プリセット</span>
          <span
            data-testid="perspective-warp-active-preset"
            className="truncate text-[10px] text-[var(--text-muted)]"
          >
            {activePresetMeta ? activePresetMeta.label : isActive ? "カスタム" : "標準"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {PERSPECTIVE_WARP_PRESETS.map((preset) => {
            const selected = detectedPresetId === preset.id && config.enabled && !config.bypassed;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`perspective-warp-preset-${preset.id}`}
                data-perspective-preset={preset.id}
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
                    選択中
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Mockup / Perspective Recipes & Collapsible JSON Share Drawer */}
      <div
        data-testid="perspective-warp-custom-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 text-[10px]">
            <span className="font-medium text-[var(--text-secondary)]">自作透視レシピ</span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-muted)] tabular-nums">
              {presetState.presets.length} 件
            </span>
          </div>
          <button
            type="button"
            disabled={disabled}
            aria-expanded={exchangeOpen}
            data-testid="perspective-warp-exchange-toggle"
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
            data-testid="perspective-warp-recipe-name-input"
            value={recipeName}
            maxLength={48}
            placeholder="名前（例：店頭看板モックアップ）"
            onChange={(e) => setRecipeName(e.target.value)}
            className={INPUT_CLASS}
          />
          <div className="flex gap-1">
            <input
              type="text"
              disabled={disabled}
              aria-label="レシピのメモ"
              data-testid="perspective-warp-recipe-note-input"
              value={recipeNote}
              maxLength={120}
              placeholder="メモ（任意）"
              onChange={(e) => setRecipeNote(e.target.value)}
              className={INPUT_CLASS}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="perspective-warp-recipe-save-btn"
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
            data-testid="perspective-warp-exchange-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
          >
            <label className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
              <span className="shrink-0">重複時の扱い</span>
              <select
                disabled={disabled}
                data-testid="perspective-warp-policy-select"
                value={exchangePolicy}
                onChange={(e) => setExchangePolicy(e.target.value as PerspectiveWarpConflictPolicy)}
                className="h-[24px] min-w-[104px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名追加</option>
              </select>
            </label>

            <textarea
              disabled={disabled}
              aria-label="透視レシピ共有データ"
              data-testid="perspective-warp-exchange-textarea"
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
                data-testid="perspective-warp-export-btn"
                onClick={handleExportPack}
                className={ACTION_BTN_CLASS}
              >
                <Download className="h-3 w-3 shrink-0" />
                <span>書き出し</span>
              </button>
              <button
                type="button"
                disabled={disabled || exchangeText.trim().length === 0}
                data-testid="perspective-warp-export-copy-btn"
                onClick={() => void handleCopyExchangeText()}
                className={ACTION_BTN_CLASS}
              >
                <Copy className="h-3 w-3 shrink-0" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="perspective-warp-import-btn"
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
            aria-label="自作透視レシピ検索"
            data-testid="perspective-warp-recipe-search-input"
            value={recipeSearch}
            placeholder="名前・メモで検索"
            onChange={(e) => setRecipeSearch(e.target.value)}
            className={INPUT_CLASS}
          />
          <button
            type="button"
            disabled={disabled}
            aria-pressed={favOnly}
            data-testid="perspective-warp-fav-filter-btn"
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
              ? "まだ自作レシピがありません。調整した四隅・台形補正を保存して再利用できます。"
              : "条件に一致する自作レシピがありません。"}
          </p>
        ) : (
          <div className="space-y-1">
            {filteredRecipes.map((recipe) => {
              const isFav = favSet.has(recipe.id);
              return (
                <div
                  key={recipe.id}
                  data-testid="perspective-warp-recipe-card"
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

      {/* Vertical & Horizontal Keystone Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="text-[10px] font-semibold text-[var(--text-muted)]">台形補正スライダー</div>
        <PerspectiveKeystoneSlider
          testId="perspective-warp-vertical-keystone-slider"
          draftKey="verticalKeystone"
          label="縦の台形補正（あおり）"
          value={config.verticalKeystone}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(verticalKeystone) =>
            emitTrackedChange(updatePerspectiveWarpKeystone(config, { verticalKeystone }))
          }
        />
        <PerspectiveKeystoneSlider
          testId="perspective-warp-horizontal-keystone-slider"
          draftKey="horizontalKeystone"
          label="横の台形補正"
          value={config.horizontalKeystone}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(horizontalKeystone) =>
            emitTrackedChange(updatePerspectiveWarpKeystone(config, { horizontalKeystone }))
          }
        />
      </div>

      {/* Resampling Quality & 3x3 Guide Grid */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <label className="flex items-center justify-between gap-2 text-[10px]">
          <span className="shrink-0 text-[var(--text-secondary)]">補間方式</span>
          <select
            data-testid="perspective-warp-interpolation-select"
            aria-label="補間方式"
            disabled={controlsDisabled}
            value={config.interpolation}
            onChange={(e) => {
              const nextMode = e.target.value as PerspectiveInterpolationMode;
              if (nextMode === config.interpolation) return;
              emitTrackedChange({
                ...config,
                interpolation: nextMode,
              });
            }}
            className="h-[22px] min-w-[132px] rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <option value="bicubic">バイキュービック（高精細）</option>
            <option value="bilinear">バイリニア（高速）</option>
          </select>
        </label>

        <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
          <span className="flex min-w-0 items-center gap-1">
            <Grid className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <span className="truncate">3×3 透視グリッドを表示（編集時のみ）</span>
          </span>
          <input
            type="checkbox"
            data-testid="perspective-warp-grid-toggle"
            aria-label="3×3 透視グリッドを表示"
            disabled={controlsDisabled}
            checked={config.showGridOverlay}
            onChange={(e) => {
              if (e.target.checked === config.showGridOverlay) return;
              emitTrackedChange({
                ...config,
                showGridOverlay: e.target.checked,
              });
            }}
            className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Collapsible Numeric 4-Corner Coordinate Fine-Tuning */}
      <details
        data-testid="perspective-warp-coords-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
          <span>四隅の座標を数値で微調整</span>
          <span className="text-[10px] text-[var(--text-muted)]">開閉</span>
        </summary>
        <div
          data-testid="perspective-warp-coords-grid"
          className="grid grid-cols-2 gap-1 border-t border-[var(--border-subtle)] p-1.5 font-mono text-[10px] tabular-nums"
        >
          {PERSPECTIVE_CORNER_META.map((corner) => {
            const pt = config.corners[corner.index];
            return (
              <div
                key={corner.key}
                title={corner.title}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5"
              >
                <span className="shrink-0 font-sans text-[10px] font-semibold text-[var(--text-secondary)]">
                  {corner.label}
                </span>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-muted)]">X</span>
                  <input
                    type="number"
                    data-testid={`perspective-warp-corner-${corner.key}-x`}
                    aria-label={`${corner.label} X座標`}
                    min={PERSPECTIVE_CORNER_MIN}
                    max={PERSPECTIVE_CORNER_MAX}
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
                    onChange={(e) => handleCornerInput(corner.index, "x", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-muted)]">Y</span>
                  <input
                    type="number"
                    data-testid={`perspective-warp-corner-${corner.key}-y`}
                    aria-label={`${corner.label} Y座標`}
                    min={PERSPECTIVE_CORNER_MIN}
                    max={PERSPECTIVE_CORNER_MAX}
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
                    onChange={(e) => handleCornerInput(corner.index, "y", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
              </div>
            );
          })}
        </div>
      </details>

      {/* Compare Original & Reset Row */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={disabled || isIdentity}
          data-testid="perspective-warp-bypass-btn"
          aria-pressed={config.bypassed}
          onClick={() => onChange(togglePerspectiveWarpBypass(config))}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.bypassed
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
          <span>元画像と比較</span>
        </button>

        <button
          type="button"
          disabled={disabled || (isIdentity && config.enabled && !config.bypassed)}
          data-testid="perspective-warp-reset-btn"
          onClick={handleReset}
          className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>初期値に戻す</span>
        </button>
      </div>
    </section>
  );
}
