import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FolderPlus,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Shuffle,
  SlidersHorizontal,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent, normalizeNumericDraftText } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  addSmartFilter,
  applySmartFilterStackMode,
  buildGradientCss,
  CHROMATIC_ABERRATION_PRESETS,
  type ChromaticAberrationMode,
  type ChromaticAberrationPresetId,
  clearSmartFilterStack,
  DEFAULT_HALFTONE_DARK_HEX,
  DEFAULT_HALFTONE_LIGHT_HEX,
  duplicateSmartFilter,
  GRADIENT_MAP_PRESETS,
  type GradientMapPresetId,
  type GradientMapStop,
  getChromaticAberrationPreset,
  getGradientMapPreset,
  getHalftonePreset,
  getSmartFilterMeta,
  getTiltShiftPreset,
  HALFTONE_PRESETS,
  type HalftoneMode,
  type HalftonePresetId,
  moveSmartFilter,
  removeSmartFilter,
  resetSmartFilterEntry,
  SMART_FILTER_CATALOG,
  type SmartFilterEntry,
  type SmartFilterKind,
  type SmartFilterStack,
  setAllSmartFiltersEnabled,
  setSmartFilterStackBypass,
  TILT_SHIFT_PRESETS,
  type TiltShiftPresetId,
  toggleSmartFilterEnabled,
  updateSmartFilterEntry,
} from "../photo/smartFilterMath";
import { InspectorSlider } from "./InspectorSlider";
import {
  copySmartFilterStackToClipboard,
  countActiveFavoriteRecipes,
  createSmartFilterHistory,
  deleteSmartFilterRecipe,
  exportSmartFilterRecipePackJson,
  filterAndSortSmartFilterRecipes,
  getSmartFilterClipboard,
  getSmartFilterClipboardCount,
  importSmartFilterRecipePackJson,
  loadSmartFilterRecipeState,
  recordSmartFilterHistory,
  redoSmartFilterHistory,
  type SmartFilterDuplicateMode,
  type SmartFilterRecipe,
  type SmartFilterRecipeState,
  type SmartFilterStackHistory,
  saveSmartFilterRecipe,
  saveSmartFilterRecipeState,
  subscribeSmartFilterClipboard,
  toggleSmartFilterRecipeFavorite,
  undoSmartFilterHistory,
} from "./smartFilterRecipeStore";

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export const SMART_FILTER_SEED_MIN = 1;
export const SMART_FILTER_SEED_MAX = 99991;
const OBJECT_URL_REVOKE_DELAY_MS = 1000;
const DEFAULT_GRADIENT_SHADOW_HEX = "#101828";
const DEFAULT_GRADIENT_MID_HEX = "#7c6f64";
const DEFAULT_GRADIENT_HIGHLIGHT_HEX = "#f5e6cc";

export function normalizeSmartFilterHexColor(raw: unknown, fallback: string): string {
  const safeFallback =
    typeof fallback === "string" && /^#[0-9a-fA-F]{6}$/.test(fallback.trim())
      ? fallback.trim().toLowerCase()
      : "#000000";
  if (typeof raw !== "string") return safeFallback;
  const trimmed = raw.trim();
  const shortMatch = trimmed.match(/^#([0-9a-fA-F]{3})$/);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return safeFallback;
}

export function parseSmartFilterSeed(raw: string): number | null {
  const normalized = normalizeNumericDraftText(raw.replace(/\u3000/g, " "));
  if (!/^\+?\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) return null;
  if (parsed < SMART_FILTER_SEED_MIN || parsed > SMART_FILTER_SEED_MAX) return null;
  return parsed;
}

export function computeNextSmartFilterSeed(current: number): number {
  const base =
    Number.isFinite(current) && current >= SMART_FILTER_SEED_MIN
      ? Math.floor(current) % SMART_FILTER_SEED_MAX
      : 0;
  return ((base + 7919) % SMART_FILTER_SEED_MAX) + 1;
}

export interface SmartFilterTextFileLike {
  text?: () => Promise<string> | string;
}

export async function readSmartFilterTextFileSafely(
  file: SmartFilterTextFileLike,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (typeof file.text === "function") {
    try {
      const content = await file.text();
      if (typeof content === "string") {
        return { ok: true, text: content };
      }
      return { ok: false, error: "ファイルの読み込みに失敗しました" };
    } catch {
      return { ok: false, error: "ファイルの読み込みに失敗しました" };
    }
  }
  if (typeof FileReader !== "function") {
    return { ok: false, error: "この環境ではファイル読み込みに対応していません" };
  }
  return await new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          resolve({ ok: true, text: reader.result });
        } else {
          resolve({ ok: false, error: "ファイルの読み込みに失敗しました" });
        }
      };
      reader.onerror = () => resolve({ ok: false, error: "ファイルの読み込みに失敗しました" });
      reader.onabort = () => resolve({ ok: false, error: "ファイルの読み込みが中断されました" });
      reader.readAsText(file as Blob);
    } catch {
      resolve({ ok: false, error: "ファイルの読み込みに失敗しました" });
    }
  });
}

function useFocusOnlyEscape(active: boolean, onEscape: () => void): void {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  useEffect(() => {
    if (!active) return;
    return registerModalEscapeHandler(() => {
      onEscapeRef.current();
    });
  }, [active]);
}

type FeedbackTone = "ok" | "warn" | "error";

interface FeedbackBanner {
  readonly tone: FeedbackTone;
  readonly message: string;
}

const FEEDBACK_TONE_CLASS: Record<FeedbackTone, string> = {
  ok: "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  warn: "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  error: "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
};

export interface SmartFiltersPanelProps {
  stack: SmartFilterStack;
  onChange: (next: SmartFilterStack) => void;
  layerName?: string;
  disabled?: boolean;
  /** Optional initial state for the "＋フィルター追加" menu (useful for testing/inspection). */
  defaultAddMenuOpen?: boolean;
  /** Optional initial state for the custom recipe library section. */
  defaultRecipesOpen?: boolean;
  /** Optional initial state for the JSON share pack drawer. */
  defaultShareOpen?: boolean;
  /** Optional storage override (useful for isolated tests). */
  storage?: Storage | null;
}

export function SmartFiltersPanel({
  stack,
  onChange,
  layerName,
  disabled = false,
  defaultAddMenuOpen = false,
  defaultRecipesOpen = true,
  defaultShareOpen = false,
  storage,
}: SmartFiltersPanelProps) {
  const [addMenuOpen, setAddMenuOpen] = useState(defaultAddMenuOpen);
  const [recipesOpen, setRecipesOpen] = useState(defaultRecipesOpen);
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());

  // Per-layer Undo/Redo history keyed by layerName so switching layers never cross-applies history.
  const layerHistoryKey = layerName ?? "__default__";
  const [historyByLayer, setHistoryByLayer] = useState<Record<string, SmartFilterStackHistory>>({});
  const currentHistory = historyByLayer[layerHistoryKey] ?? createSmartFilterHistory();

  // Persistent recipe library state.
  const [recipeState, setRecipeState] = useState<SmartFilterRecipeState>(() =>
    loadSmartFilterRecipeState(storage),
  );
  const recipeStateRef = useRef<SmartFilterRecipeState>(recipeState);
  recipeStateRef.current = recipeState;
  const [recipeName, setRecipeName] = useState("");
  const [recipeMemo, setRecipeMemo] = useState("");
  const [recipeQuery, setRecipeQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);

  // JSON pack share state.
  const [jsonText, setJsonText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<SmartFilterDuplicateMode>("skip");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const fileBusyRef = useRef(false);
  const exportBusyRef = useRef(false);
  const mountedRef = useRef(true);
  const asyncTokenRef = useRef(0);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const revokeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  // Focus tracking for focus-only LIFO Escape handlers.
  const [recipeNameFocused, setRecipeNameFocused] = useState(false);
  const [recipeMemoFocused, setRecipeMemoFocused] = useState(false);
  const [recipeQueryFocused, setRecipeQueryFocused] = useState(false);
  const [jsonTextFocused, setJsonTextFocused] = useState(false);
  const recipeNameInputRef = useRef<HTMLInputElement | null>(null);
  const recipeMemoInputRef = useRef<HTMLInputElement | null>(null);
  const recipeQueryInputRef = useRef<HTMLInputElement | null>(null);
  const jsonTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Shared cross-layer clipboard count synced reactively.
  const [clipboardCount, setClipboardCount] = useState<number>(() =>
    getSmartFilterClipboardCount(),
  );
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    const timers = revokeTimersRef.current;
    return () => {
      mountedRef.current = false;
      asyncTokenRef.current += 1;
      for (const id of timers) {
        clearTimeout(id);
      }
      timers.clear();
    };
  }, []);

  useEffect(() => {
    setClipboardCount(getSmartFilterClipboardCount());
    return subscribeSmartFilterClipboard(() => {
      setClipboardCount(getSmartFilterClipboardCount());
    });
  }, []);

  // Re-hydrate recipes when explicit storage instance changes and clear stale transient notices/menus.
  const prevScopeRef = useRef<{
    layerName: string | undefined;
    storage: Storage | null | undefined;
  }>({
    layerName,
    storage,
  });
  useEffect(() => {
    const prev = prevScopeRef.current;
    if (prev.storage !== storage) {
      if (storage !== undefined) {
        setRecipeState(loadSmartFilterRecipeState(storage));
      }
    }
    if (prev.layerName !== layerName || prev.storage !== storage) {
      prevScopeRef.current = { layerName, storage };
      asyncTokenRef.current += 1;
      setAddMenuOpen(false);
      setFeedback(null);
      setRecipeNameFocused(false);
      setRecipeMemoFocused(false);
      setRecipeQueryFocused(false);
      setJsonTextFocused(false);
    }
  }, [layerName, storage]);

  useEffect(() => {
    if (!disabled) return;
    asyncTokenRef.current += 1;
    setAddMenuOpen(false);
    setRecipeNameFocused(false);
    setRecipeMemoFocused(false);
    setRecipeQueryFocused(false);
    setJsonTextFocused(false);
  }, [disabled]);

  useEffect(() => {
    if (!recipesOpen) {
      setRecipeNameFocused(false);
      setRecipeMemoFocused(false);
      setRecipeQueryFocused(false);
      setJsonTextFocused(false);
    }
  }, [recipesOpen]);

  useEffect(() => {
    if (!shareOpen) {
      setJsonTextFocused(false);
    }
  }, [shareOpen]);

  useFocusOnlyEscape(addMenuOpen && !disabled, () => setAddMenuOpen(false));
  useFocusOnlyEscape(recipesOpen && recipeNameFocused && !disabled, () => {
    setRecipeName("");
    setRecipeNameFocused(false);
    recipeNameInputRef.current?.blur();
  });
  useFocusOnlyEscape(recipesOpen && recipeMemoFocused && !disabled, () => {
    setRecipeMemo("");
    setRecipeMemoFocused(false);
    recipeMemoInputRef.current?.blur();
  });
  useFocusOnlyEscape(recipesOpen && recipeQueryFocused && !disabled, () => {
    setRecipeQuery("");
    setRecipeQueryFocused(false);
    recipeQueryInputRef.current?.blur();
  });
  useFocusOnlyEscape(recipesOpen && shareOpen && jsonTextFocused && !disabled && !fileBusy, () => {
    setJsonText("");
    setJsonTextFocused(false);
    jsonTextareaRef.current?.blur();
  });

  const activeCount = stack.filters.filter((f) => f.enabled).length;
  const allEnabled = stack.filters.length > 0 && stack.filters.every((f) => f.enabled);
  const allDisabled = stack.filters.length > 0 && stack.filters.every((f) => !f.enabled);
  const favoriteCount = useMemo(() => countActiveFavoriteRecipes(recipeState), [recipeState]);
  const favoriteSet = useMemo(() => new Set(recipeState.favoriteIds), [recipeState.favoriteIds]);
  const visibleRecipes = useMemo(
    () => filterAndSortSmartFilterRecipes(recipeState, recipeQuery, favoritesOnly),
    [recipeState, recipeQuery, favoritesOnly],
  );

  const commitStack = (next: SmartFilterStack) => {
    if (disabled) return;
    setHistoryByLayer((prev) => {
      const existing = prev[layerHistoryKey] ?? createSmartFilterHistory();
      const updated = recordSmartFilterHistory(existing, stack, next);
      if (updated === existing) return prev;
      return { ...prev, [layerHistoryKey]: updated };
    });
    onChange(next);
  };

  const persistRecipes = (nextState: SmartFilterRecipeState) => {
    setRecipeState(nextState);
    saveSmartFilterRecipeState(nextState, storage);
  };

  const toggleCollapsed = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleAddFilter = (kind: SmartFilterKind) => {
    if (disabled) return;
    commitStack(addSmartFilter(stack, kind));
    setAddMenuOpen(false);
  };

  const handleToggleBypass = () => {
    if (disabled) return;
    commitStack(setSmartFilterStackBypass(stack, !stack.bypass));
  };

  const handleUpdateEntry = (updated: SmartFilterEntry) => {
    if (disabled) return;
    commitStack(updateSmartFilterEntry(stack, updated));
  };

  const handleUndo = () => {
    if (disabled || currentHistory.past.length === 0) return;
    const result = undoSmartFilterHistory(currentHistory, stack);
    if (!result.stack) return;
    setHistoryByLayer((prev) => ({ ...prev, [layerHistoryKey]: result.history }));
    onChange(result.stack);
    setFeedback({ tone: "ok", message: "直前のフィルター構成へ戻しました" });
  };

  const handleRedo = () => {
    if (disabled || currentHistory.future.length === 0) return;
    const result = redoSmartFilterHistory(currentHistory, stack);
    if (!result.stack) return;
    setHistoryByLayer((prev) => ({ ...prev, [layerHistoryKey]: result.history }));
    onChange(result.stack);
    setFeedback({ tone: "ok", message: "フィルター構成をやり直しました" });
  };

  const handleCopyStack = () => {
    if (disabled) return;
    const result = copySmartFilterStackToClipboard(stack);
    if (!result.ok) {
      setFeedback({ tone: "warn", message: result.error });
      return;
    }
    setFeedback({ tone: "ok", message: `${result.count}段のフィルター構成をコピーしました` });
  };

  const handlePasteStack = (mode: "replace" | "append") => {
    if (disabled) return;
    const copied = getSmartFilterClipboard();
    if (!copied || copied.filters.length === 0) {
      setFeedback({ tone: "warn", message: "先にフィルター構成をコピーしてください" });
      return;
    }
    commitStack(applySmartFilterStackMode(stack, copied, mode));
    setFeedback({
      tone: "ok",
      message:
        mode === "replace"
          ? `${copied.filters.length}段のフィルター構成で置換しました`
          : `${copied.filters.length}段のフィルター構成を追記しました`,
    });
  };

  const handleEnableAll = () => {
    if (disabled || allEnabled || stack.filters.length === 0) return;
    commitStack(setAllSmartFiltersEnabled(stack, true));
    setFeedback({ tone: "ok", message: "すべてのフィルターを有効にしました" });
  };

  const handleDisableAll = () => {
    if (disabled || allDisabled || stack.filters.length === 0) return;
    commitStack(setAllSmartFiltersEnabled(stack, false));
    setFeedback({ tone: "ok", message: "すべてのフィルターを無効にしました" });
  };

  const handleClearAll = () => {
    if (disabled || stack.filters.length === 0) return;
    commitStack(clearSmartFilterStack(stack));
    setFeedback({
      tone: "warn",
      message: "全フィルターを消去しました（元に戻すで復帰できます）",
    });
  };

  const handleSaveRecipe = () => {
    if (disabled) return;
    const result = saveSmartFilterRecipe(recipeState, {
      name: recipeName,
      memo: recipeMemo,
      stack,
    });
    if (!result.ok) {
      setFeedback({ tone: "error", message: result.error });
      return;
    }
    persistRecipes(result.state);
    setRecipeName("");
    setRecipeMemo("");
    setFeedback({ tone: "ok", message: `レシピ「${result.recipe.name}」を保存しました` });
  };

  const handleApplyRecipe = (recipe: SmartFilterRecipe, mode: "replace" | "append") => {
    if (disabled) return;
    commitStack(applySmartFilterStackMode(stack, recipe.stack, mode));
    setFeedback({
      tone: "ok",
      message:
        mode === "replace"
          ? `レシピ「${recipe.name}」で置換しました`
          : `レシピ「${recipe.name}」を追記しました`,
    });
  };

  const handleDeleteRecipe = (recipe: SmartFilterRecipe) => {
    if (disabled) return;
    const next = deleteSmartFilterRecipe(recipeState, recipe.id);
    persistRecipes(next);
    setFeedback({ tone: "warn", message: `レシピ「${recipe.name}」を削除しました` });
  };

  const handleToggleFavorite = (recipeId: string) => {
    if (disabled) return;
    persistRecipes(toggleSmartFilterRecipeFavorite(recipeState, recipeId));
  };

  const handleExportJson = async () => {
    if (disabled || exportBusyRef.current) return;
    const result = exportSmartFilterRecipePackJson(recipeState.recipes);
    if (!result.ok) {
      setFeedback({ tone: "warn", message: result.error });
      return;
    }
    exportBusyRef.current = true;
    setExportBusy(true);
    const token = asyncTokenRef.current;
    setJsonText(result.json);
    setShareOpen(true);
    try {
      if (
        typeof navigator === "undefined" ||
        typeof navigator.clipboard?.writeText !== "function"
      ) {
        if (mountedRef.current && token === asyncTokenRef.current && !disabledRef.current) {
          setFeedback({
            tone: "warn",
            message: `JSON ${result.count}件を欄へ書き出しました（クリップボード非対応のため手動でコピーしてください）`,
          });
        }
        return;
      }
      await navigator.clipboard.writeText(result.json);
      if (mountedRef.current && token === asyncTokenRef.current && !disabledRef.current) {
        setFeedback({
          tone: "ok",
          message: `自作レシピ ${result.count}件の JSON を書き出しました`,
        });
      }
    } catch {
      if (mountedRef.current && token === asyncTokenRef.current && !disabledRef.current) {
        setFeedback({
          tone: "warn",
          message: `JSON ${result.count}件を欄へ書き出しました（クリップボードコピーに失敗したため手動でコピーしてください）`,
        });
      }
    } finally {
      exportBusyRef.current = false;
      if (mountedRef.current) setExportBusy(false);
    }
  };

  const handleDownloadJson = () => {
    if (disabled) return;
    const result = exportSmartFilterRecipePackJson(recipeState.recipes);
    if (!result.ok) {
      setFeedback({ tone: "warn", message: result.error });
      return;
    }
    setJsonText(result.json);
    try {
      if (
        typeof URL === "undefined" ||
        typeof URL.createObjectURL !== "function" ||
        typeof URL.revokeObjectURL !== "function"
      ) {
        throw new Error("URL object API unavailable");
      }
      const blob = new Blob([result.json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "smart-filter-recipes.json";
      anchor.click();
      const timerId = setTimeout(() => {
        revokeTimersRef.current.delete(timerId);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failures during teardown.
        }
      }, OBJECT_URL_REVOKE_DELAY_MS);
      revokeTimersRef.current.add(timerId);
      setFeedback({
        tone: "ok",
        message: `自作レシピ ${result.count}件をファイル保存しました`,
      });
    } catch {
      setFeedback({ tone: "error", message: "ファイルの保存に失敗しました" });
    }
  };

  const handleImportJsonText = (raw: string) => {
    if (disabled) return;
    const result = importSmartFilterRecipePackJson(recipeState, raw, duplicateMode);
    if (!result.ok) {
      setFeedback({ tone: "error", message: result.error ?? "取り込みに失敗しました" });
      return;
    }
    persistRecipes(result.state);
    setFeedback({
      tone: result.rejected > 0 ? "warn" : "ok",
      message: `取込完了: 追加 ${result.added} / 上書き ${result.overwritten} / スキップ ${result.skipped} / 除外 ${result.rejected}`,
    });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (!file || disabled || fileBusyRef.current) return;
    fileBusyRef.current = true;
    setFileBusy(true);
    const token = asyncTokenRef.current;
    try {
      const readResult = await readSmartFilterTextFileSafely(file);
      if (!mountedRef.current || token !== asyncTokenRef.current || disabledRef.current) {
        return;
      }
      if (!readResult.ok) {
        setFeedback({ tone: "error", message: readResult.error });
        return;
      }
      setJsonText(readResult.text);
      const result = importSmartFilterRecipePackJson(
        recipeStateRef.current,
        readResult.text,
        duplicateMode,
      );
      if (!result.ok) {
        setFeedback({ tone: "error", message: result.error ?? "取り込みに失敗しました" });
        return;
      }
      persistRecipes(result.state);
      setFeedback({
        tone: result.rejected > 0 ? "warn" : "ok",
        message: `取込完了: 追加 ${result.added} / 上書き ${result.overwritten} / スキップ ${result.skipped} / 除外 ${result.rejected}`,
      });
    } finally {
      fileBusyRef.current = false;
      if (mountedRef.current) setFileBusy(false);
    }
  };

  return (
    <section
      data-testid="smart-filters-panel"
      aria-label="スマートフィルター"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* Header Bar: Title + Active Count + Undo/Redo + Global Bypass */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <SlidersHorizontal className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
              <span className="truncate">スマートフィルター</span>
              <span
                data-testid="smart-filters-count"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 text-[10px] font-mono text-[var(--text-secondary)] tabular-nums"
              >
                {activeCount}/{stack.filters.length}
              </span>
            </div>
            {layerName && (
              <div className="truncate text-[10px] text-[var(--text-muted)]">{layerName}</div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled || currentHistory.past.length === 0}
            data-testid="smart-filters-undo"
            aria-label="フィルター変更を元に戻す"
            title={`元に戻す（${currentHistory.past.length}件）`}
            onClick={handleUndo}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <Undo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={disabled || currentHistory.future.length === 0}
            data-testid="smart-filters-redo"
            aria-label="フィルター変更をやり直す"
            title={`やり直す（${currentHistory.future.length}件）`}
            onClick={handleRedo}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <Redo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="smart-filters-bypass-toggle"
            aria-pressed={stack.bypass}
            aria-label="スマートフィルター全体バイパス"
            title={
              stack.bypass ? "バイパス解除（フィルター適用を再開）" : "全フィルターを一時バイパス"
            }
            onClick={handleToggleBypass}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
              stack.bypass
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {stack.bypass ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
            <span>{stack.bypass ? "バイパス中" : "バイパス"}</span>
          </button>
        </div>
      </div>

      {/* Stack Bulk Operations & Cross-layer Clipboard Toolbar */}
      <div
        data-testid="smart-filters-bulk-toolbar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled || stack.filters.length === 0}
              data-testid="smart-filters-copy-stack"
              onClick={handleCopyStack}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              <ClipboardCopy className="h-3 w-3 shrink-0" />
              <span>構成コピー</span>
            </button>
            <button
              type="button"
              disabled={disabled || clipboardCount === 0}
              data-testid="smart-filters-paste-replace"
              onClick={() => handlePasteStack("replace")}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              <ClipboardPaste className="h-3 w-3 shrink-0" />
              <span>置換貼付</span>
            </button>
            <button
              type="button"
              disabled={disabled || clipboardCount === 0}
              data-testid="smart-filters-paste-append"
              onClick={() => handlePasteStack("append")}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              <FolderPlus className="h-3 w-3 shrink-0" />
              <span>追記貼付</span>
            </button>
          </div>
          {clipboardCount > 0 && (
            <span
              data-testid="smart-filters-clipboard-badge"
              className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
            >
              {clipboardCount}段コピー済
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={disabled || stack.filters.length === 0 || allEnabled}
            data-testid="smart-filters-enable-all"
            onClick={handleEnableAll}
            className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <Eye className="h-3 w-3 shrink-0" />
            <span>全有効</span>
          </button>
          <button
            type="button"
            disabled={disabled || stack.filters.length === 0 || allDisabled}
            data-testid="smart-filters-disable-all"
            onClick={handleDisableAll}
            className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            <EyeOff className="h-3 w-3 shrink-0" />
            <span>全無効</span>
          </button>
          <button
            type="button"
            disabled={disabled || stack.filters.length === 0}
            data-testid="smart-filters-clear-all"
            onClick={handleClearAll}
            className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
          >
            <Trash2 className="h-3 w-3 shrink-0" />
            <span>全消去</span>
          </button>
        </div>
      </div>

      {/* Live Feedback Banner */}
      {feedback && (
        <div
          role={feedback.tone === "ok" ? "status" : "alert"}
          aria-live={feedback.tone === "error" ? "assertive" : "polite"}
          data-testid="smart-filters-feedback"
          className={`rounded-[2px] border px-2 py-1 text-[10px] leading-snug ${FEEDBACK_TONE_CLASS[feedback.tone]}`}
        >
          {feedback.message}
        </div>
      )}

      {/* "+ フィルター追加" Menu Button & Dropdown Catalog */}
      <div className="relative">
        <button
          type="button"
          disabled={disabled}
          data-testid="smart-filters-add-button"
          aria-expanded={addMenuOpen}
          aria-haspopup="menu"
          onClick={() => {
            if (disabled) return;
            setAddMenuOpen((open) => !open);
          }}
          className={`flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
        >
          <Plus className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span>＋フィルター追加</span>
        </button>

        {addMenuOpen && (
          <div
            role="menu"
            data-testid="smart-filters-add-menu"
            aria-label="追加するスマートフィルターを選択"
            className="mt-1 space-y-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-lg"
          >
            {SMART_FILTER_CATALOG.map((item) => (
              <button
                key={item.kind}
                type="button"
                role="menuitem"
                disabled={disabled}
                data-add-smart-filter={item.kind}
                onClick={() => handleAddFilter(item.kind)}
                className="border border-transparent flex w-full flex-col rounded-[2px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-primary)]">
                  <span>{item.label}</span>
                  <span className="text-[10px] font-mono text-[var(--text-muted)]">
                    {item.englishLabel}
                  </span>
                </div>
                <span className="text-[10px] text-[var(--text-muted)]">{item.summary}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bypass Banner */}
      {stack.bypass && stack.filters.length > 0 && (
        <div
          data-testid="smart-filters-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          全体バイパス中：全スマートフィルターを一時的に無効化しています
        </div>
      )}

      {/* Filter Stack Cards */}
      {stack.filters.length === 0 ? (
        <div
          data-testid="smart-filters-empty"
          className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-4 text-center text-[10px] text-[var(--text-muted)]"
        >
          非破壊スマートフィルターが未追加です。上の「＋フィルター追加」から重ねて調整できます。
        </div>
      ) : (
        <div data-testid="smart-filters-list" className="space-y-1.5">
          {stack.filters.map((entry, index) => {
            const meta = getSmartFilterMeta(entry.kind);
            const isCollapsed = collapsedIds.has(entry.id);
            const isFirst = index === 0;
            const isLast = index === stack.filters.length - 1;
            const controlsDisabled = disabled || stack.bypass || !entry.enabled;

            return (
              <div
                key={entry.id}
                data-smart-filter-card={entry.id}
                data-smart-filter-kind={entry.kind}
                data-smart-filter-enabled={entry.enabled ? "true" : "false"}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
              >
                {/* Card Header */}
                <div className="flex items-center justify-between gap-1 border-b border-[var(--border-subtle)] px-1.5 py-1 text-[10px]">
                  <div className="flex min-w-0 items-center gap-1">
                    {/* Eye toggle (enabled/disabled) */}
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} の有効切替`}
                      aria-pressed={entry.enabled}
                      data-smart-filter-toggle={entry.id}
                      onClick={() => {
                        if (disabled) return;
                        commitStack(toggleSmartFilterEnabled(stack, entry.id));
                      }}
                      className={`border border-transparent flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                    >
                      {entry.enabled ? (
                        <Eye className="h-3 w-3 text-[var(--accent-focus)]" />
                      ) : (
                        <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                      )}
                    </button>

                    {/* Collapse toggle + Label */}
                    <button
                      type="button"
                      aria-expanded={!isCollapsed}
                      onClick={() => toggleCollapsed(entry.id)}
                      className="flex min-w-0 items-center gap-1 rounded-[2px] px-0.5 text-left hover:text-[var(--text-primary)]"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      ) : (
                        <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span
                        className={`truncate font-medium ${
                          entry.enabled
                            ? "text-[var(--text-primary)]"
                            : "text-[var(--text-muted)] line-through"
                        }`}
                      >
                        {meta.label}
                      </span>
                    </button>
                  </div>

                  {/* Card Actions: Move Up / Move Down / Duplicate / Reset / Delete */}
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      disabled={disabled || isFirst}
                      aria-label={`${meta.label} を上へ移動`}
                      title="上へ移動"
                      data-smart-filter-move-up={entry.id}
                      onClick={() => {
                        if (disabled) return;
                        commitStack(moveSmartFilter(stack, entry.id, "up"));
                      }}
                      className={`border border-transparent flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                    >
                      <ArrowUp className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || isLast}
                      aria-label={`${meta.label} を下へ移動`}
                      title="下へ移動"
                      data-smart-filter-move-down={entry.id}
                      onClick={() => {
                        if (disabled) return;
                        commitStack(moveSmartFilter(stack, entry.id, "down"));
                      }}
                      className={`border border-transparent flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                    >
                      <ArrowDown className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} を複製`}
                      title="フィルターを複製"
                      data-smart-filter-duplicate={entry.id}
                      onClick={() => {
                        if (disabled) return;
                        commitStack(duplicateSmartFilter(stack, entry.id));
                      }}
                      className={`border border-transparent flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Copy className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} を初期値へ戻す`}
                      title="パラメータを初期値へ戻す"
                      data-smart-filter-reset={entry.id}
                      onClick={() => {
                        if (disabled) return;
                        commitStack(resetSmartFilterEntry(stack, entry.id));
                      }}
                      className={`border border-transparent flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                    >
                      <RotateCcw className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${meta.label} を削除`}
                      title="削除"
                      data-smart-filter-delete={entry.id}
                      onClick={() => {
                        if (disabled) return;
                        commitStack(removeSmartFilter(stack, entry.id));
                      }}
                      className={`border border-transparent flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>

                {/* Card Body: Filter-specific parameter controls */}
                {!isCollapsed && (
                  <div className="space-y-1.5 px-2 py-1.5">
                    <SmartFilterParameters
                      entry={entry}
                      disabled={controlsDisabled}
                      onChange={handleUpdateEntry}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Custom Recipe Library & JSON Share Pack */}
      <div
        data-testid="smart-filters-recipes-section"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <button
          type="button"
          aria-expanded={recipesOpen}
          data-testid="smart-filters-recipes-toggle"
          onClick={() => setRecipesOpen((open) => !open)}
          className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="flex min-w-0 items-center gap-1">
            {recipesOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
            <span className="truncate">自作レシピ</span>
            <span
              data-testid="smart-filters-recipes-count"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 text-[10px] font-mono text-[var(--text-secondary)] tabular-nums"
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
          <div className="space-y-2 border-t border-[var(--border-subtle)] px-2 py-2">
            {/* Save Current Stack as Recipe */}
            <div className="space-y-1">
              <div className="flex items-center gap-1">
                <input
                  ref={recipeNameInputRef}
                  type="text"
                  maxLength={64}
                  disabled={disabled}
                  value={recipeName}
                  onFocus={() => setRecipeNameFocused(true)}
                  onBlur={() => setRecipeNameFocused(false)}
                  onChange={(e) => setRecipeName(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e) || e.repeat) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleSaveRecipe();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setRecipeName("");
                      setRecipeNameFocused(false);
                      recipeNameInputRef.current?.blur();
                    }
                  }}
                  placeholder="レシピ名（例：サムネ質感強め）"
                  aria-label="保存するレシピ名"
                  data-testid="smart-filters-recipe-name-input"
                  className={`h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
                />
                <button
                  type="button"
                  disabled={disabled || stack.filters.length === 0}
                  data-testid="smart-filters-recipe-save"
                  onClick={handleSaveRecipe}
                  className={`flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                >
                  <Save className="h-3 w-3 shrink-0" />
                  <span>保存</span>
                </button>
              </div>
              <input
                ref={recipeMemoInputRef}
                type="text"
                maxLength={240}
                disabled={disabled}
                value={recipeMemo}
                onFocus={() => setRecipeMemoFocused(true)}
                onBlur={() => setRecipeMemoFocused(false)}
                onChange={(e) => setRecipeMemo(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e) || e.repeat) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setRecipeMemo("");
                    setRecipeMemoFocused(false);
                    recipeMemoInputRef.current?.blur();
                  }
                }}
                placeholder="メモ（任意：用途や対象素材）"
                aria-label="レシピのメモ"
                data-testid="smart-filters-recipe-memo-input"
                className={`h-[22px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
              />
            </div>

            {/* Search & Favorites Filter */}
            <div className="flex items-center gap-1">
              <label className="flex h-[22px] min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5">
                <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <input
                  ref={recipeQueryInputRef}
                  type="search"
                  disabled={disabled}
                  value={recipeQuery}
                  onFocus={() => setRecipeQueryFocused(true)}
                  onBlur={() => setRecipeQueryFocused(false)}
                  onChange={(e) => setRecipeQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e) || e.repeat) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setRecipeQuery("");
                      setRecipeQueryFocused(false);
                      recipeQueryInputRef.current?.blur();
                    }
                  }}
                  placeholder="レシピ検索"
                  aria-label="自作レシピを検索"
                  data-testid="smart-filters-recipe-search"
                  className={`min-w-0 flex-1 border border-transparent bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${DISABLED_BTN_CLASS}`}
                />
              </label>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={favoritesOnly}
                data-testid="smart-filters-recipe-fav-filter"
                onClick={() => setFavoritesOnly((prev) => !prev)}
                className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
                  favoritesOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Star className={`h-2.5 w-2.5 ${favoritesOnly ? "fill-current" : ""}`} />
                <span className="tabular-nums">{favoriteCount}</span>
              </button>
            </div>

            {/* Recipe List */}
            {visibleRecipes.length === 0 ? (
              <div
                data-testid="smart-filters-recipes-empty"
                className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2.5 text-center text-[10px] text-[var(--text-muted)]"
              >
                {recipeState.recipes.length === 0
                  ? "保存済みの自作レシピはありません。上の入力欄から現在の構成を保存できます。"
                  : "条件に一致するレシピが見つかりませんでした。"}
              </div>
            ) : (
              <div
                data-testid="smart-filters-recipes-list"
                className="max-h-[210px] space-y-1 overflow-y-auto pr-0.5"
              >
                {visibleRecipes.map((recipe) => {
                  const isFav = favoriteSet.has(recipe.id);
                  return (
                    <div
                      key={recipe.id}
                      data-testid="smart-filters-recipe-item"
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} のお気に入り切替`}
                            aria-pressed={isFav}
                            data-testid="smart-filters-recipe-favorite-btn"
                            onClick={() => handleToggleFavorite(recipe.id)}
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS} ${
                              isFav
                                ? "text-[var(--tone-amber-fg)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                          </button>
                          <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                            {recipe.name}
                          </span>
                          <span className="shrink-0 rounded-[2px] bg-[var(--bg-surface)] px-1 py-0 text-[10px] font-mono text-[var(--text-secondary)] tabular-nums">
                            {recipe.stack.filters.length}段
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`${recipe.name} を削除`}
                          title="レシピを削除"
                          data-testid="smart-filters-recipe-delete-btn"
                          onClick={() => handleDeleteRecipe(recipe)}
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
                        >
                          <Trash2 className="h-2.5 w-2.5" />
                        </button>
                      </div>
                      {recipe.memo && (
                        <div className="mt-0.5 truncate pl-5 text-[10px] text-[var(--text-muted)]">
                          {recipe.memo}
                        </div>
                      )}
                      <div className="mt-1 flex items-center gap-1 pl-5">
                        <button
                          type="button"
                          disabled={disabled}
                          data-testid="smart-filters-recipe-apply-replace"
                          onClick={() => handleApplyRecipe(recipe, "replace")}
                          className={`flex h-[20px] flex-1 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                        >
                          置換適用
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          data-testid="smart-filters-recipe-apply-append"
                          onClick={() => handleApplyRecipe(recipe, "append")}
                          className={`flex h-[20px] flex-1 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                        >
                          追記適用
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* JSON Pack Share Drawer */}
            <div className="border-t border-[var(--border-subtle)] pt-1.5">
              <button
                type="button"
                aria-expanded={shareOpen}
                data-testid="smart-filters-json-toggle"
                onClick={() => setShareOpen((open) => !open)}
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
                  data-testid="smart-filters-json-drawer"
                  className="mt-1.5 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      disabled={disabled || exportBusy || recipeState.recipes.length === 0}
                      data-testid="smart-filters-json-export"
                      onClick={() => {
                        void handleExportJson();
                      }}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Copy className="h-3 w-3 shrink-0" />
                      <span>JSON 書出</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled || recipeState.recipes.length === 0}
                      data-testid="smart-filters-json-download"
                      onClick={handleDownloadJson}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Download className="h-3 w-3 shrink-0" />
                      <span>ファイル保存</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <label className="flex min-w-0 flex-1 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span className="shrink-0">重複時</span>
                      <select
                        disabled={disabled || fileBusy}
                        value={duplicateMode}
                        onChange={(e) =>
                          setDuplicateMode(e.target.value as SmartFilterDuplicateMode)
                        }
                        aria-label="重複レシピの取り込み方法"
                        data-testid="smart-filters-json-duplicate-mode"
                        className={`h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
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
                      disabled={disabled || fileBusy}
                      data-testid="smart-filters-json-file-btn"
                      onClick={() => {
                        if (disabled || fileBusyRef.current) return;
                        fileInputRef.current?.click();
                      }}
                      className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Upload className="h-3 w-3 shrink-0" />
                      <span>ファイル</span>
                    </button>
                  </div>

                  <textarea
                    ref={jsonTextareaRef}
                    disabled={disabled || fileBusy}
                    value={jsonText}
                    onFocus={() => setJsonTextFocused(true)}
                    onBlur={() => setJsonTextFocused(false)}
                    onChange={(e) => setJsonText(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e) || e.repeat) return;
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setJsonText("");
                        setJsonTextFocused(false);
                        jsonTextareaRef.current?.blur();
                      }
                    }}
                    rows={4}
                    placeholder="書き出した JSON をコピー、またはここに貼り付けて取り込み"
                    aria-label="レシピ共有 JSON テキスト"
                    data-testid="smart-filters-json-textarea"
                    className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
                  />

                  <button
                    type="button"
                    disabled={disabled || fileBusy || jsonText.trim().length === 0}
                    data-testid="smart-filters-json-import"
                    onClick={() => handleImportJsonText(jsonText)}
                    className={`flex h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLASS}`}
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON を取り込み</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

interface FilmGrainSeedInputProps {
  value: number;
  disabled: boolean;
  onCommit: (nextSeed: number) => void;
}

function FilmGrainSeedInput({ value, disabled, onCommit }: FilmGrainSeedInputProps) {
  const safeValueText = String(
    Number.isFinite(value) && value >= SMART_FILTER_SEED_MIN
      ? Math.min(SMART_FILTER_SEED_MAX, Math.floor(value))
      : 1337,
  );
  const [draft, setDraft] = useState(safeValueText);
  const draftRef = useRef(safeValueText);
  const lastCommittedRef = useRef<number>(Number(safeValueText));
  const [focused, setFocused] = useState(false);
  const skipBlurRef = useRef(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    lastCommittedRef.current = Number(safeValueText);
  }, [safeValueText]);

  useEffect(() => {
    if (!focused) {
      setDraft(safeValueText);
      draftRef.current = safeValueText;
    }
  }, [safeValueText, focused]);

  useEffect(() => {
    if (disabled && focused) {
      setFocused(false);
      setDraft(safeValueText);
      draftRef.current = safeValueText;
    }
  }, [disabled, focused, safeValueText]);

  const restore = () => {
    setDraft(safeValueText);
    draftRef.current = safeValueText;
    if (inputRef.current && inputRef.current.value !== safeValueText) {
      inputRef.current.value = safeValueText;
    }
  };

  const commitDraft = () => {
    if (disabled) {
      restore();
      return;
    }
    const parsed = parseSmartFilterSeed(draftRef.current);
    if (parsed === null) {
      restore();
      return;
    }
    const nextText = String(parsed);
    setDraft(nextText);
    draftRef.current = nextText;
    if (inputRef.current && inputRef.current.value !== nextText) {
      inputRef.current.value = nextText;
    }
    if (parsed !== value && parsed !== lastCommittedRef.current) {
      lastCommittedRef.current = parsed;
      onCommit(parsed);
    }
  };

  useFocusOnlyEscape(focused && !disabled, () => {
    skipBlurRef.current = true;
    restore();
    setFocused(false);
    inputRef.current?.blur();
  });

  return (
    <label
      className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
        disabled
          ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
      }`}
    >
      <span
        className={`shrink-0 ${
          disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
        }`}
      >
        シード
      </span>
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        aria-label="フィルム粒子シード"
        data-testid="smart-filters-seed-input"
        disabled={disabled}
        value={draft}
        onFocus={() => {
          skipBlurRef.current = false;
          setFocused(true);
        }}
        onChange={(e) => {
          if (disabled) return;
          const next = e.target.value;
          draftRef.current = next;
          setDraft(next);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (isImeComposingKeyEvent(e) || e.repeat) return;
          if (e.key === "Enter") {
            e.preventDefault();
            skipBlurRef.current = true;
            commitDraft();
            setFocused(false);
            inputRef.current?.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            skipBlurRef.current = true;
            restore();
            setFocused(false);
            inputRef.current?.blur();
          }
        }}
        onBlur={() => {
          setFocused(false);
          if (skipBlurRef.current) {
            skipBlurRef.current = false;
            return;
          }
          commitDraft();
        }}
        className={`w-[58px] border border-transparent bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none ${DISABLED_BTN_CLASS}`}
      />
    </label>
  );
}

interface SmartFilterParametersProps {
  entry: SmartFilterEntry;
  disabled: boolean;
  onChange: (updated: SmartFilterEntry) => void;
}

function SmartFilterParameters({ entry, disabled, onChange }: SmartFilterParametersProps) {
  switch (entry.kind) {
    case "unsharp_mask":
      return (
        <>
          <InspectorSlider
            label="量"
            value={entry.params.amount}
            min={0}
            max={500}
            step={1}
            defaultValue={120}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(amount) => onChange({ ...entry, params: { ...entry.params, amount } })}
          />
          <InspectorSlider
            label="半径"
            value={entry.params.radius}
            min={0.5}
            max={20}
            step={0.1}
            defaultValue={2}
            precision={1}
            unit="px"
            disabled={disabled}
            onChange={(radius) => onChange({ ...entry, params: { ...entry.params, radius } })}
          />
          <InspectorSlider
            label="しきい値"
            value={entry.params.threshold}
            min={0}
            max={255}
            step={1}
            defaultValue={0}
            precision={0}
            disabled={disabled}
            onChange={(threshold) => onChange({ ...entry, params: { ...entry.params, threshold } })}
          />
        </>
      );

    case "denoise":
      return (
        <>
          <InspectorSlider
            label="強さ"
            value={entry.params.strength}
            min={0}
            max={100}
            step={1}
            defaultValue={45}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(strength) => onChange({ ...entry, params: { ...entry.params, strength } })}
          />
          <InspectorSlider
            label="空間半径"
            value={entry.params.spatialRadius}
            min={1}
            max={8}
            step={1}
            defaultValue={2}
            precision={0}
            unit="px"
            disabled={disabled}
            onChange={(spatialRadius) =>
              onChange({ ...entry, params: { ...entry.params, spatialRadius } })
            }
          />
        </>
      );

    case "film_grain":
      return (
        <>
          <InspectorSlider
            label="強さ"
            value={entry.params.amount}
            min={0}
            max={100}
            step={1}
            defaultValue={30}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(amount) => onChange({ ...entry, params: { ...entry.params, amount } })}
          />
          <InspectorSlider
            label="粒サイズ"
            value={entry.params.size}
            min={1}
            max={6}
            step={0.1}
            defaultValue={1.5}
            precision={1}
            unit="px"
            disabled={disabled}
            onChange={(size) => onChange({ ...entry, params: { ...entry.params, size } })}
          />
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px]">
            <button
              type="button"
              disabled={disabled}
              aria-pressed={entry.params.monochrome}
              data-film-grain-monochrome={entry.id}
              onClick={() =>
                onChange({
                  ...entry,
                  params: { ...entry.params, monochrome: !entry.params.monochrome },
                })
              }
              className={`flex h-[22px] items-center gap-1.5 rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                entry.params.monochrome
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <span>モノクロ粒子</span>
            </button>

            <div className="flex items-center gap-1">
              <FilmGrainSeedInput
                value={entry.params.seed}
                disabled={disabled}
                onCommit={(seed) => {
                  if (disabled) return;
                  onChange({ ...entry, params: { ...entry.params, seed } });
                }}
              />
              <button
                type="button"
                disabled={disabled}
                aria-label="シードを変更"
                title="別のシードへ切り替え"
                onClick={() => {
                  if (disabled) return;
                  onChange({
                    ...entry,
                    params: {
                      ...entry.params,
                      seed: computeNextSmartFilterSeed(entry.params.seed),
                    },
                  });
                }}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
              >
                <Shuffle className="h-3 w-3" />
              </button>
            </div>
          </div>
        </>
      );

    case "vignette":
      return (
        <>
          <InspectorSlider
            label="強さ"
            value={entry.params.amount}
            min={-100}
            max={100}
            step={1}
            defaultValue={-45}
            bipolar
            precision={0}
            disabled={disabled}
            onChange={(amount) => onChange({ ...entry, params: { ...entry.params, amount } })}
          />
          <InspectorSlider
            label="中間点"
            value={entry.params.midpoint}
            min={0}
            max={100}
            step={1}
            defaultValue={50}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(midpoint) => onChange({ ...entry, params: { ...entry.params, midpoint } })}
          />
          <InspectorSlider
            label="真円度"
            value={entry.params.roundness}
            min={-100}
            max={100}
            step={1}
            defaultValue={0}
            bipolar
            precision={0}
            disabled={disabled}
            onChange={(roundness) => onChange({ ...entry, params: { ...entry.params, roundness } })}
          />
          <InspectorSlider
            label="ぼかし"
            value={entry.params.feather}
            min={0}
            max={100}
            step={1}
            defaultValue={50}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(feather) => onChange({ ...entry, params: { ...entry.params, feather } })}
          />
          <InspectorSlider
            label="ハイライト保護"
            value={entry.params.highlightProtection}
            min={0}
            max={100}
            step={1}
            defaultValue={25}
            precision={0}
            unit="%"
            disabled={disabled}
            onChange={(highlightProtection) =>
              onChange({ ...entry, params: { ...entry.params, highlightProtection } })
            }
          />
        </>
      );

    case "gradient_map":
      return <GradientMapControls entry={entry} disabled={disabled} onChange={onChange} />;

    case "motion_blur":
      return (
        <>
          <InspectorSlider
            label="角度"
            value={entry.params.angleDeg}
            min={-180}
            max={180}
            step={1}
            defaultValue={0}
            bipolar
            precision={0}
            unit="°"
            disabled={disabled}
            onChange={(angleDeg) => onChange({ ...entry, params: { ...entry.params, angleDeg } })}
          />
          <InspectorSlider
            label="距離"
            value={entry.params.distance}
            min={0}
            max={100}
            step={1}
            defaultValue={12}
            precision={0}
            unit="px"
            disabled={disabled}
            onChange={(distance) => onChange({ ...entry, params: { ...entry.params, distance } })}
          />
        </>
      );

    case "tilt_shift":
      return <TiltShiftControls entry={entry} disabled={disabled} onChange={onChange} />;

    case "halftone":
      return <HalftoneControls entry={entry} disabled={disabled} onChange={onChange} />;

    case "chromatic_aberration":
      return <ChromaticAberrationControls entry={entry} disabled={disabled} onChange={onChange} />;
  }
}

interface GradientMapControlsProps {
  entry: Extract<SmartFilterEntry, { kind: "gradient_map" }>;
  disabled: boolean;
  onChange: (updated: SmartFilterEntry) => void;
}

function GradientMapControls({ entry, disabled, onChange }: GradientMapControlsProps) {
  const { params } = entry;
  const rawStops = Array.isArray(params.stops) ? params.stops : [];
  const safeStops: GradientMapStop[] =
    rawStops.length >= 3
      ? [
          {
            position: rawStops[0]?.position ?? 0,
            colorHex: normalizeSmartFilterHexColor(
              rawStops[0]?.colorHex,
              DEFAULT_GRADIENT_SHADOW_HEX,
            ),
          },
          {
            position: rawStops[1]?.position ?? 0.5,
            colorHex: normalizeSmartFilterHexColor(rawStops[1]?.colorHex, DEFAULT_GRADIENT_MID_HEX),
          },
          {
            position: rawStops[2]?.position ?? 1,
            colorHex: normalizeSmartFilterHexColor(
              rawStops[2]?.colorHex,
              DEFAULT_GRADIENT_HIGHLIGHT_HEX,
            ),
          },
        ]
      : [
          {
            position: rawStops[0]?.position ?? 0,
            colorHex: normalizeSmartFilterHexColor(
              rawStops[0]?.colorHex,
              DEFAULT_GRADIENT_SHADOW_HEX,
            ),
          },
          {
            position: rawStops[1]?.position ?? 1,
            colorHex: normalizeSmartFilterHexColor(
              rawStops[1]?.colorHex,
              DEFAULT_GRADIENT_HIGHLIGHT_HEX,
            ),
          },
        ];
  const hasMidStop = safeStops.length >= 3;

  const applyPreset = (presetId: GradientMapPresetId) => {
    if (disabled) return;
    const preset = getGradientMapPreset(presetId);
    onChange({
      ...entry,
      params: {
        ...params,
        presetId: preset.id,
        stops: preset.stops.map((s) => ({ ...s })),
      },
    });
  };

  const getSlotFallback = (index: number): string => {
    if (hasMidStop && index === 1) return DEFAULT_GRADIENT_MID_HEX;
    return index === 0 ? DEFAULT_GRADIENT_SHADOW_HEX : DEFAULT_GRADIENT_HIGHLIGHT_HEX;
  };

  const updateStop = (index: number, patch: Partial<GradientMapStop>) => {
    if (disabled) return;
    const normalizedPatch =
      patch.colorHex !== undefined
        ? {
            ...patch,
            colorHex: normalizeSmartFilterHexColor(patch.colorHex, getSlotFallback(index)),
          }
        : patch;
    const nextStops = safeStops.map((stop, i) =>
      i === index ? { ...stop, ...normalizedPatch } : stop,
    );
    onChange({
      ...entry,
      params: {
        ...params,
        presetId: "custom",
        stops: nextStops,
      },
    });
  };

  const toggleMidStop = () => {
    if (disabled) return;
    if (hasMidStop) {
      const nextStops = [safeStops[0], safeStops[safeStops.length - 1]];
      onChange({
        ...entry,
        params: {
          ...params,
          presetId: "custom",
          stops: nextStops,
        },
      });
    } else {
      const first = safeStops[0] ?? { position: 0, colorHex: DEFAULT_GRADIENT_SHADOW_HEX };
      const last = safeStops[safeStops.length - 1] ?? {
        position: 1,
        colorHex: DEFAULT_GRADIENT_HIGHLIGHT_HEX,
      };
      onChange({
        ...entry,
        params: {
          ...params,
          presetId: "custom",
          stops: [first, { position: 0.5, colorHex: DEFAULT_GRADIENT_MID_HEX }, last],
        },
      });
    }
  };

  const stopSlots = hasMidStop
    ? [
        { slotKey: "shadow", label: "暗部", index: 0, stop: safeStops[0] },
        { slotKey: "midtone", label: "中間", index: 1, stop: safeStops[1] },
        { slotKey: "highlight", label: "明部", index: 2, stop: safeStops[2] },
      ]
    : [
        { slotKey: "shadow", label: "暗部", index: 0, stop: safeStops[0] },
        { slotKey: "highlight", label: "明部", index: 1, stop: safeStops[1] },
      ];

  return (
    <div className="space-y-2">
      {/* Live Gradient Preview Bar */}
      <div
        data-gradient-map-preview={entry.id}
        className="h-3.5 w-full rounded-[2px] border border-[var(--border-default)]"
        style={{ background: buildGradientCss(safeStops) }}
      />

      {/* 6 Preset Swatches */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">プリセット</div>
        <div data-gradient-map-presets={entry.id} className="grid grid-cols-2 gap-1">
          {GRADIENT_MAP_PRESETS.map((preset) => {
            const selected = params.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                data-gradient-preset={preset.id}
                onClick={() => applyPreset(preset.id)}
                className={`flex flex-col gap-1 rounded-[2px] border p-1 text-left transition-colors ${DISABLED_BTN_CLASS} ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  className="block h-2 w-full rounded-[1px]"
                  style={{ background: buildGradientCss(preset.stops) }}
                />
                <span className="truncate text-[10px] font-medium leading-tight">
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom 2-3 Color Stops */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px]">
          <span className="text-[var(--text-secondary)]">
            カラーストップ ({safeStops.length}色)
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={toggleMidStop}
            className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
          >
            {hasMidStop ? "2色にする" : "中間色を追加"}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1">
          {stopSlots.map(({ slotKey, label, index, stop }) =>
            stop ? (
              <label
                key={`${entry.id}_stop_${slotKey}`}
                className="flex flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 text-[10px]"
              >
                <span className="flex items-center justify-between text-[var(--text-muted)]">
                  <span>{label}</span>
                  <span className="tabular-nums">{Math.round(stop.position * 100)}%</span>
                </span>
                <input
                  type="color"
                  aria-label={`${label} カラー`}
                  disabled={disabled}
                  value={stop.colorHex}
                  onChange={(e) => updateStop(index, { colorHex: e.target.value })}
                  className={`h-5 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 ${DISABLED_BTN_CLASS}`}
                />
              </label>
            ) : null,
          )}
        </div>
      </div>

      {/* Strength Blend Slider */}
      <InspectorSlider
        label="強さ"
        value={params.strength}
        min={0}
        max={100}
        step={1}
        defaultValue={100}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(strength) => onChange({ ...entry, params: { ...params, strength } })}
      />
    </div>
  );
}

interface TiltShiftControlsProps {
  entry: Extract<SmartFilterEntry, { kind: "tilt_shift" }>;
  disabled: boolean;
  onChange: (updated: SmartFilterEntry) => void;
}

function TiltShiftControls({ entry, disabled, onChange }: TiltShiftControlsProps) {
  const { params } = entry;

  const applyPreset = (presetId: TiltShiftPresetId) => {
    const preset = getTiltShiftPreset(presetId);
    onChange({
      ...entry,
      params: { ...preset.params },
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">プリセット</div>
        <div data-tilt-shift-presets={entry.id} className="grid grid-cols-3 gap-1">
          {TILT_SHIFT_PRESETS.map((preset) => {
            const selected =
              Math.abs(params.angleDeg - preset.params.angleDeg) < 0.5 &&
              Math.abs(params.blurRadius - preset.params.blurRadius) < 0.5 &&
              Math.abs(params.bandWidth - preset.params.bandWidth) < 0.01;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.label}
                data-tilt-shift-preset={preset.id}
                onClick={() => applyPreset(preset.id)}
                className={`truncate rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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

      <InspectorSlider
        label="ピント位置"
        value={Math.round(params.focusPosition * 100)}
        min={0}
        max={100}
        step={1}
        defaultValue={50}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(pct) => onChange({ ...entry, params: { ...params, focusPosition: pct / 100 } })}
      />
      <InspectorSlider
        label="ピント帯幅"
        value={Math.round(params.bandWidth * 100)}
        min={5}
        max={80}
        step={1}
        defaultValue={24}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(pct) => onChange({ ...entry, params: { ...params, bandWidth: pct / 100 } })}
      />
      <InspectorSlider
        label="遷移幅"
        value={Math.round(params.transitionWidth * 100)}
        min={5}
        max={60}
        step={1}
        defaultValue={24}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(pct) =>
          onChange({ ...entry, params: { ...params, transitionWidth: pct / 100 } })
        }
      />
      <InspectorSlider
        label="傾き角度"
        value={params.angleDeg}
        min={-90}
        max={90}
        step={1}
        defaultValue={0}
        bipolar
        precision={0}
        unit="°"
        disabled={disabled}
        onChange={(angleDeg) => onChange({ ...entry, params: { ...params, angleDeg } })}
      />
      <InspectorSlider
        label="ボケ半径"
        value={params.blurRadius}
        min={1}
        max={24}
        step={0.5}
        defaultValue={10}
        precision={1}
        unit="px"
        disabled={disabled}
        onChange={(blurRadius) => onChange({ ...entry, params: { ...params, blurRadius } })}
      />
      <InspectorSlider
        label="強さ"
        value={Math.round(params.strength * 100)}
        min={0}
        max={100}
        step={1}
        defaultValue={100}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(pct) => onChange({ ...entry, params: { ...params, strength: pct / 100 } })}
      />
    </div>
  );
}

const HALFTONE_MODE_OPTIONS: readonly { readonly id: HalftoneMode; readonly label: string }[] = [
  { id: "mono", label: "モノクロ" },
  { id: "cmyk", label: "CMYK 印刷" },
  { id: "duotone", label: "2色ポスター" },
];

interface HalftoneControlsProps {
  entry: Extract<SmartFilterEntry, { kind: "halftone" }>;
  disabled: boolean;
  onChange: (updated: SmartFilterEntry) => void;
}

function HalftoneControls({ entry, disabled, onChange }: HalftoneControlsProps) {
  const { params } = entry;

  const applyPreset = (presetId: HalftonePresetId) => {
    const preset = getHalftonePreset(presetId);
    onChange({
      ...entry,
      params: { ...preset.params },
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">網点モード</div>
        <div data-halftone-modes={entry.id} className="grid grid-cols-3 gap-1">
          {HALFTONE_MODE_OPTIONS.map((opt) => {
            const selected = params.mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                data-halftone-mode={opt.id}
                onClick={() => onChange({ ...entry, params: { ...params, mode: opt.id } })}
                className={`truncate rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">プリセット</div>
        <div data-halftone-presets={entry.id} className="grid grid-cols-3 gap-1">
          {HALFTONE_PRESETS.map((preset) => {
            const selected =
              params.mode === preset.params.mode &&
              Math.abs(params.dotSize - preset.params.dotSize) < 0.2 &&
              Math.abs(params.contrast - preset.params.contrast) < 0.05;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.label}
                data-halftone-preset={preset.id}
                onClick={() => applyPreset(preset.id)}
                className={`truncate rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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

      {params.mode === "duotone" && (
        <div className="grid grid-cols-2 gap-1">
          <label className="flex flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 text-[10px]">
            <span className="text-[var(--text-muted)]">インク色</span>
            <input
              type="color"
              aria-label="ハーフトーン インク色"
              disabled={disabled}
              value={normalizeSmartFilterHexColor(params.darkColorHex, DEFAULT_HALFTONE_DARK_HEX)}
              onChange={(e) => {
                if (disabled) return;
                onChange({
                  ...entry,
                  params: {
                    ...params,
                    darkColorHex: normalizeSmartFilterHexColor(
                      e.target.value,
                      DEFAULT_HALFTONE_DARK_HEX,
                    ),
                  },
                });
              }}
              className={`h-5 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 ${DISABLED_BTN_CLASS}`}
            />
          </label>
          <label className="flex flex-col gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 text-[10px]">
            <span className="text-[var(--text-muted)]">用紙色</span>
            <input
              type="color"
              aria-label="ハーフトーン 用紙色"
              disabled={disabled}
              value={normalizeSmartFilterHexColor(params.lightColorHex, DEFAULT_HALFTONE_LIGHT_HEX)}
              onChange={(e) => {
                if (disabled) return;
                onChange({
                  ...entry,
                  params: {
                    ...params,
                    lightColorHex: normalizeSmartFilterHexColor(
                      e.target.value,
                      DEFAULT_HALFTONE_LIGHT_HEX,
                    ),
                  },
                });
              }}
              className={`h-5 w-full cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 ${DISABLED_BTN_CLASS}`}
            />
          </label>
        </div>
      )}

      <InspectorSlider
        label="網点サイズ"
        value={params.dotSize}
        min={3}
        max={20}
        step={0.5}
        defaultValue={6}
        precision={1}
        unit="px"
        disabled={disabled}
        onChange={(dotSize) => onChange({ ...entry, params: { ...params, dotSize } })}
      />
      <InspectorSlider
        label="スクリーン角度"
        value={params.angleDeg}
        min={0}
        max={90}
        step={1}
        defaultValue={0}
        precision={0}
        unit="°"
        disabled={disabled}
        onChange={(angleDeg) => onChange({ ...entry, params: { ...params, angleDeg } })}
      />
      <InspectorSlider
        label="コントラスト"
        value={params.contrast}
        min={0.5}
        max={2.0}
        step={0.05}
        defaultValue={1.15}
        precision={2}
        disabled={disabled}
        onChange={(contrast) => onChange({ ...entry, params: { ...params, contrast } })}
      />
      <InspectorSlider
        label="強さ"
        value={Math.round(params.strength * 100)}
        min={0}
        max={100}
        step={1}
        defaultValue={90}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(pct) => onChange({ ...entry, params: { ...params, strength: pct / 100 } })}
      />
    </div>
  );
}

const CHROMATIC_ABERRATION_MODE_OPTIONS: readonly {
  readonly id: ChromaticAberrationMode;
  readonly label: string;
}[] = [
  { id: "radial", label: "放射状レンズ" },
  { id: "linear", label: "横ずれグリッチ" },
];

interface ChromaticAberrationControlsProps {
  entry: Extract<SmartFilterEntry, { kind: "chromatic_aberration" }>;
  disabled: boolean;
  onChange: (updated: SmartFilterEntry) => void;
}

function ChromaticAberrationControls({
  entry,
  disabled,
  onChange,
}: ChromaticAberrationControlsProps) {
  const { params } = entry;

  const applyPreset = (presetId: ChromaticAberrationPresetId) => {
    const preset = getChromaticAberrationPreset(presetId);
    onChange({
      ...entry,
      params: { ...preset.params },
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">収差モード</div>
        <div data-chromatic-aberration-modes={entry.id} className="grid grid-cols-2 gap-1">
          {CHROMATIC_ABERRATION_MODE_OPTIONS.map((opt) => {
            const selected = params.mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                data-chromatic-aberration-mode={opt.id}
                onClick={() => onChange({ ...entry, params: { ...params, mode: opt.id } })}
                className={`truncate rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">プリセット</div>
        <div data-chromatic-aberration-presets={entry.id} className="flex flex-wrap gap-1">
          {CHROMATIC_ABERRATION_PRESETS.map((preset) => {
            const selected =
              params.mode === preset.params.mode &&
              Math.abs(params.amountPx - preset.params.amountPx) < 0.2 &&
              Math.abs(params.radialFalloff - preset.params.radialFalloff) < 0.05;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.label}
                data-chromatic-aberration-preset={preset.id}
                onClick={() => applyPreset(preset.id)}
                className={`flex-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-center text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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

      <InspectorSlider
        label="色ずれ量"
        value={params.amountPx}
        min={0}
        max={20}
        step={0.5}
        defaultValue={5}
        precision={1}
        unit="px"
        disabled={disabled}
        onChange={(amountPx) => onChange({ ...entry, params: { ...params, amountPx } })}
      />
      {params.mode === "radial" ? (
        <InspectorSlider
          label="周辺減衰"
          value={params.radialFalloff}
          min={0.2}
          max={3.0}
          step={0.05}
          defaultValue={1.6}
          precision={2}
          disabled={disabled}
          onChange={(radialFalloff) => onChange({ ...entry, params: { ...params, radialFalloff } })}
        />
      ) : (
        <InspectorSlider
          label="ずれ角度"
          value={params.angleDeg}
          min={0}
          max={360}
          step={1}
          defaultValue={0}
          precision={0}
          unit="°"
          disabled={disabled}
          onChange={(angleDeg) => onChange({ ...entry, params: { ...params, angleDeg } })}
        />
      )}
      <InspectorSlider
        label="強さ"
        value={Math.round(params.strength * 100)}
        min={0}
        max={100}
        step={1}
        defaultValue={100}
        precision={0}
        unit="%"
        disabled={disabled}
        onChange={(pct) => onChange({ ...entry, params: { ...params, strength: pct / 100 } })}
      />
    </div>
  );
}
