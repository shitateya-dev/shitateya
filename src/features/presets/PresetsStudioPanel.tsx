import { useCallback, useEffect, useState } from "react";
import { ActionsMacroPanel } from "./ActionsMacroPanel";
import type {
  ActionMacroExecutionSummary,
  ActionMacroStepExecutor,
  MacroActionStep,
} from "./actionsMacroEngine";
import { type PresetBrowserScope, PresetsBrowserPanel } from "./PresetsBrowserPanel";
import { PresetTunerPanel } from "./PresetTunerPanel";
import { type CreativePreset, findBuiltinPreset, type PresetWorkspaceMode } from "./presetCatalog";
import { presetStoreActions } from "./presetStore";

export type PresetsStudioViewTab = "catalog" | "actions";

export interface PresetsStudioPanelProps {
  activeStudioMode?: PresetWorkspaceMode;
  initialViewTab?: PresetsStudioViewTab;
  onApplyPreset?: (preset: CreativePreset) => void | Promise<void>;
  onSelectPreset?: (preset: CreativePreset) => void;
  onExecuteActionStep?: ActionMacroStepExecutor;
  onActionMacroCompleted?: (summary: ActionMacroExecutionSummary) => void;
  className?: string;
}

/**
 * Integrated pro-studio Presets & Custom Macros workspace panel combining the
 * 35-preset searchable browser, Bezier tuner, and multi-step Actions recorder.
 */
export function PresetsStudioPanel({
  activeStudioMode,
  initialViewTab = "catalog",
  onApplyPreset,
  onSelectPreset,
  onExecuteActionStep,
  onActionMacroCompleted,
  className = "",
}: PresetsStudioPanelProps) {
  const [viewTab, setViewTab] = useState<PresetsStudioViewTab>(initialViewTab);
  const [browserScope, setBrowserScope] = useState<PresetBrowserScope>("single");

  // Opening the Presets / Actions Macro studio drawer closes any floating Photo canvas popovers.
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("shitateya:close-photo-popovers"));
    }
  }, []);

  const fallbackExecuteStep = useCallback<ActionMacroStepExecutor>(
    async (step: MacroActionStep) => {
      if (!onApplyPreset) {
        return { status: "applied" };
      }
      const presetIdParam = typeof step.params.presetId === "string" ? step.params.presetId : null;
      if (presetIdParam) {
        const preset =
          presetStoreActions.getPreset(presetIdParam) ?? findBuiltinPreset(presetIdParam);
        if (preset) {
          await onApplyPreset(preset);
          return { status: "applied" };
        }
      }
      if (step.kind === "timeline_color_look" || step.kind === "photo_color_grade") {
        const lookId =
          step.params.look === "cinema"
            ? "builtin_look_cinematic_warm"
            : "builtin_look_bright_vivid_rescue";
        const lookPreset = findBuiltinPreset(lookId);
        if (lookPreset) {
          await onApplyPreset(lookPreset);
          return { status: "applied" };
        }
      }
      return { status: "applied" };
    },
    [onApplyPreset],
  );

  return (
    <div
      data-testid="presets-studio-panel"
      className={`flex h-full min-h-0 flex-col overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] ${className}`}
    >
      {/* Pure-Japanese Mode Switch Pill Bar */}
      <div
        role="tablist"
        aria-label="プリセットスタジオ表示切替"
        className="flex h-[28px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2"
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={viewTab === "catalog"}
            data-testid="presets-studio-tab-catalog"
            onClick={() => setViewTab("catalog")}
            className={`h-[20px] shrink-0 rounded-[2px] border px-2.5 text-[10px] font-semibold transition-colors ${
              viewTab === "catalog"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-transparent bg-transparent text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            カタログ
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewTab === "actions"}
            data-testid="presets-studio-tab-actions"
            onClick={() => setViewTab("actions")}
            className={`h-[20px] shrink-0 rounded-[2px] border px-2.5 text-[10px] font-semibold transition-colors ${
              viewTab === "actions"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-transparent bg-transparent text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            アクション記録
          </button>
        </div>
        <span className="truncate text-[9px] text-[var(--text-muted)]">
          {viewTab === "catalog"
            ? browserScope === "scene"
              ? "複数素材・Nスロットシーン構成・字幕既定"
              : "単体プリセット検索・詳細調整"
            : "複数手順の記録・一括再生・共有"}
        </span>
      </div>

      {viewTab === "catalog" ? (
        <div className="flex min-h-0 flex-1 flex-col divide-y divide-[var(--border-default)] overflow-hidden lg:flex-row lg:divide-x lg:divide-y-0">
          <PresetsBrowserPanel
            activeStudioMode={activeStudioMode}
            initialScope={browserScope}
            onScopeChange={setBrowserScope}
            onSelectPreset={onSelectPreset}
            onApplyPreset={onApplyPreset}
            className={
              browserScope === "scene"
                ? "min-h-0 flex-1 lg:w-full lg:flex-none"
                : "min-h-0 flex-1 lg:w-[54%] lg:flex-none"
            }
          />
          {browserScope === "single" && (
            <PresetTunerPanel
              activeStudioMode={activeStudioMode}
              onApplyPreset={onApplyPreset}
              className="min-h-0 flex-1 lg:w-[46%] lg:flex-none"
            />
          )}
        </div>
      ) : (
        <ActionsMacroPanel
          activeStudioMode={activeStudioMode}
          onExecuteStep={onExecuteActionStep ?? fallbackExecuteStep}
          onExecutionComplete={onActionMacroCompleted}
          className="min-h-0 flex-1"
        />
      )}
    </div>
  );
}
