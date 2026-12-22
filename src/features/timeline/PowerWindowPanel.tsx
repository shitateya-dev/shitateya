import { Eye, FlipHorizontal2, RotateCcw, Sparkles } from "lucide-react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  buildPowerWindowPresetConfig,
  isPowerWindowDefault,
  MAX_POWER_WINDOW_FEATHER,
  MAX_POWER_WINDOW_RADIUS,
  MIN_POWER_WINDOW_FEATHER,
  MIN_POWER_WINDOW_RADIUS,
  POWER_WINDOW_PRESETS,
  POWER_WINDOW_SHAPE_OPTIONS,
  type PowerWindowConfig,
  type PowerWindowGrade,
  type PowerWindowPresetId,
  type PowerWindowShape,
} from "./powerWindowEngine";

export interface PowerWindowPanelProps {
  readonly config: PowerWindowConfig;
  readonly disabled?: boolean;
  readonly onChange: (next: PowerWindowConfig) => void;
  readonly onApplyPreset?: (presetId: PowerWindowPresetId) => void;
  readonly onReset: () => void;
}

function PowerWindowMiniPreview({ config }: { readonly config: PowerWindowConfig }) {
  const cx = config.centerX * 160;
  const cy = config.centerY * 90;
  const rx = config.radiusX * 160;
  const ry = config.radiusY * 90;
  const strokeOpacity = config.enabled ? 0.92 : 0.45;
  const fillOpacity = config.enabled ? 0.2 : 0.08;

  return (
    <div
      data-testid="power-window-mini-preview"
      className="relative overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[#0f1116]"
    >
      <svg
        viewBox="0 0 160 90"
        className="block h-[62px] w-full"
        aria-hidden="true"
        preserveAspectRatio="xMidYMid meet"
      >
        <rect x="0" y="0" width="160" height="90" fill={config.invert ? "#1b2840" : "#11141b"} />
        <line x1="80" y1="0" x2="80" y2="90" stroke="#222733" strokeWidth="0.6" />
        <line x1="0" y1="45" x2="160" y2="45" stroke="#222733" strokeWidth="0.6" />
        <g transform={`translate(${cx}, ${cy}) rotate(${config.rotationDeg})`}>
          {config.shape === "oval" && (
            <>
              <ellipse
                cx="0"
                cy="0"
                rx={rx * (1 + config.feather * 0.45)}
                ry={ry * (1 + config.feather * 0.45)}
                fill="none"
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.6}
              />
              <ellipse
                cx="0"
                cy="0"
                rx={rx}
                ry={ry}
                fill={config.invert ? "#11141b" : "#4b8df8"}
                fillOpacity={config.invert ? 0.72 : fillOpacity}
                stroke="#4b8df8"
                strokeWidth="1.2"
                strokeOpacity={strokeOpacity}
              />
            </>
          )}
          {config.shape === "rectangle" && (
            <>
              <rect
                x={-rx * (1 + config.feather * 0.45)}
                y={-ry * (1 + config.feather * 0.45)}
                width={rx * 2 * (1 + config.feather * 0.45)}
                height={ry * 2 * (1 + config.feather * 0.45)}
                fill="none"
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.6}
              />
              <rect
                x={-rx}
                y={-ry}
                width={rx * 2}
                height={ry * 2}
                fill={config.invert ? "#11141b" : "#4b8df8"}
                fillOpacity={config.invert ? 0.72 : fillOpacity}
                stroke="#4b8df8"
                strokeWidth="1.2"
                strokeOpacity={strokeOpacity}
              />
            </>
          )}
          {config.shape === "linear" && (
            <>
              <rect
                x="-220"
                y="-160"
                width="440"
                height="160"
                fill={config.invert ? "#11141b" : "#4b8df8"}
                fillOpacity={config.invert ? 0.72 : fillOpacity}
              />
              <line
                x1="-200"
                y1={-config.feather * 45}
                x2="200"
                y2={-config.feather * 45}
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.65}
              />
              <line
                x1="-200"
                y1="0"
                x2="200"
                y2="0"
                stroke="#4b8df8"
                strokeWidth="1.3"
                strokeOpacity={strokeOpacity}
              />
              <line
                x1="-200"
                y1={config.feather * 45}
                x2="200"
                y2={config.feather * 45}
                stroke="#4b8df8"
                strokeWidth="0.8"
                strokeDasharray="2 2"
                strokeOpacity={strokeOpacity * 0.65}
              />
            </>
          )}
          <circle cx="0" cy="0" r="2.2" fill="#e6e8ec" fillOpacity={strokeOpacity} />
        </g>
      </svg>
    </div>
  );
}

export function PowerWindowPanel({
  config,
  disabled = false,
  onChange,
  onApplyPreset,
  onReset,
}: PowerWindowPanelProps) {
  const isDefault = isPowerWindowDefault(config);

  const patchConfig = (patch: Partial<PowerWindowConfig>) => {
    onChange({
      ...config,
      ...patch,
    });
  };

  const patchGrade = (patch: Partial<PowerWindowGrade>) => {
    onChange({
      ...config,
      enabled: true,
      grade: {
        ...config.grade,
        ...patch,
      },
    });
  };

  const handleSelectShape = (shape: PowerWindowShape) => {
    onChange({
      ...config,
      enabled: true,
      shape,
    });
  };

  const handlePresetClick = (presetId: PowerWindowPresetId) => {
    if (onApplyPreset) {
      onApplyPreset(presetId);
      return;
    }
    onChange(buildPowerWindowPresetConfig(presetId));
  };

  return (
    <div
      data-testid="power-window-panel"
      className={`space-y-2 text-[10px] text-[var(--text-primary)]`}
    >
      {/* Top Bar: Enable Toggle + Single Reset Button */}
      <div className="flex items-center justify-between gap-1.5">
        <label
          className={`flex items-center gap-1.5 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="power-window-enabled-toggle"
            checked={config.enabled}
            disabled={disabled}
            onChange={(e) => patchConfig({ enabled: e.target.checked })}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="text-[10px] font-medium text-[var(--text-primary)]">部分補正を有効</span>
        </label>

        <button
          type="button"
          data-testid="power-window-reset-btn"
          disabled={disabled || isDefault}
          onClick={onReset}
          title="部分色補正ウィンドウの設定を既定値へ戻す"
          className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>リセット</span>
        </button>
      </div>

      {/* Miniature Window Guide Preview */}
      <PowerWindowMiniPreview config={config} />

      {/* Studio Quick Presets (4 concise untruncated Japanese presets) */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>プリセット</span>
        </div>
        <div data-testid="power-window-presets" className="grid grid-cols-2 gap-1">
          {POWER_WINDOW_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`power-window-preset-${preset.id}`}
              disabled={disabled}
              onClick={() => handlePresetClick(preset.id)}
              title={preset.description}
              className="min-h-[24px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-center text-[10px] font-medium leading-tight text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Shape Selector: 楕円 / 矩形 / 線形 */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-muted)]">形状</div>
        <div data-testid="power-window-shape-selector" className="grid grid-cols-3 gap-1">
          {POWER_WINDOW_SHAPE_OPTIONS.map((option) => {
            const active = config.shape === option.id;
            return (
              <button
                key={option.id}
                type="button"
                data-testid={`power-window-shape-${option.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handleSelectShape(option.id)}
                className={`h-[22px] rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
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
      </div>

      {/* Invert & Mask Overlay Toggles */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          data-testid="power-window-invert-btn"
          aria-pressed={config.invert}
          disabled={disabled}
          onClick={() => patchConfig({ enabled: true, invert: !config.invert })}
          title="ウィンドウの内側と外側の補正対象を反転します"
          className={`flex min-h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
            config.invert
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FlipHorizontal2 className="h-3 w-3 shrink-0" />
          <span>外側を補正（反転）</span>
        </button>

        <button
          type="button"
          data-testid="power-window-mask-overlay-btn"
          aria-pressed={config.showMaskOverlay}
          disabled={disabled}
          onClick={() => patchConfig({ enabled: true, showMaskOverlay: !config.showMaskOverlay })}
          title="プレビュー上で有効マスク範囲と境界を強調表示します"
          className={`flex min-h-[24px] items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
            config.showMaskOverlay
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Eye className="h-3 w-3 shrink-0" />
          <span>マスク範囲を表示</span>
        </button>
      </div>

      {/* Window Geometry Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">範囲と境界</div>
        <PrecisionSlider
          label="中心 X"
          value={Math.round(config.centerX * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={50}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, centerX: pct / 100 })}
        />
        <PrecisionSlider
          label="中心 Y"
          value={Math.round(config.centerY * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={50}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, centerY: pct / 100 })}
        />
        <PrecisionSlider
          label="幅"
          value={Math.round(config.radiusX * 100)}
          min={Math.round(MIN_POWER_WINDOW_RADIUS * 100)}
          max={Math.round(MAX_POWER_WINDOW_RADIUS * 100)}
          step={1}
          defaultValue={28}
          unit="%"
          precision={0}
          disabled={disabled || config.shape === "linear"}
          onChange={(pct) => patchConfig({ enabled: true, radiusX: pct / 100 })}
        />
        <PrecisionSlider
          label="高さ"
          value={Math.round(config.radiusY * 100)}
          min={Math.round(MIN_POWER_WINDOW_RADIUS * 100)}
          max={Math.round(MAX_POWER_WINDOW_RADIUS * 100)}
          step={1}
          defaultValue={28}
          unit="%"
          precision={0}
          disabled={disabled || config.shape === "linear"}
          onChange={(pct) => patchConfig({ enabled: true, radiusY: pct / 100 })}
        />
        <PrecisionSlider
          label="角度"
          value={config.rotationDeg}
          min={-180}
          max={180}
          step={1}
          defaultValue={0}
          unit="°"
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(rotationDeg) => patchConfig({ enabled: true, rotationDeg })}
        />
        <PrecisionSlider
          label="ぼかし"
          value={Math.round(config.feather * 100)}
          min={Math.round(MIN_POWER_WINDOW_FEATHER * 100)}
          max={Math.round(MAX_POWER_WINDOW_FEATHER * 100)}
          step={1}
          defaultValue={25}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, feather: pct / 100 })}
        />
      </div>

      {/* Selective Grade Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">対象範囲の色調補正</div>
        <PrecisionSlider
          label="露出"
          value={config.grade.exposure}
          min={-2}
          max={2}
          step={0.05}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(exposure) => patchGrade({ exposure })}
        />
        <PrecisionSlider
          label="コントラスト"
          value={config.grade.contrast}
          min={-1}
          max={1}
          step={0.02}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(contrast) => patchGrade({ contrast })}
        />
        <PrecisionSlider
          label="彩度"
          value={config.grade.saturation}
          min={-1}
          max={1}
          step={0.02}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(saturation) => patchGrade({ saturation })}
        />
        <PrecisionSlider
          label="色温度"
          value={config.grade.temperature}
          min={-1}
          max={1}
          step={0.02}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(temperature) => patchGrade({ temperature })}
        />
      </div>
    </div>
  );
}
