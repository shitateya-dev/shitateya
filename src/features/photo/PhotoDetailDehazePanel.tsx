import { Eye, EyeOff, RotateCcw, Sparkles, SplitSquareHorizontal } from "lucide-react";
import { useEffect, useRef } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  hasActivePhotoDetailDehaze,
  hasNonZeroPhotoDetailParams,
  PHOTO_DETAIL_CHROMA_NR_MAX,
  PHOTO_DETAIL_CHROMA_NR_MIN,
  PHOTO_DETAIL_CLARITY_MAX,
  PHOTO_DETAIL_CLARITY_MIN,
  PHOTO_DETAIL_DEHAZE_MAX,
  PHOTO_DETAIL_DEHAZE_MIN,
  PHOTO_DETAIL_LUMA_NR_MAX,
  PHOTO_DETAIL_LUMA_NR_MIN,
  PHOTO_DETAIL_PRESETS,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MAX,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MIN,
  PHOTO_DETAIL_SHARPEN_RADIUS_MAX,
  PHOTO_DETAIL_SHARPEN_RADIUS_MIN,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN,
  PHOTO_DETAIL_TEXTURE_MAX,
  PHOTO_DETAIL_TEXTURE_MIN,
  type PhotoDetailDehazeSpec,
  type PhotoDetailPresetId,
} from "./photoDetailDehazeEngine";
import type { PhotoDetailDehazeParamsPatch } from "./photoDetailDehazeStore";

export interface PhotoDetailDehazePanelProps {
  spec: PhotoDetailDehazeSpec;
  layerName?: string;
  disabled?: boolean;
  onUpdateParams: (patch: PhotoDetailDehazeParamsPatch) => void;
  onApplyPreset: (presetId: PhotoDetailPresetId) => void;
  onToggleEnabled: () => void;
  onToggleShowBeforeOriginal: (showBefore: boolean) => void;
  onReset: () => void;
}

interface CompactDetailSliderProps {
  testId: string;
  draftKey: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  bipolar?: boolean;
  decimals?: number;
  suffix?: string;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onCommit: (value: number) => void;
}

function CompactDetailSlider({
  testId,
  draftKey,
  label,
  value,
  min,
  max,
  step = 1,
  bipolar = false,
  decimals = 0,
  suffix = "",
  disabled,
  sliderDrafts,
  onCommit,
}: CompactDetailSliderProps) {
  const displayValue = sliderDrafts.getValue(draftKey, value);
  const span = Math.max(1e-6, max - min);
  const ratio = Math.max(0, Math.min(1, (displayValue - min) / span));
  const formatted =
    decimals > 0
      ? displayValue.toFixed(decimals)
      : bipolar && displayValue > 0
        ? `+${Math.round(displayValue)}`
        : `${Math.round(displayValue)}`;

  const fillLeftPct = bipolar ? (displayValue >= 0 ? 50 : ratio * 100) : 0;
  const fillWidthPct = bipolar ? Math.abs(ratio * 100 - 50) : ratio * 100;

  const binding = disabled
    ? undefined
    : sliderDrafts.bindRange(draftKey, value, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const normalized =
          decimals > 0
            ? Math.round(nextVal * 10 ** decimals) / 10 ** decimals
            : Math.round(nextVal);
        if (Math.abs(normalized - value) < 1e-6) return;
        onCommit(normalized);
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
          className={`min-w-[44px] shrink-0 rounded-[2px] border px-1 py-0 text-right font-mono text-[10px] tabular-nums ${
            disabled
              ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
              : "border-transparent bg-[var(--bg-panel)] text-[var(--text-primary)]"
          }`}
        >
          {formatted}
          {suffix}
        </span>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          {bipolar && (
            <span
              aria-hidden="true"
              className="absolute top-[-2px] left-1/2 h-[6px] w-[1px] -translate-x-1/2 bg-[var(--text-muted)]"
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
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

/**
 * Compact Japanese Non-Destructive Camera Raw Detail, Dehaze, Unsharp Mask & Noise Reduction Studio Panel.
 */
export function PhotoDetailDehazePanel({
  spec,
  layerName,
  disabled = false,
  onUpdateParams,
  onApplyPreset,
  onToggleEnabled,
  onToggleShowBeforeOriginal,
  onReset,
}: PhotoDetailDehazePanelProps) {
  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const hasParams = hasNonZeroPhotoDetailParams(spec);
  const isActive = hasActivePhotoDetailDehaze(spec);

  const prevRef = useRef({
    layerName,
    dehaze: spec.dehaze,
    clarity: spec.clarity,
    texture: spec.texture,
    sharpenAmount: spec.sharpenAmount,
    sharpenRadius: spec.sharpenRadius,
    sharpenThreshold: spec.sharpenThreshold,
    lumaNoiseReduction: spec.lumaNoiseReduction,
    chromaNoiseReduction: spec.chromaNoiseReduction,
  });

  useEffect(() => {
    if (disabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [disabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevRef.current;
    const draggedChanged =
      prev.layerName !== layerName ||
      (sliderDrafts.isKeyDragging("dehaze") && prev.dehaze !== spec.dehaze) ||
      (sliderDrafts.isKeyDragging("clarity") && prev.clarity !== spec.clarity) ||
      (sliderDrafts.isKeyDragging("texture") && prev.texture !== spec.texture) ||
      (sliderDrafts.isKeyDragging("sharpenAmount") && prev.sharpenAmount !== spec.sharpenAmount) ||
      (sliderDrafts.isKeyDragging("sharpenRadius") && prev.sharpenRadius !== spec.sharpenRadius) ||
      (sliderDrafts.isKeyDragging("sharpenThreshold") &&
        prev.sharpenThreshold !== spec.sharpenThreshold) ||
      (sliderDrafts.isKeyDragging("lumaNoiseReduction") &&
        prev.lumaNoiseReduction !== spec.lumaNoiseReduction) ||
      (sliderDrafts.isKeyDragging("chromaNoiseReduction") &&
        prev.chromaNoiseReduction !== spec.chromaNoiseReduction);
    if (draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    prevRef.current = {
      layerName,
      dehaze: spec.dehaze,
      clarity: spec.clarity,
      texture: spec.texture,
      sharpenAmount: spec.sharpenAmount,
      sharpenRadius: spec.sharpenRadius,
      sharpenThreshold: spec.sharpenThreshold,
      lumaNoiseReduction: spec.lumaNoiseReduction,
      chromaNoiseReduction: spec.chromaNoiseReduction,
    };
  }, [
    layerName,
    spec.dehaze,
    spec.clarity,
    spec.texture,
    spec.sharpenAmount,
    spec.sharpenRadius,
    spec.sharpenThreshold,
    spec.lumaNoiseReduction,
    spec.chromaNoiseReduction,
    sliderDrafts,
  ]);

  const statusText = spec.showBeforeOriginal
    ? "元画像比較中"
    : !spec.enabled
      ? "一時無効"
      : isActive
        ? "適用中"
        : "未適用";

  const activePresetBadgeText = spec.showBeforeOriginal
    ? "比較中"
    : !spec.enabled
      ? "一時無効"
      : spec.presetId === "custom"
        ? "カスタム"
        : "適用中";

  return (
    <section
      data-testid="photo-detail-dehaze-panel"
      aria-label="明瞭度・かすみ除去・シャープ・ノイズ低減"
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
            <Sparkles className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="photo-detail-dehaze-status-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              spec.showBeforeOriginal || !spec.enabled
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
          data-testid="photo-detail-dehaze-master-toggle"
          aria-pressed={spec.enabled}
          aria-label="明瞭度・かすみ除去の有効切替"
          title={
            spec.enabled
              ? "明瞭度・かすみ除去・シャープ・ノイズ低減を一時無効にする"
              : "明瞭度・かすみ除去・シャープ・ノイズ低減を有効にする"
          }
          onClick={onToggleEnabled}
          className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            spec.enabled
              ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {spec.enabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{spec.enabled ? "有効" : "無効"}</span>
        </button>
      </div>

      {/* 5 Curated Natural Japanese One-Click Presets */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="font-medium text-[var(--text-secondary)]">ワンクリックプリセット</span>
          <span
            data-testid="photo-detail-dehaze-active-preset"
            className="truncate text-[10px] text-[var(--text-muted)]"
          >
            {activePresetBadgeText}
          </span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          {PHOTO_DETAIL_PRESETS.map((preset) => {
            const selected =
              spec.enabled && !spec.showBeforeOriginal && spec.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                aria-pressed={selected}
                title={preset.description}
                data-testid={`photo-detail-preset-${preset.id}`}
                onClick={() => {
                  if (disabled || selected) return;
                  sliderDrafts.cancelActive(undefined, false);
                  onApplyPreset(preset.id);
                }}
                className={`flex w-full min-w-0 items-center justify-between gap-1.5 whitespace-nowrap rounded-[2px] border px-2 py-1 text-left text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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

      {/* Group 1: Presence & Dehaze */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          className={`text-[10px] font-semibold ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
          }`}
        >
          質感・かすみ除去
        </div>
        <CompactDetailSlider
          testId="photo-detail-dehaze-slider"
          draftKey="dehaze"
          label="かすみ除去"
          value={spec.dehaze}
          min={PHOTO_DETAIL_DEHAZE_MIN}
          max={PHOTO_DETAIL_DEHAZE_MAX}
          bipolar
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(dehaze) => onUpdateParams({ dehaze })}
        />
        <CompactDetailSlider
          testId="photo-detail-clarity-slider"
          draftKey="clarity"
          label="明瞭度"
          value={spec.clarity}
          min={PHOTO_DETAIL_CLARITY_MIN}
          max={PHOTO_DETAIL_CLARITY_MAX}
          bipolar
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(clarity) => onUpdateParams({ clarity })}
        />
        <CompactDetailSlider
          testId="photo-detail-texture-slider"
          draftKey="texture"
          label="テクスチャ"
          value={spec.texture}
          min={PHOTO_DETAIL_TEXTURE_MIN}
          max={PHOTO_DETAIL_TEXTURE_MAX}
          bipolar
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(texture) => onUpdateParams({ texture })}
        />
      </div>

      {/* Group 2: Unsharp Mask Sharpening */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          className={`text-[10px] font-semibold ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
          }`}
        >
          シャープ（アンシャープマスク）
        </div>
        <CompactDetailSlider
          testId="photo-detail-sharpen-amount-slider"
          draftKey="sharpenAmount"
          label="シャープ適用量"
          value={spec.sharpenAmount}
          min={PHOTO_DETAIL_SHARPEN_AMOUNT_MIN}
          max={PHOTO_DETAIL_SHARPEN_AMOUNT_MAX}
          suffix="%"
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(sharpenAmount) => onUpdateParams({ sharpenAmount })}
        />
        <CompactDetailSlider
          testId="photo-detail-sharpen-radius-slider"
          draftKey="sharpenRadius"
          label="シャープ半径"
          value={spec.sharpenRadius}
          min={PHOTO_DETAIL_SHARPEN_RADIUS_MIN}
          max={PHOTO_DETAIL_SHARPEN_RADIUS_MAX}
          step={0.1}
          decimals={1}
          suffix="px"
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(sharpenRadius) => onUpdateParams({ sharpenRadius })}
        />
        <CompactDetailSlider
          testId="photo-detail-sharpen-threshold-slider"
          draftKey="sharpenThreshold"
          label="しきい値"
          value={spec.sharpenThreshold}
          min={PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN}
          max={PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX}
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(sharpenThreshold) => onUpdateParams({ sharpenThreshold })}
        />
      </div>

      {/* Group 3: Luminance & Chroma Noise Reduction */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div
          className={`text-[10px] font-semibold ${
            disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-muted)]"
          }`}
        >
          ノイズ低減
        </div>
        <CompactDetailSlider
          testId="photo-detail-luma-nr-slider"
          draftKey="lumaNoiseReduction"
          label="輝度ノイズ低減"
          value={spec.lumaNoiseReduction}
          min={PHOTO_DETAIL_LUMA_NR_MIN}
          max={PHOTO_DETAIL_LUMA_NR_MAX}
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(lumaNoiseReduction) => onUpdateParams({ lumaNoiseReduction })}
        />
        <CompactDetailSlider
          testId="photo-detail-chroma-nr-slider"
          draftKey="chromaNoiseReduction"
          label="カラーノイズ低減"
          value={spec.chromaNoiseReduction}
          min={PHOTO_DETAIL_CHROMA_NR_MIN}
          max={PHOTO_DETAIL_CHROMA_NR_MAX}
          disabled={disabled}
          sliderDrafts={sliderDrafts}
          onCommit={(chromaNoiseReduction) => onUpdateParams({ chromaNoiseReduction })}
        />
      </div>

      {/* Compare & Reset Row */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          disabled={disabled || !hasParams}
          data-testid="photo-detail-dehaze-compare-btn"
          aria-pressed={spec.showBeforeOriginal}
          onClick={() => onToggleShowBeforeOriginal(!spec.showBeforeOriginal)}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            spec.showBeforeOriginal
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SplitSquareHorizontal className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">元画像と比較</span>
        </button>

        <button
          type="button"
          disabled={disabled || (!hasParams && spec.enabled && !spec.showBeforeOriginal)}
          data-testid="photo-detail-dehaze-reset-btn"
          onClick={() => {
            sliderDrafts.cancelActive(undefined, false);
            onReset();
          }}
          className="flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span className="truncate">初期値に戻す</span>
        </button>
      </div>
    </section>
  );
}
