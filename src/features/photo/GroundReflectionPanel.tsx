import { Eye, EyeOff, Layers, RotateCcw, Sparkles, SplitSquareHorizontal } from "lucide-react";
import { useEffect, useRef } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyGroundReflectionPreset,
  GROUND_CONTACT_TIGHTNESS_MAX,
  GROUND_CONTACT_TIGHTNESS_MIN,
  GROUND_OFFSET_PX_MAX,
  GROUND_OFFSET_PX_MIN,
  GROUND_REFLECTION_BLUR_MAX,
  GROUND_REFLECTION_BLUR_MIN,
  GROUND_REFLECTION_FADE_CURVE_MAX,
  GROUND_REFLECTION_FADE_CURVE_MIN,
  GROUND_REFLECTION_GAP_MAX,
  GROUND_REFLECTION_GAP_MIN,
  GROUND_REFLECTION_HEIGHT_RATIO_MAX,
  GROUND_REFLECTION_HEIGHT_RATIO_MIN,
  GROUND_REFLECTION_OPACITY_MAX,
  GROUND_REFLECTION_OPACITY_MIN,
  GROUND_REFLECTION_PRESETS,
  GROUND_SHADOW_BLUR_MAX,
  GROUND_SHADOW_BLUR_MIN,
  GROUND_SHADOW_OPACITY_MAX,
  GROUND_SHADOW_OPACITY_MIN,
  GROUND_SHADOW_SCALE_Y_MAX,
  GROUND_SHADOW_SCALE_Y_MIN,
  GROUND_SHADOW_SKEW_MAX,
  GROUND_SHADOW_SKEW_MIN,
  type GroundReflectionConfig,
  type GroundReflectionPresetId,
  hasActiveGroundReflection,
  isDefaultGroundReflectionConfig,
  resetGroundReflectionConfig,
  toggleGroundReflectionBypass,
  toggleGroundReflectionEnabled,
  updateGroundReflectionParams,
} from "./groundReflectionEngine";

export interface GroundReflectionPanelProps {
  config: GroundReflectionConfig;
  layerName?: string;
  disabled?: boolean;
  onChange: (next: GroundReflectionConfig) => void;
  onReset?: () => void;
}

interface CompactSliderRowProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  formatDisplayValue: (value: number) => string;
  centeredZero?: boolean;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onCommit: (value: number) => void;
}

function CompactSliderRow({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  step,
  defaultValue,
  formatDisplayValue,
  centeredZero = false,
  disabled,
  sliderDrafts,
  onCommit,
}: CompactSliderRowProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = Math.max(1e-6, max - min);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / span));
  const fillLeftPct = centeredZero ? Math.min(50, ratio * 100) : 0;
  const fillWidthPct = centeredZero ? Math.abs(ratio * 100 - 50) : ratio * 100;

  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        if (Math.abs(nextVal - value) < 1e-6) return;
        onCommit(nextVal);
      });

  const handleResetDefault = () => {
    if (disabled || Math.abs(value - defaultValue) < 1e-6) return;
    sliderDrafts.cancelActive(undefined, false);
    onCommit(defaultValue);
  };

  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span
          className={`truncate ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
          }`}
        >
          {label}
        </span>
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-value`}
          onDoubleClick={handleResetDefault}
          title="ダブルクリックで初期値に戻す"
          className="min-w-[46px] shrink-0 cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatDisplayValue(displayValue)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          {centeredZero && (
            <span
              aria-hidden="true"
              className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
            />
          )}
          <span
            className={`absolute top-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
            }`}
            style={{ left: `${fillLeftPct}%`, width: `${fillWidthPct}%` }}
          />
        </div>
        <input
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={displayValue}
          disabled={disabled}
          onPointerDown={binding?.onPointerDown}
          onChange={binding?.onChange}
          onPointerUp={binding?.onPointerUp}
          onPointerCancel={binding?.onPointerCancel}
          onLostPointerCapture={binding?.onLostPointerCapture}
          onKeyDown={binding?.onKeyDown}
          onDoubleClick={handleResetDefault}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

function formatSignedDeg(deg: number): string {
  const rounded = Math.round(deg);
  return rounded > 0 ? `+${rounded}°` : `${rounded}°`;
}

function formatSignedPx(px: number): string {
  const rounded = Math.round(px);
  return rounded > 0 ? `+${rounded}px` : `${rounded}px`;
}

function formatPct(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/**
 * Compact Japanese Non-Destructive Ground Cast Shadow & Glossy Floor Mirror Reflection Panel.
 */
export function GroundReflectionPanel({
  config,
  layerName,
  disabled = false,
  onChange,
  onReset,
}: GroundReflectionPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const isActive = hasActiveGroundReflection(config);
  const isDefault = isDefaultGroundReflectionConfig(config);
  const controlsDisabled = disabled || !config.enabled;
  const shadowControlsDisabled = controlsDisabled || !config.shadowEnabled;
  const reflectionControlsDisabled = controlsDisabled || !config.reflectionEnabled;

  const prevRef = useRef({
    layerName,
    shadowControlsDisabled,
    reflectionControlsDisabled,
    controlsDisabled,
    shadowOpacity: config.shadowOpacity,
    shadowSkewDeg: config.shadowSkewDeg,
    shadowScaleY: config.shadowScaleY,
    shadowBlurPx: config.shadowBlurPx,
    contactTightness: config.contactTightness,
    groundOffsetPx: config.groundOffsetPx,
    reflectionOpacity: config.reflectionOpacity,
    reflectionHeightRatio: config.reflectionHeightRatio,
    reflectionFadeCurve: config.reflectionFadeCurve,
    reflectionBlurPx: config.reflectionBlurPx,
    reflectionGapPx: config.reflectionGapPx,
  });

  useEffect(() => {
    const prev = prevRef.current;
    const disabledChanged =
      (controlsDisabled && !prev.controlsDisabled) ||
      (shadowControlsDisabled && !prev.shadowControlsDisabled) ||
      (reflectionControlsDisabled && !prev.reflectionControlsDisabled);
    const draggedChanged =
      prev.layerName !== layerName ||
      (sliderDrafts.isKeyDragging("shadowOpacity") &&
        prev.shadowOpacity !== config.shadowOpacity) ||
      (sliderDrafts.isKeyDragging("shadowSkewDeg") &&
        prev.shadowSkewDeg !== config.shadowSkewDeg) ||
      (sliderDrafts.isKeyDragging("shadowScaleY") && prev.shadowScaleY !== config.shadowScaleY) ||
      (sliderDrafts.isKeyDragging("shadowBlurPx") && prev.shadowBlurPx !== config.shadowBlurPx) ||
      (sliderDrafts.isKeyDragging("contactTightness") &&
        prev.contactTightness !== config.contactTightness) ||
      (sliderDrafts.isKeyDragging("groundOffsetPx") &&
        prev.groundOffsetPx !== config.groundOffsetPx) ||
      (sliderDrafts.isKeyDragging("reflectionOpacity") &&
        prev.reflectionOpacity !== config.reflectionOpacity) ||
      (sliderDrafts.isKeyDragging("reflectionHeightRatio") &&
        prev.reflectionHeightRatio !== config.reflectionHeightRatio) ||
      (sliderDrafts.isKeyDragging("reflectionFadeCurve") &&
        prev.reflectionFadeCurve !== config.reflectionFadeCurve) ||
      (sliderDrafts.isKeyDragging("reflectionBlurPx") &&
        prev.reflectionBlurPx !== config.reflectionBlurPx) ||
      (sliderDrafts.isKeyDragging("reflectionGapPx") &&
        prev.reflectionGapPx !== config.reflectionGapPx);
    if (disabledChanged || draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevRef.current = {
      layerName,
      shadowControlsDisabled,
      reflectionControlsDisabled,
      controlsDisabled,
      shadowOpacity: config.shadowOpacity,
      shadowSkewDeg: config.shadowSkewDeg,
      shadowScaleY: config.shadowScaleY,
      shadowBlurPx: config.shadowBlurPx,
      contactTightness: config.contactTightness,
      groundOffsetPx: config.groundOffsetPx,
      reflectionOpacity: config.reflectionOpacity,
      reflectionHeightRatio: config.reflectionHeightRatio,
      reflectionFadeCurve: config.reflectionFadeCurve,
      reflectionBlurPx: config.reflectionBlurPx,
      reflectionGapPx: config.reflectionGapPx,
    };
  }, [
    layerName,
    controlsDisabled,
    shadowControlsDisabled,
    reflectionControlsDisabled,
    config.shadowOpacity,
    config.shadowSkewDeg,
    config.shadowScaleY,
    config.shadowBlurPx,
    config.contactTightness,
    config.groundOffsetPx,
    config.reflectionOpacity,
    config.reflectionHeightRatio,
    config.reflectionFadeCurve,
    config.reflectionBlurPx,
    config.reflectionGapPx,
    sliderDrafts,
  ]);

  const statusText = config.bypassed
    ? "比較中"
    : !config.enabled
      ? "オフ"
      : isActive
        ? config.shadowEnabled && config.reflectionEnabled
          ? "影＋反射"
          : config.shadowEnabled
            ? "接地影"
            : "床反射"
        : "待機中";

  const activePresetMeta = config.presetId
    ? (GROUND_REFLECTION_PRESETS.find((preset) => preset.id === config.presetId) ?? null)
    : null;

  const handleApplyPreset = (presetId: GroundReflectionPresetId) => {
    if (disabled) return;
    if (config.presetId === presetId && config.enabled && !config.bypassed) return;
    sliderDrafts.cancelActive(undefined, false);
    onChange(applyGroundReflectionPreset(presetId));
  };

  const handleReset = () => {
    if (disabled) return;
    sliderDrafts.cancelActive(undefined, false);
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetGroundReflectionConfig());
  };

  return (
    <section
      data-testid="ground-reflection-panel"
      aria-label="接地影・床面リフレクション"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Enable Row */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Layers className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="ground-reflection-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              config.bypassed
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive
                  ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {statusText}
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="ground-reflection-master-toggle"
          aria-pressed={config.enabled}
          aria-label="接地影・床面リフレクションの有効切替"
          title={config.enabled ? "接地影・床面反射をオフにする" : "接地影・床面反射を有効にする"}
          onClick={() => onChange(toggleGroundReflectionEnabled(config))}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.enabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          {config.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{config.enabled ? "有効" : "オフ"}</span>
        </button>
      </div>

      {config.bypassed && (
        <div
          data-testid="ground-reflection-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          元画像と比較中 — 接地影・床面反射の適用前を表示しています
        </div>
      )}

      {/* 1-Click Japanese Studio Presets */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="flex items-center gap-1 font-medium text-[var(--text-secondary)]">
            <Sparkles className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
            <span>スタジオプリセット</span>
          </span>
          <span
            data-testid="ground-reflection-active-preset"
            className="truncate text-[10px] text-[var(--text-muted)]"
          >
            {activePresetMeta ? activePresetMeta.label : isActive ? "カスタム" : "未選択"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {GROUND_REFLECTION_PRESETS.map((preset) => {
            const selected = config.presetId === preset.id && config.enabled && !config.bypassed;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`ground-reflection-preset-${preset.id}`}
                data-ground-reflection-preset={preset.id}
                onClick={() => handleApplyPreset(preset.id)}
                className={`flex w-full items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{preset.label}</span>
                {selected && (
                  <span className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                    適用中
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Ground Cast Shadow Section */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`text-[10px] font-semibold ${
              shadowControlsDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            接地影（パースキャストシャドウ）
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="ground-reflection-shadow-toggle"
            aria-pressed={config.shadowEnabled}
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              onChange(
                updateGroundReflectionParams(config, { shadowEnabled: !config.shadowEnabled }),
              );
            }}
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.shadowEnabled && config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {config.shadowEnabled ? "オン" : "オフ"}
          </button>
        </div>

        <CompactSliderRow
          testId="ground-reflection-shadow-opacity"
          draftKey="shadowOpacity"
          label="影の濃さ"
          value={config.shadowOpacity}
          min={GROUND_SHADOW_OPACITY_MIN}
          max={GROUND_SHADOW_OPACITY_MAX}
          step={0.01}
          defaultValue={0.45}
          formatDisplayValue={formatPct}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowOpacity) =>
            onChange(updateGroundReflectionParams(config, { shadowOpacity }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-shadow-skew"
          draftKey="shadowSkewDeg"
          label="影の傾き（角度）"
          value={config.shadowSkewDeg}
          min={GROUND_SHADOW_SKEW_MIN}
          max={GROUND_SHADOW_SKEW_MAX}
          step={1}
          defaultValue={22}
          formatDisplayValue={formatSignedDeg}
          centeredZero
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowSkewDeg) =>
            onChange(updateGroundReflectionParams(config, { shadowSkewDeg }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-shadow-scale-y"
          draftKey="shadowScaleY"
          label="影の伸び・圧縮（縦）"
          value={config.shadowScaleY}
          min={GROUND_SHADOW_SCALE_Y_MIN}
          max={GROUND_SHADOW_SCALE_Y_MAX}
          step={0.02}
          defaultValue={0.38}
          formatDisplayValue={(v) => `${Math.round(v * 100)}%`}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowScaleY) =>
            onChange(updateGroundReflectionParams(config, { shadowScaleY }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-shadow-blur"
          draftKey="shadowBlurPx"
          label="影のぼかし"
          value={config.shadowBlurPx}
          min={GROUND_SHADOW_BLUR_MIN}
          max={GROUND_SHADOW_BLUR_MAX}
          step={1}
          defaultValue={10}
          formatDisplayValue={(v) => `${Math.round(v)}px`}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(shadowBlurPx) =>
            onChange(updateGroundReflectionParams(config, { shadowBlurPx }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-contact-tightness"
          draftKey="contactTightness"
          label="足元の密着影（AO）"
          value={config.contactTightness}
          min={GROUND_CONTACT_TIGHTNESS_MIN}
          max={GROUND_CONTACT_TIGHTNESS_MAX}
          step={0.01}
          defaultValue={0.65}
          formatDisplayValue={formatPct}
          disabled={shadowControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(contactTightness) =>
            onChange(updateGroundReflectionParams(config, { contactTightness }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-ground-offset"
          draftKey="groundOffsetPx"
          label="接地面の高さ調整"
          value={config.groundOffsetPx}
          min={GROUND_OFFSET_PX_MIN}
          max={GROUND_OFFSET_PX_MAX}
          step={1}
          defaultValue={0}
          formatDisplayValue={formatSignedPx}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(groundOffsetPx) =>
            onChange(updateGroundReflectionParams(config, { groundOffsetPx }))
          }
        />

        <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px]">
          <label
            htmlFor="ground-reflection-shadow-color"
            className={`truncate ${
              shadowControlsDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            影の色
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="ground-reflection-shadow-color"
              data-testid="ground-reflection-shadow-color"
              type="color"
              value={config.shadowColorHex}
              disabled={shadowControlsDisabled}
              onChange={(e) => {
                if (
                  shadowControlsDisabled ||
                  e.target.value.toLowerCase() === config.shadowColorHex.toLowerCase()
                ) {
                  return;
                }
                onChange(updateGroundReflectionParams(config, { shadowColorHex: e.target.value }));
              }}
              className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <span
              className={`font-mono text-[10px] uppercase ${
                shadowControlsDisabled
                  ? "text-[var(--select-fg-disabled)]"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {config.shadowColorHex}
            </span>
          </div>
        </div>
      </div>

      {/* Glossy Floor Mirror Reflection Section */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`text-[10px] font-semibold ${
              reflectionControlsDisabled
                ? "text-[var(--select-fg-disabled)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            床面リフレクション（鏡面反射）
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="ground-reflection-mirror-toggle"
            aria-pressed={config.reflectionEnabled}
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              onChange(
                updateGroundReflectionParams(config, {
                  reflectionEnabled: !config.reflectionEnabled,
                }),
              );
            }}
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-0 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.reflectionEnabled && config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {config.reflectionEnabled ? "オン" : "オフ"}
          </button>
        </div>

        <CompactSliderRow
          testId="ground-reflection-opacity"
          draftKey="reflectionOpacity"
          label="反射の濃さ"
          value={config.reflectionOpacity}
          min={GROUND_REFLECTION_OPACITY_MIN}
          max={GROUND_REFLECTION_OPACITY_MAX}
          step={0.01}
          defaultValue={0.48}
          formatDisplayValue={formatPct}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionOpacity) =>
            onChange(updateGroundReflectionParams(config, { reflectionOpacity }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-height-ratio"
          draftKey="reflectionHeightRatio"
          label="反射フェード高さ"
          value={config.reflectionHeightRatio}
          min={GROUND_REFLECTION_HEIGHT_RATIO_MIN}
          max={GROUND_REFLECTION_HEIGHT_RATIO_MAX}
          step={0.01}
          defaultValue={0.55}
          formatDisplayValue={formatPct}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionHeightRatio) =>
            onChange(updateGroundReflectionParams(config, { reflectionHeightRatio }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-fade-curve"
          draftKey="reflectionFadeCurve"
          label="減衰カーブ"
          value={config.reflectionFadeCurve}
          min={GROUND_REFLECTION_FADE_CURVE_MIN}
          max={GROUND_REFLECTION_FADE_CURVE_MAX}
          step={0.05}
          defaultValue={1.6}
          formatDisplayValue={(v) => v.toFixed(2)}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionFadeCurve) =>
            onChange(updateGroundReflectionParams(config, { reflectionFadeCurve }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-blur"
          draftKey="reflectionBlurPx"
          label="反射のぼかし"
          value={config.reflectionBlurPx}
          min={GROUND_REFLECTION_BLUR_MIN}
          max={GROUND_REFLECTION_BLUR_MAX}
          step={1}
          defaultValue={2}
          formatDisplayValue={(v) => `${Math.round(v)}px`}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionBlurPx) =>
            onChange(updateGroundReflectionParams(config, { reflectionBlurPx }))
          }
        />

        <CompactSliderRow
          testId="ground-reflection-gap"
          draftKey="reflectionGapPx"
          label="床面との隙間"
          value={config.reflectionGapPx}
          min={GROUND_REFLECTION_GAP_MIN}
          max={GROUND_REFLECTION_GAP_MAX}
          step={1}
          defaultValue={2}
          formatDisplayValue={formatSignedPx}
          disabled={reflectionControlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(reflectionGapPx) =>
            onChange(updateGroundReflectionParams(config, { reflectionGapPx }))
          }
        />
      </div>

      {/* Compare Original (Bypass) & Reset Action Row */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={disabled || !config.enabled}
          data-testid="ground-reflection-bypass-toggle"
          aria-pressed={config.bypassed}
          onClick={() => onChange(toggleGroundReflectionBypass(config))}
          className={`flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.bypassed
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SplitSquareHorizontal className="h-3 w-3 shrink-0" />
          <span className="truncate">{config.bypassed ? "比較解除" : "元画像と比較"}</span>
        </button>

        <button
          type="button"
          disabled={disabled || isDefault}
          data-testid="ground-reflection-reset-btn"
          onClick={handleReset}
          className="flex h-[24px] min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span className="truncate">リセット</span>
        </button>
      </div>
    </section>
  );
}
