import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Download,
  Eye,
  EyeOff,
  FileJson,
  Image as ImageIcon,
  Plus,
  Redo2,
  Route,
  Save,
  Search,
  Spline,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import type { StudioStateController } from "../../app/useStudioState";
import { renderTrimPathMarkerSvg } from "./TrimPathMonitorOverlay";
import {
  buildFullGuidePolyline,
  computeTrimPathCompletionFrame,
  effectiveDrawDurationMs,
  evaluateTrimPathAtTimeMs,
  polylineToSvgPoints,
  type TrimPathEasingPreset,
  type TrimPathMarkerKind,
  timeMsForFrameIndex,
} from "./trimPathMath";
import {
  copyTrimPathSettingsToClipboard,
  countActiveTrimPathFavorites,
  deleteTrimPathRecipe,
  exportTrimPathPackJson,
  extractTrimPathSettings,
  filterAndSortTrimPathRecipes,
  getTrimPathClipboard,
  hasTrimPathClipboard,
  importTrimPathPackJson,
  loadTrimPathRecipeState,
  saveTrimPathRecipe,
  saveTrimPathRecipeState,
  subscribeTrimPathClipboard,
  type TrimPathDuplicateMode,
  type TrimPathRecipe,
  type TrimPathRecipeState,
  toggleTrimPathFavorite,
} from "./trimPathPresetStore";
import { trimPathStoreActions, useTrimPathState } from "./trimPathStore";

export interface TrimPathPanelProps {
  studio: StudioStateController;
  /** 自作レシピ欄の初期表示（既定は閉じる）。 */
  defaultRecipesOpen?: boolean;
  /** レシピ共有（JSON）欄の初期表示（既定は閉じる）。 */
  defaultShareOpen?: boolean;
  /** 自作レシピの保存先。未指定ならブラウザの保存領域を使う。 */
  recipeStorage?: Storage | null;
}

const TP_DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const TP_TOOL_BTN_CLASS = `flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] ${TP_DISABLED_BTN_CLASS}`;

type TpFeedbackTone = "ok" | "warn" | "error";

const TP_FEEDBACK_TONE_CLASS: Record<TpFeedbackTone, string> = {
  ok: "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  warn: "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  error: "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
};

const EASING_OPTIONS: Array<{ value: TrimPathEasingPreset; label: string }> = [
  { value: "linear", label: "等速（Linear）" },
  { value: "ease_in_out", label: "滑らかS字（EaseInOut）" },
  { value: "ease_out", label: "減速（EaseOut）" },
  { value: "ease_in", label: "加速（EaseIn）" },
  { value: "hold", label: "停止（Hold）" },
];

const MARKER_OPTIONS: Array<{ value: TrimPathMarkerKind; label: string }> = [
  { value: "arrow", label: "矢印" },
  { value: "pin", label: "ピン" },
  { value: "circle", label: "円" },
  { value: "image", label: "差し替え画像" },
  { value: "none", label: "印なし" },
];

export function TrimPathPanel({
  studio,
  defaultRecipesOpen = false,
  defaultShareOpen = false,
  recipeStorage,
}: TrimPathPanelProps) {
  const { trimPaths, selectedId, selectedAnchorIndex, undoDepth, redoDepth } = useTrimPathState();
  const [open, setOpen] = useState(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const [hasClipboard, setHasClipboard] = useState<boolean>(() => hasTrimPathClipboard());
  const [recipeState, setRecipeState] = useState<TrimPathRecipeState>(() =>
    loadTrimPathRecipeState(recipeStorage),
  );
  const [recipesOpen, setRecipesOpen] = useState(defaultRecipesOpen);
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [recipeName, setRecipeName] = useState("");
  const [recipeMemo, setRecipeMemo] = useState("");
  const [recipeQuery, setRecipeQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<TrimPathDuplicateMode>("skip");
  const [feedback, setFeedback] = useState<{ tone: TpFeedbackTone; message: string } | null>(null);

  useEffect(() => {
    setHasClipboard(hasTrimPathClipboard());
    return subscribeTrimPathClipboard(() => setHasClipboard(hasTrimPathClipboard()));
  }, []);

  useEffect(() => {
    if (recipeStorage !== undefined) setRecipeState(loadTrimPathRecipeState(recipeStorage));
  }, [recipeStorage]);

  const fps = Math.max(1, studio.timeline?.fps ?? 30);
  const selected = useMemo(
    () => trimPaths.find((tp) => tp.id === selectedId) ?? trimPaths[0] ?? null,
    [trimPaths, selectedId],
  );

  const previewW = 240;
  const previewH = 135;
  const evaluated = useMemo(() => {
    if (!selected) return null;
    return evaluateTrimPathAtTimeMs(selected, studio.playheadMs, fps, previewW, previewH);
  }, [selected, studio.playheadMs, fps]);

  const guidePolyline = useMemo(() => {
    if (!selected) return [];
    return buildFullGuidePolyline(selected.anchors, selected.closed, previewW, previewH);
  }, [selected]);

  const completionFrame = selected ? computeTrimPathCompletionFrame(selected, fps) : 0;
  const completionMs = selected ? timeMsForFrameIndex(completionFrame, fps) : 0;

  const handleMarkerImageFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selected) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : null;
      trimPathStoreActions.updateMarker(selected.id, {
        kind: "image",
        imagePath: file.name,
        imagePreviewUrl: dataUrl,
      });
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const favoriteSet = useMemo(() => new Set(recipeState.favoriteIds), [recipeState.favoriteIds]);
  const favoriteCount = useMemo(() => countActiveTrimPathFavorites(recipeState), [recipeState]);
  const visibleRecipes = useMemo(
    () => filterAndSortTrimPathRecipes(recipeState, recipeQuery, favoritesOnly),
    [recipeState, recipeQuery, favoritesOnly],
  );

  const persistRecipes = (next: TrimPathRecipeState) => {
    setRecipeState(next);
    saveTrimPathRecipeState(next, recipeStorage);
  };

  const handleDuplicate = () => {
    if (!selected) return;
    const copy = trimPathStoreActions.duplicateTrimPath(selected.id);
    if (copy) setFeedback({ tone: "ok", message: `「${copy.name}」として複製しました` });
  };

  const handleCopySettings = () => {
    if (!selected) return;
    copyTrimPathSettingsToClipboard(extractTrimPathSettings(selected));
    setFeedback({ tone: "ok", message: `「${selected.name}」の設定一式をコピーしました` });
  };

  const handlePasteSettings = () => {
    if (!selected) return;
    const copied = getTrimPathClipboard();
    if (!copied) {
      setFeedback({ tone: "warn", message: "先に経路の設定一式をコピーしてください" });
      return;
    }
    trimPathStoreActions.applySettingsToTrimPath(selected.id, copied);
    setFeedback({ tone: "ok", message: `「${selected.name}」へ設定一式を貼り付けました` });
  };

  const handleUndo = () => {
    if (trimPathStoreActions.undo()) {
      setFeedback({ tone: "ok", message: "直前の経路の状態へ戻しました" });
    }
  };

  const handleRedo = () => {
    if (trimPathStoreActions.redo()) {
      setFeedback({ tone: "ok", message: "経路の編集をやり直しました" });
    }
  };

  const handleSaveRecipe = () => {
    const res = saveTrimPathRecipe(recipeState, {
      name: recipeName,
      memo: recipeMemo,
      spec: selected,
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

  const handleApplyRecipeToSelected = (recipe: TrimPathRecipe) => {
    if (!selected) return;
    trimPathStoreActions.applySettingsToTrimPath(selected.id, recipe.settings);
    setFeedback({
      tone: "ok",
      message: `「${selected.name}」へレシピ「${recipe.name}」を反映しました`,
    });
  };

  const handleApplyRecipeAsNew = (recipe: TrimPathRecipe) => {
    const created = trimPathStoreActions.addFromSettings(
      recipe.settings,
      studio.playheadMs,
      recipe.name,
    );
    setFeedback({
      tone: "ok",
      message: `レシピ「${recipe.name}」から「${created.name}」を追加しました`,
    });
  };

  const handleDeleteRecipe = (recipe: TrimPathRecipe) => {
    persistRecipes(deleteTrimPathRecipe(recipeState, recipe.id));
    setFeedback({ tone: "warn", message: `レシピ「${recipe.name}」を削除しました` });
  };

  const handleExportJson = async () => {
    const res = exportTrimPathPackJson(recipeState.recipes);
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
      // 制限された環境ではクリップボード書き込みの失敗を無視する。
    }
    setFeedback({ tone: "ok", message: `自作レシピ ${res.count}件の JSON を書き出しました` });
  };

  const handleDownloadJson = () => {
    const res = exportTrimPathPackJson(recipeState.recipes);
    if (!res.ok) {
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    setJsonText(res.json);
    const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "trim-path-recipes.json";
    anchor.click();
    URL.revokeObjectURL(url);
    setFeedback({ tone: "ok", message: `自作レシピ ${res.count}件をファイル保存しました` });
  };

  const handleImportJson = (raw: string) => {
    const res = importTrimPathPackJson(recipeState, raw, duplicateMode);
    if (!res.ok) {
      setFeedback({ tone: "error", message: res.error ?? "取り込みに失敗しました" });
      return;
    }
    persistRecipes(res.state);
    setFeedback({
      tone: res.rejected > 0 ? "warn" : "ok",
      message: `取込完了: 追加 ${res.added} / 上書 ${res.overwritten} / 省略 ${res.skipped} / 除外 ${res.rejected}`,
    });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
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
      data-testid="pro-trim-path-section"
      className="border-b border-[var(--border-default)]"
    >
      <button
        type="button"
        data-testid="trim-path-section-toggle"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 bg-[var(--bg-surface)] px-2.5 py-2 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          )}
          <Route className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">パスのトリミング・先端印</span>
        </span>
        <span
          data-testid="trim-path-count-badge"
          className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] tabular-nums"
        >
          {trimPaths.length} 件
        </span>
      </button>

      {open && (
        <div className="space-y-2.5 bg-[var(--bg-panel)] px-2.5 py-2.5 text-[10px]">
          {/* Quick Preset Creation Row */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="trim-path-add-l-route-btn"
              onClick={() => trimPathStoreActions.addPreset("l_route", studio.playheadMs)}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <Plus className="h-3 w-3" />
              <span>L字ルート追加</span>
            </button>
            <button
              type="button"
              data-testid="trim-path-add-s-curve-btn"
              onClick={() => trimPathStoreActions.addPreset("s_curve", studio.playheadMs)}
              className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
            >
              <Spline className="h-3 w-3" />
              <span>曲線ルート追加</span>
            </button>
          </div>

          {/* 複製・設定コピー貼付・専用 Undo/Redo */}
          <div
            data-testid="trim-path-ops-bar"
            className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={!selected}
                  data-testid="trim-path-duplicate-btn"
                  onClick={handleDuplicate}
                  className={TP_TOOL_BTN_CLASS}
                >
                  <CopyPlus className="h-3 w-3 shrink-0" />
                  <span>複製</span>
                </button>
                <button
                  type="button"
                  disabled={!selected}
                  data-testid="trim-path-copy-btn"
                  onClick={handleCopySettings}
                  className={TP_TOOL_BTN_CLASS}
                >
                  <ClipboardCopy className="h-3 w-3 shrink-0" />
                  <span>設定コピー</span>
                </button>
                <button
                  type="button"
                  disabled={!selected || !hasClipboard}
                  data-testid="trim-path-paste-btn"
                  onClick={handlePasteSettings}
                  className={TP_TOOL_BTN_CLASS}
                >
                  <ClipboardPaste className="h-3 w-3 shrink-0" />
                  <span>設定貼付</span>
                </button>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={undoDepth === 0}
                  data-testid="trim-path-undo-btn"
                  aria-label="経路の編集を元に戻す"
                  title={`元に戻す（${undoDepth}件）`}
                  onClick={handleUndo}
                  className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${TP_DISABLED_BTN_CLASS}`}
                >
                  <Undo2 className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  disabled={redoDepth === 0}
                  data-testid="trim-path-redo-btn"
                  aria-label="経路の編集をやり直す"
                  title={`やり直す（${redoDepth}件）`}
                  onClick={handleRedo}
                  className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${TP_DISABLED_BTN_CLASS}`}
                >
                  <Redo2 className="h-3 w-3" />
                </button>
              </div>
            </div>
            {feedback && (
              <div
                role="status"
                aria-live="polite"
                data-testid="trim-path-feedback"
                className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${TP_FEEDBACK_TONE_CLASS[feedback.tone]}`}
              >
                {feedback.message}
              </div>
            )}
          </div>

          {trimPaths.length === 0 ? (
            <p
              data-testid="trim-path-empty-hint"
              className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-2 text-[10px] text-[var(--text-muted)]"
            >
              曲がり角や曲線を含む描き進む線と先端追従印を追加できます。経路や所要時間を変えても再キーフレーム不要で線と印が揃います。
            </p>
          ) : (
            <>
              {/* Trim Path List */}
              <div className="space-y-1">
                {trimPaths.map((tp) => {
                  const isSel = selected?.id === tp.id;
                  return (
                    <div
                      key={tp.id}
                      data-testid={`trim-path-item-${tp.id}`}
                      className={`flex items-center gap-1.5 rounded-[2px] border px-2 py-1 ${
                        isSel
                          ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                      }`}
                    >
                      <button
                        type="button"
                        aria-label={`${tp.name} を${tp.enabled ? "非表示" : "表示"}`}
                        onClick={() =>
                          trimPathStoreActions.updateTrimPath(tp.id, (prev) => ({
                            ...prev,
                            enabled: !prev.enabled,
                          }))
                        }
                        className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        {tp.enabled ? (
                          <Eye className="h-3 w-3" />
                        ) : (
                          <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => trimPathStoreActions.selectTrimPath(tp.id)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-default)]"
                          style={{ backgroundColor: tp.strokeColorHex }}
                        />
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {tp.name}
                        </span>
                        <span className="ml-auto shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                          {tp.anchors.length}点 · {(effectiveDrawDurationMs(tp) / 1000).toFixed(1)}s
                        </span>
                      </button>
                      <button
                        type="button"
                        data-testid={`trim-path-delete-${tp.id}`}
                        aria-label={`${tp.name} を削除`}
                        onClick={() => trimPathStoreActions.removeTrimPath(tp.id)}
                        className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>

              {selected && (
                <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-2">
                  {/* Live Mini Path & Tip Preview */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                      <span>経路＆先端追従プレビュー</span>
                      <span data-testid="trim-path-completion-readout" className="tabular-nums">
                        完了: F{completionFrame} ({(completionMs / 1000).toFixed(2)}s)
                      </span>
                    </div>
                    <svg
                      data-testid="trim-path-mini-canvas"
                      viewBox={`0 0 ${previewW} ${previewH}`}
                      role="img"
                      aria-label="パストリミングプレビュー"
                      className="h-[112px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                    >
                      {guidePolyline.length >= 2 && (
                        <polyline
                          fill="none"
                          stroke="var(--text-muted)"
                          strokeOpacity={0.35}
                          strokeDasharray="4 3"
                          strokeWidth={1.5}
                          points={polylineToSvgPoints(guidePolyline)}
                        />
                      )}
                      {evaluated && evaluated.polyline.length >= 2 && (
                        <polyline
                          data-testid="trim-path-mini-drawn-line"
                          fill="none"
                          stroke={selected.strokeColorHex}
                          strokeWidth={Math.max(2, selected.strokeWidthPx * 0.45)}
                          strokeLinecap={selected.lineCap}
                          strokeLinejoin={selected.lineJoin}
                          strokeOpacity={selected.opacity}
                          strokeDasharray={
                            selected.dashed
                              ? `${selected.dashLengthPx * 0.45} ${selected.dashGapPx * 0.45}`
                              : undefined
                          }
                          points={polylineToSvgPoints(evaluated.polyline)}
                        />
                      )}
                      {selected.anchors.map((a, idx) => {
                        const cx = a.x * previewW;
                        const cy = a.y * previewH;
                        const anchorKey = `${selected.id}-pt-${a.x.toFixed(4)}-${a.y.toFixed(4)}-${idx + 1}`;
                        const isCurved =
                          a.handleInX != null ||
                          a.handleInY != null ||
                          a.handleOutX != null ||
                          a.handleOutY != null;
                        return (
                          <g key={anchorKey}>
                            {a.handleInX != null && a.handleInY != null && (
                              <line
                                x1={cx}
                                y1={cy}
                                x2={a.handleInX * previewW}
                                y2={a.handleInY * previewH}
                                stroke="var(--accent-focus)"
                                strokeOpacity={0.5}
                                strokeWidth={1}
                              />
                            )}
                            {a.handleOutX != null && a.handleOutY != null && (
                              <line
                                x1={cx}
                                y1={cy}
                                x2={a.handleOutX * previewW}
                                y2={a.handleOutY * previewH}
                                stroke="var(--accent-focus)"
                                strokeOpacity={0.5}
                                strokeWidth={1}
                              />
                            )}
                            <circle
                              cx={cx}
                              cy={cy}
                              r={selectedAnchorIndex === idx ? 4 : 3}
                              fill={isCurved ? "var(--accent-focus)" : "var(--bg-surface)"}
                              stroke="var(--text-primary)"
                              strokeWidth={1.2}
                            />
                          </g>
                        );
                      })}
                      {evaluated?.showMarker &&
                        renderTrimPathMarkerSvg(
                          selected.marker,
                          evaluated.tip.x,
                          evaluated.tip.y,
                          evaluated.markerAngleRad,
                          selected.opacity,
                          0.5,
                          "mini-marker",
                        )}
                    </svg>
                    <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
                      <span data-testid="trim-path-progress-readout">
                        進捗:{" "}
                        {evaluated ? `${Math.round(evaluated.easedProgress * 100)}%` : "範囲外"}
                      </span>
                      <button
                        type="button"
                        data-testid="trim-path-jump-completion-btn"
                        onClick={() => studio.setPlayheadMs(completionMs)}
                        className="text-[var(--accent-focus)] hover:underline"
                      >
                        完了フレームへ移動
                      </button>
                    </div>
                  </div>

                  {/* Timing & Easing Controls */}
                  <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="text-[10px] font-semibold text-[var(--text-primary)]">
                      タイミング・所要時間・緩急
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                        <span>開始 (ms)</span>
                        <input
                          type="number"
                          data-testid="trim-path-start-ms-input"
                          min={0}
                          step={100}
                          value={selected.startMs}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(
                              selected.id,
                              (prev) => ({
                                ...prev,
                                startMs: Math.max(0, Number(e.target.value) || 0),
                              }),
                              "startMs",
                            )
                          }
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                        <span>表示尺 (ms)</span>
                        <input
                          type="number"
                          data-testid="trim-path-duration-ms-input"
                          min={100}
                          step={100}
                          value={selected.durationMs}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(
                              selected.id,
                              (prev) => ({
                                ...prev,
                                durationMs: Math.max(100, Number(e.target.value) || 100),
                              }),
                              "durationMs",
                            )
                          }
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5 text-[10px] text-[var(--text-secondary)]">
                        <span>描き切り (ms)</span>
                        <input
                          type="number"
                          data-testid="trim-path-draw-duration-ms-input"
                          min={100}
                          max={selected.durationMs}
                          step={100}
                          value={effectiveDrawDurationMs(selected)}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(
                              selected.id,
                              (prev) => ({
                                ...prev,
                                drawDurationMs: Math.max(
                                  100,
                                  Math.min(prev.durationMs, Number(e.target.value) || 100),
                                ),
                              }),
                              "drawDurationMs",
                            )
                          }
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                    </div>
                    <label className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
                      <span>緩急イージング</span>
                      <select
                        data-testid="trim-path-easing-select"
                        value={selected.easing}
                        onChange={(e) =>
                          trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                            ...prev,
                            easing: e.target.value as TrimPathEasingPreset,
                          }))
                        }
                        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)]"
                      >
                        {EASING_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* Path Anchors & Stroke Controls */}
                  <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                        経路頂点・曲がり方（{selected.anchors.length}点）
                      </span>
                      <button
                        type="button"
                        data-testid="trim-path-add-anchor-btn"
                        onClick={() => trimPathStoreActions.addAnchor(selected.id)}
                        className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                      >
                        <Plus className="h-2.5 w-2.5" />
                        <span>頂点追加</span>
                      </button>
                    </div>
                    <div className="space-y-1">
                      {selected.anchors.map((anchor, idx) => {
                        const rowKey = `${selected.id}-row-${anchor.x.toFixed(4)}-${anchor.y.toFixed(4)}-${idx + 1}`;
                        const isCurved =
                          anchor.handleInX != null ||
                          anchor.handleInY != null ||
                          anchor.handleOutX != null ||
                          anchor.handleOutY != null;
                        return (
                          <div
                            key={rowKey}
                            data-testid={`trim-path-anchor-row-${idx}`}
                            className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
                          >
                            <span className="w-7 shrink-0 font-medium text-[var(--text-secondary)]">
                              P{idx + 1}
                            </span>
                            <label className="flex items-center gap-0.5 text-[var(--text-muted)]">
                              <span>X</span>
                              <input
                                type="number"
                                data-testid={`trim-path-anchor-x-${idx}`}
                                min={0}
                                max={100}
                                step={1}
                                value={Math.round(anchor.x * 100)}
                                onChange={(e) =>
                                  trimPathStoreActions.updateAnchor(selected.id, idx, {
                                    x: (Number(e.target.value) || 0) / 100,
                                  })
                                }
                                className="w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                              />
                            </label>
                            <label className="flex items-center gap-0.5 text-[var(--text-muted)]">
                              <span>Y</span>
                              <input
                                type="number"
                                data-testid={`trim-path-anchor-y-${idx}`}
                                min={0}
                                max={100}
                                step={1}
                                value={Math.round(anchor.y * 100)}
                                onChange={(e) =>
                                  trimPathStoreActions.updateAnchor(selected.id, idx, {
                                    y: (Number(e.target.value) || 0) / 100,
                                  })
                                }
                                className="w-11 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                              />
                            </label>
                            <button
                              type="button"
                              data-testid={`trim-path-anchor-curve-${idx}`}
                              onClick={() =>
                                trimPathStoreActions.toggleAnchorSmoothCurve(selected.id, idx)
                              }
                              className={`ml-auto rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                                isCurved
                                  ? "border-[var(--accent-focus)] bg-[var(--bg-surface)] font-medium text-[var(--accent-focus)]"
                                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                              }`}
                            >
                              {isCurved ? "曲線" : "角"}
                            </button>
                            {selected.anchors.length > 2 && (
                              <button
                                type="button"
                                data-testid={`trim-path-anchor-remove-${idx}`}
                                aria-label={`頂点 P${idx + 1} を削除`}
                                onClick={() => trimPathStoreActions.removeAnchor(selected.id, idx)}
                                className="text-[var(--text-muted)] hover:text-[var(--status-danger)]"
                              >
                                <Trash2 className="h-2.5 w-2.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 pt-1">
                      <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <span>線色</span>
                        <input
                          type="color"
                          data-testid="trim-path-stroke-color-input"
                          value={selected.strokeColorHex.slice(0, 7)}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(
                              selected.id,
                              (prev) => ({
                                ...prev,
                                strokeColorHex: e.target.value,
                              }),
                              "strokeColor",
                            )
                          }
                          className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                        />
                      </label>
                      <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <span>太さ</span>
                        <input
                          type="number"
                          data-testid="trim-path-stroke-width-input"
                          min={1}
                          max={80}
                          value={selected.strokeWidthPx}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(
                              selected.id,
                              (prev) => ({
                                ...prev,
                                strokeWidthPx: Math.max(1, Number(e.target.value) || 1),
                              }),
                              "strokeWidth",
                            )
                          }
                          className="w-12 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                        />
                      </label>
                      <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                        <input
                          type="checkbox"
                          data-testid="trim-path-dashed-checkbox"
                          checked={selected.dashed}
                          onChange={(e) =>
                            trimPathStoreActions.updateTrimPath(selected.id, (prev) => ({
                              ...prev,
                              dashed: e.target.checked,
                            }))
                          }
                        />
                        <span>破線</span>
                      </label>
                    </div>
                  </div>

                  {/* Tip-Following Marker Controls */}
                  <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                    <div className="text-[10px] font-semibold text-[var(--text-primary)]">
                      先端追従印（アイコン・差し替え画像）
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                      {MARKER_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          data-testid={`trim-path-marker-kind-${opt.value}`}
                          onClick={() =>
                            trimPathStoreActions.updateMarker(selected.id, { kind: opt.value })
                          }
                          className={`rounded-[2px] border px-1 py-1 text-[10px] font-medium ${
                            selected.marker.kind === opt.value
                              ? "border-[var(--accent-focus)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {selected.marker.kind !== "none" && (
                      <>
                        <div className="grid grid-cols-2 gap-1.5">
                          <label className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                            <span>サイズ (px)</span>
                            <input
                              type="number"
                              data-testid="trim-path-marker-size-input"
                              min={4}
                              max={256}
                              value={selected.marker.sizePx}
                              onChange={(e) =>
                                trimPathStoreActions.updateMarker(selected.id, {
                                  sizePx: Math.max(4, Number(e.target.value) || 4),
                                })
                              }
                              className="w-14 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums"
                            />
                          </label>
                          {selected.marker.kind !== "image" && (
                            <label className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
                              <span>印の色</span>
                              <input
                                type="color"
                                data-testid="trim-path-marker-color-input"
                                value={selected.marker.colorHex.slice(0, 7)}
                                onChange={(e) =>
                                  trimPathStoreActions.updateMarker(selected.id, {
                                    colorHex: e.target.value,
                                  })
                                }
                                className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0"
                              />
                            </label>
                          )}
                        </div>

                        {selected.marker.kind === "image" && (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                data-testid="trim-path-marker-image-path-input"
                                placeholder="画像パス（例: /path/to/icon.png）"
                                value={selected.marker.imagePath ?? ""}
                                onChange={(e) =>
                                  trimPathStoreActions.updateMarker(selected.id, {
                                    imagePath: e.target.value,
                                  })
                                }
                                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px] text-[var(--text-primary)]"
                              />
                              <button
                                type="button"
                                data-testid="trim-path-marker-image-pick-btn"
                                onClick={() => fileInputRef.current?.click()}
                                className="flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                              >
                                <ImageIcon className="h-3 w-3" />
                                <span>選択</span>
                              </button>
                              <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                                onChange={handleMarkerImageFile}
                                className="hidden"
                              />
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[10px] text-[var(--text-secondary)]">
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              data-testid="trim-path-orient-checkbox"
                              checked={selected.marker.orientToPath}
                              onChange={(e) =>
                                trimPathStoreActions.updateMarker(selected.id, {
                                  orientToPath: e.target.checked,
                                })
                              }
                            />
                            <span>接線向き追従（進行方向へ回転）</span>
                          </label>
                          <label className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              data-testid="trim-path-visible-start-checkbox"
                              checked={selected.marker.visibleAtStart}
                              onChange={(e) =>
                                trimPathStoreActions.updateMarker(selected.id, {
                                  visibleAtStart: e.target.checked,
                                })
                              }
                            />
                            <span>始点から表示</span>
                          </label>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 自作経路演出レシピ＋JSON 共有 */}
          <section
            data-testid="trim-path-recipes-section"
            aria-label="自作経路演出レシピ"
            className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <button
              type="button"
              aria-expanded={recipesOpen}
              data-testid="trim-path-recipes-toggle"
              onClick={() => setRecipesOpen((v) => !v)}
              className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex min-w-0 items-center gap-1">
                {recipesOpen ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                )}
                <span className="truncate">自作経路演出レシピ</span>
                <span
                  data-testid="trim-path-recipes-count"
                  className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] font-mono tabular-nums text-[var(--text-secondary)]"
                >
                  {recipeState.recipes.length}
                </span>
              </span>
              {favoriteCount > 0 && (
                <span className="flex shrink-0 items-center gap-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-amber-fg)]">
                  <Star className="h-2.5 w-2.5 fill-current" />
                  {favoriteCount}
                </span>
              )}
            </button>

            {recipesOpen && (
              <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-2">
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={recipeName}
                    onChange={(e) => setRecipeName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !isImeComposingKeyEvent(e)) {
                        e.preventDefault();
                        handleSaveRecipe();
                      }
                    }}
                    placeholder="レシピ名（例：旅番組・赤破線＋飛行機）"
                    aria-label="保存するレシピ名"
                    data-testid="trim-path-recipe-name"
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!selected}
                    data-testid="trim-path-recipe-save"
                    onClick={handleSaveRecipe}
                    className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${TP_DISABLED_BTN_CLASS}`}
                  >
                    <Save className="h-3 w-3 shrink-0" />
                    <span>保存</span>
                  </button>
                </div>
                <input
                  type="text"
                  value={recipeMemo}
                  onChange={(e) => setRecipeMemo(e.target.value)}
                  placeholder="演出メモ（任意：都市間移動・強調線など）"
                  aria-label="レシピの演出メモ"
                  data-testid="trim-path-recipe-memo"
                  className="h-[20px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
                <div className="flex items-center gap-1">
                  <label className="flex h-[20px] min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5">
                    <Search className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
                    <input
                      type="search"
                      value={recipeQuery}
                      onChange={(e) => setRecipeQuery(e.target.value)}
                      placeholder="レシピ検索"
                      aria-label="自作レシピを検索"
                      data-testid="trim-path-recipe-search"
                      className="min-w-0 flex-1 border border-transparent bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                  </label>
                  <button
                    type="button"
                    aria-pressed={favoritesOnly}
                    aria-label="お気に入りだけ表示"
                    data-testid="trim-path-fav-filter"
                    onClick={() => setFavoritesOnly((v) => !v)}
                    className={`flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${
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
                    data-testid="trim-path-recipes-empty"
                    className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
                  >
                    {recipeState.recipes.length === 0
                      ? "保存済みの自作レシピはありません。"
                      : "条件に一致するレシピがありません。"}
                  </div>
                ) : (
                  <div
                    data-testid="trim-path-recipes-list"
                    className="max-h-40 space-y-1 overflow-y-auto pr-0.5"
                  >
                    {visibleRecipes.map((recipe) => {
                      const isFav = favoriteSet.has(recipe.id);
                      return (
                        <div
                          key={recipe.id}
                          data-testid="trim-path-recipe-item"
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex min-w-0 items-center gap-1">
                              <button
                                type="button"
                                aria-label={`${recipe.name} のお気に入り切替`}
                                aria-pressed={isFav}
                                data-testid="trim-path-recipe-fav-btn"
                                onClick={() =>
                                  persistRecipes(toggleTrimPathFavorite(recipeState, recipe.id))
                                }
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent hover:bg-[var(--bg-hover)] ${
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
                                disabled={!selected}
                                data-testid="trim-path-recipe-apply"
                                onClick={() => handleApplyRecipeToSelected(recipe)}
                                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${TP_DISABLED_BTN_CLASS}`}
                              >
                                反映
                              </button>
                              <button
                                type="button"
                                data-testid="trim-path-recipe-add"
                                onClick={() => handleApplyRecipeAsNew(recipe)}
                                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${TP_DISABLED_BTN_CLASS}`}
                              >
                                新規
                              </button>
                              <button
                                type="button"
                                aria-label={`${recipe.name} を削除`}
                                data-testid="trim-path-recipe-delete"
                                onClick={() => handleDeleteRecipe(recipe)}
                                className="rounded-[2px] border border-transparent p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)]"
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

                {/* JSON 共有 */}
                <div className="border-t border-[var(--border-subtle)] pt-1">
                  <button
                    type="button"
                    aria-expanded={shareOpen}
                    data-testid="trim-path-json-toggle"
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
                      data-testid="trim-path-json-drawer"
                      className="mt-1 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                    >
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          disabled={recipeState.recipes.length === 0}
                          data-testid="trim-path-json-export"
                          onClick={() => {
                            void handleExportJson();
                          }}
                          className={`${TP_TOOL_BTN_CLASS} justify-center`}
                        >
                          <Copy className="h-3 w-3 shrink-0" />
                          <span>JSON 書出</span>
                        </button>
                        <button
                          type="button"
                          disabled={recipeState.recipes.length === 0}
                          data-testid="trim-path-json-download"
                          onClick={handleDownloadJson}
                          className={`${TP_TOOL_BTN_CLASS} justify-center`}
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
                            onChange={(e) =>
                              setDuplicateMode(e.target.value as TrimPathDuplicateMode)
                            }
                            aria-label="重複レシピの取り込み方法"
                            data-testid="trim-path-json-duplicate-mode"
                            className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none"
                          >
                            <option value="skip">スキップ</option>
                            <option value="rename">別名追加</option>
                            <option value="overwrite">上書き</option>
                          </select>
                        </label>
                        <input
                          ref={jsonFileInputRef}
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
                          data-testid="trim-path-json-file-btn"
                          onClick={() => jsonFileInputRef.current?.click()}
                          className={`${TP_TOOL_BTN_CLASS} shrink-0`}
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
                        data-testid="trim-path-json-textarea"
                        className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={jsonText.trim().length === 0}
                        data-testid="trim-path-json-import"
                        onClick={() => handleImportJson(jsonText)}
                        className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${TP_DISABLED_BTN_CLASS}`}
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
        </div>
      )}
    </section>
  );
}
