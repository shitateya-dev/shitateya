import {
  Droplet,
  Droplets,
  Eye,
  EyeOff,
  Flame,
  Paintbrush,
  RotateCcw,
  SplitSquareHorizontal,
  Sun,
  Undo2,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  DODGE_BURN_EXPOSURE_MAX,
  DODGE_BURN_EXPOSURE_MIN,
  DODGE_BURN_HARDNESS_MAX,
  DODGE_BURN_HARDNESS_MIN,
  DODGE_BURN_RADIUS_PX_MAX,
  DODGE_BURN_RADIUS_PX_MIN,
  type DodgeBurnToolMode,
  hasActiveDodgeBurn,
  type LayerDodgeBurnState,
  TONAL_RANGE_LABELS,
  type TonalRangeTarget,
} from "./dodgeBurnEngine";
import type { DodgeBurnBrushParamsPatch } from "./dodgeBurnStore";

export interface DodgeBurnPanelProps {
  state: LayerDodgeBurnState;
  layerName?: string;
  paintActive: boolean;
  disabled?: boolean;
  onSetMode: (mode: DodgeBurnToolMode) => void;
  onSetRange: (range: TonalRangeTarget) => void;
  onUpdateBrushParams: (patch: DodgeBurnBrushParamsPatch) => void;
  onTogglePaintActive: () => void;
  onToggleEnabled: () => void;
  onToggleShowBeforeOriginal: (showBefore: boolean) => void;
  onUndoLastStroke: () => void;
  onClearStrokes: () => void;
}

interface CompactDodgeBurnSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onCommit: (value: number) => void;
}

function CompactDodgeBurnSlider({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  suffix,
  disabled,
  sliderDrafts,
  onCommit,
}: CompactDodgeBurnSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / Math.max(1e-6, max - min)));
  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const rounded = Math.round(nextVal);
        if (rounded === Math.round(value)) return;
        onCommit(rounded);
      });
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
        <span
          data-testid={`${testId}-value`}
          className={`min-w-[40px] shrink-0 rounded-[2px] border px-1 py-0 text-right font-mono text-[10px] tabular-nums ${
            disabled
              ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
              : "border-transparent bg-[var(--bg-panel)] text-[var(--text-primary)]"
          }`}
        >
          {Math.round(displayValue)}
          {suffix}
        </span>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span
            className={`absolute top-0 left-0 h-[2px] ${
              disabled ? "bg-[var(--select-border-disabled)]" : "bg-[var(--accent-focus)]"
            }`}
            style={{ width: `${ratio * 100}%` }}
          />
        </div>
        <input
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={1}
          value={displayValue}
          disabled={disabled}
          onPointerDown={binding?.onPointerDown}
          onChange={binding?.onChange}
          onPointerUp={binding?.onPointerUp}
          onPointerCancel={binding?.onPointerCancel}
          onLostPointerCapture={binding?.onLostPointerCapture}
          onKeyDown={binding?.onKeyDown}
          className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

const TONAL_RANGE_OPTIONS: readonly TonalRangeTarget[] = ["shadows", "midtones", "highlights"];

/**
 * Compact Japanese Non-Destructive Dodge / Burn / Sponge Retouch Inspector Panel.
 */
export function DodgeBurnPanel({
  state,
  layerName,
  paintActive,
  disabled = false,
  onSetMode,
  onSetRange,
  onUpdateBrushParams,
  onTogglePaintActive,
  onToggleEnabled,
  onToggleShowBeforeOriginal,
  onUndoLastStroke,
  onClearStrokes,
}: DodgeBurnPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const strokeCount = state.strokes.length;
  const isActive = hasActiveDodgeBurn(state);
  const controlsDisabled = disabled || !state.enabled;
  const isSpongeMode = state.mode === "sponge_saturate" || state.mode === "sponge_desaturate";

  const prevValuesRef = useRef({
    exposurePct: state.exposurePct,
    radiusPx: state.radiusPx,
    hardness: state.hardness,
    layerName,
    mode: state.mode,
    range: state.range,
  });

  useEffect(() => {
    if (controlsDisabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [controlsDisabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevValuesRef.current;
    const contextChanged =
      prev.layerName !== layerName || prev.mode !== state.mode || prev.range !== state.range;
    const draggedValueChanged =
      (sliderDrafts.isKeyDragging("exposure") && prev.exposurePct !== state.exposurePct) ||
      (sliderDrafts.isKeyDragging("radius") && prev.radiusPx !== state.radiusPx) ||
      (sliderDrafts.isKeyDragging("hardness") && prev.hardness !== state.hardness);
    if (contextChanged || draggedValueChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevValuesRef.current = {
      exposurePct: state.exposurePct,
      radiusPx: state.radiusPx,
      hardness: state.hardness,
      layerName,
      mode: state.mode,
      range: state.range,
    };
  }, [
    layerName,
    state.mode,
    state.range,
    state.exposurePct,
    state.radiusPx,
    state.hardness,
    sliderDrafts,
  ]);

  const statusText = state.showBeforeOriginal
    ? "元画像比較中"
    : !state.enabled
      ? "一時無効"
      : strokeCount > 0
        ? `${strokeCount}回適用`
        : "未適用";

  const dodgeCount = state.strokes.filter((s) => s.mode === "dodge").length;
  const burnCount = state.strokes.filter((s) => s.mode === "burn").length;
  const spongeCount = strokeCount - dodgeCount - burnCount;

  return (
    <section
      data-testid="dodge-burn-panel"
      aria-label="覆い焼き・焼き込み・スポンジ"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Visibility Row */}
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
            {state.mode === "dodge" ? (
              <Sun className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : state.mode === "burn" ? (
              <Flame className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : state.mode === "sponge_saturate" ? (
              <Droplets className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : (
              <Droplet className="h-2.5 w-2.5" strokeWidth={1.85} />
            )}
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="dodge-burn-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1 py-0 text-[10px] font-medium ${
              state.showBeforeOriginal || !state.enabled
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive
                  ? "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {statusText}
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="dodge-burn-master-toggle"
          aria-pressed={state.enabled}
          aria-label="覆い焼き・焼き込みの有効切替"
          title={
            state.enabled ? "覆い焼き・焼き込みを一時無効にする" : "覆い焼き・焼き込みを有効にする"
          }
          onClick={onToggleEnabled}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.enabled
              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {state.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{state.enabled ? "有効" : "無効"}</span>
        </button>
      </div>

      {/* Mode Switcher: 2x2 Grid (Dodge / Burn / Sponge Saturate / Sponge Desaturate) */}
      <fieldset aria-label="ブラシ種別" className="m-0 grid grid-cols-2 gap-1 border-0 p-0">
        <button
          type="button"
          aria-pressed={state.mode === "dodge"}
          disabled={disabled}
          data-testid="dodge-burn-mode-dodge"
          onClick={() => {
            if (disabled || state.mode === "dodge") return;
            sliderDrafts.cancelActive(undefined, false);
            onSetMode("dodge");
          }}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "dodge"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Sun className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">覆い焼き (明るく)</span>
        </button>
        <button
          type="button"
          aria-pressed={state.mode === "burn"}
          disabled={disabled}
          data-testid="dodge-burn-mode-burn"
          onClick={() => {
            if (disabled || state.mode === "burn") return;
            sliderDrafts.cancelActive(undefined, false);
            onSetMode("burn");
          }}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "burn"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Flame className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">焼き込み (暗く)</span>
        </button>
        <button
          type="button"
          aria-pressed={state.mode === "sponge_saturate"}
          disabled={disabled}
          data-testid="dodge-burn-mode-sponge-saturate"
          onClick={() => {
            if (disabled || state.mode === "sponge_saturate") return;
            sliderDrafts.cancelActive(undefined, false);
            onSetMode("sponge_saturate");
          }}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "sponge_saturate"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Droplets className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">彩度アップ</span>
        </button>
        <button
          type="button"
          aria-pressed={state.mode === "sponge_desaturate"}
          disabled={disabled}
          data-testid="dodge-burn-mode-sponge-desaturate"
          onClick={() => {
            if (disabled || state.mode === "sponge_desaturate") return;
            sliderDrafts.cancelActive(undefined, false);
            onSetMode("sponge_desaturate");
          }}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.mode === "sponge_desaturate"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Droplet className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">彩度ダウン</span>
        </button>
      </fieldset>

      {/* Interactive Canvas Paint Toggle */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <button
          type="button"
          disabled={controlsDisabled}
          data-testid="dodge-burn-paint-toggle-btn"
          aria-pressed={paintActive}
          onClick={onTogglePaintActive}
          className={`flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            paintActive
              ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
              : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
          }`}
        >
          <Paintbrush className="h-3 w-3 shrink-0" strokeWidth={1.9} />
          <span>キャンバス上で描画</span>
          {paintActive && (
            <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] font-bold text-[var(--text-primary)]">
              描画中
            </span>
          )}
        </button>

        <div
          data-testid="dodge-burn-mode-guide"
          className="text-[10px] leading-snug text-[var(--text-muted)]"
        >
          {state.mode === "dodge"
            ? "対象階調を保ちながら、なぞった部分だけを自然に明るく引き上げます。"
            : state.mode === "burn"
              ? "対象階調を保ちながら、なぞった部分の陰影を自然に引き締めます。"
              : state.mode === "sponge_saturate"
                ? "なぞった主役部分の彩度だけを滑らかに鮮やかへ引き上げます。"
                : "なぞった背景などの彩度だけを滑らかに抑えて視線を誘導します。"}
        </div>
      </div>

      {/* Tonal Range Target Selector */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="text-[var(--text-secondary)]">対象階調</span>
          <span className="text-[10px] text-[var(--text-muted)]">
            {isSpongeMode ? "スポンジは全階調に作用" : TONAL_RANGE_LABELS[state.range]}
          </span>
        </div>
        <fieldset aria-label="対象階調" className="m-0 grid grid-cols-3 gap-1 border-0 p-0">
          {TONAL_RANGE_OPTIONS.map((rangeOption) => {
            const selected = state.range === rangeOption;
            return (
              <button
                key={rangeOption}
                type="button"
                aria-pressed={selected}
                disabled={controlsDisabled}
                data-testid={`dodge-burn-range-${rangeOption}`}
                onClick={() => {
                  if (controlsDisabled || selected) return;
                  sliderDrafts.cancelActive(undefined, false);
                  onSetRange(rangeOption);
                }}
                className={`flex min-w-0 items-center justify-center whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{TONAL_RANGE_LABELS[rangeOption]}</span>
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Brush Sliders & Protect Tones */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <CompactDodgeBurnSlider
          testId="dodge-burn-exposure-slider"
          draftKey="exposure"
          label="強さ"
          value={state.exposurePct}
          min={DODGE_BURN_EXPOSURE_MIN}
          max={DODGE_BURN_EXPOSURE_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(exposurePct) => onUpdateBrushParams({ exposurePct })}
        />
        <CompactDodgeBurnSlider
          testId="dodge-burn-radius-slider"
          draftKey="radius"
          label="サイズ"
          value={state.radiusPx}
          min={DODGE_BURN_RADIUS_PX_MIN}
          max={DODGE_BURN_RADIUS_PX_MAX}
          suffix="px"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(radiusPx) => onUpdateBrushParams({ radiusPx })}
        />
        <CompactDodgeBurnSlider
          testId="dodge-burn-hardness-slider"
          draftKey="hardness"
          label="硬さ"
          value={state.hardness}
          min={DODGE_BURN_HARDNESS_MIN}
          max={DODGE_BURN_HARDNESS_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(hardness) => onUpdateBrushParams({ hardness })}
        />
        <label
          className={`flex items-center justify-between gap-2 pt-0.5 text-[10px] ${
            controlsDisabled
              ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
              : "cursor-pointer text-[var(--text-secondary)]"
          }`}
        >
          <span>色味を保護</span>
          <input
            type="checkbox"
            data-testid="dodge-burn-protect-tones-checkbox"
            checked={state.protectTones}
            disabled={controlsDisabled}
            onChange={(e) => {
              if (controlsDisabled || e.target.checked === state.protectTones) return;
              onUpdateBrushParams({ protectTones: e.target.checked });
            }}
            className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Compare / Undo / Reset Row */}
      <div className="space-y-1">
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="dodge-burn-compare-btn"
            aria-pressed={state.showBeforeOriginal}
            onClick={() => onToggleShowBeforeOriginal(!state.showBeforeOriginal)}
            className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.showBeforeOriginal
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">元画像と比較</span>
          </button>

          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="dodge-burn-undo-btn"
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              onUndoLastStroke();
            }}
            className="flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">1つ戻す</span>
          </button>

          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="dodge-burn-clear-btn"
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              onClearStrokes();
            }}
            className="flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">すべて戻す</span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-1.5 text-[10px] text-[var(--text-muted)]">
          <span data-testid="dodge-burn-stroke-summary" className="truncate tabular-nums">
            履歴: {strokeCount}件（覆い焼き {dodgeCount} / 焼き込み {burnCount} / スポンジ{" "}
            {spongeCount}）
          </span>
        </div>
      </div>
    </section>
  );
}
