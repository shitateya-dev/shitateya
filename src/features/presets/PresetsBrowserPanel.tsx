import { Check, Search, SlidersHorizontal, X } from "lucide-react";
import { useMemo } from "react";
import {
  buildBezierCurveSvgPath,
  type CubicBezierCurve,
  createBezierSvgLayout,
} from "./bezierMath";
import {
  type CreativePreset,
  filterPresets,
  formatCategoryLabel,
  matchesPresetTab,
  PRESET_BROWSER_TABS,
  type PresetBrowserTabId,
} from "./presetCatalog";
import { listAllPresetsFromState, presetStoreActions, usePresetLibraryState } from "./presetStore";

export interface PresetsBrowserPanelProps {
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
      className="h-[22px] w-[36px] shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[#141518]"
    >
      <path d={path} fill="none" stroke="#9aa0ad" strokeWidth="1.5" />
    </svg>
  );
}

export function PresetsBrowserPanel({
  onSelectPreset,
  onApplyPreset,
  className = "",
}: PresetsBrowserPanelProps) {
  const storeState = usePresetLibraryState();
  const allPresets = useMemo(() => listAllPresetsFromState(storeState), [storeState]);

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

  const filteredPresets = useMemo(
    () =>
      filterPresets(allPresets, {
        tab: storeState.activeTab,
        text: storeState.searchText,
      }),
    [allPresets, storeState.activeTab, storeState.searchText],
  );

  const handleSelect = (preset: CreativePreset) => {
    presetStoreActions.selectPreset(preset.id);
    onSelectPreset?.(preset);
  };

  const handleApply = (preset: CreativePreset) => {
    presetStoreActions.selectPreset(preset.id);
    presetStoreActions.applyPreset(preset, onApplyPreset);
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
              return (
                <li
                  key={preset.id}
                  data-preset-card={preset.id}
                  className={`rounded-[2px] border p-2 transition-colors ${
                    selected
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] hover:border-[#464c59] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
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
                              : "border-[#3fb97a]/50 bg-[#3fb97a]/15 text-[#3fb97a]"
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
                    </button>

                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <MiniCurvePreview curve={preset.curve} />
                      <button
                        type="button"
                        data-apply-preset={preset.id}
                        aria-label={`${preset.name} を適用`}
                        onClick={() => handleApply(preset)}
                        className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)]"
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
    </section>
  );
}
