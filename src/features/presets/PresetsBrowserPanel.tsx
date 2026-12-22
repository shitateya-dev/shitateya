import { Check, GripVertical, Search, SlidersHorizontal, X } from "lucide-react";
import { type DragEvent, useMemo, useState } from "react";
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
  const allPresets = useMemo(() => listAllPresetsFromState(storeState), [storeState]);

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
    if (!applicableOnly || !activeStudioMode || activeStudioMode === "timeline") {
      return base;
    }
    return base.filter(
      (preset) => evaluatePresetWorkspaceCompatibility(preset, activeStudioMode).applicable,
    );
  }, [activeStudioMode, allPresets, applicableOnly, storeState.activeTab, storeState.searchText]);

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
      className={`flex min-h-0 flex-col bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2.5 py-2">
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
                  <span className="text-[9px] text-[var(--text-muted)] tabular-nums">
                    {tabCounts[tab.id]}
                  </span>
                </button>
              );
            })}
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
                  className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[9px] font-medium transition-colors ${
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
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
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
              <ul className="space-y-1.5" aria-label="プリセット一覧">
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
                      className={`cursor-grab rounded-[2px] border p-2 transition-colors active:cursor-grabbing ${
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
                        <span
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-[var(--text-muted)]/60"
                        >
                          <GripVertical className="h-3 w-3" />
                        </span>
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
                              className={`rounded-[2px] border px-1 py-0 text-[9px] font-semibold ${
                                preset.is_builtin
                                  ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                              }`}
                            >
                              {preset.is_builtin ? "標準" : "独自"}
                            </span>
                            <span className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[9px] text-[var(--text-muted)]">
                              {formatCategoryLabel(preset.category)}
                            </span>
                          </div>

                          <p className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-[var(--text-secondary)]">
                            {preset.description}
                          </p>

                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[9px] text-[var(--text-muted)] tabular-nums">
                            {preset.duration_ms !== null && <span>{preset.duration_ms}ms</span>}
                            <span>パラメータ {paramCount}</span>
                            {effectCount > 0 && <span>エフェクト {effectCount}</span>}
                            {preset.keyframes.length > 0 && (
                              <span>キーフレーム {preset.keyframes.length}</span>
                            )}
                          </div>

                          {!compat.applicable && compat.reasonJa && (
                            <div
                              data-testid="preset-card-workspace-hint"
                              className="mt-1.5 inline-flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9px] text-[var(--text-secondary)]"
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
                            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-[var(--border-default)] disabled:hover:bg-[var(--bg-panel)]"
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
        </>
      )}
    </section>
  );
}
