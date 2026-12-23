import {
  CheckCircle2,
  Eye,
  EyeOff,
  PenTool,
  RotateCcw,
  Scissors,
  SplitSquareHorizontal,
  Trash2,
  Undo2,
} from "lucide-react";
import { useEffect } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyPenCutoutPreset,
  closePenCutoutPath,
  hasActivePenCutout,
  isDefaultPenCutoutConfig,
  PEN_CUTOUT_EXPAND_MAX,
  PEN_CUTOUT_EXPAND_MIN,
  PEN_CUTOUT_FEATHER_MAX,
  PEN_CUTOUT_FEATHER_MIN,
  PEN_CUTOUT_MIN_CLOSED_POINTS,
  PEN_CUTOUT_PRESETS,
  type PenCutoutConfig,
  type PenCutoutCurveMode,
  type PenCutoutPresetId,
  removeLastPenCutoutPoint,
  removePenCutoutPoint,
  reopenPenCutoutPath,
  resetPenCutoutConfig,
  togglePenCutoutBypass,
  togglePenCutoutEnabled,
  updatePenCutoutPoint,
} from "./penCutoutEngine";

export interface PenCutoutPanelProps {
  config: PenCutoutConfig;
  layerName?: string;
  editActive: boolean;
  disabled?: boolean;
  onChange: (next: PenCutoutConfig) => void;
  onToggleEditActive: () => void;
  onReset?: () => void;
}

function formatPxValue(value: number, signed = false): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  if (signed && rounded > 0.04) return `+${text}px`;
  if (Math.abs(rounded) < 0.05) return "0px";
  return `${text}px`;
}

interface PenCutoutSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  bipolar?: boolean;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onChange: (value: number) => void;
}

function arePenCutoutConfigsEqual(a: PenCutoutConfig, b: PenCutoutConfig): boolean {
  if (
    a.enabled !== b.enabled ||
    a.bypassed !== b.bypassed ||
    a.closed !== b.closed ||
    a.invert !== b.invert ||
    a.curveMode !== b.curveMode ||
    a.presetId !== b.presetId ||
    Math.abs(a.featherPx - b.featherPx) > 1e-6 ||
    Math.abs(a.expandPx - b.expandPx) > 1e-6 ||
    a.points.length !== b.points.length
  ) {
    return false;
  }
  return a.points.every(
    (pt, i) => Math.abs(pt.x - b.points[i].x) < 1e-6 && Math.abs(pt.y - b.points[i].y) < 1e-6,
  );
}

function PenCutoutSlider({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  bipolar = false,
  disabled,
  sliderDrafts,
  onChange,
}: PenCutoutSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = Math.max(1e-6, max - min);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / span));
  const fillLeftPct = bipolar ? Math.min(50, ratio * 100) : 0;
  const fillWidthPct = bipolar ? Math.abs(ratio * 100 - 50) : ratio * 100;

  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (Math.abs(nextVal - value) > 1e-6) {
          onChange(nextVal);
        }
      });

  const handleResetZero = () => {
    if (disabled || Math.abs(value) < 1e-6) return;
    onChange(0);
  };

  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-[var(--text-secondary)]">{label}</span>
        <button
          type="button"
          disabled={disabled}
          data-testid={`${testId}-value`}
          onDoubleClick={handleResetZero}
          title="ダブルクリックで 0 に戻す"
          className="min-w-[46px] shrink-0 cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatPxValue(displayValue, bipolar)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          {bipolar && (
            <span
              aria-hidden="true"
              className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
            />
          )}
          <span
            className="absolute top-0 h-[2px] bg-[var(--accent-focus)]"
            style={{ left: `${fillLeftPct}%`, width: `${fillWidthPct}%` }}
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
          {...binding}
          onChange={(e) => binding?.onChange(e)}
          onDoubleClick={handleResetZero}
          className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

/**
 * Compact Japanese Non-Destructive Pen / Polygonal Lasso & Smooth Bézier Cutout Mask Panel.
 */
export function PenCutoutPanel({
  config,
  layerName,
  editActive,
  disabled = false,
  onChange,
  onToggleEditActive,
  onReset,
}: PenCutoutPanelProps) {
  const isActive = hasActivePenCutout(config);
  const isDefault = isDefaultPenCutoutConfig(config);
  const controlsDisabled = disabled || !config.enabled;
  const pointCount = config.points.length;
  const canClose = !config.closed && pointCount >= PEN_CUTOUT_MIN_CLOSED_POINTS;
  const sliderDrafts = useStudioRangeSliderDrafts();

  useEffect(() => {
    if (controlsDisabled) {
      sliderDrafts.cancelActive();
    }
  }, [controlsDisabled, sliderDrafts]);

  const statusText = config.bypassed
    ? "比較中"
    : !config.enabled
      ? "一時無効"
      : isActive
        ? `切抜中(${pointCount}点)`
        : editActive || pointCount > 0
          ? `描画中(${pointCount}点)`
          : "未作成";

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetPenCutoutConfig(config.showPathOverlay));
  };

  const handleApplyPreset = (presetId: PenCutoutPresetId) => {
    if (disabled) return;
    const next = applyPenCutoutPreset(presetId, config);
    if (arePenCutoutConfigsEqual(config, next)) return;
    onChange(next);
  };

  const handlePointCoordChange = (pointId: string, axis: "x" | "y", raw: string) => {
    if (controlsDisabled) return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const prevPt = config.points.find((p) => p.id === pointId);
    const next = updatePenCutoutPoint(config, pointId, { [axis]: parsed });
    const nextPt = next.points.find((p) => p.id === pointId);
    if (prevPt && nextPt && Math.abs(prevPt[axis] - nextPt[axis]) < 1e-9) return;
    onChange(next);
  };

  return (
    <section
      data-testid="pen-cutout-panel"
      aria-label="ペン切り抜き（自由輪郭パス）"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Top Status & Master Visibility Row */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive || editActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Scissors className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="pen-cutout-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium tabular-nums ${
              config.bypassed || !config.enabled
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive || editActive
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
          data-testid="pen-cutout-master-toggle"
          aria-pressed={config.enabled}
          aria-label="ペン切り抜きの有効切替"
          title={config.enabled ? "ペン切り抜きを一時無効にする" : "ペン切り抜きを有効にする"}
          onClick={() => onChange(togglePenCutoutEnabled(config))}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.enabled
              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {config.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{config.enabled ? "有効" : "無効"}</span>
        </button>
      </div>

      {/* Primary Interactive Draw Toggle */}
      <button
        type="button"
        disabled={controlsDisabled}
        data-testid="pen-cutout-edit-toggle"
        aria-pressed={editActive}
        onClick={onToggleEditActive}
        className={`flex h-[26px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
          editActive
            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]/50"
            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        <PenTool className="h-3 w-3 shrink-0" />
        <span>
          {editActive ? "輪郭パス編集中（画面をクリック・ドラッグ）" : "画面上で輪郭を描く"}
        </span>
      </button>

      {/* Path Close / Undo Point Actions */}
      <div className="grid grid-cols-2 gap-1">
        {config.closed ? (
          <button
            type="button"
            disabled={controlsDisabled}
            data-testid="pen-cutout-reopen-btn"
            onClick={() => onChange(reopenPenCutoutPath(config))}
            className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <PenTool className="h-2.5 w-2.5 shrink-0" />
            <span>パスを開いて編集</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={controlsDisabled || !canClose}
            data-testid="pen-cutout-close-btn"
            onClick={() => onChange(closePenCutoutPath(config))}
            className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              canClose
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/25"
                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
            <span>パスを閉じて切り抜き</span>
          </button>
        )}

        <button
          type="button"
          disabled={controlsDisabled || pointCount === 0}
          data-testid="pen-cutout-undo-point-btn"
          onClick={() => onChange(removeLastPenCutoutPoint(config))}
          className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Undo2 className="h-2.5 w-2.5 shrink-0" />
          <span>最後の点を戻す</span>
        </button>
      </div>

      {(config.bypassed || !config.enabled) && (
        <div
          data-testid="pen-cutout-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          {config.bypassed
            ? "元画像と比較中 — 切り抜き前の画素を表示しています"
            : "一時無効中 — 切り抜き前の画素を表示しています"}
        </div>
      )}

      {/* Curve Mode & Inside/Outside Direction */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <label className="flex items-center justify-between gap-2 text-[10px]">
          <span className="shrink-0 text-[var(--text-secondary)]">輪郭モード</span>
          <select
            data-testid="pen-cutout-curve-mode-select"
            aria-label="輪郭モード"
            disabled={controlsDisabled}
            value={config.curveMode}
            onChange={(e) => {
              const nextMode = e.target.value as PenCutoutCurveMode;
              if (nextMode === config.curveMode) return;
              onChange({
                ...config,
                curveMode: nextMode,
              });
            }}
            className="h-[22px] min-w-[136px] rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <option value="polygon">直線（多角形パス）</option>
            <option value="smooth_bezier">滑らかな曲線（ベジェ）</option>
          </select>
        </label>

        <div className="space-y-1">
          <div className="text-[10px] font-medium text-[var(--text-secondary)]">切り抜き範囲</div>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="pen-cutout-keep-inside-btn"
              aria-pressed={!config.invert}
              onClick={() => {
                if (!config.invert) return;
                onChange({ ...config, invert: false });
              }}
              className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                !config.invert
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              内側を残す
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="pen-cutout-keep-outside-btn"
              aria-pressed={config.invert}
              onClick={() => {
                if (config.invert) return;
                onChange({ ...config, invert: true });
              }}
              className={`rounded-[2px] border px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                config.invert
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              外側を残す
            </button>
          </div>
        </div>
      </div>

      {/* Feather & Edge Expand/Contract Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="text-[10px] font-semibold text-[var(--text-muted)]">境界の仕上げ</div>
        <PenCutoutSlider
          testId="pen-cutout-feather-slider"
          draftKey="featherPx"
          label="境界ぼかし（フェザー）"
          value={config.featherPx}
          min={PEN_CUTOUT_FEATHER_MIN}
          max={PEN_CUTOUT_FEATHER_MAX}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(featherPx) => onChange({ ...config, featherPx })}
        />
        <PenCutoutSlider
          testId="pen-cutout-expand-slider"
          draftKey="expandPx"
          label="輪郭の拡張・縮小"
          value={config.expandPx}
          min={PEN_CUTOUT_EXPAND_MIN}
          max={PEN_CUTOUT_EXPAND_MAX}
          bipolar
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(expandPx) => onChange({ ...config, expandPx })}
        />
      </div>

      {/* Built-in Japanese Presets */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">切り抜きプリセット</span>
          <span
            data-testid="pen-cutout-active-preset"
            className="truncate text-[10px] text-[var(--text-muted)]"
          >
            {config.presetId ? "プリセット適用中" : isActive ? "カスタムパス" : "標準"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {PEN_CUTOUT_PRESETS.map((preset) => {
            const selected = config.presetId === preset.id && config.enabled && !config.bypassed;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`pen-cutout-preset-${preset.id}`}
                data-pen-cutout-preset={preset.id}
                onClick={() => handleApplyPreset(preset.id)}
                className={`flex w-full items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate">{preset.label}</span>
                {selected && (
                  <span className="shrink-0 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] font-semibold text-[var(--tone-blue-fg)]">
                    選択中
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Overlay Guide Toggle */}
      <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
          <span className="truncate">編集パス線をプレビューに表示（書出には非反映）</span>
          <input
            type="checkbox"
            data-testid="pen-cutout-overlay-toggle"
            aria-label="編集パス線をプレビューに表示"
            disabled={controlsDisabled}
            checked={config.showPathOverlay}
            onChange={(e) => {
              if (e.target.checked === config.showPathOverlay) return;
              onChange({ ...config, showPathOverlay: e.target.checked });
            }}
            className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Collapsible Vertex List & Numeric Fine-Tuning */}
      <details
        data-testid="pen-cutout-points-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
          <span>頂点座標を数値で微調整 ({pointCount}点)</span>
          <span className="text-[10px] text-[var(--text-muted)]">開閉</span>
        </summary>
        <div
          data-testid="pen-cutout-points-list"
          className="max-h-36 space-y-1 overflow-y-auto border-t border-[var(--border-subtle)] p-1.5 font-mono text-[10px] tabular-nums"
        >
          {pointCount === 0 ? (
            <p className="font-sans text-[10px] text-[var(--text-muted)]">
              「画面上で輪郭を描く」を押してキャンバス上をクリックすると頂点が追加されます。
            </p>
          ) : (
            config.points.map((pt, index) => (
              <div
                key={pt.id}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5"
              >
                <span className="w-5 shrink-0 font-sans text-[10px] font-semibold text-[var(--text-secondary)]">
                  #{index + 1}
                </span>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-muted)]">X</span>
                  <input
                    type="number"
                    data-testid={`pen-cutout-point-${index}-x`}
                    aria-label={`頂点${index + 1} X座標`}
                    min={0}
                    max={1}
                    step={0.01}
                    value={pt.x}
                    disabled={controlsDisabled}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Escape" || e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.blur();
                      }
                    }}
                    onChange={(e) => handlePointCoordChange(pt.id, "x", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-muted)]">Y</span>
                  <input
                    type="number"
                    data-testid={`pen-cutout-point-${index}-y`}
                    aria-label={`頂点${index + 1} Y座標`}
                    min={0}
                    max={1}
                    step={0.01}
                    value={pt.y}
                    disabled={controlsDisabled}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Escape" || e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        e.currentTarget.blur();
                      }
                    }}
                    onChange={(e) => handlePointCoordChange(pt.id, "y", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
                <button
                  type="button"
                  disabled={controlsDisabled}
                  data-testid={`pen-cutout-point-${index}-delete`}
                  aria-label={`頂点${index + 1}を削除`}
                  title="この頂点を削除"
                  onClick={() => onChange(removePenCutoutPoint(config, pt.id))}
                  className="shrink-0 rounded-[2px] border border-transparent p-0.5 text-[var(--text-muted)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </details>

      {/* Compare Original & Reset Row */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={disabled || !config.closed || pointCount < PEN_CUTOUT_MIN_CLOSED_POINTS}
          data-testid="pen-cutout-bypass-btn"
          aria-pressed={config.bypassed}
          onClick={() => onChange(togglePenCutoutBypass(config))}
          className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.bypassed
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
          <span>元画像と比較</span>
        </button>

        <button
          type="button"
          disabled={disabled || (isDefault && config.enabled && !config.bypassed)}
          data-testid="pen-cutout-reset-btn"
          onClick={handleReset}
          className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>リセット</span>
        </button>
      </div>
    </section>
  );
}
