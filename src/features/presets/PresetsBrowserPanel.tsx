import {
  Check,
  Copy,
  Download,
  GripVertical,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, type DragEvent, useMemo, useRef, useState } from "react";
import {
  clearActiveTimelineDragSession,
  inferTransitionStyleFromCreativePreset,
  writePresetDragPayload,
} from "../timeline/timelineDirectDnd";
import {
  buildBezierCurveSvgPath,
  type CubicBezierCurve,
  createBezierSvgLayout,
} from "./bezierMath";
import {
  type CreativePreset,
  evaluatePresetWorkspaceCompatibility,
  filterPresets,
  formatCategoryLabel,
  matchesPresetTab,
  PRESET_BROWSER_TABS,
  type PresetBrowserTabId,
  type PresetWorkspaceMode,
} from "./presetCatalog";
import { listAllPresetsFromState, presetStoreActions, usePresetLibraryState } from "./presetStore";
import {
  exportPresetsCsv,
  exportPresetsJson,
  exportPresetsMarkdown,
  formatPresetImportSummary,
  loadPresetFavoriteNames,
  loadPresetNotesByName,
  loadSavedPresetPacks,
  PRESET_SORT_OPTIONS,
  type PresetExportFormat,
  type PresetImportConflictPolicy,
  type PresetSavedPackSnapshot,
  type PresetSortMode,
  planPresetCatalogImport,
  savePresetFavoriteNames,
  savePresetNotesByName,
  saveSavedPresetPacks,
  sortPresetsFavoritesFirst,
} from "./presetsBrowserStore";
import { SceneCompositionPresetsPanel } from "./SceneCompositionPresetsPanel";

export type PresetBrowserScope = "single" | "scene";

export interface PresetsBrowserPanelProps {
  activeStudioMode?: PresetWorkspaceMode;
  initialScope?: PresetBrowserScope;
  onScopeChange?: (scope: PresetBrowserScope) => void;
  onSelectPreset?: (preset: CreativePreset) => void;
  onApplyPreset?: (preset: CreativePreset) => void | Promise<void>;
  className?: string;
}

function MiniCurvePreview({ curve }: { curve: CubicBezierCurve }) {
  const layout = useMemo(() => {
    const base = createBezierSvgLayout(curve, 36, 22);
    return {
      ...base,
      padLeft: 3,
      padRight: 3,
      padTop: 3,
      padBottom: 3,
    };
  }, [curve]);
  const path = useMemo(() => buildBezierCurveSvgPath(curve, layout, 18), [curve, layout]);

  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      aria-hidden="true"
      className="h-[22px] w-[36px] shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--meter-well-bg)]"
    >
      <path d={path} fill="none" stroke="#9aa0ad" strokeWidth="1.5" />
    </svg>
  );
}

export function PresetsBrowserPanel({
  activeStudioMode,
  initialScope = "single",
  onScopeChange,
  onSelectPreset,
  onApplyPreset,
  className = "",
}: PresetsBrowserPanelProps) {
  const storeState = usePresetLibraryState();
  const [scope, setScope] = useState<PresetBrowserScope>(initialScope);
  const [applicableOnly, setApplicableOnly] = useState(false);
  const [draggingPresetId, setDraggingPresetId] = useState<string | null>(null);
  const [favoriteNames, setFavoriteNames] = useState<string[]>(() => loadPresetFavoriteNames());
  const [notesByName, setNotesByName] = useState<Record<string, string>>(() =>
    loadPresetNotesByName(),
  );
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sortMode, setSortMode] = useState<PresetSortMode>("recommended");
  const [shareOpen, setShareOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<PresetExportFormat>("markdown");
  const [copiedExport, setCopiedExport] = useState(false);
  const [importPolicy, setImportPolicy] = useState<PresetImportConflictPolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [savedPacks, setSavedPacks] = useState<PresetSavedPackSnapshot[]>(() =>
    loadSavedPresetPacks(),
  );
  const [shareFeedback, setShareFeedback] = useState<{
    readonly tone: "ok" | "error";
    readonly text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const allPresets = useMemo(() => listAllPresetsFromState(storeState), [storeState]);
  const favoriteSet = useMemo(() => new Set(favoriteNames), [favoriteNames]);

  const handleScopeChange = (next: PresetBrowserScope) => {
    setScope(next);
    onScopeChange?.(next);
  };

  const tabCounts = useMemo(() => {
    const counts: Record<PresetBrowserTabId, number> = {
      all: allPresets.length,
      transition: 0,
      animation: 0,
      effect_look: 0,
      crop_mask: 0,
      subtitle_style: 0,
      audio_mix: 0,
      my_macros: 0,
    };
    for (const preset of allPresets) {
      for (const tab of PRESET_BROWSER_TABS) {
        if (tab.id !== "all" && matchesPresetTab(preset, tab.id)) {
          counts[tab.id] += 1;
        }
      }
    }
    return counts;
  }, [allPresets]);

  const filteredPresets = useMemo(() => {
    const base = filterPresets(allPresets, {
      tab: storeState.activeTab,
      text: storeState.searchText,
    });
    const compatFiltered =
      !applicableOnly || !activeStudioMode || activeStudioMode === "timeline"
        ? base
        : base.filter(
            (preset) => evaluatePresetWorkspaceCompatibility(preset, activeStudioMode).applicable,
          );
    const favFiltered = favoritesOnly
      ? compatFiltered.filter((preset) => favoriteSet.has(preset.name))
      : compatFiltered;
    return sortPresetsFavoritesFirst(favFiltered, favoriteSet, sortMode);
  }, [
    activeStudioMode,
    allPresets,
    applicableOnly,
    favoriteSet,
    favoritesOnly,
    sortMode,
    storeState.activeTab,
    storeState.searchText,
  ]);

  const exportText = useMemo(() => {
    if (exportFormat === "csv") {
      return exportPresetsCsv(filteredPresets, favoriteSet, notesByName);
    }
    if (exportFormat === "json") {
      return exportPresetsJson(filteredPresets, favoriteSet, notesByName);
    }
    return exportPresetsMarkdown(filteredPresets, favoriteSet, notesByName);
  }, [exportFormat, favoriteSet, filteredPresets, notesByName]);

  const hasActiveFilters =
    storeState.searchText.trim().length > 0 ||
    storeState.activeTab !== "all" ||
    favoritesOnly ||
    applicableOnly;

  const handleToggleFavorite = (presetName: string) => {
    setFavoriteNames((prev) => {
      const next = prev.includes(presetName)
        ? prev.filter((name) => name !== presetName)
        : [...prev, presetName];
      savePresetFavoriteNames(next);
      return next;
    });
  };

  const handleClearFilters = () => {
    presetStoreActions.setSearchText("");
    presetStoreActions.setActiveTab("all");
    setFavoritesOnly(false);
    setApplicableOnly(false);
  };

  const handleCopyExport = async () => {
    try {
      await navigator.clipboard.writeText(exportText);
      setCopiedExport(true);
      setShareFeedback({
        tone: "ok",
        text: `${
          exportFormat === "csv"
            ? "CSV（UTF-8 BOM）"
            : exportFormat === "json"
              ? "共有用 JSON"
              : "Markdown カタログ"
        }をコピーしました。`,
      });
      window.setTimeout(() => setCopiedExport(false), 1600);
    } catch {
      setCopiedExport(false);
    }
  };

  const handleDownloadExport = () => {
    const ext = exportFormat === "csv" ? "csv" : exportFormat === "json" ? "json" : "md";
    const mime =
      exportFormat === "csv"
        ? "text/csv;charset=utf-8"
        : exportFormat === "json"
          ? "application/json;charset=utf-8"
          : "text/markdown;charset=utf-8";
    try {
      const blob = new Blob([exportText], { type: mime });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `preset-catalog.${ext}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      // Download may be blocked in headless environments.
    }
    setShareFeedback({ tone: "ok", text: `${ext.toUpperCase()} ファイルを保存しました。` });
  };

  const applyImportText = (rawJson: string) => {
    const res = planPresetCatalogImport(
      rawJson,
      allPresets,
      favoriteNames,
      notesByName,
      savedPacks,
      importPolicy,
    );
    if (!res.ok) {
      setShareFeedback({ tone: "error", text: res.error });
      return;
    }
    setFavoriteNames(res.nextFavoriteNames);
    setNotesByName(res.nextNotesByName);
    setSavedPacks(res.savedPacks);
    savePresetFavoriteNames(res.nextFavoriteNames);
    savePresetNotesByName(res.nextNotesByName);
    saveSavedPresetPacks(res.savedPacks);
    setShareFeedback({ tone: "ok", text: formatPresetImportSummary(res.stats) });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setImportJsonText(text);
      applyImportText(text);
    } catch {
      setShareFeedback({ tone: "error", text: "ファイルの読み込みに失敗しました。" });
    }
  };

  const handleDeleteSavedPack = (titleJa: string) => {
    const next = savedPacks.filter((pack) => pack.titleJa !== titleJa);
    setSavedPacks(next);
    saveSavedPresetPacks(next);
    setShareFeedback({ tone: "ok", text: `カタログ案「${titleJa}」を削除しました。` });
  };

  const workspaceBannerMessage =
    activeStudioMode === "audio"
      ? "Audio 画面では「音響」プリセットのみ直接適用できます（動画切替などはタイムライン画面で適用できます）。"
      : activeStudioMode === "scene3d"
        ? "3D 画面では動画・写真プリセットの直接適用は対象外です（調整・独自マクロ保存は可能です）。"
        : activeStudioMode === "photo"
          ? "Photo 画面では色調・エフェクト・切り抜きが適用できます（動画切替・字幕・音響はタイムライン画面で適用）。"
          : null;

  const handleSelect = (preset: CreativePreset) => {
    presetStoreActions.selectPreset(preset.id);
    onSelectPreset?.(preset);
  };

  const handleApply = (preset: CreativePreset) => {
    const compat = evaluatePresetWorkspaceCompatibility(preset, activeStudioMode);
    if (!compat.applicable) return;
    presetStoreActions.selectPreset(preset.id);
    presetStoreActions.applyPreset(preset, onApplyPreset);
  };

  const handlePresetDragStart = (event: DragEvent<HTMLLIElement>, preset: CreativePreset) => {
    setDraggingPresetId(preset.id);
    writePresetDragPayload(event.dataTransfer, {
      presetId: preset.id,
      category: preset.category,
      name: preset.name,
      transitionStyle: inferTransitionStyleFromCreativePreset(preset),
      durationMs: preset.duration_ms ?? undefined,
    });
  };

  const handlePresetDragEnd = () => {
    setDraggingPresetId(null);
    clearActiveTimelineDragSession();
  };

  return (
    <section
      data-testid="presets-browser-panel"
      aria-label="プリセットブラウザ"
      className={`flex w-full min-w-0 max-w-full flex-col overflow-hidden bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Header */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2 py-2">
        <div className="flex items-center gap-1.5">
          <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <h2 className="text-[11px] font-semibold tracking-[0.02em] text-[var(--text-primary)]">
            プリセット・マクロ
          </h2>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)] tabular-nums">
          <span>標準 35</span>
          <span>/</span>
          <span>独自 {storeState.customPresets.length}</span>
        </div>
      </div>

      {/* Top Scope Switcher: Single Clip vs N-Slot Scene Composition */}
      <div
        role="tablist"
        aria-label="プリセット種別切替"
        data-testid="presets-browser-scope-tabs"
        className="flex shrink-0 items-center gap-1 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={scope === "single"}
          data-testid="presets-scope-tab-single"
          onClick={() => handleScopeChange("single")}
          className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
            scope === "single"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-transparent bg-transparent text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          単一クリップ
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={scope === "scene"}
          data-testid="presets-scope-tab-scene"
          onClick={() => handleScopeChange("scene")}
          className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${
            scope === "scene"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-transparent bg-transparent text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          シーン構成 (複数素材)
        </button>
      </div>

      {scope === "scene" ? (
        <SceneCompositionPresetsPanel className="min-h-0 flex-1" />
      ) : (
        <>
          {/* Incremental Bilingual Search Bar */}
          <div className="border-b border-[var(--border-subtle)] px-2.5 py-1.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
              <input
                type="search"
                aria-label="プリセットを検索"
                placeholder="日英キーワード検索 (例: ホイップ / whip / 暗所救済)"
                value={storeState.searchText}
                onChange={(e) => presetStoreActions.setSearchText(e.target.value)}
                className="h-[26px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pr-6 pl-7 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {storeState.searchText && (
                <button
                  type="button"
                  aria-label="検索語をクリア"
                  onClick={() => presetStoreActions.setSearchText("")}
                  className="absolute right-1.5 flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {/* Category Tabs */}
          <div
            role="tablist"
            aria-label="プリセットカテゴリ"
            className="flex flex-wrap gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
          >
            {PRESET_BROWSER_TABS.map((tab) => {
              const active = storeState.activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-preset-tab={tab.id}
                  onClick={() => presetStoreActions.setActiveTab(tab.id)}
                  className={`flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-transparent bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                    {tabCounts[tab.id]}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Favorites Filter, Sort, Match Count & 1-Click Reset */}
          <div
            data-testid="presets-controls-bar"
            className="flex min-w-0 max-w-full flex-wrap items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="presets-favorites-only-btn"
                aria-pressed={favoritesOnly}
                onClick={() => setFavoritesOnly((prev) => !prev)}
                className={`inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                  favoritesOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>★のみ</span>
                <span className="tabular-nums">{favoriteNames.length}</span>
              </button>
              <select
                data-testid="presets-sort-select"
                aria-label="プリセット並び替え"
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value as PresetSortMode)}
                className="h-[22px] min-w-0 max-w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
              >
                {PRESET_SORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <span
                data-testid="presets-match-count"
                className="whitespace-nowrap font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                表示 {filteredPresets.length} / {allPresets.length} 件
              </span>
              {hasActiveFilters && (
                <button
                  type="button"
                  data-testid="presets-filter-clear-btn"
                  onClick={handleClearFilters}
                  className="h-[22px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  解除
                </button>
              )}
            </div>
          </div>

          {/* Workspace Applicability Context Banner */}
          {workspaceBannerMessage && (
            <div
              data-testid="presets-workspace-context-banner"
              className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/80 px-2.5 py-1.5 text-[10px] text-[var(--text-secondary)]"
            >
              <span className="min-w-0 leading-snug">{workspaceBannerMessage}</span>
              {(activeStudioMode === "photo" || activeStudioMode === "audio") && (
                <button
                  type="button"
                  data-testid="presets-applicable-only-toggle"
                  aria-pressed={applicableOnly}
                  onClick={() => setApplicableOnly((prev) => !prev)}
                  className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    applicableOnly
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  適用可能のみ
                </button>
              )}
            </div>
          )}

          {/* Preset List */}
          <div className="min-h-0 min-w-0 max-w-full flex-1 overflow-x-hidden overflow-y-auto p-2">
            {filteredPresets.length === 0 ? (
              <div
                data-testid="presets-empty-state"
                className="rounded-[2px] border border-dashed border-[var(--border-default)] px-3 py-6 text-center text-[11px] text-[var(--text-muted)]"
              >
                {storeState.activeTab === "my_macros" && !storeState.searchText
                  ? "独自マクロはまだ保存されていません。右のチューナーで調整して保存できます。"
                  : "条件に一致するプリセットが見つかりませんでした。"}
              </div>
            ) : (
              <ul className="min-w-0 max-w-full space-y-1.5" aria-label="プリセット一覧">
                {filteredPresets.map((preset) => {
                  const selected = storeState.selectedPresetId === preset.id;
                  const paramCount = Object.keys(preset.parameters).length;
                  const effectCount = preset.effects.length;
                  const compat = evaluatePresetWorkspaceCompatibility(preset, activeStudioMode);
                  const isDraggingThis = draggingPresetId === preset.id;
                  return (
                    <li
                      key={preset.id}
                      draggable={true}
                      data-preset-card={preset.id}
                      data-preset-draggable="true"
                      data-preset-applicable={compat.applicable ? "true" : "false"}
                      title="タイムラインのクリップへドラッグ＆ドロップで直接適用"
                      onDragStart={(e) => handlePresetDragStart(e, preset)}
                      onDragEnd={handlePresetDragEnd}
                      className={`min-w-0 max-w-full cursor-grab overflow-hidden rounded-[2px] border p-2 transition-colors active:cursor-grabbing ${
                        isDraggingThis
                          ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] opacity-75"
                          : selected
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                            : compat.applicable
                              ? "border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/65 opacity-85 hover:border-[var(--border-default)]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-col items-center gap-1 pt-0.5">
                          <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]/60">
                            <GripVertical className="h-3 w-3" />
                          </span>
                          <button
                            type="button"
                            data-testid="preset-favorite-btn"
                            aria-label={`${preset.name} をお気に入り切替`}
                            aria-pressed={favoriteSet.has(preset.name)}
                            onClick={() => handleToggleFavorite(preset.name)}
                            className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)]"
                          >
                            <Star
                              className={`h-3 w-3 ${
                                favoriteSet.has(preset.name)
                                  ? "fill-current text-[var(--tone-amber-fg)]"
                                  : "text-[var(--text-muted)]"
                              }`}
                            />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSelect(preset)}
                          className="min-w-0 flex-1 text-left focus:outline-none"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                              {preset.name}
                            </span>
                            <span
                              data-preset-badge={preset.is_builtin ? "builtin" : "custom"}
                              className={`rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${
                                preset.is_builtin
                                  ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                              }`}
                            >
                              {preset.is_builtin ? "標準" : "独自"}
                            </span>
                            <span className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)]">
                              {formatCategoryLabel(preset.category)}
                            </span>
                          </div>

                          <p className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-[var(--text-secondary)]">
                            {preset.description}
                          </p>

                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)] tabular-nums">
                            {preset.duration_ms !== null && <span>{preset.duration_ms}ms</span>}
                            <span>パラメータ {paramCount}</span>
                            {effectCount > 0 && <span>エフェクト {effectCount}</span>}
                            {preset.keyframes.length > 0 && (
                              <span>キーフレーム {preset.keyframes.length}</span>
                            )}
                          </div>

                          {notesByName[preset.name] && (
                            <div className="mt-1 truncate text-[10px] text-[var(--tone-blue-fg)]">
                              メモ: {notesByName[preset.name]}
                            </div>
                          )}

                          {!compat.applicable && compat.reasonJa && (
                            <div
                              data-testid="preset-card-workspace-hint"
                              className="mt-1.5 inline-flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                            >
                              {compat.reasonJa}
                            </div>
                          )}
                        </button>

                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <MiniCurvePreview curve={preset.curve} />
                          <button
                            type="button"
                            data-apply-preset={preset.id}
                            data-apply-disabled-reason={compat.reasonJa ?? undefined}
                            disabled={!compat.applicable}
                            title={compat.reasonJa ?? `${preset.name} を適用`}
                            aria-label={
                              compat.applicable
                                ? `${preset.name} を適用`
                                : `${preset.name} (${compat.reasonJa ?? "適用不可"})`
                            }
                            onClick={() => handleApply(preset)}
                            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          >
                            <Check className="h-2.5 w-2.5" />
                            <span>適用</span>
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Collapsible 3-Format Catalog Export & JSON Share Drawer */}
          <details
            open={shareOpen || undefined}
            onToggle={(e) => setShareOpen((e.currentTarget as HTMLDetailsElement).open)}
            data-testid="presets-share-drawer"
            className="min-w-0 max-w-full shrink-0 overflow-hidden border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <summary className="flex min-w-0 cursor-pointer list-none items-center justify-between gap-2 px-2 py-1.5 text-[10px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
              <span className="truncate">カタログ書出・共有（{savedPacks.length}件）</span>
              <span className="shrink-0 font-normal text-[var(--text-muted)]">開閉</span>
            </summary>
            <div className="min-w-0 max-w-full space-y-1.5 overflow-hidden border-t border-[var(--border-subtle)] p-2">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((fmt) => (
                    <button
                      key={fmt.id}
                      type="button"
                      data-testid={`presets-export-format-${fmt.id}`}
                      aria-pressed={exportFormat === fmt.id}
                      onClick={() => setExportFormat(fmt.id)}
                      className={`h-[22px] shrink-0 rounded-[2px] border px-1.5 text-[10px] font-medium ${
                        exportFormat === fmt.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      {fmt.label}
                    </button>
                  ))}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-testid="presets-export-copy-btn"
                    onClick={() => void handleCopyExport()}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    <span>{copiedExport ? "コピー済" : "コピー"}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="presets-export-download-btn"
                    onClick={handleDownloadExport}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-2.5 w-2.5" />
                    <span>保存</span>
                  </button>
                </div>
              </div>
              <pre
                data-testid="presets-export-preview"
                className="m-0 max-h-[88px] w-full min-w-0 max-w-full overflow-auto break-all rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)] select-text"
              >
                {exportText}
              </pre>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                <label className="inline-flex min-w-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span className="shrink-0">重複時</span>
                  <select
                    data-testid="presets-import-policy"
                    value={importPolicy}
                    onChange={(e) => setImportPolicy(e.target.value as PresetImportConflictPolicy)}
                    className="h-[22px] min-w-0 max-w-full rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)]"
                  >
                    <option value="skip">スキップ</option>
                    <option value="overwrite">上書き</option>
                    <option value="rename">別名追加</option>
                  </select>
                </label>
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => void handleImportFile(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    data-testid="presets-import-file-btn"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Upload className="h-2.5 w-2.5" />
                    <span>ファイル</span>
                  </button>
                  <button
                    type="button"
                    data-testid="presets-import-apply-btn"
                    onClick={() => applyImportText(importJsonText)}
                    className="inline-flex h-[22px] shrink-0 items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    読込
                  </button>
                </div>
              </div>
              <textarea
                data-testid="presets-import-textarea"
                aria-label="共有 JSON"
                rows={2}
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
                placeholder="shitateya-preset-catalog-pack v1 の JSON…"
                className="w-full min-w-0 max-w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              {savedPacks.length > 0 && (
                <div data-testid="presets-saved-packs-list" className="space-y-1">
                  {savedPacks.map((pack) => (
                    <div
                      key={pack.titleJa}
                      className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-[var(--text-primary)]">
                          {pack.titleJa}
                        </div>
                        <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]">
                          {pack.itemCount}件 / ★{pack.favoriteCount}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`${pack.titleJa} を削除`}
                        onClick={() => handleDeleteSavedPack(pack.titleJa)}
                        className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {shareFeedback && (
                <div
                  data-testid="presets-share-feedback"
                  role={shareFeedback.tone === "error" ? "alert" : "status"}
                  className={`rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
                    shareFeedback.tone === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {shareFeedback.text}
                </div>
              )}
            </div>
          </details>
        </>
      )}
    </section>
  );
}
