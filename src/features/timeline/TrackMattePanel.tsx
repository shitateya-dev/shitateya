import {
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Layers2,
  Maximize2,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type { TimelineClipDto_Serialize } from "../../generated/bindings";
import {
  addCustomTrackMatteRecipe,
  buildTrackMatteCsvReport,
  buildTrackMatteJsonPack,
  buildTrackMatteMarkdownReport,
  clampFeatherPx,
  compareTrackMatteSnapshots,
  createEmptyInlineHistory,
  deleteCustomTrackMatteRecipe,
  filterTrackMatteRecipes,
  importTrackMatteJsonPack,
  loadTrackMatteInlineRecipes,
  MAX_TRACK_MATTE_INLINE_HISTORY,
  recordInlineHistory,
  redoInlineHistory,
  saveTrackMatteInlineRecipes,
  type TrackMatteImportPolicy,
  type TrackMatteInlineRecipe,
  type TrackMatteInlineSnapshot,
  type TrackMatteInlineSummaryRow,
  type TrackMatteShareFormat,
  toggleStarTrackMatteRecipe,
  undoInlineHistory,
} from "./trackMatteInlinePresetStore";
import {
  collectTrackMatteVideoClipEntries,
  findTrackMatteModeMeta,
  isTrackMatteActive,
  MAX_TRACK_MATTE_FEATHER_PX,
  TRACK_MATTE_MODE_CATALOG,
  type TrackMatteMode,
} from "./trackMatteMath";
import { trackMatteStoreActions, useTrackMatteState } from "./trackMatteStore";

export interface TrackMattePanelProps {
  studio: StudioStateController;
  selectedClip: TimelineClipDto_Serialize | null;
}

type NoticeTone = "success" | "error";

export function TrackMattePanel({ studio, selectedClip }: TrackMattePanelProps) {
  const [open, setOpen] = useState(true);
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipes, setRecipes] = useState<TrackMatteInlineRecipe[]>(() =>
    loadTrackMatteInlineRecipes(),
  );
  const [recipeSearch, setRecipeSearch] = useState("");
  const [draftName, setDraftName] = useState("");
  const [draftMemo, setDraftMemo] = useState("");
  const [draftMode, setDraftMode] = useState<TrackMatteMode>("alpha");
  const [draftFeatherPx, setDraftFeatherPx] = useState(0);
  const [draftHideSource, setDraftHideSource] = useState(true);

  const [history, setHistory] = useState(createEmptyInlineHistory);
  const [planA, setPlanA] = useState<TrackMatteInlineSnapshot | null>(null);
  const [planB, setPlanB] = useState<TrackMatteInlineSnapshot | null>(null);

  const [shareFormat, setShareFormat] = useState<TrackMatteShareFormat>("markdown");
  const [importPolicy, setImportPolicy] = useState<TrackMatteImportPolicy>("skip");
  const [importText, setImportText] = useState("");
  const [notice, setNotice] = useState<{ text: string; tone: NoticeTone } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const matteState = useTrackMatteState();
  const timeline = studio.timeline;

  const videoEntries = useMemo(() => collectTrackMatteVideoClipEntries(timeline), [timeline]);

  const activeEntry = useMemo(() => {
    if (selectedClip && videoEntries.some((e) => e.clip.id === selectedClip.id)) {
      return videoEntries.find((e) => e.clip.id === selectedClip.id) ?? null;
    }
    return videoEntries[0] ?? null;
  }, [selectedClip, videoEntries]);

  const activeSpec = activeEntry ? (matteState.clipMattes[activeEntry.clip.id] ?? null) : null;
  const isActive = isTrackMatteActive(activeSpec);
  const activeModeMeta = activeSpec ? findTrackMatteModeMeta(activeSpec.mode) : null;
  const matteSourceEntry = activeSpec
    ? (videoEntries.find((e) => e.clip.id === activeSpec.matteClipId) ?? null)
    : null;

  const activeCount = useMemo(
    () => Object.values(matteState.clipMattes).filter((spec) => isTrackMatteActive(spec)).length,
    [matteState.clipMattes],
  );

  const currentSnapshot: TrackMatteInlineSnapshot = useMemo(
    () => ({
      mode: activeSpec?.mode ?? matteState.demoMode,
      featherPx: clampFeatherPx(activeSpec?.featherPx ?? matteState.demoFeatherPx),
      hideMatteSource: activeSpec?.hideMatteSource ?? matteState.demoHideMatteSource,
      enabled: isActive,
      activeCount,
    }),
    [
      activeCount,
      activeSpec,
      isActive,
      matteState.demoFeatherPx,
      matteState.demoHideMatteSource,
      matteState.demoMode,
    ],
  );

  const summaryRows = useMemo<TrackMatteInlineSummaryRow[]>(() => {
    const rows: TrackMatteInlineSummaryRow[] = [];
    for (const [clipId, spec] of Object.entries(matteState.clipMattes)) {
      const clipEntry = videoEntries.find((e) => e.clip.id === clipId);
      const srcEntry = videoEntries.find((e) => e.clip.id === spec.matteClipId);
      rows.push({
        clipLabel: clipEntry?.displayName ?? "映像クリップ",
        matteSourceLabel: srcEntry?.displayName ?? "型素材",
        mode: spec.mode,
        featherPx: clampFeatherPx(spec.featherPx),
        hideMatteSource: spec.hideMatteSource,
        enabled: isTrackMatteActive(spec),
      });
    }
    return rows;
  }, [matteState.clipMattes, videoEntries]);

  const filteredRecipes = useMemo(
    () => filterTrackMatteRecipes(recipes, recipeSearch),
    [recipeSearch, recipes],
  );

  const customRecipeCount = useMemo(() => recipes.filter((r) => !r.isBuiltIn).length, [recipes]);

  const diff = useMemo(() => compareTrackMatteSnapshots(planA, planB), [planA, planB]);

  const markdownPreview = useMemo(
    () => buildTrackMatteMarkdownReport({ rows: summaryRows, recipes }),
    [recipes, summaryRows],
  );
  const csvPreview = useMemo(
    () => buildTrackMatteCsvReport({ rows: summaryRows, recipes }),
    [recipes, summaryRows],
  );
  const jsonPackResult = useMemo(() => buildTrackMatteJsonPack({ recipes }), [recipes]);

  const sharePreviewText =
    shareFormat === "markdown"
      ? markdownPreview
      : shareFormat === "csv"
        ? csvPreview
        : jsonPackResult.text;

  const badgeText = isActive
    ? (activeModeMeta?.shortLabel ?? "適用中")
    : activeCount > 0
      ? `${activeCount} 件適用`
      : "なし";

  const applySnapshot = (next: TrackMatteInlineSnapshot, pushHistory: boolean) => {
    const prev = currentSnapshot;
    if (activeEntry && activeSpec) {
      trackMatteStoreActions.setClipTrackMatte(
        activeEntry.clip.id,
        {
          ...activeSpec,
          mode: next.mode,
          featherPx: clampFeatherPx(next.featherPx),
          hideMatteSource: next.hideMatteSource,
          enabled: next.enabled ? true : activeSpec.enabled,
        },
        timeline,
      );
    } else {
      trackMatteStoreActions.updateDemoSettings({
        mode: next.mode,
        featherPx: clampFeatherPx(next.featherPx),
        hideMatteSource: next.hideMatteSource,
      });
    }
    if (pushHistory) {
      setHistory((h) => recordInlineHistory(h, prev, next));
    }
  };

  const handleQuickMode = (mode: TrackMatteMode) => {
    if (!activeEntry || !activeSpec) return;
    applySnapshot(
      {
        ...currentSnapshot,
        mode,
        enabled: true,
      },
      true,
    );
  };

  const handleClearActive = () => {
    if (!activeEntry || !activeSpec) return;
    const prev = currentSnapshot;
    trackMatteStoreActions.setClipTrackMatte(activeEntry.clip.id, null, timeline);
    setHistory((h) =>
      recordInlineHistory(h, prev, {
        ...prev,
        enabled: false,
        activeCount: Math.max(0, prev.activeCount - 1),
      }),
    );
  };

  const handleUndo = () => {
    const { history: nextHistory, target } = undoInlineHistory(history, currentSnapshot);
    if (!target) return;
    setHistory(nextHistory);
    applySnapshot(target, false);
    setNotice({ text: "型抜き設定を 1 手戻しました。", tone: "success" });
  };

  const handleRedo = () => {
    const { history: nextHistory, target } = redoInlineHistory(history, currentSnapshot);
    if (!target) return;
    setHistory(nextHistory);
    applySnapshot(target, false);
    setNotice({ text: "型抜き設定を 1 手進めました。", tone: "success" });
  };

  const handleSaveRecipe = () => {
    const res = addCustomTrackMatteRecipe(recipes, {
      name: draftName,
      mode: draftMode,
      featherPx: draftFeatherPx,
      hideMatteSource: draftHideSource,
      memo: draftMemo,
    });
    if (!res.ok) {
      setNotice({ text: res.error ?? "レシピの保存に失敗しました。", tone: "error" });
      return;
    }
    setRecipes(res.recipes);
    saveTrackMatteInlineRecipes(res.recipes);
    setDraftName("");
    setDraftMemo("");
    setNotice({ text: `「${res.recipe?.name ?? "レシピ"}」を保存しました。`, tone: "success" });
  };

  const handleApplyRecipe = (recipe: TrackMatteInlineRecipe) => {
    setDraftMode(recipe.mode);
    setDraftFeatherPx(recipe.featherPx);
    setDraftHideSource(recipe.hideMatteSource);
    applySnapshot(
      {
        mode: recipe.mode,
        featherPx: recipe.featherPx,
        hideMatteSource: recipe.hideMatteSource,
        enabled: activeSpec ? true : isActive,
        activeCount,
      },
      true,
    );
    setNotice({ text: `「${recipe.name}」を適用しました。`, tone: "success" });
  };

  const handleToggleStar = (recipeId: string) => {
    const next = toggleStarTrackMatteRecipe(recipes, recipeId);
    setRecipes(next);
    saveTrackMatteInlineRecipes(next);
  };

  const handleDeleteRecipe = (recipeId: string) => {
    const res = deleteCustomTrackMatteRecipe(recipes, recipeId);
    if (!res.ok) {
      setNotice({ text: res.error ?? "削除できませんでした。", tone: "error" });
      return;
    }
    setRecipes(res.recipes);
    saveTrackMatteInlineRecipes(res.recipes);
    setNotice({ text: "独自レシピを削除しました。", tone: "success" });
  };

  const handleCopyShare = async () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setNotice({ text: jsonPackResult.error ?? "書き出せません。", tone: "error" });
      return;
    }
    try {
      await navigator.clipboard.writeText(sharePreviewText);
      setNotice({ text: "共有テキストをコピーしました。", tone: "success" });
    } catch {
      setNotice({ text: "コピーに失敗しました。プレビューから選択してください。", tone: "error" });
    }
  };

  const handleDownloadShare = () => {
    if (shareFormat === "json" && !jsonPackResult.ok) {
      setNotice({ text: jsonPackResult.error ?? "書き出せません。", tone: "error" });
      return;
    }
    const ext = shareFormat === "markdown" ? "md" : shareFormat;
    const mime =
      shareFormat === "csv"
        ? "text/csv;charset=utf-8"
        : shareFormat === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8";
    const blob = new Blob([sharePreviewText], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `track-matte-spec.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice({ text: `track-matte-spec.${ext} を書き出しました。`, tone: "success" });
  };

  const handleImportJson = () => {
    const res = importTrackMatteJsonPack(importText, recipes, importPolicy);
    if (!res.ok) {
      setNotice({ text: res.message, tone: "error" });
      return;
    }
    setRecipes(res.recipes);
    saveTrackMatteInlineRecipes(res.recipes);
    setImportText("");
    setNotice({ text: res.message, tone: "success" });
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text();
    const res = importTrackMatteJsonPack(text, recipes, importPolicy);
    if (!res.ok) {
      setNotice({ text: res.message, tone: "error" });
      return;
    }
    setRecipes(res.recipes);
    saveTrackMatteInlineRecipes(res.recipes);
    setNotice({ text: res.message, tone: "success" });
  };

  return (
    <section data-testid="pro-track-matte-section">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
      >
        <span className="flex min-w-0 items-center gap-1">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
          )}
          <Layers2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate">トラックマット（型抜き・反転）</span>
        </span>
        <span
          data-testid="track-matte-status-badge"
          className={`shrink-0 rounded-[2px] px-1.5 py-0.5 text-[10px] font-medium ${
            isActive || activeCount > 0
              ? "border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              : "border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
          }`}
        >
          {badgeText}
        </span>
      </button>

      {open && (
        <div className="space-y-2 bg-[var(--bg-panel)] px-2.5 py-2 text-[11px]">
          <p className="text-[10.5px] leading-relaxed text-[var(--text-secondary)]">
            動く文字や図形を型にして、内側または外側だけに別映像を表示します。形と映像は独立して差し替えできます。
          </p>

          {activeEntry && isActive && activeSpec && (
            <div className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
              <div className="flex items-center justify-between gap-2 text-[10.5px]">
                <span className="truncate font-semibold text-[var(--text-primary)]">
                  {activeEntry.displayName}
                </span>
                <button
                  type="button"
                  data-testid="track-matte-panel-clear-btn"
                  onClick={handleClearActive}
                  className="flex shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>解除</span>
                </button>
              </div>
              <div className="truncate text-[10px] text-[var(--text-secondary)]">
                型にする素材: {matteSourceEntry ? matteSourceEntry.displayName : "未選択"}
              </div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="track-matte-quick-alpha"
                  onClick={() => handleQuickMode("alpha")}
                  className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    activeSpec.mode === "alpha"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  内側のみ（通常）
                </button>
                <button
                  type="button"
                  data-testid="track-matte-quick-alpha-inv"
                  onClick={() => handleQuickMode("alpha_inverted")}
                  className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium transition-colors ${
                    activeSpec.mode === "alpha_inverted"
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  外側のみ（反転）
                </button>
              </div>
            </div>
          )}

          {/* 履歴・2案比較・ドロワー切替バー（狭幅2行構成） */}
          <div
            data-testid="track-matte-inline-ops-toolbar"
            className="space-y-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="track-matte-undo-btn"
                  disabled={history.past.length === 0}
                  onClick={handleUndo}
                  title="型抜き設定を1手戻す"
                  className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <Undo2 className="h-2.5 w-2.5" />
                  <span>戻す</span>
                </button>
                <button
                  type="button"
                  data-testid="track-matte-redo-btn"
                  disabled={history.future.length === 0}
                  onClick={handleRedo}
                  title="型抜き設定を1手進める"
                  className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  <Redo2 className="h-2.5 w-2.5" />
                  <span>進む</span>
                </button>
                <span
                  data-testid="track-matte-history-count"
                  className="text-[10px] text-[var(--text-secondary)]"
                >
                  履歴 {history.past.length}/{MAX_TRACK_MATTE_INLINE_HISTORY}
                </span>
              </div>
              <span
                data-testid="track-matte-diff-badge"
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                  diff.diffCount > 0
                    ? "border-[var(--accent-focus)] bg-[var(--bg-panel)] text-[var(--accent-focus)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                }`}
              >
                差分 {diff.diffCount}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="track-matte-record-a-btn"
                  onClick={() => {
                    setPlanA(currentSnapshot);
                    setNotice({ text: "案A に現在の設定を記録しました。", tone: "success" });
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  案A記録
                </button>
                <button
                  type="button"
                  data-testid="track-matte-apply-a-btn"
                  disabled={!planA}
                  onClick={() => {
                    if (!planA) return;
                    applySnapshot(planA, true);
                    setNotice({ text: "案A を適用しました。", tone: "success" });
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  案A
                </button>
                <button
                  type="button"
                  data-testid="track-matte-record-b-btn"
                  onClick={() => {
                    setPlanB(currentSnapshot);
                    setNotice({ text: "案B に現在の設定を記録しました。", tone: "success" });
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  案B記録
                </button>
                <button
                  type="button"
                  data-testid="track-matte-apply-b-btn"
                  disabled={!planB}
                  onClick={() => {
                    if (!planB) return;
                    applySnapshot(planB, true);
                    setNotice({ text: "案B を適用しました。", tone: "success" });
                  }}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
                >
                  案B
                </button>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="track-matte-recipes-toggle"
                  aria-expanded={recipesOpen}
                  onClick={() => setRecipesOpen((prev) => !prev)}
                  className={`flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                    recipesOpen
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <BookmarkPlus className="h-2.5 w-2.5" />
                  <span>レシピ({customRecipeCount})</span>
                </button>
                <button
                  type="button"
                  data-testid="track-matte-share-toggle"
                  aria-expanded={shareOpen}
                  onClick={() => setShareOpen((prev) => !prev)}
                  className={`flex items-center gap-0.5 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                    shareOpen
                      ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Share2 className="h-2.5 w-2.5" />
                  <span>共有</span>
                </button>
              </div>
            </div>
          </div>

          {notice && (
            <div
              data-testid="track-matte-inline-notice"
              className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                notice.tone === "success"
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              }`}
            >
              {notice.text}
            </div>
          )}

          {recipesOpen && (
            <div
              data-testid="track-matte-inline-recipes-drawer"
              className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
            >
              <div className="space-y-1.5">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1">
                  <select
                    aria-label="型抜き方式"
                    data-testid="track-matte-recipe-mode"
                    value={draftMode}
                    onChange={(e) => setDraftMode(e.target.value as TrackMatteMode)}
                    className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                  >
                    {TRACK_MATTE_MODE_CATALOG.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.shortLabel}
                      </option>
                    ))}
                  </select>
                  <label className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span>ぼかし</span>
                    <input
                      type="number"
                      aria-label="境界ぼかし"
                      data-testid="track-matte-recipe-feather"
                      min={0}
                      max={MAX_TRACK_MATTE_FEATHER_PX}
                      step={0.5}
                      value={draftFeatherPx}
                      onChange={(e) => setDraftFeatherPx(clampFeatherPx(Number(e.target.value)))}
                      className="w-[46px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-right text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                    />
                    <span>px</span>
                  </label>
                </div>

                <label className="flex items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    data-testid="track-matte-recipe-hide-src"
                    checked={draftHideSource}
                    onChange={(e) => setDraftHideSource(e.target.checked)}
                    className="accent-[var(--accent-focus)]"
                  />
                  <span>型素材を画面上で非表示にする</span>
                </label>

                <input
                  type="text"
                  data-testid="track-matte-recipe-name"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  placeholder="レシピ名（例: 題字ソフト抜き）"
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                />
                <div className="flex gap-1">
                  <input
                    type="text"
                    data-testid="track-matte-recipe-memo"
                    value={draftMemo}
                    onChange={(e) => setDraftMemo(e.target.value)}
                    placeholder="用途メモ（任意）"
                    className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                  <button
                    type="button"
                    data-testid="track-matte-recipe-save-btn"
                    onClick={handleSaveRecipe}
                    className="shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                  >
                    保存
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
                  <input
                    type="text"
                    data-testid="track-matte-recipe-search"
                    value={recipeSearch}
                    onChange={(e) => setRecipeSearch(e.target.value)}
                    placeholder="名前・メモ・方式で検索"
                    className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] py-1 pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                  />
                </div>
                <span
                  data-testid="track-matte-recipe-count"
                  className="shrink-0 text-[10px] text-[var(--text-secondary)]"
                >
                  表示 {filteredRecipes.length}/{recipes.length}
                </span>
              </div>

              <div className="max-h-[168px] space-y-1 overflow-y-auto pr-0.5">
                {filteredRecipes.map((recipe) => {
                  const meta = findTrackMatteModeMeta(recipe.mode);
                  return (
                    <div
                      key={recipe.id}
                      data-testid="track-matte-recipe-item"
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            type="button"
                            aria-label={`${recipe.name} をお気に入り${recipe.starred ? "解除" : "登録"}`}
                            onClick={() => handleToggleStar(recipe.id)}
                            className="shrink-0 text-[var(--text-secondary)] hover:text-[var(--tone-amber-fg)]"
                          >
                            <Star
                              className={`h-3 w-3 ${recipe.starred ? "fill-current text-[var(--tone-amber-fg)]" : ""}`}
                            />
                          </button>
                          {recipe.isBuiltIn && (
                            <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                              既定
                            </span>
                          )}
                          <span className="truncate text-[10px] font-semibold text-[var(--text-primary)]">
                            {recipe.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleApplyRecipe(recipe)}
                            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            適用
                          </button>
                          {!recipe.isBuiltIn && (
                            <button
                              type="button"
                              aria-label={`${recipe.name} を削除`}
                              onClick={() => handleDeleteRecipe(recipe.id)}
                              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] p-0.5 text-[var(--btn-danger-fg)] enabled:hover:brightness-110"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="mt-0.5 truncate text-[10px] text-[var(--text-secondary)]">
                        {meta.shortLabel} · {recipe.featherPx.toFixed(1)}px
                        {recipe.memo ? ` · ${recipe.memo}` : ""}
                      </div>
                    </div>
                  );
                })}
                {filteredRecipes.length === 0 && (
                  <div className="py-2 text-center text-[10px] text-[var(--text-secondary)]">
                    該当する型抜きレシピはありません
                  </div>
                )}
              </div>
            </div>
          )}

          {shareOpen && (
            <div
              data-testid="track-matte-inline-share-drawer"
              className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <div className="flex items-center gap-1">
                  {(["markdown", "csv", "json"] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      data-testid={`track-matte-share-tab-${fmt}`}
                      onClick={() => setShareFormat(fmt)}
                      className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        shareFormat === fmt
                          ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {fmt === "markdown" ? "Markdown" : fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="track-matte-share-copy-btn"
                    onClick={handleCopyShare}
                    className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    data-testid="track-matte-share-download-btn"
                    onClick={handleDownloadShare}
                    className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5" />
                    <span>書出</span>
                  </button>
                </div>
              </div>

              {shareFormat === "json" && !jsonPackResult.ok ? (
                <div
                  data-testid="track-matte-share-zero-guard"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1.5 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {jsonPackResult.error}
                </div>
              ) : (
                <textarea
                  readOnly
                  aria-label="型抜き仕様表プレビュー"
                  data-testid="track-matte-share-preview"
                  rows={4}
                  value={sharePreviewText}
                  className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-[1.35] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                />
              )}

              <div className="space-y-1.5 border-t border-[var(--border-default)] pt-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                    <span>重複時の扱い:</span>
                    <select
                      data-testid="track-matte-import-policy"
                      value={importPolicy}
                      onChange={(e) => setImportPolicy(e.target.value as TrackMatteImportPolicy)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    >
                      <option value="skip">スキップ</option>
                      <option value="overwrite">上書き</option>
                      <option value="rename">別名保存</option>
                    </select>
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={handleImportFile}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Upload className="h-2.5 w-2.5" />
                      <span>読込</span>
                    </button>
                    <button
                      type="button"
                      data-testid="track-matte-import-btn"
                      onClick={handleImportJson}
                      className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110"
                    >
                      取り込み
                    </button>
                  </div>
                </div>
                <textarea
                  aria-label="取り込むJSONレシピパック"
                  data-testid="track-matte-import-textarea"
                  rows={2}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder="取り込む JSON レシピパックを貼り付け"
                  className="w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-[1.35] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                />
              </div>
            </div>
          )}

          <button
            type="button"
            data-testid="track-matte-open-studio-btn"
            onClick={() => trackMatteStoreActions.openStudioModal(activeEntry?.clip.id ?? null)}
            className="flex w-full items-center justify-center gap-1.5 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--accent-on-solid)] transition-all enabled:hover:brightness-110 disabled:cursor-not-allowed"
          >
            <Maximize2 className="h-3.5 w-3.5" />
            <span>広画面でトラックマットスタジオを開く</span>
          </button>
        </div>
      )}
    </section>
  );
}
