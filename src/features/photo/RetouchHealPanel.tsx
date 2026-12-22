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
  label: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  disabled: boolean;
  onChange: (value: number) => void;
}

function CompactRetouchSlider({
  testId,
  label,
  value,
  min,
  max,
  suffix,
  disabled,
  onChange,
}: CompactRetouchSliderProps) {
  const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(1e-6, max - min)));
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-[var(--text-secondary)]">{label}</span>
        <span
          data-testid={`${testId}-value`}
          className="min-w-[40px] shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums"
        >
          {Math.round(value)}
          {suffix}
        </span>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span
            className="absolute top-0 left-0 h-[2px] bg-[var(--accent-focus)]"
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
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(Number.parseFloat(e.target.value))}
          className="st-range absolute inset-0 h-full w-full opacity-95"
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
  const strokeCount = state.strokes.length;
  const spotHealCount = state.strokes.filter((s) => s.kind === "spot_heal").length;
  const cloneStampCount = strokeCount - spotHealCount;
  const isActive = hasActiveRetouchHeal(state);
  const controlsDisabled = disabled || !state.enabled;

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
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--accent-focus)]"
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
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[9px] font-medium ${
              state.showBeforeOriginal || !state.enabled
                ? "bg-[rgba(217,164,65,0.14)] text-[var(--status-warn)]"
                : isActive
                  ? "bg-[var(--accent-tint)] text-[var(--accent-focus)]"
                  : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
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
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            state.enabled
              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "border-[var(--status-warn)]/60 bg-[rgba(217,164,65,0.12)] text-[var(--status-warn)]"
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
          onClick={() => onSetMode("spot_heal")}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            state.activeMode === "spot_heal"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Bandage className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span>スポット修復</span>
        </button>
        <button
          type="button"
          aria-pressed={state.activeMode === "clone_stamp"}
          disabled={disabled}
          data-testid="retouch-mode-clone-stamp"
          onClick={() => onSetMode("clone_stamp")}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            state.activeMode === "clone_stamp"
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Stamp className="h-3 w-3 shrink-0" strokeWidth={1.8} />
          <span>コピースタンプ</span>
        </button>
      </fieldset>

      {/* Interactive Canvas Painting Toggle + Clone Source Picker */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-paint-toggle-btn"
            aria-pressed={paintActive}
            onClick={onTogglePaintActive}
            className={`flex min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              paintActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--bg-canvas)]"
                : "border-[var(--accent-focus)]/70 bg-[var(--accent-tint)] text-[var(--text-primary)] hover:opacity-90"
            }`}
          >
            <Paintbrush className="h-3 w-3 shrink-0" strokeWidth={1.9} />
            <span>{paintActive ? "レタッチ描画を終了" : "レタッチ描画を開始"}</span>
          </button>

          {state.activeMode === "clone_stamp" && (
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="retouch-pick-source-btn"
              aria-pressed={pickingCloneSource}
              onClick={onStartPickCloneSource}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                pickingCloneSource
                  ? "border-[#38bdf8] bg-[#38bdf8]/20 text-[var(--text-primary)]"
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
          className="text-[9.5px] leading-snug text-[var(--text-muted)]"
        >
          {state.activeMode === "spot_heal" ? (
            "写真上のゴミやシミをクリック・ドラッグして周囲の質感へなじませます。"
          ) : pickingCloneSource ? (
            <span className="text-[#38bdf8]">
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
          label="サイズ"
          value={state.radiusPx}
          min={RETOUCH_RADIUS_PX_MIN}
          max={RETOUCH_RADIUS_PX_MAX}
          suffix="px"
          disabled={controlsDisabled}
          onChange={(radiusPx) => onUpdateBrushParams({ radiusPx })}
        />
        <CompactRetouchSlider
          testId="retouch-hardness-slider"
          label="硬さ"
          value={state.hardness}
          min={RETOUCH_HARDNESS_MIN}
          max={RETOUCH_HARDNESS_MAX}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(hardness) => onUpdateBrushParams({ hardness })}
        />
        <CompactRetouchSlider
          testId="retouch-opacity-slider"
          label="不透明度"
          value={state.opacity}
          min={RETOUCH_OPACITY_MIN}
          max={RETOUCH_OPACITY_MAX}
          suffix="%"
          disabled={controlsDisabled}
          onChange={(opacity) => onUpdateBrushParams({ opacity })}
        />
        {state.activeMode === "spot_heal" ? (
          <CompactRetouchSlider
            testId="retouch-blend-strength-slider"
            label="なじませ強さ"
            value={state.blendStrength}
            min={RETOUCH_BLEND_STRENGTH_MIN}
            max={RETOUCH_BLEND_STRENGTH_MAX}
            suffix="%"
            disabled={controlsDisabled}
            onChange={(blendStrength) => onUpdateBrushParams({ blendStrength })}
          />
        ) : (
          <label className="flex cursor-pointer items-center justify-between gap-2 pt-0.5 text-[10px] text-[var(--text-secondary)]">
            <span>基準点を連動</span>
            <input
              type="checkbox"
              data-testid="retouch-aligned-checkbox"
              checked={state.aligned}
              disabled={controlsDisabled}
              onChange={(e) => onUpdateBrushParams({ aligned: e.target.checked })}
              className="h-3.5 w-3.5 accent-[var(--accent-focus)]"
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
            className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              state.showBeforeOriginal
                ? "border-[var(--status-warn)] bg-[rgba(217,164,65,0.16)] text-[var(--status-warn)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
            <span>元画像と比較</span>
          </button>

          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="retouch-undo-btn"
            onClick={onUndoLastStroke}
            className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>1つ戻す</span>
          </button>

          <button
            type="button"
            disabled={disabled || strokeCount === 0}
            data-testid="retouch-clear-btn"
            onClick={onClearStrokes}
            className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>すべて戻す</span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-1.5 text-[9.5px] text-[var(--text-muted)]">
          <span data-testid="retouch-stroke-summary" className="truncate tabular-nums">
            履歴: {strokeCount}件（修復 {spotHealCount} / 複製 {cloneStampCount}）
          </span>
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="retouch-quick-heal-btn"
            onClick={onQuickDemoHeal}
            title="中央の写り込みをワンクリックでスポット修復"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[9.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Sparkles className="h-2.5 w-2.5 shrink-0" />
            <span>中央を試し修復</span>
          </button>
        </div>
      </div>
    </section>
  );
}
