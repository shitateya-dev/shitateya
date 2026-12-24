import {
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Film,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { FilmHalationWeaveStudioPanel } from "./FilmHalationWeaveStudioPanel";
import {
  areFilmLookSpecsEqual,
  buildFilmLookPresetSpec,
  countFilmLookSpecDiffFields,
  DEFAULT_FILM_LOOK_SPEC,
  FILM_GRAIN_SIZE_OPTIONS,
  FILM_LOOK_PRESETS,
  type FilmGrainSize,
  type FilmLookPresetId,
  type FilmLookSpec,
  isFilmLookDefault,
  MAX_BLOOM_RADIUS,
  MAX_HALATION_HUE_SHIFT,
  MAX_HALATION_SPREAD,
  MAX_HALATION_THRESHOLD,
  MAX_SHADOW_FADE,
  MIN_BLOOM_RADIUS,
  MIN_HALATION_HUE_SHIFT,
  MIN_HALATION_SPREAD,
  MIN_HALATION_THRESHOLD,
} from "./filmLookEngine";
import {
  exportFilmLookPresetPackJson,
  FILM_LOOK_UNDO_LIMIT,
  type FilmLookCustomRecipe,
  type FilmLookDuplicateMode,
  filmLookPresetActions,
  filterFilmLookRecipes,
  useFilmLookPresetStore,
} from "./filmLookPresetStore";

export interface FilmLookPanelProps {
  readonly spec: FilmLookSpec;
  readonly disabled?: boolean;
  readonly nodeBypassed?: boolean;
  readonly clipScopeKey?: string;
  readonly onChange: (next: FilmLookSpec) => void;
  readonly onApplyPreset?: (presetId: FilmLookPresetId) => void;
  readonly onReset: () => void;
}

interface PanelFeedback {
  readonly tone: "ok" | "error";
  readonly text: string;
}

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACTION_BTN_CLASS = `flex h-[22px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`;

const DUP_MODE_OPTIONS: readonly {
  readonly id: FilmLookDuplicateMode;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "overwrite", label: "上書き" },
  { id: "rename", label: "別名追加" },
] as const;

export function FilmLookPanel({
  spec,
  disabled = false,
  nodeBypassed = false,
  clipScopeKey,
  onChange,
  onApplyPreset,
  onReset,
}: FilmLookPanelProps) {
  const isDefault = isFilmLookDefault(spec);
  const presetStore = useFilmLookPresetStore();

  const [undoPast, setUndoPast] = useState<readonly FilmLookSpec[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly FilmLookSpec[]>([]);
  const [slotA, setSlotA] = useState<FilmLookSpec | null>(null);
  const [slotB, setSlotB] = useState<FilmLookSpec | null>(null);
  const [activeSlot, setActiveSlot] = useState<"a" | "b" | null>(null);

  const [recipeNameInput, setRecipeNameInput] = useState<string>("");
  const [recipeNoteInput, setRecipeNoteInput] = useState<string>("");
  const [recipeSearch, setRecipeSearch] = useState<string>("");
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [shareText, setShareText] = useState<string>("");
  const [duplicateMode, setDuplicateMode] = useState<FilmLookDuplicateMode>("skip");
  const [feedback, setFeedback] = useState<PanelFeedback | null>(null);

  const lastEmittedSpecRef = useRef<FilmLookSpec | null>(null);
  const latestSpecRef = useRef<FilmLookSpec>(spec);
  const prevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const renderPrevScopeKeyRef = useRef<string | undefined>(clipScopeKey);
  const scopeEpochRef = useRef(0);
  if (renderPrevScopeKeyRef.current !== clipScopeKey) {
    renderPrevScopeKeyRef.current = clipScopeKey;
    scopeEpochRef.current += 1;
  }
  const gestureBaseRef = useRef<FilmLookSpec | null>(null);
  const gestureEpochRef = useRef<number | null>(null);
  latestSpecRef.current = spec;

  const pushHistory = useCallback((before: FilmLookSpec, after: FilmLookSpec) => {
    if (areFilmLookSpecsEqual(before, after)) return;
    setUndoPast((prev) => {
      const next = [...prev, { ...before }];
      if (next.length > FILM_LOOK_UNDO_LIMIT) {
        next.splice(0, next.length - FILM_LOOK_UNDO_LIMIT);
      }
      return next;
    });
    setUndoFuture([]);
  }, []);

  // Isolate clip-scoped Undo/Redo and A/B snapshots without modifying parent ColorWheelsPanel.
  useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== clipScopeKey;
    prevScopeKeyRef.current = clipScopeKey;

    if (scopeChanged) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setRecipeNameInput("");
      setRecipeNoteInput("");
      setRecipeSearch("");
      setFavoritesOnly(false);
      setShareOpen(false);
      setShareText("");
      setDuplicateMode("skip");
      setFeedback(null);
      gestureBaseRef.current = null;
      gestureEpochRef.current = null;
      lastEmittedSpecRef.current = spec;
      return;
    }

    if (lastEmittedSpecRef.current === null) {
      lastEmittedSpecRef.current = spec;
      return;
    }

    if (!areFilmLookSpecsEqual(spec, lastEmittedSpecRef.current)) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      gestureBaseRef.current = null;
      lastEmittedSpecRef.current = spec;
    }
  }, [clipScopeKey, spec]);

  const flushSliderGesture = useCallback(() => {
    const before = gestureBaseRef.current;
    const startEpoch = gestureEpochRef.current;
    gestureBaseRef.current = null;
    gestureEpochRef.current = null;
    if (!before || startEpoch === null || startEpoch !== scopeEpochRef.current) return;
    pushHistory(before, latestSpecRef.current);
  }, [pushHistory]);

  useEffect(() => {
    window.addEventListener("pointerup", flushSliderGesture);
    window.addEventListener("pointercancel", flushSliderGesture);
    return () => {
      window.removeEventListener("pointerup", flushSliderGesture);
      window.removeEventListener("pointercancel", flushSliderGesture);
    };
  }, [flushSliderGesture]);

  const emitChange = (next: FilmLookSpec, recordUndo = true) => {
    const before = latestSpecRef.current;
    lastEmittedSpecRef.current = next;
    if (recordUndo) {
      pushHistory(before, next);
    }
    onChange(next);
  };

  const patchSlider = (patch: Partial<FilmLookSpec>) => {
    const next: FilmLookSpec = {
      ...spec,
      ...patch,
      enabled: true,
      presetId: null,
    };
    const isGestureActive = gestureBaseRef.current !== null;
    emitChange(next, !isGestureActive);
  };

  const handleSliderSectionPointerDown = () => {
    if (disabled) return;
    if (gestureBaseRef.current === null) {
      gestureBaseRef.current = { ...latestSpecRef.current };
      gestureEpochRef.current = scopeEpochRef.current;
    }
  };

  const handleToggleEnabled = (enabled: boolean) => {
    emitChange({ ...spec, enabled }, true);
  };

  const handlePresetClick = (presetId: FilmLookPresetId) => {
    const before = latestSpecRef.current;
    const target = buildFilmLookPresetSpec(presetId);
    lastEmittedSpecRef.current = target;
    pushHistory(before, target);
    if (onApplyPreset) {
      onApplyPreset(presetId);
      return;
    }
    onChange(target);
  };

  const handleGrainSizeSelect = (grainSize: FilmGrainSize) => {
    emitChange(
      {
        ...spec,
        enabled: true,
        presetId: null,
        grainSize,
        grainAmount: spec.grainAmount > 0.004 ? spec.grainAmount : 0.25,
      },
      true,
    );
  };

  const handleResetClick = () => {
    const before = latestSpecRef.current;
    lastEmittedSpecRef.current = DEFAULT_FILM_LOOK_SPEC;
    pushHistory(before, DEFAULT_FILM_LOOK_SPEC);
    onReset();
    setFeedback({ tone: "ok", text: "フィルム質感設定を初期状態に戻しました。" });
  };

  const handleUndo = () => {
    if (disabled || undoPast.length === 0) return;
    const target = undoPast[undoPast.length - 1];
    setUndoPast((prev) => prev.slice(0, -1));
    setUndoFuture((prev) => [{ ...spec }, ...prev].slice(0, FILM_LOOK_UNDO_LIMIT));
    lastEmittedSpecRef.current = { ...target };
    onChange({ ...target });
    setFeedback({ tone: "ok", text: "直前の質感設定に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled || undoFuture.length === 0) return;
    const target = undoFuture[0];
    setUndoFuture((prev) => prev.slice(1));
    setUndoPast((prev) => [...prev, { ...spec }].slice(-FILM_LOOK_UNDO_LIMIT));
    lastEmittedSpecRef.current = { ...target };
    onChange({ ...target });
    setFeedback({ tone: "ok", text: "取り消した質感設定をやり直しました。" });
  };

  const handleCopy = () => {
    if (disabled) return;
    filmLookPresetActions.copySpec(spec);
    setFeedback({ tone: "ok", text: "現在のフィルム質感設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled || !presetStore.clipboard) return;
    const pasted: FilmLookSpec = {
      ...presetStore.clipboard.spec,
      presetId: null,
    };
    const unchanged = areFilmLookSpecsEqual(spec, pasted);
    emitChange(pasted, !unchanged);
    setFeedback({ tone: "ok", text: "コピー済みの質感設定を貼り付けました。" });
  };

  const handleCaptureSlotA = () => {
    if (disabled) return;
    setSlotA({ ...spec });
    setSlotB(null);
    setActiveSlot("a");
    setFeedback({ tone: "ok", text: "現在の質感を案Aとして控えました。" });
  };

  const handleToggleAb = () => {
    if (disabled || !slotA) return;
    if (activeSlot === "a") {
      if (slotB) {
        setActiveSlot("b");
        emitChange({ ...slotB }, true);
        setFeedback({ tone: "ok", text: "案Bを表示中です。" });
        return;
      }
      if (areFilmLookSpecsEqual(slotA, spec)) {
        setFeedback({ tone: "ok", text: "案Aと現在の設定に差分がありません。" });
        return;
      }
      setSlotB({ ...spec });
      setActiveSlot("a");
      emitChange({ ...slotA }, true);
      setFeedback({ tone: "ok", text: "案Aを表示中です。" });
      return;
    }
    setSlotB({ ...spec });
    setActiveSlot("a");
    emitChange({ ...slotA }, true);
    setFeedback({ tone: "ok", text: "案Aを表示中です。" });
  };

  const handleClearAb = () => {
    if (disabled) return;
    setSlotA(null);
    setSlotB(null);
    setActiveSlot(null);
    setFeedback({ tone: "ok", text: "2案比較の控えを解除しました。" });
  };

  const handleSaveRecipe = () => {
    if (disabled) return;
    const result = filmLookPresetActions.saveRecipe(recipeNameInput, recipeNoteInput, spec);
    if (!result.ok || !result.recipe) {
      setFeedback({ tone: "error", text: result.error ?? "レシピを保存できませんでした。" });
      return;
    }
    setRecipeNameInput("");
    setRecipeNoteInput("");
    setFeedback({ tone: "ok", text: `自作レシピ「${result.recipe.name}」を保存しました。` });
  };

  const handleApplyRecipe = (recipe: FilmLookCustomRecipe) => {
    if (disabled) return;
    const next: FilmLookSpec = {
      ...recipe.params,
      enabled: true,
      presetId: null,
    };
    emitChange(next, true);
    setFeedback({ tone: "ok", text: `自作レシピ「${recipe.name}」を適用しました。` });
  };

  const handleToggleFavorite = (recipe: FilmLookCustomRecipe) => {
    if (disabled) return;
    const fav = filmLookPresetActions.toggleFavorite(recipe.id);
    setFeedback({
      tone: "ok",
      text: fav
        ? `「${recipe.name}」をお気に入りに固定しました。`
        : `「${recipe.name}」のお気に入りを解除しました。`,
    });
  };

  const handleDeleteRecipe = (recipe: FilmLookCustomRecipe) => {
    if (disabled) return;
    if (filmLookPresetActions.deleteRecipe(recipe.id)) {
      setFeedback({ tone: "ok", text: `自作レシピ「${recipe.name}」を削除しました。` });
    }
  };

  const handleExportPack = () => {
    if (disabled) return;
    const exported = exportFilmLookPresetPackJson(presetStore.recipes);
    if (!exported.ok || !exported.json) {
      setFeedback({ tone: "error", text: exported.error ?? "書き出しに失敗しました。" });
      return;
    }
    setShareText(exported.json);
    setFeedback({
      tone: "ok",
      text: `自作レシピ ${exported.count ?? 0}件を共有用データに書き出しました。`,
    });
  };

  const handleImportPack = () => {
    if (disabled) return;
    const result = filmLookPresetActions.importPresetPackJson(shareText, duplicateMode);
    setFeedback({
      tone: result.ok ? "ok" : "error",
      text: result.message,
    });
  };

  const filteredRecipes = useMemo(
    () => filterFilmLookRecipes(presetStore.recipes, recipeSearch, favoritesOnly),
    [favoritesOnly, presetStore.recipes, recipeSearch],
  );

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    if (activeSlot === "a" && slotB) {
      return countFilmLookSpecDiffFields(slotA, slotB);
    }
    return countFilmLookSpecDiffFields(slotA, spec);
  }, [activeSlot, slotA, slotB, spec]);

  const hasClipboard = presetStore.clipboard !== null;

  return (
    <div data-testid="film-look-panel" className="space-y-2 text-[10px] text-[var(--text-primary)]">
      {/* Top Bar: Enable Toggle + Reset Button */}
      <div className="flex items-center justify-between gap-1.5">
        <label
          className={`flex items-center gap-1.5 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="film-look-enabled-toggle"
            checked={spec.enabled}
            disabled={disabled}
            onChange={(e) => handleToggleEnabled(e.target.checked)}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-primary)]">
            {spec.enabled ? "有効" : "無効"}
          </span>
        </label>

        <button
          type="button"
          data-testid="film-look-reset-btn"
          disabled={disabled || isDefault}
          onClick={handleResetClick}
          title="フィルムルック・ハレーションの設定を初期状態へ戻す"
          className={`flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>リセット</span>
        </button>
      </div>

      {/* Compact History / Copy-Paste / A-B Compare / Share Toolbar */}
      <div
        data-testid="film-look-ops-toolbar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
      >
        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            data-testid="film-look-undo-btn"
            disabled={disabled || undoPast.length === 0}
            title="直前の質感設定に戻す"
            onClick={handleUndo}
            className={ACTION_BTN_CLASS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="film-look-redo-btn"
            disabled={disabled || undoFuture.length === 0}
            title="取り消した質感設定をやり直す"
            onClick={handleRedo}
            className={ACTION_BTN_CLASS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span>進む</span>
          </button>
          <button
            type="button"
            data-testid="film-look-copy-btn"
            disabled={disabled}
            title="現在の質感設定をコピー"
            onClick={handleCopy}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            data-testid="film-look-paste-btn"
            disabled={disabled || !hasClipboard}
            title={hasClipboard ? "コピーした質感設定を貼り付け" : "先に設定をコピーしてください"}
            onClick={handlePaste}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            <span>貼付</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="film-look-ab-capture-a-btn"
            disabled={disabled}
            onClick={handleCaptureSlotA}
            className={`min-w-0 flex-1 ${ACTION_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-2.5 w-2.5 shrink-0" />
            <span>案A控え</span>
          </button>
          <button
            type="button"
            data-testid="film-look-ab-switch-btn"
            disabled={disabled || !slotA}
            aria-pressed={activeSlot === "b"}
            onClick={handleToggleAb}
            className={`flex h-[22px] min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold transition-colors ${
              slotA
                ? activeSlot === "b"
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            <span>{slotA ? (activeSlot === "a" ? "案A中" : "案B中") : "A/B"}</span>
          </button>
          <button
            type="button"
            data-testid="film-look-share-toggle-btn"
            aria-expanded={shareOpen}
            disabled={disabled}
            onClick={() => setShareOpen((prev) => !prev)}
            className={`flex h-[22px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
              shareOpen
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有</span>
          </button>
        </div>

        {slotA && (
          <div className="flex items-center justify-between gap-1 pt-0.5">
            <span
              data-testid="film-look-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              data-testid="film-look-ab-clear-btn"
              disabled={disabled}
              onClick={handleClearAb}
              className={`h-[18px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}
      </div>

      {feedback && (
        <output
          data-testid="film-look-feedback"
          className={`block rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
            feedback.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {feedback.text}
        </output>
      )}

      {shareOpen && (
        <div
          data-testid="film-look-exchange-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
              レシピパック共有
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="film-look-export-pack-btn"
                disabled={disabled}
                onClick={handleExportPack}
                className={ACTION_BTN_CLASS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>書出</span>
              </button>
              <button
                type="button"
                data-testid="film-look-import-pack-btn"
                disabled={disabled}
                onClick={handleImportPack}
                className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>取込</span>
              </button>
            </div>
          </div>

          <fieldset
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="取り込み重複時の扱い"
          >
            <span className="whitespace-nowrap text-[10px] text-[var(--text-muted)]">重複時:</span>
            {DUP_MODE_OPTIONS.map((mode) => {
              const selected = duplicateMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  data-testid={`film-look-dup-mode-${mode.id}`}
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => setDuplicateMode(mode.id)}
                  className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-[1px] text-[10px] font-medium transition-colors ${
                    selected
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {mode.label}
                </button>
              );
            })}
          </fieldset>

          <textarea
            data-testid="film-look-exchange-textarea"
            value={shareText}
            disabled={disabled}
            rows={4}
            onChange={(e) => setShareText(e.currentTarget.value)}
            placeholder="共有用データを貼付、または「書出」で生成"
            aria-label="フィルムルック共有データ"
            className={`w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
          />
        </div>
      )}

      {nodeBypassed && spec.enabled && (
        <div
          data-testid="film-look-node-bypass-notice"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          カラーノード「LUT・フィルム表現」がバイパス中のため出力が停止しています
        </div>
      )}

      {/* 6 Curated Cinema Film Presets */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>シネマプリセット</span>
        </div>
        <div data-testid="film-look-presets" className="grid grid-cols-2 gap-1">
          {FILM_LOOK_PRESETS.map((preset) => {
            const active = spec.enabled && spec.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`film-look-preset-${preset.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handlePresetClick(preset.id)}
                title={preset.description}
                className={`flex min-h-[30px] flex-col items-stretch justify-center gap-1 rounded-[2px] border px-1.5 py-1 text-left transition-colors ${DISABLED_BTN_CLASS} ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="block h-[3px] w-full rounded-[1px]"
                  style={{
                    background: `linear-gradient(to right, ${preset.swatchColors[0]} 0%, ${preset.swatchColors[1]} 52%, ${preset.swatchColors[2]} 100%)`,
                  }}
                />
                <span className="block whitespace-nowrap text-center text-[10px] font-medium leading-tight">
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Halation Sliders */}
      <div
        onPointerDownCapture={handleSliderSectionPointerDown}
        className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5"
      >
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">ハレーション</div>
        <PrecisionSlider
          label="強さ"
          value={Math.round(spec.halationStrength * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ halationStrength: pct / 100 })}
        />
        <PrecisionSlider
          label="しきい値"
          value={Math.round(spec.halationThreshold * 100)}
          min={Math.round(MIN_HALATION_THRESHOLD * 100)}
          max={Math.round(MAX_HALATION_THRESHOLD * 100)}
          step={1}
          defaultValue={Math.round(DEFAULT_FILM_LOOK_SPEC.halationThreshold * 100)}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ halationThreshold: pct / 100 })}
        />
        <PrecisionSlider
          label="広がり"
          value={Math.round(spec.halationSpread * 100)}
          min={Math.round(MIN_HALATION_SPREAD * 100)}
          max={Math.round(MAX_HALATION_SPREAD * 100)}
          step={1}
          defaultValue={Math.round(DEFAULT_FILM_LOOK_SPEC.halationSpread * 100)}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ halationSpread: pct / 100 })}
        />
        <PrecisionSlider
          label="赤橙色み"
          value={Math.round(spec.halationHueShift)}
          min={MIN_HALATION_HUE_SHIFT}
          max={MAX_HALATION_HUE_SHIFT}
          step={1}
          defaultValue={0}
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(halationHueShift) => patchSlider({ halationHueShift })}
        />
      </div>

      {/* Optical Bloom / Mist Sliders */}
      <div
        onPointerDownCapture={handleSliderSectionPointerDown}
        className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5"
      >
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">ブルーム拡散</div>
        <PrecisionSlider
          label="強さ"
          value={Math.round(spec.bloomStrength * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ bloomStrength: pct / 100 })}
        />
        <PrecisionSlider
          label="半径"
          value={Math.round(spec.bloomRadius * 100)}
          min={Math.round(MIN_BLOOM_RADIUS * 100)}
          max={Math.round(MAX_BLOOM_RADIUS * 100)}
          step={1}
          defaultValue={Math.round(DEFAULT_FILM_LOOK_SPEC.bloomRadius * 100)}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ bloomRadius: pct / 100 })}
        />
      </div>

      {/* Film Grain Size & Amount */}
      <div
        onPointerDownCapture={handleSliderSectionPointerDown}
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5"
      >
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Film className="h-2.5 w-2.5 shrink-0" />
          <span>フィルム粒子</span>
        </div>
        <div data-testid="film-look-grain-size-selector" className="grid grid-cols-3 gap-1">
          {FILM_GRAIN_SIZE_OPTIONS.map((option) => {
            const active = spec.grainSize === option.id;
            return (
              <button
                key={option.id}
                type="button"
                data-testid={`film-look-grain-size-${option.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handleGrainSizeSelect(option.id)}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLASS} ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <PrecisionSlider
          label="粒子量"
          value={Math.round(spec.grainAmount * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ grainAmount: pct / 100 })}
        />
      </div>

      {/* Print Finish: Warmth, Shadow Fade, Vignette */}
      <div
        onPointerDownCapture={handleSliderSectionPointerDown}
        className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5"
      >
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">プリント仕上げ</div>
        <PrecisionSlider
          label="暖かみ"
          value={Math.round(spec.warmth * 100)}
          min={-100}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ warmth: pct / 100 })}
        />
        <PrecisionSlider
          label="シャドウ持ち上げ"
          value={Math.round(spec.shadowFade * 100)}
          min={0}
          max={Math.round(MAX_SHADOW_FADE * 100)}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ shadowFade: pct / 100 })}
        />
        <PrecisionSlider
          label="周辺減光"
          value={Math.round(spec.vignette * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={0}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchSlider({ vignette: pct / 100 })}
        />
      </div>

      {/* Custom Film Look Recipes */}
      <div
        data-testid="film-look-custom-recipes-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
      >
        <div className="flex items-center justify-between gap-1">
          <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
            自作フィルムレシピ
          </span>
          <span
            data-testid="film-look-custom-count"
            className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            {presetStore.recipes.length} 件
          </span>
        </div>

        <div className="space-y-1">
          <input
            type="text"
            data-testid="film-look-save-name-input"
            value={recipeNameInput}
            disabled={disabled}
            onChange={(e) => setRecipeNameInput(e.currentTarget.value)}
            placeholder="レシピ名（例: 夜の街・弱ハレ16mm）"
            aria-label="保存するフィルムレシピ名"
            className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
          />
          <input
            type="text"
            data-testid="film-look-save-note-input"
            value={recipeNoteInput}
            disabled={disabled}
            onChange={(e) => setRecipeNoteInput(e.currentTarget.value)}
            placeholder="用途メモ（例: ネオン強めの夜カット）"
            aria-label="保存するフィルムレシピメモ"
            className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
          />
          <button
            type="button"
            data-testid="film-look-save-recipe-btn"
            disabled={disabled}
            onClick={handleSaveRecipe}
            className={`flex h-[22px] w-full items-center justify-center whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            現在の質感を保存
          </button>
        </div>

        <div className="flex items-center gap-1">
          <label className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-muted)]"
              aria-hidden="true"
            />
            <input
              type="text"
              data-testid="film-look-recipe-search"
              value={recipeSearch}
              disabled={disabled}
              onChange={(e) => setRecipeSearch(e.currentTarget.value)}
              placeholder="名前・メモ検索"
              aria-label="自作レシピを検索"
              className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_BTN_CLASS}`}
            />
          </label>
          <button
            type="button"
            data-testid="film-look-favorites-filter-btn"
            aria-pressed={favoritesOnly}
            disabled={disabled}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Star className="h-2.5 w-2.5 shrink-0" />
            <span>★のみ</span>
          </button>
        </div>

        {filteredRecipes.length === 0 ? (
          <p
            data-testid="film-look-custom-empty"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.recipes.length === 0
              ? "自作レシピはまだありません。名前とメモを付けて保存できます。"
              : "条件に一致する自作レシピはありません。"}
          </p>
        ) : (
          <div data-testid="film-look-custom-list" className="space-y-1">
            {filteredRecipes.map((recipe) => (
              <div
                key={recipe.id}
                data-testid="film-look-custom-card"
                className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
              >
                <div className="flex min-w-0 items-center gap-1">
                  {recipe.favorite && (
                    <Star
                      className="h-2.5 w-2.5 shrink-0 fill-current text-[var(--tone-amber-fg)]"
                      aria-label="お気に入り"
                    />
                  )}
                  <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                    {recipe.name}
                  </span>
                </div>
                {recipe.note && (
                  <p className="truncate text-[10px] text-[var(--text-secondary)]">{recipe.note}</p>
                )}
                <div className="flex items-center justify-between gap-1">
                  <span className="min-w-0 truncate font-timecode text-[10px] text-[var(--text-muted)]">
                    ハレ{Math.round(recipe.params.halationStrength * 100)}% · 拡散
                    {Math.round(recipe.params.bloomStrength * 100)}% · {recipe.params.grainSize}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid="film-look-custom-apply-btn"
                      disabled={disabled}
                      onClick={() => handleApplyRecipe(recipe)}
                      className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      data-testid="film-look-custom-fav-btn"
                      aria-pressed={recipe.favorite}
                      aria-label={`${recipe.name}をお気に入り切り替え`}
                      disabled={disabled}
                      onClick={() => handleToggleFavorite(recipe)}
                      className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                        recipe.favorite
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className={`h-2.5 w-2.5 ${recipe.favorite ? "fill-current" : ""}`} />
                    </button>
                    <button
                      type="button"
                      data-testid="film-look-custom-delete-btn"
                      aria-label={`${recipe.name}を削除`}
                      disabled={disabled}
                      onClick={() => handleDeleteRecipe(recipe)}
                      className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <FilmHalationWeaveStudioPanel scopeKey={clipScopeKey} disabled={disabled} />
    </div>
  );
}
