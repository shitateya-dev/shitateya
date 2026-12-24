import {
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  SplitSquareHorizontal,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import { HdrBracketMergeStudioPanel } from "./HdrBracketMergeStudioPanel";
import {
  hasActivePhotoDetailDehaze,
  hasNonZeroPhotoDetailParams,
  PHOTO_DETAIL_CHROMA_NR_MAX,
  PHOTO_DETAIL_CHROMA_NR_MIN,
  PHOTO_DETAIL_CLARITY_MAX,
  PHOTO_DETAIL_CLARITY_MIN,
  PHOTO_DETAIL_DEHAZE_MAX,
  PHOTO_DETAIL_DEHAZE_MIN,
  PHOTO_DETAIL_LUMA_NR_MAX,
  PHOTO_DETAIL_LUMA_NR_MIN,
  PHOTO_DETAIL_PRESETS,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MAX,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MIN,
  PHOTO_DETAIL_SHARPEN_RADIUS_MAX,
  PHOTO_DETAIL_SHARPEN_RADIUS_MIN,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN,
  PHOTO_DETAIL_TEXTURE_MAX,
  PHOTO_DETAIL_TEXTURE_MIN,
  type PhotoDetailDehazeSpec,
  type PhotoDetailPresetId,
} from "./photoDetailDehazeEngine";
import {
  arePhotoDetailParamsEqual,
  clonePhotoDetailParams,
  copyPhotoDetailParamsToClipboard,
  countPhotoDetailParamsDiff,
  deletePhotoDetailRecipe,
  detectActivePhotoDetailPresetId,
  exportPhotoDetailPackJson,
  extractPhotoDetailParams,
  filterPhotoDetailRecipes,
  importPhotoDetailPackJson,
  loadPhotoDetailRecipes,
  PHOTO_DETAIL_UNDO_LIMIT,
  type PhotoDetailCoreParams,
  type PhotoDetailImportDuplicatePolicy,
  type PhotoDetailRecipe,
  readPhotoDetailParamsFromClipboard,
  savePhotoDetailRecipe,
  togglePhotoDetailFavorite,
} from "./photoDetailDehazePresetStore";
import type { PhotoDetailDehazeParamsPatch } from "./photoDetailDehazeStore";

export interface PhotoDetailDehazePanelProps {
  spec: PhotoDetailDehazeSpec;
  layerName?: string;
  disabled?: boolean;
  onUpdateParams: (patch: PhotoDetailDehazeParamsPatch) => void;
  onApplyPreset: (presetId: PhotoDetailPresetId) => void;
  onToggleEnabled: () => void;
  onToggleShowBeforeOriginal: (showBefore: boolean) => void;
  onReset: () => void;
  /** Optional layer/project scope key to reset panel-local undo/AB state on external switch */
  scopeKey?: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

interface CompactDetailSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  bipolar?: boolean;
  decimals?: number;
  suffix?: string;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onCommit: (value: number) => void;
}

function CompactDetailSlider({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  step = 1,
  bipolar = false,
  decimals = 0,
  suffix = "",
  disabled,
  sliderDrafts,
  onCommit,
}: CompactDetailSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = Math.max(1e-6, max - min);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / span));
  const formatted =
    decimals > 0
      ? displayValue.toFixed(decimals)
      : bipolar && displayValue > 0
        ? `+${Math.round(displayValue)}`
        : `${Math.round(displayValue)}`;

  const fillLeftPct = bipolar ? (displayValue >= 0 ? 50 : ratio * 100) : 0;
  const fillWidthPct = bipolar ? Math.abs(ratio * 100 - 50) : ratio * 100;

  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const normalized =
          decimals > 0
            ? Math.round(nextVal * 10 ** decimals) / 10 ** decimals
            : Math.round(nextVal);
        if (Math.abs(normalized - value) < 1e-6) return;
        onCommit(normalized);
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
          className={`min-w-[44px] shrink-0 rounded-[2px] border px-1 py-0 text-right font-mono text-[10px] tabular-nums ${
            disabled
              ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
              : "border-transparent bg-[var(--bg-panel)] text-[var(--text-primary)]"
          }`}
        >
          {formatted}
          {suffix}
        </span>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          {bipolar && (
            <span
              aria-hidden="true"
              className="absolute top-[-2px] left-1/2 h-[6px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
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
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

/**
 * Compact Japanese Non-Destructive Camera Raw Detail, Dehaze, Unsharp Mask & Noise Reduction Studio Panel.
 */
export function PhotoDetailDehazePanel({
  spec,
  layerName,
  disabled = false,
  onUpdateParams,
  onApplyPreset,
  onToggleEnabled,
  onToggleShowBeforeOriginal,
  onReset,
  scopeKey,
}: PhotoDetailDehazePanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const hasParams = hasNonZeroPhotoDetailParams(spec);
  const isActive = hasActivePhotoDetailDehaze(spec);
  const currentParams = useMemo(() => extractPhotoDetailParams(spec), [spec]);
  const matchedPresetId = useMemo(
    () => detectActivePhotoDetailPresetId(currentParams),
    [currentParams],
  );

  // Custom recipes, shared clipboard, 2-slot A/B compare, dedicated Undo/Redo & JSON share drawer
  const [recipeStore, setRecipeStore] = useState(() => loadPhotoDetailRecipes());
  const [recipeNameInput, setRecipeNameInput] = useState("");
  const [recipeNoteInput, setRecipeNoteInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [hasClipboard, setHasClipboard] = useState(
    () => readPhotoDetailParamsFromClipboard() !== null,
  );
  const [undoStack, setUndoStack] = useState<PhotoDetailCoreParams[]>([]);
  const [redoStack, setRedoStack] = useState<PhotoDetailCoreParams[]>([]);
  const [slotA, setSlotA] = useState<PhotoDetailCoreParams | null>(null);
  const [slotB, setSlotB] = useState<PhotoDetailCoreParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("B");
  const [shareOpen, setShareOpen] = useState(false);
  const [shareJson, setShareJson] = useState("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<PhotoDetailImportDuplicatePolicy>("skip");
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const lastEmittedParamsRef = useRef<PhotoDetailCoreParams>(currentParams);
  const prevScopeRef = useRef<string | undefined>(scopeKey);
  const prevLayerRef = useRef<string | undefined>(layerName);

  const prevRef = useRef({
    layerName,
    dehaze: spec.dehaze,
    clarity: spec.clarity,
    texture: spec.texture,
    sharpenAmount: spec.sharpenAmount,
    sharpenRadius: spec.sharpenRadius,
    sharpenThreshold: spec.sharpenThreshold,
    lumaNoiseReduction: spec.lumaNoiseReduction,
    chromaNoiseReduction: spec.chromaNoiseReduction,
  });

  useEffect(() => {
    if (disabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [disabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevRef.current;
    const draggedChanged =
      prev.layerName !== layerName ||
      (sliderDrafts.isKeyDragging("dehaze") && prev.dehaze !== spec.dehaze) ||
      (sliderDrafts.isKeyDragging("clarity") && prev.clarity !== spec.clarity) ||
      (sliderDrafts.isKeyDragging("texture") && prev.texture !== spec.texture) ||
      (sliderDrafts.isKeyDragging("sharpenAmount") && prev.sharpenAmount !== spec.sharpenAmount) ||
      (sliderDrafts.isKeyDragging("sharpenRadius") && prev.sharpenRadius !== spec.sharpenRadius) ||
      (sliderDrafts.isKeyDragging("sharpenThreshold") &&
        prev.sharpenThreshold !== spec.sharpenThreshold) ||
      (sliderDrafts.isKeyDragging("lumaNoiseReduction") &&
        prev.lumaNoiseReduction !== spec.lumaNoiseReduction) ||
      (sliderDrafts.isKeyDragging("chromaNoiseReduction") &&
        prev.chromaNoiseReduction !== spec.chromaNoiseReduction);
    if (draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevRef.current = {
      layerName,
      dehaze: spec.dehaze,
      clarity: spec.clarity,
      texture: spec.texture,
      sharpenAmount: spec.sharpenAmount,
      sharpenRadius: spec.sharpenRadius,
      sharpenThreshold: spec.sharpenThreshold,
      lumaNoiseReduction: spec.lumaNoiseReduction,
      chromaNoiseReduction: spec.chromaNoiseReduction,
    };
  }, [
    layerName,
    spec.dehaze,
    spec.clarity,
    spec.texture,
    spec.sharpenAmount,
    spec.sharpenRadius,
    spec.sharpenThreshold,
    spec.lumaNoiseReduction,
    spec.chromaNoiseReduction,
    sliderDrafts,
  ]);

  // Reset undo/redo and A/B slots only on external scope/layer switch or non-echo param change
  // (`enabled` and `showBeforeOriginal` stay completely independent)
  useEffect(() => {
    const scopeChanged = prevScopeRef.current !== scopeKey || prevLayerRef.current !== layerName;
    const externalChanged = !arePhotoDetailParamsEqual(currentParams, lastEmittedParamsRef.current);
    if (scopeChanged || externalChanged) {
      prevScopeRef.current = scopeKey;
      prevLayerRef.current = layerName;
      lastEmittedParamsRef.current = currentParams;
      setUndoStack([]);
      setRedoStack([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot("B");
    }
  }, [scopeKey, layerName, currentParams]);

  const emitParamsPatch = (
    patch: PhotoDetailDehazeParamsPatch,
    options?: { recordUndo?: boolean },
  ) => {
    const mergedNext: PhotoDetailCoreParams = {
      dehaze: patch.dehaze ?? currentParams.dehaze,
      clarity: patch.clarity ?? currentParams.clarity,
      texture: patch.texture ?? currentParams.texture,
      sharpenAmount: patch.sharpenAmount ?? currentParams.sharpenAmount,
      sharpenRadius: patch.sharpenRadius ?? currentParams.sharpenRadius,
      sharpenThreshold: patch.sharpenThreshold ?? currentParams.sharpenThreshold,
      lumaNoiseReduction: patch.lumaNoiseReduction ?? currentParams.lumaNoiseReduction,
      chromaNoiseReduction: patch.chromaNoiseReduction ?? currentParams.chromaNoiseReduction,
    };
    lastEmittedParamsRef.current = clonePhotoDetailParams(mergedNext);
    if (options?.recordUndo !== false && !arePhotoDetailParamsEqual(currentParams, mergedNext)) {
      setUndoStack((prev) => [...prev.slice(-(PHOTO_DETAIL_UNDO_LIMIT - 1)), currentParams]);
      setRedoStack([]);
    }
    onUpdateParams(patch);
  };

  const handleApplyPresetWithHistory = (presetId: PhotoDetailPresetId) => {
    const preset = PHOTO_DETAIL_PRESETS.find((p) => p.id === presetId);
    if (preset) {
      lastEmittedParamsRef.current = clonePhotoDetailParams(preset.params);
      if (!arePhotoDetailParamsEqual(currentParams, preset.params)) {
        setUndoStack((prev) => [...prev.slice(-(PHOTO_DETAIL_UNDO_LIMIT - 1)), currentParams]);
        setRedoStack([]);
      }
    }
    onApplyPreset(presetId);
  };

  const handleUndo = () => {
    if (disabled || undoStack.length === 0) return;
    sliderDrafts.cancelActive(undefined, false);
    const target = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(PHOTO_DETAIL_UNDO_LIMIT - 1)), currentParams]);
    emitParamsPatch(target, { recordUndo: false });
    setFeedback({ kind: "ok", text: "質感・ノイズ操作を元に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled || redoStack.length === 0) return;
    sliderDrafts.cancelActive(undefined, false);
    const target = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(PHOTO_DETAIL_UNDO_LIMIT - 1)), currentParams]);
    emitParamsPatch(target, { recordUndo: false });
    setFeedback({ kind: "ok", text: "質感・ノイズ操作をやり直しました。" });
  };

  const handleCopy = () => {
    if (disabled) return;
    copyPhotoDetailParamsToClipboard(currentParams);
    setHasClipboard(true);
    setFeedback({ kind: "ok", text: "現在の8項目設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled) return;
    const copied = readPhotoDetailParamsFromClipboard();
    if (!copied) {
      setHasClipboard(false);
      setFeedback({ kind: "error", text: "貼り付けできるコピー設定がありません。" });
      return;
    }
    sliderDrafts.cancelActive(undefined, false);
    emitParamsPatch(copied);
    setFeedback({ kind: "ok", text: "コピー済みの質感レシピを貼り付けました。" });
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    setSlotA(clonePhotoDetailParams(currentParams));
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "現在の8項目を案Aに記録しました。" });
  };

  const handleToggleAb = () => {
    if (disabled || !slotA) return;
    sliderDrafts.cancelActive(undefined, false);
    if (activeSlot === "B") {
      setSlotB(clonePhotoDetailParams(currentParams));
      setActiveSlot("A");
      emitParamsPatch(slotA, { recordUndo: false });
    } else {
      const targetB = slotB ?? currentParams;
      setActiveSlot("B");
      emitParamsPatch(targetB, { recordUndo: false });
    }
  };

  const handleClearAb = () => {
    setSlotA(null);
    setSlotB(null);
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "比較用の案A控えを解除しました。" });
  };

  const handleSaveRecipe = () => {
    if (disabled) return;
    const res = savePhotoDetailRecipe(recipeStore, {
      name: recipeNameInput,
      note: recipeNoteInput,
      params: currentParams,
    });
    if (res.error || !res.savedRecipe) {
      setFeedback({ kind: "error", text: res.error ?? "保存に失敗しました。" });
      return;
    }
    setRecipeStore(res.nextState);
    setRecipeNameInput("");
    setRecipeNoteInput("");
    setFeedback({
      kind: "ok",
      text: res.updatedExisting
        ? `「${res.savedRecipe.name}」を更新しました。`
        : `「${res.savedRecipe.name}」を保存しました。`,
    });
  };

  const handleApplyRecipe = (recipe: PhotoDetailRecipe) => {
    if (disabled) return;
    sliderDrafts.cancelActive(undefined, false);
    emitParamsPatch(recipe.params);
    setFeedback({ kind: "ok", text: `「${recipe.name}」を適用しました。` });
  };

  const handleToggleFavorite = (recipeId: string) => {
    if (disabled) return;
    setRecipeStore((prev) => togglePhotoDetailFavorite(prev, recipeId));
  };

  const handleDeleteRecipe = (recipe: PhotoDetailRecipe) => {
    if (disabled) return;
    setRecipeStore((prev) => deletePhotoDetailRecipe(prev, recipe.id));
    setFeedback({ kind: "ok", text: `「${recipe.name}」を削除しました。` });
  };

  const handleExportPack = () => {
    if (disabled) return;
    const res = exportPhotoDetailPackJson(recipeStore);
    if (res.error || !res.json) {
      setFeedback({ kind: "error", text: res.error ?? "書き出しに失敗しました。" });
      return;
    }
    setShareJson(res.json);
    setFeedback({ kind: "ok", text: `自作レシピ ${res.count}件を共有用に書き出しました。` });
  };

  const handleImportPack = () => {
    if (disabled) return;
    const res = importPhotoDetailPackJson(recipeStore, shareJson, duplicatePolicy);
    if (res.error) {
      setFeedback({ kind: "error", text: res.error });
      return;
    }
    setRecipeStore(res.nextState);
    setFeedback({ kind: "ok", text: res.summary });
  };

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    return activeSlot === "A"
      ? slotB
        ? countPhotoDetailParamsDiff(slotA, slotB)
        : 0
      : countPhotoDetailParamsDiff(slotA, currentParams);
  }, [slotA, slotB, activeSlot, currentParams]);

  const filteredRecipes = useMemo(
    () => filterPhotoDetailRecipes(recipeStore, searchQuery, favoritesOnly),
    [recipeStore, searchQuery, favoritesOnly],
  );
  const favoriteSet = useMemo(() => new Set(recipeStore.favoriteIds), [recipeStore.favoriteIds]);

  const statusText = spec.showBeforeOriginal
    ? "元画像比較中"
    : !spec.enabled
      ? "一時無効"
      : isActive
        ? "適用中"
        : "未適用";

  const activePresetBadgeText = spec.showBeforeOriginal
    ? "比較中"
    : !spec.enabled
      ? "一時無効"
      : matchedPresetId !== null
        ? "適用中"
        : "カスタム";

  return (
    <section
      data-testid="photo-detail-dehaze-panel"
      aria-label="明瞭度・かすみ除去・シャープ・ノイズ低減"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Visibility Row */}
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
            <Sparkles className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="photo-detail-dehaze-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              spec.showBeforeOriginal || !spec.enabled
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
          data-testid="photo-detail-dehaze-master-toggle"
          aria-pressed={spec.enabled}
          aria-label="明瞭度・かすみ除去の有効切替"
          title={
            spec.enabled
              ? "明瞭度・かすみ除去・シャープ・ノイズ低減を一時無効にする"
              : "明瞭度・かすみ除去・シャープ・ノイズ低減を有効にする"
          }
          onClick={onToggleEnabled}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            spec.enabled
              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {spec.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{spec.enabled ? "有効" : "無効"}</span>
        </button>
      </div>

      {/* Quick Ops Bar: Undo / Redo / Copy / Paste / A/B Compare / JSON Share */}
      <div
        data-testid="photo-detail-ops-bar"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled || undoStack.length === 0}
            data-testid="photo-detail-undo-btn"
            onClick={handleUndo}
            title="直前の質感・ノイズ操作を元に戻す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            戻す
          </button>
          <button
            type="button"
            disabled={disabled || redoStack.length === 0}
            data-testid="photo-detail-redo-btn"
            onClick={handleRedo}
            title="取り消した質感・ノイズ操作をやり直す"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            進む
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="photo-detail-copy-btn"
            onClick={handleCopy}
            title="現在の8項目設定をコピー"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
            コピー
          </button>
          <button
            type="button"
            disabled={disabled || !hasClipboard}
            data-testid="photo-detail-paste-btn"
            onClick={handlePaste}
            title="コピー済みの質感レシピを貼り付け"
            className={`flex h-[22px] items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            貼付
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="photo-detail-ab-capture-a-btn"
            onClick={handleCaptureSlotA}
            className={`flex h-[22px] flex-1 items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            案A控え
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="photo-detail-ab-toggle-btn"
            aria-pressed={slotA !== null && activeSlot === "A"}
            onClick={handleToggleAb}
            className={`flex h-[22px] flex-1 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              slotA
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            {slotA ? (activeSlot === "A" ? "案A中" : "案B中") : "A/B"}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="photo-detail-share-toggle-btn"
            aria-expanded={shareOpen}
            onClick={() => setShareOpen((v) => !v)}
            className={`flex h-[22px] shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
              shareOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            共有
          </button>
        </div>

        {slotA && (
          <div className="flex items-center justify-between gap-1.5">
            <span
              data-testid="photo-detail-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              disabled={disabled}
              data-testid="photo-detail-ab-clear-btn"
              onClick={handleClearAb}
              className={`rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}

        {feedback && (
          <output
            data-testid="photo-detail-feedback"
            className={`block rounded-[2px] border px-1.5 py-1 text-[10px] ${
              feedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--status-ok)] bg-[var(--bg-canvas)] text-[var(--status-ok)]"
            }`}
          >
            {feedback.text}
          </output>
        )}

        {shareOpen && (
          <div
            data-testid="photo-detail-share-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                レシピパック共有
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="photo-detail-export-btn"
                  onClick={handleExportPack}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Download className="h-2.5 w-2.5 shrink-0" />
                  書出
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="photo-detail-import-btn"
                  onClick={handleImportPack}
                  className={`flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Upload className="h-2.5 w-2.5 shrink-0" />
                  取込
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] text-[var(--text-secondary)]">重複時:</span>
              {(
                [
                  { id: "skip", label: "スキップ" },
                  { id: "overwrite", label: "上書き" },
                  { id: "rename", label: "別名追加" },
                ] as const
              ).map((opt) => {
                const selected = duplicatePolicy === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={disabled}
                    data-testid={`photo-detail-dup-policy-${opt.id}`}
                    aria-pressed={selected}
                    onClick={() => setDuplicatePolicy(opt.id)}
                    className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                      selected
                        ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    } ${DISABLED_BTN_CLASS}`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <textarea
              data-testid="photo-detail-share-textarea"
              aria-label="共有レシピパック JSON"
              value={shareJson}
              disabled={disabled}
              onChange={(e) => setShareJson(e.currentTarget.value)}
              placeholder="書き出し結果または取り込む JSON を貼り付け"
              rows={4}
              className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
        )}
      </div>

      {/* 5 Curated Natural Japanese One-Click Presets */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">ワンクリックプリセット</span>
          <span
            data-testid="photo-detail-dehaze-active-preset"
            className="truncate text-[10px] text-[var(--text-muted)]"
          >
            {activePresetBadgeText}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {PHOTO_DETAIL_PRESETS.map((preset) => {
            const selected =
              spec.enabled && !spec.showBeforeOriginal && matchedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`photo-detail-preset-${preset.id}`}
                onClick={() => {
                  if (disabled || selected) return;
                  sliderDrafts.cancelActive(undefined, false);
                  handleApplyPresetWithHistory(preset.id);
                }}
                className={`flex w-full min-w-0 items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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

      {/* Group 1: Presence & Dehaze */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          className={`text-[10px] font-semibold ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
          }`}
        >
          質感・かすみ除去
        </div>
        <CompactDetailSlider
          testId="photo-detail-dehaze-slider"
          draftKey="dehaze"
          label="かすみ除去"
          value={spec.dehaze}
          min={PHOTO_DETAIL_DEHAZE_MIN}
          max={PHOTO_DETAIL_DEHAZE_MAX}
          bipolar
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(dehaze) => emitParamsPatch({ dehaze })}
        />
        <CompactDetailSlider
          testId="photo-detail-clarity-slider"
          draftKey="clarity"
          label="明瞭度"
          value={spec.clarity}
          min={PHOTO_DETAIL_CLARITY_MIN}
          max={PHOTO_DETAIL_CLARITY_MAX}
          bipolar
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(clarity) => emitParamsPatch({ clarity })}
        />
        <CompactDetailSlider
          testId="photo-detail-texture-slider"
          draftKey="texture"
          label="テクスチャ"
          value={spec.texture}
          min={PHOTO_DETAIL_TEXTURE_MIN}
          max={PHOTO_DETAIL_TEXTURE_MAX}
          bipolar
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(texture) => emitParamsPatch({ texture })}
        />
      </div>

      {/* Group 2: Unsharp Mask Sharpening */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          className={`text-[10px] font-semibold ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
          }`}
        >
          シャープ（アンシャープマスク）
        </div>
        <CompactDetailSlider
          testId="photo-detail-sharpen-amount-slider"
          draftKey="sharpenAmount"
          label="シャープ適用量"
          value={spec.sharpenAmount}
          min={PHOTO_DETAIL_SHARPEN_AMOUNT_MIN}
          max={PHOTO_DETAIL_SHARPEN_AMOUNT_MAX}
          suffix="%"
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(sharpenAmount) => emitParamsPatch({ sharpenAmount })}
        />
        <CompactDetailSlider
          testId="photo-detail-sharpen-radius-slider"
          draftKey="sharpenRadius"
          label="シャープ半径"
          value={spec.sharpenRadius}
          min={PHOTO_DETAIL_SHARPEN_RADIUS_MIN}
          max={PHOTO_DETAIL_SHARPEN_RADIUS_MAX}
          step={0.1}
          decimals={1}
          suffix="px"
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(sharpenRadius) => emitParamsPatch({ sharpenRadius })}
        />
        <CompactDetailSlider
          testId="photo-detail-sharpen-threshold-slider"
          draftKey="sharpenThreshold"
          label="しきい値"
          value={spec.sharpenThreshold}
          min={PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN}
          max={PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX}
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(sharpenThreshold) => emitParamsPatch({ sharpenThreshold })}
        />
      </div>

      {/* Group 3: Luminance & Chroma Noise Reduction */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          className={`text-[10px] font-semibold ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
          }`}
        >
          ノイズ低減
        </div>
        <CompactDetailSlider
          testId="photo-detail-luma-nr-slider"
          draftKey="lumaNoiseReduction"
          label="輝度ノイズ低減"
          value={spec.lumaNoiseReduction}
          min={PHOTO_DETAIL_LUMA_NR_MIN}
          max={PHOTO_DETAIL_LUMA_NR_MAX}
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(lumaNoiseReduction) => emitParamsPatch({ lumaNoiseReduction })}
        />
        <CompactDetailSlider
          testId="photo-detail-chroma-nr-slider"
          draftKey="chromaNoiseReduction"
          label="カラーノイズ低減"
          value={spec.chromaNoiseReduction}
          min={PHOTO_DETAIL_CHROMA_NR_MIN}
          max={PHOTO_DETAIL_CHROMA_NR_MAX}
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(chromaNoiseReduction) => emitParamsPatch({ chromaNoiseReduction })}
        />
      </div>

      {/* Compare & Reset Row */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={disabled || !hasParams}
          data-testid="photo-detail-dehaze-compare-btn"
          aria-pressed={spec.showBeforeOriginal}
          onClick={() => onToggleShowBeforeOriginal(!spec.showBeforeOriginal)}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            spec.showBeforeOriginal
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">元画像と比較</span>
        </button>

        <button
          type="button"
          disabled={disabled || (!hasParams && spec.enabled && !spec.showBeforeOriginal)}
          data-testid="photo-detail-dehaze-reset-btn"
          onClick={() => {
            sliderDrafts.cancelActive(undefined, false);
            const zeroParams: PhotoDetailCoreParams = {
              dehaze: 0,
              clarity: 0,
              texture: 0,
              sharpenAmount: 0,
              sharpenRadius: 1.2,
              sharpenThreshold: 0,
              lumaNoiseReduction: 0,
              chromaNoiseReduction: 0,
            };
            lastEmittedParamsRef.current = zeroParams;
            if (!arePhotoDetailParamsEqual(currentParams, zeroParams)) {
              setUndoStack((prev) => [
                ...prev.slice(-(PHOTO_DETAIL_UNDO_LIMIT - 1)),
                currentParams,
              ]);
              setRedoStack([]);
            }
            onReset();
          }}
          className="flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">初期値に戻す</span>
        </button>
      </div>

      {/* Custom Detail / Dehaze / Noise Reduction Recipes */}
      <div
        data-testid="photo-detail-custom-recipes-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
            自作質感レシピ
          </span>
          <span
            data-testid="photo-detail-custom-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {recipeStore.recipes.length} 件
          </span>
        </div>

        <div className="space-y-1">
          <input
            type="text"
            value={recipeNameInput}
            disabled={disabled}
            data-testid="photo-detail-recipe-name-input"
            aria-label="自作レシピ名"
            maxLength={48}
            onChange={(e) => setRecipeNameInput(e.currentTarget.value)}
            placeholder="レシピ名（例: 商品EC鮮鋭）"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <input
            type="text"
            value={recipeNoteInput}
            disabled={disabled}
            data-testid="photo-detail-recipe-note-input"
            aria-label="用途メモ"
            maxLength={120}
            onChange={(e) => setRecipeNoteInput(e.currentTarget.value)}
            placeholder="用途メモ（例: 屋外逆光ポートレート）"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <button
            type="button"
            disabled={disabled || !recipeNameInput.trim()}
            data-testid="photo-detail-recipe-save-btn"
            onClick={handleSaveRecipe}
            className={`flex w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-semibold text-[var(--status-ok-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-3 w-3 shrink-0" />
            現在の8項目を保存
          </button>
        </div>

        <div className="flex items-center gap-1">
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              disabled={disabled}
              data-testid="photo-detail-recipe-search-input"
              aria-label="自作質感レシピを検索"
              onChange={(e) => setSearchQuery(e.currentTarget.value)}
              placeholder="名前・メモ検索"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] py-1 pr-2 pl-6 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="photo-detail-recipe-fav-filter-btn"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
            className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Star className="h-2.5 w-2.5 shrink-0" />
            のみ
          </button>
        </div>

        {filteredRecipes.length > 0 ? (
          <div className="space-y-1" data-testid="photo-detail-recipe-list">
            {filteredRecipes.map((recipe) => {
              const isFav = favoriteSet.has(recipe.id);
              const isMatched = arePhotoDetailParamsEqual(recipe.params, currentParams);
              return (
                <div
                  key={recipe.id}
                  data-testid="photo-detail-recipe-card"
                  aria-current={isMatched ? "true" : undefined}
                  className={`space-y-1 rounded-[2px] border px-2 py-1.5 ${
                    isMatched
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                      {isFav ? "★ " : ""}
                      {recipe.name}
                    </div>
                    {recipe.note && (
                      <div className="truncate text-[10px] text-[var(--text-secondary)]">
                        {recipe.note}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleApplyRecipe(recipe)}
                      className={`rounded-[2px] border border-[var(--status-ok)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--status-ok)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${recipe.name}のお気に入り切り替え`}
                      aria-pressed={isFav}
                      onClick={() => handleToggleFavorite(recipe.id)}
                      className={`flex items-center justify-center rounded-[2px] border px-1 py-0.5 text-[10px] ${
                        isFav
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className="h-2.5 w-2.5 shrink-0" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${recipe.name}を削除`}
                      onClick={() => handleDeleteRecipe(recipe)}
                      className={`flex items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1 py-0.5 text-[10px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5 shrink-0" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]">
            {recipeStore.recipes.length === 0
              ? "よく使う質感・ノイズ設定を保存して連作で再利用できます。"
              : "条件に一致する自作レシピがありません。"}
          </div>
        )}
      </div>

      {/* 32-bit Multi-Exposure Bracket HDR Merge Studio (Issue #1387) */}
      <HdrBracketMergeStudioPanel projectId={scopeKey ?? null} disabled={disabled} />
    </section>
  );
}
