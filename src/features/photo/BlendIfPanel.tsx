import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyBlendIfPreset,
  BLEND_IF_CHANNELS,
  BLEND_IF_PRESETS,
  type BlendIfChannel,
  type BlendIfConfig,
  type BlendIfPresetId,
  type BlendIfRange,
  buildBlendIfCurveSvgPoints,
  cloneBlendIfConfig,
  createDefaultBlendIfConfig,
  detectActiveBlendIfPreset,
  hasActiveBlendIf,
  isDefaultBlendIfConfig,
  normalizeBlendIfConfig,
  toggleBlendIfEnabled,
  updateBlendIfRangeStop,
} from "./blendIfEngine";
import {
  areBlendIfConfigsEqual,
  type BlendIfDuplicateMode,
  type BlendIfHistoryState,
  type BlendIfRecipe,
  type BlendIfRecipeState,
  copyBlendIfToClipboard,
  countActiveBlendIfFavorites,
  countBlendIfDiffItems,
  createBlendIfHistory,
  deleteBlendIfRecipe,
  exportBlendIfPackJson,
  filterAndSortBlendIfRecipes,
  getBlendIfClipboard,
  hasBlendIfClipboard,
  importBlendIfPackJson,
  loadBlendIfRecipeState,
  recordBlendIfHistory,
  redoBlendIfHistory,
  saveBlendIfRecipe,
  saveBlendIfRecipeState,
  subscribeBlendIfClipboard,
  toggleBlendIfFavorite,
  undoBlendIfHistory,
} from "./blendIfPresetStore";

export interface BlendIfPanelProps {
  config: BlendIfConfig;
  layerName?: string;
  disabled?: boolean;
  onChange: (next: BlendIfConfig) => void;
  onReset?: () => void;
  scopeKey?: string | null;
  defaultRecipesOpen?: boolean;
  defaultShareOpen?: boolean;
  recipeStorage?: Storage | null;
}

const BI_DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

type BiFeedbackTone = "ok" | "warn" | "error";

const BI_FEEDBACK_TONE_CLASS: Record<BiFeedbackTone, string> = {
  ok: "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  warn: "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  error: "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
};

const RANGE_STOP_FIELDS: ReadonlyArray<{
  readonly key: keyof BlendIfRange;
  readonly label: string;
}> = [
  { key: "blackClip", label: "暗部切り抜き" },
  { key: "blackFeather", label: "暗部フェザー" },
  { key: "whiteFeather", label: "明部フェザー" },
  { key: "whiteClip", label: "明部切り抜き" },
];

function resolveChannelGradientCss(channel: BlendIfChannel): string {
  switch (channel) {
    case "red":
      return "linear-gradient(to right, #08090c 0%, #e5484d 100%)";
    case "green":
      return "linear-gradient(to right, #08090c 0%, #30a46c 100%)";
    case "blue":
      return "linear-gradient(to right, #08090c 0%, #3b82f6 100%)";
    default:
      return "linear-gradient(to right, #08090c 0%, #f4f6fa 100%)";
  }
}

interface BlendIfRangeEditorProps {
  scopeKey: "this" | "underlying";
  title: string;
  channel: BlendIfChannel;
  range: BlendIfRange;
  enabled: boolean;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onChange: (nextRange: BlendIfRange) => void;
}

function areBlendIfRangesEqual(a: BlendIfRange, b: BlendIfRange): boolean {
  return (
    a.blackClip === b.blackClip &&
    a.blackFeather === b.blackFeather &&
    a.whiteFeather === b.whiteFeather &&
    a.whiteClip === b.whiteClip
  );
}

function BlendIfRangeEditor({
  scopeKey,
  title,
  channel,
  range,
  enabled,
  disabled,
  sliderDrafts,
  onChange,
}: BlendIfRangeEditorProps) {
  const effectiveRange: BlendIfRange = {
    blackClip: Math.round(sliderDrafts.getValue(`${scopeKey}:blackClip`, range.blackClip)),
    blackFeather: Math.round(sliderDrafts.getValue(`${scopeKey}:blackFeather`, range.blackFeather)),
    whiteFeather: Math.round(sliderDrafts.getValue(`${scopeKey}:whiteFeather`, range.whiteFeather)),
    whiteClip: Math.round(sliderDrafts.getValue(`${scopeKey}:whiteClip`, range.whiteClip)),
  };
  const { linePoints, areaPoints } = buildBlendIfCurveSvgPoints(effectiveRange, 255, 24, 2);

  return (
    <div
      data-testid={`blend-if-${scopeKey}-layer`}
      className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="font-semibold text-[var(--text-primary)]">{title}</span>
        <span
          data-testid={`blend-if-${scopeKey}-summary`}
          className="shrink-0 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
        >
          {effectiveRange.blackClip}–{effectiveRange.blackFeather} / {effectiveRange.whiteFeather}–
          {effectiveRange.whiteClip}
        </span>
      </div>

      {/* 輝度グラデーションバー＆不透明度カーブ表示 */}
      <div
        data-testid={`blend-if-${scopeKey}-gradient`}
        className="relative h-6 w-full overflow-hidden rounded-[2px] border border-[var(--border-default)]"
        style={{ backgroundImage: resolveChannelGradientCss(channel) }}
      >
        <svg
          viewBox="0 0 255 24"
          preserveAspectRatio="none"
          aria-hidden="true"
          data-testid={`blend-if-${scopeKey}-curve`}
          className="h-full w-full"
        >
          <polygon
            points={areaPoints}
            fill={enabled ? "rgba(59, 130, 246, 0.28)" : "rgba(148, 163, 184, 0.14)"}
          />
          <polyline
            points={linePoints}
            fill="none"
            stroke={enabled ? "#f4f6fa" : "#94a3b8"}
            strokeDasharray={enabled ? undefined : "3 3"}
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          <line
            x1={effectiveRange.blackClip}
            y1={0}
            x2={effectiveRange.blackClip}
            y2={24}
            stroke="rgba(244,246,250,0.45)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
          <line
            x1={effectiveRange.blackFeather}
            y1={0}
            x2={effectiveRange.blackFeather}
            y2={24}
            stroke="rgba(96,165,250,0.75)"
            strokeWidth="1"
          />
          <line
            x1={effectiveRange.whiteFeather}
            y1={0}
            x2={effectiveRange.whiteFeather}
            y2={24}
            stroke="rgba(96,165,250,0.75)"
            strokeWidth="1"
          />
          <line
            x1={effectiveRange.whiteClip}
            y1={0}
            x2={effectiveRange.whiteClip}
            y2={24}
            stroke="rgba(244,246,250,0.45)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        </svg>
      </div>

      {/* 4 段階スライダー（暗部切り抜き / 暗部フェザー / 明部フェザー / 明部切り抜き） */}
      <div className="space-y-1">
        {RANGE_STOP_FIELDS.map((stop) => {
          const displayValue = effectiveRange[stop.key];
          const binding = disabled
            ? undefined
            : sliderDrafts.bindRange(
                `${scopeKey}:${stop.key}`,
                range[stop.key],
                undefined,
                (next) => {
                  if (!Number.isFinite(next)) return;
                  const nextRange = updateBlendIfRangeStop(range, stop.key, Math.round(next));
                  if (!areBlendIfRangesEqual(range, nextRange)) {
                    onChange(nextRange);
                  }
                },
              );
          return (
            <label
              key={stop.key}
              className="grid grid-cols-[68px_minmax(0,1fr)_30px] items-center gap-1.5 text-[10px]"
            >
              <span className="truncate text-[var(--text-secondary)]">{stop.label}</span>
              <input
                type="range"
                min={0}
                max={255}
                step={1}
                disabled={disabled}
                value={displayValue}
                aria-label={`${title} ${stop.label}`}
                data-testid={`blend-if-${scopeKey}-${stop.key}`}
                {...binding}
                onChange={(e) => binding?.onChange(e)}
                className="st-range h-3 w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
              <span className="text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums">
                {displayValue}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 輝度ブレンド条件（このレイヤー／下のレイヤーの暗部・明部フェザー合成）スタジオパネル。
 * 1280×720 でも窮屈にならないコンパクト設計・完全日本語表記・単一リセットボタン。
 */
export function BlendIfPanel({
  config,
  layerName,
  disabled = false,
  onChange,
  onReset,
  scopeKey = null,
  defaultRecipesOpen = false,
  defaultShareOpen = false,
  recipeStorage,
}: BlendIfPanelProps) {
  const safeConfig = useMemo(() => normalizeBlendIfConfig(config), [config]);
  const isActive = hasActiveBlendIf(safeConfig);
  const isDefault = isDefaultBlendIfConfig(safeConfig);
  const activePresetId = detectActiveBlendIfPreset(safeConfig);
  const sliderDrafts = useStudioRangeSliderDrafts();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastEmittedRef = useRef<BlendIfConfig | null>(null);
  const prevScopeKeyRef = useRef<string | null>(scopeKey);

  const [history, setHistory] = useState<BlendIfHistoryState>(() => createBlendIfHistory());
  const [snapshotA, setSnapshotA] = useState<BlendIfConfig | null>(null);
  const [snapshotB, setSnapshotB] = useState<BlendIfConfig | null>(null);
  const [abView, setAbView] = useState<"a" | "b" | null>(null);
  const [hasClipboard, setHasClipboard] = useState<boolean>(() => hasBlendIfClipboard());
  const [recipeState, setRecipeState] = useState<BlendIfRecipeState>(() =>
    loadBlendIfRecipeState(recipeStorage),
  );
  const [recipesOpen, setRecipesOpen] = useState(defaultRecipesOpen);
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [recipeName, setRecipeName] = useState("");
  const [recipeMemo, setRecipeMemo] = useState("");
  const [recipeQuery, setRecipeQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<BlendIfDuplicateMode>("skip");
  const [feedback, setFeedback] = useState<{ tone: BiFeedbackTone; message: string } | null>(null);

  useEffect(() => {
    if (disabled) {
      sliderDrafts.cancelActive();
    }
  }, [disabled, sliderDrafts]);

  useEffect(() => {
    setHasClipboard(hasBlendIfClipboard());
    return subscribeBlendIfClipboard(() => setHasClipboard(hasBlendIfClipboard()));
  }, []);

  useEffect(() => {
    if (recipeStorage !== undefined) setRecipeState(loadBlendIfRecipeState(recipeStorage));
  }, [recipeStorage]);

  // Reset per-layer Undo/Redo & A/B only on scopeKey change or true external config change.
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== scopeKey;
    prevScopeKeyRef.current = scopeKey;
    if (scopeChanged) {
      setHistory(createBlendIfHistory());
      setSnapshotA(null);
      setSnapshotB(null);
      setAbView(null);
      lastEmittedRef.current = cloneBlendIfConfig(safeConfig);
      return;
    }
    if (lastEmittedRef.current && areBlendIfConfigsEqual(safeConfig, lastEmittedRef.current)) {
      return;
    }
    if (lastEmittedRef.current !== null) {
      setHistory(createBlendIfHistory());
      setSnapshotA(null);
      setSnapshotB(null);
      setAbView(null);
    }
    lastEmittedRef.current = cloneBlendIfConfig(safeConfig);
  }, [scopeKey, safeConfig]);

  const abDiffCount = useMemo(() => {
    if (!snapshotA) return 0;
    const compareTarget = abView === "a" ? (snapshotB ?? safeConfig) : safeConfig;
    return countBlendIfDiffItems(snapshotA, compareTarget);
  }, [abView, safeConfig, snapshotA, snapshotB]);
  const favoriteSet = useMemo(() => new Set(recipeState.favoriteIds), [recipeState.favoriteIds]);
  const favoriteCount = useMemo(() => countActiveBlendIfFavorites(recipeState), [recipeState]);
  const visibleRecipes = useMemo(
    () => filterAndSortBlendIfRecipes(recipeState, recipeQuery, favoritesOnly),
    [recipeState, recipeQuery, favoritesOnly],
  );

  const persistRecipes = (next: BlendIfRecipeState) => {
    setRecipeState(next);
    saveBlendIfRecipeState(next, recipeStorage);
  };

  const emitConfig = (rawNext: BlendIfConfig, recordUndo: boolean) => {
    const next = normalizeBlendIfConfig(rawNext);
    if (recordUndo && !areBlendIfConfigsEqual(safeConfig, next)) {
      setHistory((h) => recordBlendIfHistory(h, safeConfig, next));
      if (abView === "a") setAbView("b");
    }
    lastEmittedRef.current = cloneBlendIfConfig(next);
    onChange(next);
  };

  const handleToggleEnabled = () => {
    if (disabled) return;
    emitConfig(toggleBlendIfEnabled(safeConfig), true);
  };

  const handleChannelChange = (channel: BlendIfChannel) => {
    if (disabled || channel === safeConfig.channel) return;
    emitConfig({ ...safeConfig, channel }, true);
  };

  const handlePresetClick = (presetId: BlendIfPresetId) => {
    if (disabled) return;
    const next = applyBlendIfPreset(presetId);
    if (areBlendIfConfigsEqual(safeConfig, next)) return;
    emitConfig(next, true);
  };

  const handleThisRangeChange = (nextRange: BlendIfRange) => {
    if (
      disabled ||
      (safeConfig.enabled && areBlendIfRangesEqual(safeConfig.thisLayer, nextRange))
    ) {
      return;
    }
    emitConfig({ ...safeConfig, enabled: true, thisLayer: nextRange }, true);
  };

  const handleUnderlyingRangeChange = (nextRange: BlendIfRange) => {
    if (
      disabled ||
      (safeConfig.enabled && areBlendIfRangesEqual(safeConfig.underlyingLayer, nextRange))
    ) {
      return;
    }
    emitConfig({ ...safeConfig, enabled: true, underlyingLayer: nextRange }, true);
  };

  const handleReset = () => {
    if (disabled || (isDefault && !onReset)) return;
    const target = createDefaultBlendIfConfig();
    if (!areBlendIfConfigsEqual(safeConfig, target)) {
      setHistory((h) => recordBlendIfHistory(h, safeConfig, target));
      if (abView === "a") setAbView("b");
    }
    lastEmittedRef.current = cloneBlendIfConfig(target);
    if (onReset) {
      onReset();
      return;
    }
    onChange(target);
  };

  const handleUndo = () => {
    if (disabled || history.past.length === 0) return;
    const res = undoBlendIfHistory(history, safeConfig);
    if (!res.config) return;
    setHistory(res.history);
    emitConfig(res.config, false);
    setFeedback({ tone: "ok", message: "直前のブレンド条件へ戻しました" });
  };

  const handleRedo = () => {
    if (disabled || history.future.length === 0) return;
    const res = redoBlendIfHistory(history, safeConfig);
    if (!res.config) return;
    setHistory(res.history);
    emitConfig(res.config, false);
    setFeedback({ tone: "ok", message: "ブレンド条件をやり直しました" });
  };

  const handleCopyAll = () => {
    copyBlendIfToClipboard(safeConfig);
    setFeedback({ tone: "ok", message: "輝度ブレンド条件一式をコピーしました" });
  };

  const handlePasteAll = () => {
    if (disabled) return;
    const copied = getBlendIfClipboard();
    if (!copied) {
      setFeedback({ tone: "warn", message: "先に条件一式をコピーしてください" });
      return;
    }
    emitConfig(copied, true);
    setFeedback({ tone: "ok", message: "コピーした輝度ブレンド条件を貼り付けました" });
  };

  const handleStoreSnapshotA = () => {
    setSnapshotA(cloneBlendIfConfig(safeConfig));
    setSnapshotB(null);
    setAbView("b");
    setFeedback({ tone: "ok", message: "現在の条件を比較基準（案A）として記憶しました" });
  };

  const handleToggleAB = () => {
    if (disabled || !snapshotA) return;
    if (abView === "a") {
      const targetB = snapshotB ?? safeConfig;
      setAbView("b");
      emitConfig(targetB, false);
      setFeedback({ tone: "ok", message: "調整後（案B）へ切り替えました" });
    } else {
      setSnapshotB(cloneBlendIfConfig(safeConfig));
      setAbView("a");
      emitConfig(snapshotA, false);
      setFeedback({ tone: "ok", message: "比較基準（案A）へ切り替えました" });
    }
  };

  const handleSaveRecipe = () => {
    const res = saveBlendIfRecipe(recipeState, {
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

  const handleApplyRecipe = (recipe: BlendIfRecipe) => {
    if (disabled) return;
    emitConfig(recipe.config, true);
    setFeedback({ tone: "ok", message: `レシピ「${recipe.name}」を適用しました` });
  };

  const handleDeleteRecipe = (recipe: BlendIfRecipe) => {
    persistRecipes(deleteBlendIfRecipe(recipeState, recipe.id));
    setFeedback({ tone: "warn", message: `レシピ「${recipe.name}」を削除しました` });
  };

  const handleExportJson = async () => {
    const res = exportBlendIfPackJson(recipeState.recipes);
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
    const res = exportBlendIfPackJson(recipeState.recipes);
    if (!res.ok) {
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    setJsonText(res.json);
    const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "blend-if-recipes.json";
    anchor.click();
    URL.revokeObjectURL(url);
    setFeedback({ tone: "ok", message: `自作レシピ ${res.count}件をファイル保存しました` });
  };

  const handleImportJson = (raw: string) => {
    const res = importBlendIfPackJson(recipeState, raw, duplicateMode);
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
      data-testid="blend-if-panel"
      aria-label="輝度ブレンド条件"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* ヘッダー行：タイトル・状態・有効切替・単一リセット */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
            <span className="truncate">輝度ブレンド条件</span>
            {isActive && (
              <span
                data-testid="blend-if-active-badge"
                className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 text-[10px] font-medium text-[var(--tone-blue-fg)]"
              >
                適用中
              </span>
            )}
          </div>
          {layerName && (
            <div className="truncate text-[10px] text-[var(--text-muted)]">{layerName}</div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="blend-if-enabled-toggle"
            aria-pressed={config.enabled}
            aria-label="輝度ブレンド条件の有効切替"
            onClick={handleToggleEnabled}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {config.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>{config.enabled ? "有効" : "無効"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || isDefault}
            data-testid="blend-if-reset-btn"
            aria-label="輝度ブレンド条件をリセット"
            title="輝度ブレンド条件を初期状態へ戻す"
            onClick={handleReset}
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {/* クイック操作バー：コピー／貼付・2案 A/B 比較・専用 Undo/Redo */}
      <div
        data-testid="blend-if-ops-bar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="blend-if-copy-btn"
              onClick={handleCopyAll}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${BI_DISABLED_BTN_CLASS}`}
            >
              <ClipboardCopy className="h-3 w-3 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              disabled={disabled || !hasClipboard}
              data-testid="blend-if-paste-btn"
              onClick={handlePasteAll}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${BI_DISABLED_BTN_CLASS}`}
            >
              <ClipboardPaste className="h-3 w-3 shrink-0" />
              <span>貼付</span>
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={disabled || history.past.length === 0}
              data-testid="blend-if-undo-btn"
              aria-label="ブレンド条件を元に戻す"
              title={`元に戻す（${history.past.length}件）`}
              onClick={handleUndo}
              className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${BI_DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={disabled || history.future.length === 0}
              data-testid="blend-if-redo-btn"
              aria-label="ブレンド条件をやり直す"
              title={`やり直す（${history.future.length}件）`}
              onClick={handleRedo}
              className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${BI_DISABLED_BTN_CLASS}`}
            >
              <Redo2 className="h-3 w-3" />
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="blend-if-store-a-btn"
            onClick={handleStoreSnapshotA}
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${BI_DISABLED_BTN_CLASS}`}
          >
            <span>案A記憶</span>
          </button>
          <button
            type="button"
            disabled={disabled || !snapshotA}
            data-testid="blend-if-toggle-ab-btn"
            aria-pressed={abView === "a"}
            onClick={handleToggleAB}
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium ${BI_DISABLED_BTN_CLASS} ${
              abView === "a"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>{abView === "a" ? "案A表示中" : "A↔B比較"}</span>
          </button>
          {snapshotA && (
            <span
              data-testid="blend-if-ab-diff"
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
            data-testid="blend-if-feedback"
            className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${BI_FEEDBACK_TONE_CLASS[feedback.tone]}`}
          >
            {feedback.message}
          </div>
        )}
      </div>

      {/* 対象チャンネル選択：輝度 / 赤 / 緑 / 青 */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">対象チャンネル</div>
        <fieldset aria-label="対象チャンネル" className="m-0 grid grid-cols-4 gap-1 border-0 p-0">
          {BLEND_IF_CHANNELS.map((ch) => {
            const selected = config.channel === ch.id;
            return (
              <button
                key={ch.id}
                type="button"
                disabled={disabled}
                data-testid={`blend-if-channel-${ch.id}`}
                aria-pressed={selected}
                onClick={() => handleChannelChange(ch.id)}
                className={`h-[22px] shrink-0 rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {ch.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* 定番プリセット（4種） */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">プリセット</div>
        <div className="grid grid-cols-2 gap-1">
          {BLEND_IF_PRESETS.map((preset) => {
            const selected = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`blend-if-preset-${preset.id}`}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => handlePresetClick(preset.id)}
                className={`h-[24px] shrink-0 truncate rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* このレイヤー */}
      <BlendIfRangeEditor
        scopeKey="this"
        title="このレイヤー"
        channel={config.channel}
        range={config.thisLayer}
        enabled={config.enabled}
        disabled={disabled}
        sliderDrafts={sliderDrafts}
        onChange={handleThisRangeChange}
      />

      {/* 下のレイヤー */}
      <BlendIfRangeEditor
        scopeKey="underlying"
        title="下のレイヤー"
        channel={safeConfig.channel}
        range={safeConfig.underlyingLayer}
        enabled={safeConfig.enabled}
        disabled={disabled}
        sliderDrafts={sliderDrafts}
        onChange={handleUnderlyingRangeChange}
      />

      {/* 自作ブレンド条件レシピ＋JSON 共有 */}
      <section
        data-testid="blend-if-recipes-section"
        aria-label="自作ブレンド条件レシピ"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <button
          type="button"
          aria-expanded={recipesOpen}
          data-testid="blend-if-recipes-toggle"
          onClick={() => setRecipesOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="flex min-w-0 items-center gap-1">
            {recipesOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
            <span className="truncate">自作ブレンド条件レシピ</span>
            <span
              data-testid="blend-if-recipes-count"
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
                placeholder="レシピ名（例：空雲なじませ・軟）"
                aria-label="保存するレシピ名"
                data-testid="blend-if-recipe-name"
                className={`h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${BI_DISABLED_BTN_CLASS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="blend-if-recipe-save"
                onClick={handleSaveRecipe}
                className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${BI_DISABLED_BTN_CLASS}`}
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
              placeholder="メモ（任意：夕景の逆光・紙質感など）"
              aria-label="レシピのメモ"
              data-testid="blend-if-recipe-memo"
              className={`h-[20px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${BI_DISABLED_BTN_CLASS}`}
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
                  data-testid="blend-if-recipe-search"
                  className={`min-w-0 flex-1 border border-transparent bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${BI_DISABLED_BTN_CLASS}`}
                />
              </label>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={favoritesOnly}
                aria-label="お気に入りだけ表示"
                data-testid="blend-if-fav-filter"
                onClick={() => setFavoritesOnly((v) => !v)}
                className={`flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${BI_DISABLED_BTN_CLASS} ${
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
                data-testid="blend-if-recipes-empty"
                className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
              >
                {recipeState.recipes.length === 0
                  ? "保存済みの自作レシピはありません。"
                  : "条件に一致するレシピがありません。"}
              </div>
            ) : (
              <div
                data-testid="blend-if-recipes-list"
                className="max-h-36 space-y-1 overflow-y-auto pr-0.5"
              >
                {visibleRecipes.map((recipe) => {
                  const isFav = favoriteSet.has(recipe.id);
                  return (
                    <div
                      key={recipe.id}
                      data-testid="blend-if-recipe-item"
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} のお気に入り切替`}
                            aria-pressed={isFav}
                            data-testid="blend-if-recipe-fav-btn"
                            onClick={() =>
                              persistRecipes(toggleBlendIfFavorite(recipeState, recipe.id))
                            }
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent hover:bg-[var(--bg-hover)] ${BI_DISABLED_BTN_CLASS} ${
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
                            data-testid="blend-if-recipe-apply"
                            onClick={() => handleApplyRecipe(recipe)}
                            className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${BI_DISABLED_BTN_CLASS}`}
                          >
                            適用
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} を削除`}
                            data-testid="blend-if-recipe-delete"
                            onClick={() => handleDeleteRecipe(recipe)}
                            className={`rounded-[2px] border border-transparent p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${BI_DISABLED_BTN_CLASS}`}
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
                data-testid="blend-if-json-toggle"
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
                  data-testid="blend-if-json-drawer"
                  className="mt-1 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      disabled={recipeState.recipes.length === 0}
                      data-testid="blend-if-json-export"
                      onClick={() => {
                        void handleExportJson();
                      }}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${BI_DISABLED_BTN_CLASS}`}
                    >
                      <Copy className="h-3 w-3 shrink-0" />
                      <span>JSON 書出</span>
                    </button>
                    <button
                      type="button"
                      disabled={recipeState.recipes.length === 0}
                      data-testid="blend-if-json-download"
                      onClick={handleDownloadJson}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${BI_DISABLED_BTN_CLASS}`}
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
                        onChange={(e) => setDuplicateMode(e.target.value as BlendIfDuplicateMode)}
                        aria-label="重複レシピの取り込み方法"
                        data-testid="blend-if-json-duplicate-mode"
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
                      data-testid="blend-if-json-file-btn"
                      onClick={() => fileInputRef.current?.click()}
                      className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${BI_DISABLED_BTN_CLASS}`}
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
                    data-testid="blend-if-json-textarea"
                    className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={jsonText.trim().length === 0}
                    data-testid="blend-if-json-import"
                    onClick={() => handleImportJson(jsonText)}
                    className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${BI_DISABLED_BTN_CLASS}`}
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
    </section>
  );
}
