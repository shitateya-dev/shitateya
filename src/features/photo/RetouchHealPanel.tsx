import {
  Bandage,
  Crosshair,
  Eye,
  EyeOff,
  Paintbrush,
  RotateCcw,
  Sparkles,
  SplitSquareHorizontal,
  Stamp,
  Undo2,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  hasActiveRetouchHeal,
  type LayerRetouchHealState,
  RETOUCH_BLEND_STRENGTH_MAX,
  RETOUCH_BLEND_STRENGTH_MIN,
  RETOUCH_HARDNESS_MAX,
  RETOUCH_HARDNESS_MIN,
  RETOUCH_OPACITY_MAX,
  RETOUCH_OPACITY_MIN,
  RETOUCH_RADIUS_PX_MAX,
  RETOUCH_RADIUS_PX_MIN,
  type RetouchMode,
} from "./retouchHealEngine";
import type { RetouchBrushParamsPatch } from "./retouchHealStore";

export interface RetouchHealPanelProps {
  state: LayerRetouchHealState;
  layerName?: string;
  paintActive: boolean;
  pickingCloneSource: boolean;
  disabled?: boolean;
  onSetMode: (mode: RetouchMode) => void;
  onUpdateBrushParams: (patch: RetouchBrushParamsPatch) => void;
  onTogglePaintActive: () => void;
  onStartPickCloneSource: () => void;
  onToggleEnabled: () => void;
  onToggleShowBeforeOriginal: (showBefore: boolean) => void;
  onUndoLastStroke: () => void;
  onClearStrokes: () => void;
  onQuickDemoHeal: () => void;
}

interface CompactRetouchSliderProps {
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

function CompactRetouchSlider({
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
}: CompactRetouchSliderProps) {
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

/**
 * Compact Japanese Non-Destructive Spot Healing Brush & Clone Stamp Inspector Panel.
 */
export function RetouchHealPanel({
  state,
  layerName,
  paintActive,
  pickingCloneSource,
  disabled = false,
  onSetMode,
  onUpdateBrushParams,
  onTogglePaintActive,
  onStartPickCloneSource,
  onToggleEnabled,
  onToggleShowBeforeOriginal,
  onUndoLastStroke,
  onClearStrokes,
  onQuickDemoHeal,
}: RetouchHealPanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const strokeCount = state.strokes.length;
  const spotHealCount = state.strokes.filter((s) => s.kind === "spot_heal").length;
  const cloneStampCount = strokeCount - spotHealCount;
  const isActive = hasActiveRetouchHeal(state);
  const controlsDisabled = disabled || !state.enabled;

  const prevValuesRef = useRef({
    layerName,
    activeMode: state.activeMode,
    radiusPx: state.radiusPx,
    hardness: state.hardness,
    opacity: state.opacity,
    blendStrength: state.blendStrength,
  });

  useEffect(() => {
    if (controlsDisabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [controlsDisabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevValuesRef.current;
    const contextChanged = prev.layerName !== layerName || prev.activeMode !== state.activeMode;
    const draggedValueChanged =
      (sliderDrafts.isKeyDragging("radius") && prev.radiusPx !== state.radiusPx) ||
      (sliderDrafts.isKeyDragging("hardness") && prev.hardness !== state.hardness) ||
      (sliderDrafts.isKeyDragging("opacity") && prev.opacity !== state.opacity) ||
      (sliderDrafts.isKeyDragging("blendStrength") && prev.blendStrength !== state.blendStrength);
    if (contextChanged || draggedValueChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevValuesRef.current = {
      layerName,
      activeMode: state.activeMode,
      radiusPx: state.radiusPx,
      hardness: state.hardness,
      opacity: state.opacity,
      blendStrength: state.blendStrength,
    };
  }, [
    layerName,
    state.activeMode,
    state.radiusPx,
    state.hardness,
    state.opacity,
    state.blendStrength,
    sliderDrafts,
  ]);

  const statusText = state.showBeforeOriginal
    ? "元画像比較中"
    : !state.enabled
      ? "一時無効"
      : strokeCount > 0
        ? `${strokeCount}回適用`
        : "未適用";

  return (
    <section
      data-testid="retouch-heal-panel"
      aria-label="スポット修復・コピースタンプ"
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
            {state.activeMode === "clone_stamp" ? (
              <Stamp className="h-2.5 w-2.5" strokeWidth={1.85} />
            ) : (
              <Bandage className="h-2.5 w-2.5" strokeWidth={1.85} />
            )}
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="retouch-heal-status-badge"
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
          data-testid="retouch-heal-master-toggle"
          aria-pressed={state.enabled}
          aria-label="レタッチの有効切替"
          title={state.enabled ? "レタッチを一時無効にする" : "レタッチを有効にする"}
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

      {/* Mode Switcher: Spot Heal / Clone Stamp */}
      <fieldset aria-label="レタッチ種別" className="m-0 grid grid-cols-2 gap-1 border-0 p-0">
        <button
          type="button"
          aria-pressed={state.activeMode === "spot_heal"}
          disabled={disabled}
          data-testid="retouch-mode-spot-heal"
          onClick={() => {
            if (disabled || state.activeMode === "spot_heal") return;
            sliderDrafts.cancelActive(undefined, false);
            onSetMode("spot_heal");
          }}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.activeMode === "spot_heal"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Bandage className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">スポット修復</span>
        </button>
        <button
          type="button"
          aria-pressed={state.activeMode === "clone_stamp"}
          disabled={disabled}
          data-testid="retouch-mode-clone-stamp"
          onClick={() => {
            if (disabled || state.activeMode === "clone_stamp") return;
            sliderDrafts.cancelActive(undefined, false);
            onSetMode("clone_stamp");
          }}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            state.activeMode === "clone_stamp"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Stamp className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span className="truncate">コピースタンプ</span>
        </button>
      </fieldset>

      {/* Interactive Canvas Painting Toggle + Clone Source Picker */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-paint-toggle-btn"
            aria-pressed={paintActive}
            onClick={onTogglePaintActive}
            className={`flex min-w-[136px] grow items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              paintActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
            }`}
          >
            <Paintbrush className="h-3 w-3 shrink-0" strokeWidth={1.9} />
            <span className="truncate">
              {paintActive ? "レタッチ描画を終了" : "レタッチ描画を開始"}
            </span>
          </button>

          {state.activeMode === "clone_stamp" && (
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="retouch-pick-source-btn"
              aria-pressed={pickingCloneSource}
              onClick={onStartPickCloneSource}
              className={`flex shrink-0 grow items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors sm:grow-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                pickingCloneSource
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Crosshair className="h-3 w-3 shrink-0" />
              <span>基準点を指定</span>
            </button>
          )}
        </div>

        <div
          data-testid="retouch-mode-guide"
          className="text-[10px] leading-snug text-[var(--text-muted)]"
        >
          {state.activeMode === "spot_heal" ? (
            "写真上のゴミやシミをクリック・ドラッグして周囲の質感へなじませます。"
          ) : pickingCloneSource ? (
            <span className="text-[var(--tone-cyan-fg)]">
              写真上のコピー元をクリックして基準点を決定してください。
            </span>
          ) : state.cloneSource ? (
            `コピー基準点: 横 ${Math.round(state.cloneSource.x * 100)}% / 縦 ${Math.round(state.cloneSource.y * 100)}%（Alt+クリックで再指定）`
          ) : (
            "Alt+クリックまたは「基準点を指定」でコピー元を選んでから描画します。"
          )}
        </div>
      </div>

      {/* Brush Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <CompactRetouchSlider
          testId="retouch-radius-slider"
          draftKey="radius"
          label="サイズ"
          value={state.radiusPx}
          min={RETOUCH_RADIUS_PX_MIN}
          max={RETOUCH_RADIUS_PX_MAX}
          suffix="px"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(radiusPx) => onUpdateBrushParams({ radiusPx })}
        />
        <CompactRetouchSlider
          testId="retouch-hardness-slider"
          draftKey="hardness"
          label="硬さ"
          value={state.hardness}
          min={RETOUCH_HARDNESS_MIN}
          max={RETOUCH_HARDNESS_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(hardness) => onUpdateBrushParams({ hardness })}
        />
        <CompactRetouchSlider
          testId="retouch-opacity-slider"
          draftKey="opacity"
          label="不透明度"
          value={state.opacity}
          min={RETOUCH_OPACITY_MIN}
          max={RETOUCH_OPACITY_MAX}
          suffix="%"
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onCommit={(opacity) => onUpdateBrushParams({ opacity })}
        />
        {state.activeMode === "spot_heal" ? (
          <CompactRetouchSlider
            testId="retouch-blend-strength-slider"
            draftKey="blendStrength"
            label="なじませ強さ"
            value={state.blendStrength}
            min={RETOUCH_BLEND_STRENGTH_MIN}
            max={RETOUCH_BLEND_STRENGTH_MAX}
            suffix="%"
            disabled={controlsDisabled}
            sliderDrafts={sliderDrafts}
            onCommit={(blendStrength) => onUpdateBrushParams({ blendStrength })}
          />
        ) : (
          <label
            className={`flex items-center justify-between gap-2 pt-0.5 text-[10px] ${
              controlsDisabled
                ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
                : "cursor-pointer text-[var(--text-secondary)]"
            }`}
          >
            <span>基準点を連動</span>
            <input
              type="checkbox"
              data-testid="retouch-aligned-checkbox"
              checked={state.aligned}
              disabled={controlsDisabled}
              onChange={(e) => {
                if (controlsDisabled || e.target.checked === state.aligned) return;
                onUpdateBrushParams({ aligned: e.target.checked });
              }}
              className="h-3.5 w-3.5 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
          </label>
        )}
      </div>

      {/* Before/After Compare + Undo / Clear + Quick Heal Helper */}
      <div className="space-y-1">
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="retouch-compare-btn"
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
            data-testid="retouch-undo-btn"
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
            data-testid="retouch-clear-btn"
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
          <span data-testid="retouch-stroke-summary" className="truncate tabular-nums">
            履歴: {strokeCount}件（修復 {spotHealCount} / 複製 {cloneStampCount}）
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-quick-heal-btn"
            onClick={onQuickDemoHeal}
            title="中央の写り込みをワンクリックでスポット修復"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Sparkles className="h-2.5 w-2.5 shrink-0" />
            <span>中央を試し修復</span>
          </button>
        </div>
      </div>
    </section>
  );
}
