import { Eye, FlipHorizontal2, RotateCcw, Sparkles } from "lucide-react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  buildHslQualifierPresetConfig,
  computeHueSpectrumSegments,
  HSL_QUALIFIER_PRESETS,
  type HslQualifierConfig,
  type HslQualifierGrade,
  type HslQualifierPresetId,
  isHslQualifierDefault,
  MAX_HSL_GRADE_EXPOSURE,
  MAX_HSL_GRADE_HUE_SHIFT_DEG,
  MAX_HSL_HUE_SOFTNESS_DEG,
  MAX_HSL_HUE_WIDTH_DEG,
  MIN_HSL_GRADE_EXPOSURE,
  MIN_HSL_GRADE_HUE_SHIFT_DEG,
  MIN_HSL_HUE_SOFTNESS_DEG,
  MIN_HSL_HUE_WIDTH_DEG,
  normalizeHueDeg,
} from "./hslQualifierEngine";

export interface HslQualifierPanelProps {
  readonly config: HslQualifierConfig;
  readonly disabled?: boolean;
  readonly onChange: (next: HslQualifierConfig) => void;
  readonly onApplyPreset?: (presetId: HslQualifierPresetId) => void;
  readonly onReset: () => void;
}

const RAINBOW_SPECTRUM_GRADIENT =
  "linear-gradient(to right, hsl(0, 88%, 52%) 0%, hsl(60, 88%, 48%) 16.67%, hsl(120, 82%, 44%) 33.33%, hsl(180, 84%, 45%) 50%, hsl(240, 88%, 58%) 66.67%, hsl(300, 84%, 52%) 83.33%, hsl(360, 88%, 52%) 100%)";

function HueSpectrumBar({ config }: { readonly config: HslQualifierConfig }) {
  const centerDeg = Math.round(normalizeHueDeg(config.hueCenterDeg));
  const halfWidth = config.hueWidthDeg * 0.5;
  const outerHalf = halfWidth + config.hueSoftnessDeg;
  const coreSegments = computeHueSpectrumSegments(centerDeg, halfWidth);
  const softSegments = computeHueSpectrumSegments(centerDeg, outerHalf);
  const centerPct = (centerDeg / 360) * 100;
  const activeOpacity = config.enabled ? 1 : 0.45;

  return (
    <div
      data-testid="hsl-qualifier-spectrum-bar"
      className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
    >
      <div className="flex items-center justify-between gap-1 text-[10px]">
        <span className="flex items-center gap-1 text-[var(--text-muted)]">
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-white/40"
            style={{ backgroundColor: `hsl(${centerDeg}, 85%, 52%)` }}
          />
          <span>色相スペクトル</span>
        </span>
        <span className="font-mono text-[var(--text-secondary)] tabular-nums">
          {centerDeg}°（幅 {Math.round(config.hueWidthDeg)}°）
        </span>
      </div>

      <div
        className="relative h-[18px] w-full overflow-hidden rounded-[2px] border border-[var(--border-default)]"
        style={{ background: RAINBOW_SPECTRUM_GRADIENT, opacity: activeOpacity }}
      >
        {/* Dim layer outside selection band (or inside when inverted) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundColor: config.invert ? "rgba(15, 17, 22, 0.18)" : "rgba(15, 17, 22, 0.62)",
          }}
        />

        {/* Soft feathering band */}
        {softSegments.map((seg) => (
          <div
            key={`soft-${seg.startDeg}-${seg.endDeg}`}
            data-testid="hsl-qualifier-soft-band"
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 top-0 border-x border-dashed border-white/55"
            style={{
              left: `${(seg.startDeg / 360) * 100}%`,
              width: `${((seg.endDeg - seg.startDeg) / 360) * 100}%`,
              background: config.invert ? "rgba(15, 17, 22, 0.42)" : "rgba(255, 255, 255, 0.14)",
            }}
          />
        ))}

        {/* Active core hue selection band */}
        {coreSegments.map((seg) => (
          <div
            key={`core-${seg.startDeg}-${seg.endDeg}`}
            data-testid="hsl-qualifier-core-band"
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0 top-0 border-x border-white/95"
            style={{
              left: `${(seg.startDeg / 360) * 100}%`,
              width: `${((seg.endDeg - seg.startDeg) / 360) * 100}%`,
              background: config.invert ? "rgba(15, 17, 22, 0.72)" : "rgba(255, 255, 255, 0.18)",
              boxShadow: config.invert ? "none" : "inset 0 0 0 1px rgba(255, 255, 255, 0.45)",
            }}
          />
        ))}

        {/* Hue center marker */}
        <span
          data-testid="hsl-qualifier-center-marker"
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 top-0 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_3px_rgba(0,0,0,0.9)]"
          style={{ left: `${centerPct}%` }}
        />
      </div>
    </div>
  );
}

export function HslQualifierPanel({
  config,
  disabled = false,
  onChange,
  onApplyPreset,
  onReset,
}: HslQualifierPanelProps) {
  const isDefault = isHslQualifierDefault(config);

  const patchConfig = (patch: Partial<HslQualifierConfig>) => {
    onChange({
      ...config,
      ...patch,
    });
  };

  const patchGrade = (patch: Partial<HslQualifierGrade>) => {
    onChange({
      ...config,
      enabled: true,
      grade: {
        ...config.grade,
        ...patch,
      },
    });
  };

  const handlePresetClick = (presetId: HslQualifierPresetId) => {
    if (onApplyPreset) {
      onApplyPreset(presetId);
      return;
    }
    onChange(buildHslQualifierPresetConfig(presetId));
  };

  const handleSatMinChange = (pct: number) => {
    const nextMin = pct / 100;
    patchConfig({
      enabled: true,
      satMin: nextMin,
      satMax: Math.max(nextMin, config.satMax),
    });
  };

  const handleSatMaxChange = (pct: number) => {
    const nextMax = pct / 100;
    patchConfig({
      enabled: true,
      satMin: Math.min(config.satMin, nextMax),
      satMax: nextMax,
    });
  };

  const handleLumMinChange = (pct: number) => {
    const nextMin = pct / 100;
    patchConfig({
      enabled: true,
      lumMin: nextMin,
      lumMax: Math.max(nextMin, config.lumMax),
    });
  };

  const handleLumMaxChange = (pct: number) => {
    const nextMax = pct / 100;
    patchConfig({
      enabled: true,
      lumMin: Math.min(config.lumMin, nextMax),
      lumMax: nextMax,
    });
  };

  return (
    <div
      data-testid="hsl-qualifier-panel"
      className={`space-y-2 text-[10px] text-[var(--text-primary)]`}
    >
      {/* Top Bar: Enable Toggle + Single Reset Button */}
      <div className="flex items-center justify-between gap-1.5">
        <label
          className={`flex items-center gap-1.5 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="hsl-qualifier-enabled-toggle"
            checked={config.enabled}
            disabled={disabled}
            onChange={(e) => patchConfig({ enabled: e.target.checked })}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="text-[10px] font-medium text-[var(--text-primary)]">
            特定色キーを有効
          </span>
        </label>

        <button
          type="button"
          data-testid="hsl-qualifier-reset-btn"
          disabled={disabled || isDefault}
          onClick={onReset}
          title="特定色キー色補正の設定を既定値へ戻す"
          className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>リセット</span>
        </button>
      </div>

      {/* Live Rainbow Hue Spectrum Bar */}
      <HueSpectrumBar config={config} />

      {/* 4 Studio Quick Presets (Concise Untruncated Japanese) */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>プリセット</span>
        </div>
        <div data-testid="hsl-qualifier-presets" className="grid grid-cols-2 gap-1">
          {HSL_QUALIFIER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`hsl-qualifier-preset-${preset.id}`}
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

      {/* Invert & Matte Highlight Preview Toggles */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          data-testid="hsl-qualifier-invert-btn"
          aria-pressed={config.invert}
          disabled={disabled}
          onClick={() => patchConfig({ enabled: true, invert: !config.invert })}
          title="選択した特定色以外を補正対象にします（肌色保護などに有効）"
          className={`flex min-h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
            config.invert
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FlipHorizontal2 className="h-3 w-3 shrink-0" />
          <span>選択外を補正</span>
        </button>

        <button
          type="button"
          data-testid="hsl-qualifier-matte-btn"
          aria-pressed={config.showMatteOverlay}
          disabled={disabled}
          onClick={() => patchConfig({ enabled: true, showMatteOverlay: !config.showMatteOverlay })}
          title="抽出された色域をフルカラー、範囲外を無彩色グレーで表示して精度を確認します"
          className={`flex min-h-[24px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
            config.showMatteOverlay
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Eye className="h-3 w-3 shrink-0" />
          <span>抽出範囲を確認</span>
        </button>
      </div>

      {/* Hue Selection Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">色相の抽出範囲</div>
        <PrecisionSlider
          label="色相中心"
          value={Math.round(normalizeHueDeg(config.hueCenterDeg))}
          min={0}
          max={360}
          step={1}
          defaultValue={210}
          unit="°"
          precision={0}
          disabled={disabled}
          onChange={(hueCenterDeg) => patchConfig({ enabled: true, hueCenterDeg })}
        />
        <PrecisionSlider
          label="幅"
          value={Math.round(config.hueWidthDeg)}
          min={MIN_HSL_HUE_WIDTH_DEG}
          max={MAX_HSL_HUE_WIDTH_DEG}
          step={1}
          defaultValue={48}
          unit="°"
          precision={0}
          disabled={disabled}
          onChange={(hueWidthDeg) => patchConfig({ enabled: true, hueWidthDeg })}
        />
        <PrecisionSlider
          label="ぼかし"
          value={Math.round(config.hueSoftnessDeg)}
          min={MIN_HSL_HUE_SOFTNESS_DEG}
          max={MAX_HSL_HUE_SOFTNESS_DEG}
          step={1}
          defaultValue={16}
          unit="°"
          precision={0}
          disabled={disabled}
          onChange={(hueSoftnessDeg) => patchConfig({ enabled: true, hueSoftnessDeg })}
        />
      </div>

      {/* Saturation Range Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">彩度範囲</div>
        <PrecisionSlider
          label="下限"
          value={Math.round(config.satMin * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={15}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleSatMinChange}
        />
        <PrecisionSlider
          label="上限"
          value={Math.round(config.satMax * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={100}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleSatMaxChange}
        />
        <PrecisionSlider
          label="境界ぼかし"
          value={Math.round(config.satSoftness * 100)}
          min={0}
          max={50}
          step={1}
          defaultValue={8}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, satSoftness: pct / 100 })}
        />
      </div>

      {/* Luminance Range Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">明るさ範囲</div>
        <PrecisionSlider
          label="下限"
          value={Math.round(config.lumMin * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={10}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleLumMinChange}
        />
        <PrecisionSlider
          label="上限"
          value={Math.round(config.lumMax * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={92}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={handleLumMaxChange}
        />
        <PrecisionSlider
          label="境界ぼかし"
          value={Math.round(config.lumSoftness * 100)}
          min={0}
          max={50}
          step={1}
          defaultValue={10}
          unit="%"
          precision={0}
          disabled={disabled}
          onChange={(pct) => patchConfig({ enabled: true, lumSoftness: pct / 100 })}
        />
      </div>

      {/* Selective Color Grade Sliders */}
      <div className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 py-1.5">
        <div className="mb-0.5 text-[10px] text-[var(--text-muted)]">対象色の色調補正</div>
        <PrecisionSlider
          label="色相シフト"
          value={Math.round(config.grade.hueShiftDeg)}
          min={MIN_HSL_GRADE_HUE_SHIFT_DEG}
          max={MAX_HSL_GRADE_HUE_SHIFT_DEG}
          step={1}
          defaultValue={0}
          unit="°"
          bipolar
          precision={0}
          disabled={disabled}
          onChange={(hueShiftDeg) => patchGrade({ hueShiftDeg })}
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
          label="露出"
          value={config.grade.exposure}
          min={MIN_HSL_GRADE_EXPOSURE}
          max={MAX_HSL_GRADE_EXPOSURE}
          step={0.05}
          defaultValue={0}
          bipolar
          precision={2}
          disabled={disabled}
          onChange={(exposure) => patchGrade({ exposure })}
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
