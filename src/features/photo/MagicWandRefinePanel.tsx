import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Contrast,
  Copy,
  Crosshair,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FlipHorizontal2,
  Pipette,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  Wand2,
} from "lucide-react";
import { type ChangeEvent, type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { InspectorSlider } from "../inspector/InspectorSlider";
import { AlphaMattingRefineStudioPanel } from "./AlphaMattingRefineStudioPanel";
import {
  areMagicWandConfigsEqual,
  copyMagicWandToClipboard,
  countActiveMagicWandFavorites,
  countMagicWandDiffItems,
  createMagicWandHistory,
  deleteMagicWandRecipe,
  exportMagicWandPackJson,
  filterAndSortMagicWandRecipes,
  getMagicWandClipboard,
  hasMagicWandClipboard,
  importMagicWandPackJson,
  loadMagicWandRecipeState,
  type MagicWandDuplicateMode,
  type MagicWandHistoryState,
  type MagicWandRecipe,
  type MagicWandRecipeState,
  recordMagicWandHistory,
  redoMagicWandHistory,
  saveMagicWandRecipe,
  saveMagicWandRecipeState,
  subscribeMagicWandClipboard,
  toggleMagicWandFavorite,
  undoMagicWandHistory,
} from "./magicWandPresetStore";
import {
  applyMagicWandPreset,
  applyRefinedMaskToRgbaBuffer,
  cloneMagicWandConfig,
  computeMagicWandMask,
  computeMaskCoverageStats,
  isMatchingMagicWandPreset,
  MAGIC_WAND_CONTRAST_MAX,
  MAGIC_WAND_CONTRAST_MIN,
  MAGIC_WAND_EXPAND_MAX,
  MAGIC_WAND_EXPAND_MIN,
  MAGIC_WAND_FEATHER_MAX,
  MAGIC_WAND_FEATHER_MIN,
  MAGIC_WAND_PRESETS,
  MAGIC_WAND_TOLERANCE_MAX,
  MAGIC_WAND_TOLERANCE_MIN,
  type MagicWandActionMode,
  type MagicWandConfig,
  type MagicWandPresetId,
  type MagicWandSampleMode,
  refineSelectionMask,
  resetMagicWandConfig,
  samplePixelHexAtNormalizedCoords,
  sanitizeMagicWandConfig,
} from "./magicWandRefineEngine";

export interface MagicWandRefinePanelProps {
  config: MagicWandConfig;
  sampleRgba?: Uint8ClampedArray;
  sampleWidth?: number;
  sampleHeight?: number;
  hasLayers?: boolean;
  disabled?: boolean;
  canvasSeedPickActive?: boolean;
  onToggleCanvasSeedPick?: () => void;
  onChange: (next: MagicWandConfig) => void;
  onReset?: () => void;
  scopeKey?: string | null;
  defaultRecipesOpen?: boolean;
  defaultShareOpen?: boolean;
  recipeStorage?: Storage | null;
}

const MW_DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

type MwFeedbackTone = "ok" | "warn" | "error";

const MW_FEEDBACK_TONE_CLASS: Record<MwFeedbackTone, string> = {
  ok: "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  warn: "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  error: "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
};

const FALLBACK_SAMPLE_W = 64;
const FALLBACK_SAMPLE_H = 40;

const SAMPLE_MODE_OPTIONS: readonly {
  readonly id: MagicWandSampleMode;
  readonly label: string;
}[] = [
  { id: "seed_pixel", label: "クリック隣接選択 (マジックワンド)" },
  { id: "color_range", label: "画面全体の近似色 (色域選択)" },
] as const;

const ACTION_MODE_OPTIONS: readonly {
  readonly id: MagicWandActionMode;
  readonly label: string;
}[] = [
  { id: "remove_selected_bg", label: "選んだ背景を消す" },
  { id: "keep_selected_subject", label: "選んだ被写体を残す" },
] as const;

/**
 * Generates a lightweight deterministic studio sample (white backdrop + colored
 * subject ring with an enclosed white hole) so the live checkerboard preview
 * works even before a live viewport buffer is attached.
 */
function createFallbackStudioSample(
  width: number,
  height: number,
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const outerR = Math.min(width, height) * 0.38;
  const innerR = outerR * 0.42;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= outerR && dist >= innerR) {
        rgba[idx] = 216;
        rgba[idx + 1] = 68;
        rgba[idx + 2] = 64;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = 250;
        rgba[idx + 1] = 250;
        rgba[idx + 2] = 252;
        rgba[idx + 3] = 255;
      }
    }
  }

  return { rgba, width, height };
}

const FALLBACK_STUDIO_SAMPLE = createFallbackStudioSample(FALLBACK_SAMPLE_W, FALLBACK_SAMPLE_H);

const CHECKERBOARD_STYLE = {
  backgroundColor: "#2b2b2f",
  backgroundImage:
    "linear-gradient(45deg, #3c3c42 25%, transparent 25%), linear-gradient(-45deg, #3c3c42 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #3c3c42 75%), linear-gradient(-45deg, transparent 75%, #3c3c42 75%)",
  backgroundSize: "12px 12px",
  backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
} as const;

/**
 * Classic Photoshop Select & Mask / Magic Wand dark studio panel.
 * Supports master enable/bypass toggle, 4 quick presets, Magic Wand (seed pixel)
 * vs Color Range mode, remove-bg vs keep-subject action mode, tolerance slider,
 * contiguous toggle, target color swatch & seed readout, Refine Edge sliders
 * (Expand/Contract, Feather, Edge Contrast, Invert Mask), live checkerboard
 * cutout preview with selected-pixel coverage % readout, and Reset.
 */
export function MagicWandRefinePanel({
  config,
  sampleRgba,
  sampleWidth,
  sampleHeight,
  hasLayers = true,
  disabled = false,
  canvasSeedPickActive = false,
  onToggleCanvasSeedPick,
  onChange,
  onReset,
  scopeKey = null,
  defaultRecipesOpen = false,
  defaultShareOpen = false,
  recipeStorage,
}: MagicWandRefinePanelProps) {
  const safeConfig = useMemo(() => sanitizeMagicWandConfig(config), [config]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastEmittedRef = useRef<MagicWandConfig | null>(null);
  const prevScopeKeyRef = useRef<string | null>(scopeKey);

  const [history, setHistory] = useState<MagicWandHistoryState>(() => createMagicWandHistory());
  const [snapshotA, setSnapshotA] = useState<MagicWandConfig | null>(null);
  const [snapshotB, setSnapshotB] = useState<MagicWandConfig | null>(null);
  const [abView, setAbView] = useState<"a" | "b" | null>(null);
  const [hasClipboard, setHasClipboard] = useState<boolean>(() => hasMagicWandClipboard());
  const [recipeState, setRecipeState] = useState<MagicWandRecipeState>(() =>
    loadMagicWandRecipeState(recipeStorage),
  );
  const [recipesOpen, setRecipesOpen] = useState(defaultRecipesOpen);
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [recipeName, setRecipeName] = useState("");
  const [recipeMemo, setRecipeMemo] = useState("");
  const [recipeQuery, setRecipeQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<MagicWandDuplicateMode>("skip");
  const [feedback, setFeedback] = useState<{ tone: MwFeedbackTone; message: string } | null>(null);

  useEffect(() => {
    setHasClipboard(hasMagicWandClipboard());
    return subscribeMagicWandClipboard(() => setHasClipboard(hasMagicWandClipboard()));
  }, []);

  useEffect(() => {
    if (recipeStorage !== undefined) setRecipeState(loadMagicWandRecipeState(recipeStorage));
  }, [recipeStorage]);

  // Reset per-layer Undo/Redo & A/B only on scopeKey change or true external config change.
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== scopeKey;
    prevScopeKeyRef.current = scopeKey;
    if (scopeChanged) {
      setHistory(createMagicWandHistory());
      setSnapshotA(null);
      setSnapshotB(null);
      setAbView(null);
      lastEmittedRef.current = cloneMagicWandConfig(safeConfig);
      return;
    }
    if (lastEmittedRef.current && areMagicWandConfigsEqual(safeConfig, lastEmittedRef.current)) {
      return;
    }
    if (lastEmittedRef.current !== null) {
      setHistory(createMagicWandHistory());
      setSnapshotA(null);
      setSnapshotB(null);
      setAbView(null);
    }
    lastEmittedRef.current = cloneMagicWandConfig(safeConfig);
  }, [scopeKey, safeConfig]);

  const hasCustomSample = Boolean(
    sampleRgba &&
      sampleWidth &&
      sampleHeight &&
      sampleWidth > 0 &&
      sampleHeight > 0 &&
      sampleRgba.length >= sampleWidth * sampleHeight * 4,
  );

  const previewSource = useMemo(() => {
    if (hasCustomSample && sampleRgba && sampleWidth && sampleHeight) {
      return { rgba: sampleRgba, width: sampleWidth, height: sampleHeight };
    }
    return FALLBACK_STUDIO_SAMPLE;
  }, [hasCustomSample, sampleRgba, sampleWidth, sampleHeight]);

  const previewComputation = useMemo(() => {
    const rawMask = computeMagicWandMask(
      previewSource.rgba,
      previewSource.width,
      previewSource.height,
      safeConfig,
    );
    const refinedMask = refineSelectionMask(rawMask, previewSource.width, previewSource.height, {
      expandContractPx: safeConfig.expandContractPx,
      featherPx: safeConfig.featherPx,
      edgeContrastPct: safeConfig.edgeContrastPct,
      invertMask: safeConfig.invertMask,
    });
    const outputRgba = applyRefinedMaskToRgbaBuffer(
      previewSource.rgba,
      previewSource.width,
      previewSource.height,
      safeConfig,
    );
    const coverage = computeMaskCoverageStats(refinedMask);
    const effectiveHex =
      safeConfig.sampleMode === "seed_pixel"
        ? samplePixelHexAtNormalizedCoords(
            previewSource.rgba,
            previewSource.width,
            previewSource.height,
            safeConfig.seedX,
            safeConfig.seedY,
          )
        : safeConfig.targetColorHex;

    return { outputRgba, coverage, effectiveHex };
  }, [previewSource, safeConfig]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    canvas.width = previewSource.width;
    canvas.height = previewSource.height;
    const imageData = ctx.createImageData(previewSource.width, previewSource.height);
    imageData.data.set(previewComputation.outputRgba);
    ctx.putImageData(imageData, 0, 0);
  }, [previewSource.width, previewSource.height, previewComputation.outputRgba]);

  const controlsDisabled = disabled || !safeConfig.enabled;
  const seedPickDisabled = disabled || !hasLayers;
  const effectiveSeedPickActive = hasLayers && canvasSeedPickActive;
  const seedXPct = Math.round(safeConfig.seedX * 100);
  const seedYPct = Math.round(safeConfig.seedY * 100);

  const abDiffCount = useMemo(() => {
    if (!snapshotA) return 0;
    const compareTarget = abView === "a" ? (snapshotB ?? safeConfig) : safeConfig;
    return countMagicWandDiffItems(snapshotA, compareTarget);
  }, [abView, safeConfig, snapshotA, snapshotB]);
  const favoriteSet = useMemo(() => new Set(recipeState.favoriteIds), [recipeState.favoriteIds]);
  const favoriteCount = useMemo(() => countActiveMagicWandFavorites(recipeState), [recipeState]);
  const visibleRecipes = useMemo(
    () => filterAndSortMagicWandRecipes(recipeState, recipeQuery, favoritesOnly),
    [recipeState, recipeQuery, favoritesOnly],
  );

  const persistRecipes = (next: MagicWandRecipeState) => {
    setRecipeState(next);
    saveMagicWandRecipeState(next, recipeStorage);
  };

  const emitConfig = (rawNext: MagicWandConfig, recordUndo: boolean) => {
    const next = sanitizeMagicWandConfig(rawNext);
    if (recordUndo && !areMagicWandConfigsEqual(safeConfig, next)) {
      setHistory((h) => recordMagicWandHistory(h, safeConfig, next));
      if (abView === "a") setAbView("b");
    }
    lastEmittedRef.current = cloneMagicWandConfig(next);
    onChange(next);
  };

  const updateConfig = (patch: Partial<MagicWandConfig>) => {
    if (disabled) return;
    emitConfig({ ...safeConfig, ...patch }, true);
  };

  const handleToggleMaster = () => {
    if (disabled) return;
    updateConfig({ enabled: !safeConfig.enabled });
  };

  const handleSelectPreset = (presetId: MagicWandPresetId) => {
    if (disabled) return;
    emitConfig(applyMagicWandPreset(presetId, safeConfig), true);
  };

  const handleSampleModeChange = (mode: MagicWandSampleMode) => {
    if (controlsDisabled) return;
    updateConfig({
      sampleMode: mode,
      contiguous: mode === "seed_pixel",
    });
  };

  const handleActionModeChange = (mode: MagicWandActionMode) => {
    if (controlsDisabled) return;
    updateConfig({ actionMode: mode });
  };

  const handlePreviewClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nextSeedX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const nextSeedY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    const sampledHex = samplePixelHexAtNormalizedCoords(
      previewSource.rgba,
      previewSource.width,
      previewSource.height,
      nextSeedX,
      nextSeedY,
    );
    updateConfig({
      enabled: true,
      seedX: Number(nextSeedX.toFixed(3)),
      seedY: Number(nextSeedY.toFixed(3)),
      targetColorHex: sampledHex,
    });
  };

  const handleReset = () => {
    if (disabled) return;
    const target = resetMagicWandConfig();
    if (!areMagicWandConfigsEqual(safeConfig, target)) {
      setHistory((h) => recordMagicWandHistory(h, safeConfig, target));
      if (abView === "a") setAbView("b");
    }
    lastEmittedRef.current = cloneMagicWandConfig(target);
    if (onReset) {
      onReset();
      return;
    }
    onChange(target);
  };

  const handleUndo = () => {
    if (disabled || history.past.length === 0) return;
    const res = undoMagicWandHistory(history, safeConfig);
    if (!res.config) return;
    setHistory(res.history);
    emitConfig(res.config, false);
    setFeedback({ tone: "ok", message: "直前の切り抜き設定へ戻しました" });
  };

  const handleRedo = () => {
    if (disabled || history.future.length === 0) return;
    const res = redoMagicWandHistory(history, safeConfig);
    if (!res.config) return;
    setHistory(res.history);
    emitConfig(res.config, false);
    setFeedback({ tone: "ok", message: "切り抜き設定をやり直しました" });
  };

  const handleCopyAll = () => {
    copyMagicWandToClipboard(safeConfig);
    setFeedback({ tone: "ok", message: "切り抜き設定一式をコピーしました" });
  };

  const handlePasteAll = () => {
    if (disabled) return;
    const copied = getMagicWandClipboard();
    if (!copied) {
      setFeedback({ tone: "warn", message: "先に設定一式をコピーしてください" });
      return;
    }
    emitConfig(copied, true);
    setFeedback({ tone: "ok", message: "コピーした切り抜き設定を貼り付けました" });
  };

  const handleStoreSnapshotA = () => {
    setSnapshotA(cloneMagicWandConfig(safeConfig));
    setSnapshotB(null);
    setAbView("b");
    setFeedback({ tone: "ok", message: "現在の設定を比較基準（案A）として記憶しました" });
  };

  const handleToggleAB = () => {
    if (disabled || !snapshotA) return;
    if (abView === "a") {
      const targetB = snapshotB ?? safeConfig;
      setAbView("b");
      emitConfig(targetB, false);
      setFeedback({ tone: "ok", message: "調整後（案B）へ切り替えました" });
    } else {
      setSnapshotB(cloneMagicWandConfig(safeConfig));
      setAbView("a");
      emitConfig(snapshotA, false);
      setFeedback({ tone: "ok", message: "比較基準（案A）へ切り替えました" });
    }
  };

  const handleSaveRecipe = () => {
    const res = saveMagicWandRecipe(recipeState, {
      name: recipeName,
      memo: recipeMemo,
      config: safeConfig,
    });
    if (!res.ok) {
      setFeedback({ tone: "error", message: res.error });
      return;
    }
    persistRecipes(res.state);
    setRecipeName("");
    setRecipeMemo("");
    setFeedback({ tone: "ok", message: `レシピ「${res.recipe.name}」を保存しました` });
  };

  const handleApplyRecipe = (recipe: MagicWandRecipe) => {
    if (disabled) return;
    emitConfig(recipe.config, true);
    setFeedback({ tone: "ok", message: `レシピ「${recipe.name}」を適用しました` });
  };

  const handleDeleteRecipe = (recipe: MagicWandRecipe) => {
    persistRecipes(deleteMagicWandRecipe(recipeState, recipe.id));
    setFeedback({ tone: "warn", message: `レシピ「${recipe.name}」を削除しました` });
  };

  const handleExportJson = async () => {
    const res = exportMagicWandPackJson(recipeState.recipes);
    if (!res.ok) {
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    setJsonText(res.json);
    setShareOpen(true);
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.json);
      }
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
    setFeedback({ tone: "ok", message: `自作レシピ ${res.count}件の JSON を書き出しました` });
  };

  const handleDownloadJson = () => {
    const res = exportMagicWandPackJson(recipeState.recipes);
    if (!res.ok) {
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    setJsonText(res.json);
    const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "magic-wand-recipes.json";
    anchor.click();
    URL.revokeObjectURL(url);
    setFeedback({ tone: "ok", message: `自作レシピ ${res.count}件をファイル保存しました` });
  };

  const handleImportJson = (raw: string) => {
    const res = importMagicWandPackJson(recipeState, raw, duplicateMode);
    if (!res.ok) {
      setFeedback({ tone: "error", message: res.error ?? "取り込みに失敗しました" });
      return;
    }
    persistRecipes(res.state);
    const extra = res.corrected > 0 ? ` / 補正 ${res.corrected}` : "";
    setFeedback({
      tone: res.rejected > 0 || res.corrected > 0 ? "warn" : "ok",
      message: `取込完了: 追加 ${res.added} / 上書 ${res.overwritten} / 省略 ${res.skipped} / 除外 ${res.rejected}${extra}`,
    });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || disabled) return;
    try {
      const content = await file.text();
      setJsonText(content);
      handleImportJson(content);
    } catch {
      setFeedback({ tone: "error", message: "ファイルの読み込みに失敗しました" });
    }
  };

  return (
    <section
      data-testid="magic-wand-refine-panel"
      aria-label="自動選択・境界調整"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Compact Action Bar: Status + Enable/Bypass + Reset */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <Wand2
            aria-hidden="true"
            className={`h-3.5 w-3.5 shrink-0 ${
              safeConfig.enabled ? "text-[var(--accent-focus)]" : "text-[var(--text-muted)]"
            }`}
          />
          <span className="truncate text-[11px] font-semibold leading-tight">選択とマスク</span>
          <span
            data-testid="magic-wand-status-badge"
            className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              safeConfig.enabled
                ? "border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {safeConfig.enabled ? "適用中" : "バイパス"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="magic-wand-master-toggle"
            aria-pressed={safeConfig.enabled}
            aria-label="自動選択マスク有効切替"
            onClick={handleToggleMaster}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${MW_DISABLED_BTN_CLASS} ${
              safeConfig.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
            }`}
          >
            {safeConfig.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>{safeConfig.enabled ? "有効" : "無効"}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="magic-wand-reset-button"
            onClick={handleReset}
            title="自動選択・境界設定をリセット"
            aria-label="自動選択・境界設定をリセット"
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {/* Compact Operations Bar: Copy/Paste + A/B Compare + Undo/Redo */}
      <div
        data-testid="magic-wand-ops-bar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="magic-wand-copy-btn"
              onClick={handleCopyAll}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
            >
              <ClipboardCopy className="h-3 w-3 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              disabled={disabled || !hasClipboard}
              data-testid="magic-wand-paste-btn"
              onClick={handlePasteAll}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
            >
              <ClipboardPaste className="h-3 w-3 shrink-0" />
              <span>貼付</span>
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={disabled || history.past.length === 0}
              data-testid="magic-wand-undo-btn"
              aria-label="切り抜き設定を元に戻す"
              title={`元に戻す（${history.past.length}件）`}
              onClick={handleUndo}
              className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={disabled || history.future.length === 0}
              data-testid="magic-wand-redo-btn"
              aria-label="切り抜き設定をやり直す"
              title={`やり直す（${history.future.length}件）`}
              onClick={handleRedo}
              className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
            >
              <Redo2 className="h-3 w-3" />
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="magic-wand-store-a-btn"
            onClick={handleStoreSnapshotA}
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
          >
            <span>案A記憶</span>
          </button>
          <button
            type="button"
            disabled={disabled || !snapshotA}
            data-testid="magic-wand-toggle-ab-btn"
            aria-pressed={abView === "a"}
            onClick={handleToggleAB}
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium ${MW_DISABLED_BTN_CLASS} ${
              abView === "a"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>{abView === "a" ? "案A表示中" : "A↔B比較"}</span>
          </button>
          {snapshotA && (
            <span
              data-testid="magic-wand-ab-diff"
              className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
            >
              差分 {abDiffCount}項目
            </span>
          )}
        </div>
        {feedback && (
          <div
            role="status"
            aria-live="polite"
            data-testid="magic-wand-feedback"
            className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${MW_FEEDBACK_TONE_CLASS[feedback.tone]}`}
          >
            {feedback.message}
          </div>
        )}
      </div>

      {!safeConfig.enabled && (
        <div
          data-testid="magic-wand-bypass-banner"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
        >
          写真をクリックするかプリセットを選ぶと切り抜きが有効になります。
        </div>
      )}

      {/* Live Checkerboard Cutout Preview + Coverage Readout */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">切り抜きプレビュー</span>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tabular-nums">
            <span
              data-testid="magic-wand-coverage-readout"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0.5 text-[var(--text-primary)]"
            >
              選択率 {previewComputation.coverage.coveragePct.toFixed(1)}%
            </span>
            {previewComputation.coverage.partialPixels > 0 && (
              <span
                data-testid="magic-wand-partial-readout"
                className="text-[10px] text-[var(--text-muted)]"
              >
                半透明 {previewComputation.coverage.partialPixels}px
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="magic-wand-preview-stage"
          data-preview-source={hasCustomSample ? "live-photo" : "placeholder"}
          aria-label="プレビューをクリックして選択基準点を指定"
          title="クリックで基準点（シード座標）と基準色を取得"
          onClick={handlePreviewClick}
          style={CHECKERBOARD_STYLE}
          className="relative block h-[76px] w-full cursor-crosshair overflow-hidden rounded-[2px] border border-[var(--border-default)] p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)]"
        >
          <canvas
            ref={canvasRef}
            width={previewSource.width}
            height={previewSource.height}
            data-testid="magic-wand-preview-canvas"
            className="h-full w-full object-contain"
          />
          <span
            aria-hidden="true"
            data-testid="magic-wand-seed-marker"
            style={{
              left: `${safeConfig.seedX * 100}%`,
              top: `${safeConfig.seedY * 100}%`,
            }}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-[var(--accent-focus)] p-[3px] shadow-[0_0_0_1px_rgba(0,0,0,0.7)]"
          />
        </button>

        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span data-testid="magic-wand-preview-source-label">
            {hasCustomSample ? "実画像連動" : "画像未読込（見本）"} ({previewSource.width}×
            {previewSource.height})
          </span>
          <span>クリックで基準点変更</span>
        </div>

        {onToggleCanvasSeedPick && (
          <button
            type="button"
            disabled={seedPickDisabled}
            data-testid="magic-wand-canvas-seed-pick-toggle"
            aria-pressed={effectiveSeedPickActive}
            title={
              hasLayers
                ? "キャンバスをクリックして色・開始点を指定"
                : "写真を読み込むと画面クリックで基準点を指定できます"
            }
            onClick={() => {
              if (!seedPickDisabled) {
                onToggleCanvasSeedPick();
              }
            }}
            className={`mt-1 flex min-h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border px-2 py-0.5 text-[10px] font-medium transition-colors ${MW_DISABLED_BTN_CLASS} ${
              effectiveSeedPickActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Crosshair className="h-3 w-3 shrink-0" />
            <span>写真クリックで基準点を指定</span>
            {effectiveSeedPickActive && (
              <span
                data-testid="magic-wand-canvas-seed-pick-active-badge"
                className="shrink-0 rounded-[2px] bg-[var(--accent-focus)] px-1 py-0 text-[10px] font-semibold text-[var(--accent-on-solid)]"
              >
                指定中
              </span>
            )}
          </button>
        )}
      </div>

      {/* Quick Presets */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
          <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>クイックプリセット</span>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {MAGIC_WAND_PRESETS.map((preset) => {
            const active = isMatchingMagicWandPreset(safeConfig, preset.id);
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`magic-wand-preset-${preset.id}`}
                data-magic-wand-preset={preset.id}
                aria-pressed={active}
                title={preset.description}
                onClick={() => handleSelectPreset(preset.id)}
                className={`rounded-[2px] border px-1.5 py-1 text-left text-[10px] font-medium leading-tight transition-colors ${MW_DISABLED_BTN_CLASS} ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <div>{preset.label}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Core Controls: Color / Seed / Tolerance / Contiguous */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <label className="flex items-center gap-1 text-[var(--text-secondary)]">
            <Pipette className="h-3 w-3 shrink-0" />
            <input
              type="color"
              data-testid="magic-wand-color-input"
              aria-label="基準色"
              disabled={controlsDisabled}
              value={previewComputation.effectiveHex}
              onChange={(e) =>
                updateConfig({
                  targetColorHex: e.target.value,
                  sampleMode: "color_range",
                })
              }
              className={`h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0 ${MW_DISABLED_BTN_CLASS}`}
            />
            <span
              data-testid="magic-wand-color-hex"
              className="font-mono text-[10px] uppercase text-[var(--text-primary)] tabular-nums"
            >
              {previewComputation.effectiveHex}
            </span>
          </label>
          <span
            data-testid="magic-wand-seed-readout"
            className="font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            X: {seedXPct}% / Y: {seedYPct}%
          </span>
        </div>

        <InspectorSlider
          label="許容値 (トレランス)"
          value={safeConfig.tolerance}
          min={MAGIC_WAND_TOLERANCE_MIN}
          max={MAGIC_WAND_TOLERANCE_MAX}
          step={1}
          defaultValue={32}
          precision={0}
          disabled={controlsDisabled}
          onChange={(tolerance) => updateConfig({ tolerance })}
        />

        <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
          <span>隣接するピクセルのみ選択</span>
          <input
            type="checkbox"
            data-testid="magic-wand-contiguous-checkbox"
            aria-label="隣接するピクセルのみ選択"
            disabled={controlsDisabled}
            checked={safeConfig.contiguous}
            onChange={(e) => updateConfig({ contiguous: e.target.checked })}
            className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:cursor-not-allowed"
          />
        </label>
      </div>

      {/* Collapsible Advanced Mode & Refine Edge Section */}
      <details
        data-testid="magic-wand-advanced-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span className="flex items-center gap-1">
            <Contrast className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>選択方式・境界の詳細調整</span>
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">開閉</span>
        </summary>

        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          {/* Sample Mode */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">選択モード</div>
            <div className="grid grid-cols-1 gap-1">
              {SAMPLE_MODE_OPTIONS.map((option) => {
                const selected = safeConfig.sampleMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={controlsDisabled}
                    data-testid={`magic-wand-sample-mode-${option.id}`}
                    aria-pressed={selected}
                    onClick={() => handleSampleModeChange(option.id)}
                    className={`h-[22px] rounded-[2px] border px-2 text-left text-[10px] font-medium transition-colors ${MW_DISABLED_BTN_CLASS} ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Action Mode */}
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              マスク適用動作
            </div>
            <div className="grid grid-cols-2 gap-1">
              {ACTION_MODE_OPTIONS.map((option) => {
                const selected = safeConfig.actionMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={controlsDisabled}
                    data-testid={`magic-wand-action-mode-${option.id}`}
                    aria-pressed={selected}
                    onClick={() => handleActionModeChange(option.id)}
                    className={`h-[22px] rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${MW_DISABLED_BTN_CLASS} ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <InspectorSlider
            label="拡張 / 収縮"
            value={safeConfig.expandContractPx}
            min={MAGIC_WAND_EXPAND_MIN}
            max={MAGIC_WAND_EXPAND_MAX}
            step={1}
            defaultValue={0}
            unit="px"
            bipolar={true}
            precision={0}
            disabled={controlsDisabled}
            onChange={(expandContractPx) => updateConfig({ expandContractPx })}
          />

          <InspectorSlider
            label="ぼかし (フェザー)"
            value={safeConfig.featherPx}
            min={MAGIC_WAND_FEATHER_MIN}
            max={MAGIC_WAND_FEATHER_MAX}
            step={0.5}
            defaultValue={0}
            unit="px"
            precision={1}
            disabled={controlsDisabled}
            onChange={(featherPx) => updateConfig({ featherPx })}
          />

          <InspectorSlider
            label="エッジコントラスト"
            value={safeConfig.edgeContrastPct}
            min={MAGIC_WAND_CONTRAST_MIN}
            max={MAGIC_WAND_CONTRAST_MAX}
            step={1}
            defaultValue={0}
            unit="%"
            precision={0}
            disabled={controlsDisabled}
            onChange={(edgeContrastPct) => updateConfig({ edgeContrastPct })}
          />

          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="magic-wand-invert-toggle"
            aria-pressed={safeConfig.invertMask}
            onClick={() => updateConfig({ invertMask: !safeConfig.invertMask })}
            className={`flex h-[22px] w-full items-center justify-center gap-1.5 rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${MW_DISABLED_BTN_CLASS} ${
              safeConfig.invertMask
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipHorizontal2 className="h-3 w-3" />
            <span>{safeConfig.invertMask ? "選択範囲を反転中" : "選択範囲を反転"}</span>
          </button>
        </div>
      </details>

      {/* Custom Cutout Recipes & JSON Pack Share */}
      <section
        data-testid="magic-wand-recipes-section"
        aria-label="自作切り抜きレシピ"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <button
          type="button"
          aria-expanded={recipesOpen}
          data-testid="magic-wand-recipes-toggle"
          onClick={() => setRecipesOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="flex min-w-0 items-center gap-1">
            {recipesOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
            <span className="truncate">自作切り抜きレシピ</span>
            <span
              data-testid="magic-wand-recipes-count"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              {recipeState.recipes.length}
            </span>
          </span>
          {favoriteCount > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] tabular-nums">
              <Star className="h-2.5 w-2.5 fill-current" />
              {favoriteCount}
            </span>
          )}
        </button>

        {recipesOpen && (
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
            <div className="flex items-center gap-1">
              <input
                type="text"
                disabled={disabled}
                value={recipeName}
                onChange={(e) => setRecipeName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeComposingKeyEvent(e)) {
                    e.preventDefault();
                    handleSaveRecipe();
                  }
                }}
                placeholder="レシピ名（例：EC白背景・強輪郭）"
                aria-label="保存するレシピ名"
                data-testid="magic-wand-recipe-name"
                className={`h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${MW_DISABLED_BTN_CLASS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="magic-wand-recipe-save"
                onClick={handleSaveRecipe}
                className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${MW_DISABLED_BTN_CLASS}`}
              >
                <Save className="h-3 w-3 shrink-0" />
                <span>保存</span>
              </button>
            </div>
            <input
              type="text"
              disabled={disabled}
              value={recipeMemo}
              onChange={(e) => setRecipeMemo(e.target.value)}
              placeholder="メモ（任意：商品小物・髪の毛用など）"
              aria-label="レシピのメモ"
              data-testid="magic-wand-recipe-memo"
              className={`h-[20px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${MW_DISABLED_BTN_CLASS}`}
            />
            <div className="flex items-center gap-1">
              <label className="flex h-[20px] min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5">
                <Search className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  type="search"
                  disabled={disabled}
                  value={recipeQuery}
                  onChange={(e) => setRecipeQuery(e.target.value)}
                  placeholder="レシピ検索"
                  aria-label="自作レシピを検索"
                  data-testid="magic-wand-recipe-search"
                  className={`min-w-0 flex-1 border border-transparent bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${MW_DISABLED_BTN_CLASS}`}
                />
              </label>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={favoritesOnly}
                aria-label="お気に入りだけ表示"
                data-testid="magic-wand-fav-filter"
                onClick={() => setFavoritesOnly((v) => !v)}
                className={`flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${MW_DISABLED_BTN_CLASS} ${
                  favoritesOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Star className={`h-2.5 w-2.5 ${favoritesOnly ? "fill-current" : ""}`} />
                <span className="tabular-nums">{favoriteCount}</span>
              </button>
            </div>

            {visibleRecipes.length === 0 ? (
              <div
                data-testid="magic-wand-recipes-empty"
                className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
              >
                {recipeState.recipes.length === 0
                  ? "保存済みの自作レシピはありません。"
                  : "条件に一致するレシピがありません。"}
              </div>
            ) : (
              <div
                data-testid="magic-wand-recipes-list"
                className="max-h-36 space-y-1 overflow-y-auto pr-0.5"
              >
                {visibleRecipes.map((recipe) => {
                  const isFav = favoriteSet.has(recipe.id);
                  return (
                    <div
                      key={recipe.id}
                      data-testid="magic-wand-recipe-item"
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} のお気に入り切替`}
                            aria-pressed={isFav}
                            data-testid="magic-wand-recipe-fav-btn"
                            onClick={() =>
                              persistRecipes(toggleMagicWandFavorite(recipeState, recipe.id))
                            }
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent hover:bg-[var(--bg-hover)] ${MW_DISABLED_BTN_CLASS} ${
                              isFav
                                ? "text-[var(--tone-amber-fg)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                          </button>
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {recipe.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={disabled}
                            data-testid="magic-wand-recipe-apply"
                            onClick={() => handleApplyRecipe(recipe)}
                            className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${MW_DISABLED_BTN_CLASS}`}
                          >
                            適用
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} を削除`}
                            data-testid="magic-wand-recipe-delete"
                            onClick={() => handleDeleteRecipe(recipe)}
                            className={`rounded-[2px] border border-transparent p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${MW_DISABLED_BTN_CLASS}`}
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      </div>
                      {recipe.memo && (
                        <div className="mt-0.5 truncate pl-5 text-[10px] text-[var(--text-muted)]">
                          {recipe.memo}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="border-t border-[var(--border-subtle)] pt-1">
              <button
                type="button"
                aria-expanded={shareOpen}
                data-testid="magic-wand-json-toggle"
                onClick={() => setShareOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-1 rounded-[2px] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <span className="flex items-center gap-1">
                  <FileJson className="h-3 w-3 shrink-0" />
                  <span>レシピ共有（JSON）</span>
                </span>
                {shareOpen ? (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0" />
                )}
              </button>

              {shareOpen && (
                <div
                  data-testid="magic-wand-json-drawer"
                  className="mt-1 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      disabled={recipeState.recipes.length === 0}
                      data-testid="magic-wand-json-export"
                      onClick={() => {
                        void handleExportJson();
                      }}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${MW_DISABLED_BTN_CLASS}`}
                    >
                      <Copy className="h-3 w-3 shrink-0" />
                      <span>JSON 書出</span>
                    </button>
                    <button
                      type="button"
                      disabled={recipeState.recipes.length === 0}
                      data-testid="magic-wand-json-download"
                      onClick={handleDownloadJson}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
                    >
                      <Download className="h-3 w-3 shrink-0" />
                      <span>ファイル保存</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <label className="flex min-w-0 flex-1 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span className="shrink-0">重複時</span>
                      <select
                        value={duplicateMode}
                        onChange={(e) => setDuplicateMode(e.target.value as MagicWandDuplicateMode)}
                        aria-label="重複レシピの取り込み方法"
                        data-testid="magic-wand-json-duplicate-mode"
                        className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                      >
                        <option value="skip">スキップ</option>
                        <option value="rename">別名追加</option>
                        <option value="overwrite">上書き</option>
                      </select>
                    </label>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      aria-label="レシピ JSON ファイルを選択"
                      onChange={(e) => {
                        void handleImportFile(e);
                      }}
                    />
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="magic-wand-json-file-btn"
                      onClick={() => fileInputRef.current?.click()}
                      className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${MW_DISABLED_BTN_CLASS}`}
                    >
                      <Upload className="h-3 w-3 shrink-0" />
                      <span>ファイル</span>
                    </button>
                  </div>
                  <textarea
                    value={jsonText}
                    onChange={(e) => setJsonText(e.target.value)}
                    rows={4}
                    placeholder="書き出した JSON をコピー、またはここに貼り付けて取り込み"
                    aria-label="レシピ共有 JSON テキスト"
                    data-testid="magic-wand-json-textarea"
                    className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={jsonText.trim().length === 0}
                    data-testid="magic-wand-json-import"
                    onClick={() => handleImportJson(jsonText)}
                    className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${MW_DISABLED_BTN_CLASS}`}
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON を取り込み</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
      <AlphaMattingRefineStudioPanel
        projectId={scopeKey}
        sourceRgba={sampleRgba}
        sourceWidth={sampleWidth}
        sourceHeight={sampleHeight}
        disabled={disabled}
      />
    </section>
  );
}
