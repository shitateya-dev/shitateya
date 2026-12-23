import { Eye, EyeOff, Grid, Move, RotateCcw, Scan, SplitSquareHorizontal } from "lucide-react";
import { useEffect } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyPerspectiveWarpPreset,
  hasActivePerspectiveWarp,
  isIdentityPerspectiveWarpConfig,
  PERSPECTIVE_CORNER_MAX,
  PERSPECTIVE_CORNER_META,
  PERSPECTIVE_CORNER_MIN,
  PERSPECTIVE_KEYSTONE_MAX,
  PERSPECTIVE_KEYSTONE_MIN,
  PERSPECTIVE_WARP_PRESETS,
  type PerspectiveCornerIndex,
  type PerspectiveInterpolationMode,
  type PerspectiveWarpConfig,
  type PerspectiveWarpPresetId,
  resetPerspectiveWarpConfig,
  togglePerspectiveWarpBypass,
  togglePerspectiveWarpEnabled,
  updatePerspectiveWarpCorner,
  updatePerspectiveWarpKeystone,
} from "./perspectiveWarpEngine";

export interface PerspectiveWarpPanelProps {
  config: PerspectiveWarpConfig;
  layerName?: string;
  editActive: boolean;
  disabled?: boolean;
  onChange: (next: PerspectiveWarpConfig) => void;
  onToggleEditActive: () => void;
  onReset?: () => void;
}

function formatSignedKeystone(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
  if (rounded > 0.04) return `+${text}`;
  if (Math.abs(rounded) < 0.05) return "0";
  return text;
}

interface PerspectiveKeystoneSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onChange: (value: number) => void;
}

function areWarpConfigsCoreEqual(a: PerspectiveWarpConfig, b: PerspectiveWarpConfig): boolean {
  if (
    a.enabled !== b.enabled ||
    a.bypassed !== b.bypassed ||
    a.interpolation !== b.interpolation ||
    a.presetId !== b.presetId ||
    Math.abs(a.verticalKeystone - b.verticalKeystone) > 1e-6 ||
    Math.abs(a.horizontalKeystone - b.horizontalKeystone) > 1e-6
  ) {
    return false;
  }
  return a.corners.every(
    (pt, i) => Math.abs(pt.x - b.corners[i].x) < 1e-6 && Math.abs(pt.y - b.corners[i].y) < 1e-6,
  );
}

function PerspectiveKeystoneSlider({
  testId,
  draftKey,
  label,
  value,
  disabled,
  sliderDrafts,
  onChange,
}: PerspectiveKeystoneSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = PERSPECTIVE_KEYSTONE_MAX - PERSPECTIVE_KEYSTONE_MIN;
  const ratio = Math.max(
    0,
    Math.min(1, (displayValue - PERSPECTIVE_KEYSTONE_MIN) / Math.max(1e-6, span)),
  );
  const fillLeftPct = Math.min(50, ratio * 100);
  const fillWidthPct = Math.abs(ratio * 100 - 50);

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
          className="min-w-[42px] shrink-0 cursor-pointer rounded-[2px] border border-transparent bg-[var(--bg-panel)] px-1 py-0 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {formatSignedKeystone(displayValue)}
        </button>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span
            aria-hidden="true"
            className="absolute top-[-3px] left-1/2 h-[8px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
          />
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
          min={PERSPECTIVE_KEYSTONE_MIN}
          max={PERSPECTIVE_KEYSTONE_MAX}
          step={1}
          value={displayValue}
          disabled={disabled}
          {...binding}
          onChange={(e) => binding?.onChange(e)}
          onDoubleClick={handleResetZero}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

/**
 * Compact Japanese Non-Destructive 4-Corner Perspective Warp / Distort & Keystone Correction Panel.
 */
export function PerspectiveWarpPanel({
  config,
  layerName,
  editActive,
  disabled = false,
  onChange,
  onToggleEditActive,
  onReset,
}: PerspectiveWarpPanelProps) {
  const isActive = hasActivePerspectiveWarp(config);
  const isIdentity = isIdentityPerspectiveWarpConfig(config);
  const controlsDisabled = disabled || !config.enabled;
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
      : editActive
        ? "編集中"
        : isActive
          ? "適用中"
          : "未適用";

  const handleApplyPreset = (presetId: PerspectiveWarpPresetId) => {
    if (disabled) return;
    if (presetId === "reset" && onReset) {
      onReset();
      return;
    }
    const next = applyPerspectiveWarpPreset(presetId, config);
    if (areWarpConfigsCoreEqual(config, next)) return;
    onChange(next);
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetPerspectiveWarpConfig(config.showGridOverlay));
  };

  const handleCornerInput = (cornerIndex: PerspectiveCornerIndex, axis: "x" | "y", raw: string) => {
    if (controlsDisabled) return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const next = updatePerspectiveWarpCorner(config, cornerIndex, { [axis]: parsed });
    if (Math.abs(next.corners[cornerIndex][axis] - config.corners[cornerIndex][axis]) < 1e-9) {
      return;
    }
    onChange(next);
  };

  return (
    <section
      data-testid="perspective-warp-panel"
      aria-label="透視変形・台形補正"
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
            <Scan className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="perspective-warp-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium ${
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
          data-testid="perspective-warp-master-toggle"
          aria-pressed={config.enabled}
          aria-label="透視変形・台形補正の有効切替"
          title={config.enabled ? "透視変形を一時無効にする" : "透視変形を有効にする"}
          onClick={() => onChange(togglePerspectiveWarpEnabled(config))}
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

      {/* Primary Interactive 4-Corner Drag Handle Toggle */}
      <button
        type="button"
        disabled={controlsDisabled}
        data-testid="perspective-warp-edit-toggle"
        aria-pressed={editActive}
        onClick={onToggleEditActive}
        className={`flex h-[26px] w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
          editActive
            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]/50"
            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
        }`}
      >
        <Move className="h-3 w-3 shrink-0" />
        <span>{editActive ? "四隅ドラッグ編集中（キャンバス上で移動）" : "四隅ドラッグ編集"}</span>
      </button>

      {(config.bypassed || !config.enabled) && (
        <div
          data-testid="perspective-warp-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          {config.bypassed
            ? "元画像と比較中 — 変形前の画素を表示しています"
            : "一時無効中 — 変形前の画素を表示しています"}
        </div>
      )}

      {/* Built-in Japanese Presets */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">プリセット</span>
          <span
            data-testid="perspective-warp-active-preset"
            className="truncate text-[10px] text-[var(--text-muted)]"
          >
            {config.presetId ? "プリセット適用中" : isActive ? "カスタム" : "標準"}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {PERSPECTIVE_WARP_PRESETS.map((preset) => {
            const selected = config.presetId === preset.id && config.enabled && !config.bypassed;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`perspective-warp-preset-${preset.id}`}
                data-perspective-preset={preset.id}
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
                    選択中
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Vertical & Horizontal Keystone Sliders */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="text-[10px] font-semibold text-[var(--text-muted)]">台形補正スライダー</div>
        <PerspectiveKeystoneSlider
          testId="perspective-warp-vertical-keystone-slider"
          draftKey="verticalKeystone"
          label="縦の台形補正（あおり）"
          value={config.verticalKeystone}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(verticalKeystone) =>
            onChange(updatePerspectiveWarpKeystone(config, { verticalKeystone }))
          }
        />
        <PerspectiveKeystoneSlider
          testId="perspective-warp-horizontal-keystone-slider"
          draftKey="horizontalKeystone"
          label="横の台形補正"
          value={config.horizontalKeystone}
          disabled={controlsDisabled}
          sliderDrafts={sliderDrafts}
          onChange={(horizontalKeystone) =>
            onChange(updatePerspectiveWarpKeystone(config, { horizontalKeystone }))
          }
        />
      </div>

      {/* Resampling Quality & 3x3 Guide Grid */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <label className="flex items-center justify-between gap-2 text-[10px]">
          <span className="shrink-0 text-[var(--text-secondary)]">補間方式</span>
          <select
            data-testid="perspective-warp-interpolation-select"
            aria-label="補間方式"
            disabled={controlsDisabled}
            value={config.interpolation}
            onChange={(e) => {
              const nextMode = e.target.value as PerspectiveInterpolationMode;
              if (nextMode === config.interpolation) return;
              onChange({
                ...config,
                interpolation: nextMode,
              });
            }}
            className="h-[22px] min-w-[132px] rounded-[2px] border border-[var(--select-border)] px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <option value="bicubic">バイキュービック（高精細）</option>
            <option value="bilinear">バイリニア（高速）</option>
          </select>
        </label>

        <label className="flex cursor-pointer items-center justify-between gap-2 text-[10px] text-[var(--text-secondary)]">
          <span className="flex min-w-0 items-center gap-1">
            <Grid className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            <span className="truncate">3×3 透視グリッドを表示（編集時のみ）</span>
          </span>
          <input
            type="checkbox"
            data-testid="perspective-warp-grid-toggle"
            aria-label="3×3 透視グリッドを表示"
            disabled={controlsDisabled}
            checked={config.showGridOverlay}
            onChange={(e) => {
              if (e.target.checked === config.showGridOverlay) return;
              onChange({
                ...config,
                showGridOverlay: e.target.checked,
              });
            }}
            className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Collapsible Numeric 4-Corner Coordinate Fine-Tuning */}
      <details
        data-testid="perspective-warp-coords-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
          <span>四隅の座標を数値で微調整</span>
          <span className="text-[10px] text-[var(--text-muted)]">開閉</span>
        </summary>
        <div
          data-testid="perspective-warp-coords-grid"
          className="grid grid-cols-2 gap-1 border-t border-[var(--border-subtle)] p-1.5 font-mono text-[10px] tabular-nums"
        >
          {PERSPECTIVE_CORNER_META.map((corner) => {
            const pt = config.corners[corner.index];
            return (
              <div
                key={corner.key}
                title={corner.title}
                className="flex items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5"
              >
                <span className="shrink-0 font-sans text-[10px] font-semibold text-[var(--text-secondary)]">
                  {corner.label}
                </span>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-muted)]">X</span>
                  <input
                    type="number"
                    data-testid={`perspective-warp-corner-${corner.key}-x`}
                    aria-label={`${corner.label} X座標`}
                    min={PERSPECTIVE_CORNER_MIN}
                    max={PERSPECTIVE_CORNER_MAX}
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
                    onChange={(e) => handleCornerInput(corner.index, "x", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
                <label className="flex min-w-0 flex-1 items-center gap-0.5">
                  <span className="text-[var(--text-muted)]">Y</span>
                  <input
                    type="number"
                    data-testid={`perspective-warp-corner-${corner.key}-y`}
                    aria-label={`${corner.label} Y座標`}
                    min={PERSPECTIVE_CORNER_MIN}
                    max={PERSPECTIVE_CORNER_MAX}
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
                    onChange={(e) => handleCornerInput(corner.index, "y", e.target.value)}
                    className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-0 text-right text-[10px] text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
              </div>
            );
          })}
        </div>
      </details>

      {/* Compare Original & Reset Row */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={disabled || isIdentity}
          data-testid="perspective-warp-bypass-btn"
          aria-pressed={config.bypassed}
          onClick={() => onChange(togglePerspectiveWarpBypass(config))}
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
          disabled={disabled || (isIdentity && config.enabled && !config.bypassed)}
          data-testid="perspective-warp-reset-btn"
          onClick={handleReset}
          className="flex items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span>初期値に戻す</span>
        </button>
      </div>
    </section>
  );
}
