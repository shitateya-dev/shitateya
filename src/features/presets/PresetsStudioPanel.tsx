import { PresetsBrowserPanel } from "./PresetsBrowserPanel";
import { PresetTunerPanel } from "./PresetTunerPanel";
import type { CreativePreset, PresetWorkspaceMode } from "./presetCatalog";

export interface PresetsStudioPanelProps {
  activeStudioMode?: PresetWorkspaceMode;
  onApplyPreset?: (preset: CreativePreset) => void | Promise<void>;
  onSelectPreset?: (preset: CreativePreset) => void;
  className?: string;
}

/**
 * Integrated pro-studio Presets & Custom Macros workspace panel combining the
 * 35-preset searchable browser with the decomposed parameter & cubic Bezier tuner.
 */
export function PresetsStudioPanel({
  activeStudioMode,
  onApplyPreset,
  onSelectPreset,
  className = "",
}: PresetsStudioPanelProps) {
  return (
    <div
      data-testid="presets-studio-panel"
      className={`flex h-full min-h-0 flex-col divide-y divide-[var(--border-default)] overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] lg:flex-row lg:divide-x lg:divide-y-0 ${className}`}
    >
      <PresetsBrowserPanel
        activeStudioMode={activeStudioMode}
        onSelectPreset={onSelectPreset}
        onApplyPreset={onApplyPreset}
        className="min-h-0 flex-1 lg:w-[54%] lg:flex-none"
      />
      <PresetTunerPanel
        activeStudioMode={activeStudioMode}
        onApplyPreset={onApplyPreset}
        className="min-h-0 flex-1 lg:w-[46%] lg:flex-none"
      />
    </div>
  );
}
