import { Eye, EyeOff, RotateCcw } from "lucide-react";
import { useEffect } from "react";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  applyBlendIfPreset,
  BLEND_IF_CHANNELS,
  BLEND_IF_PRESETS,
  type BlendIfChannel,
  type BlendIfConfig,
  type BlendIfPresetId,
  type BlendIfRange,
  buildBlendIfCurveSvgPoints,
  createDefaultBlendIfConfig,
  detectActiveBlendIfPreset,
  hasActiveBlendIf,
  isDefaultBlendIfConfig,
  toggleBlendIfEnabled,
  updateBlendIfRangeStop,
} from "./blendIfEngine";

export interface BlendIfPanelProps {
  config: BlendIfConfig;
  layerName?: string;
  disabled?: boolean;
  onChange: (next: BlendIfConfig) => void;
  onReset?: () => void;
}

const RANGE_STOP_FIELDS: ReadonlyArray<{
  readonly key: keyof BlendIfRange;
  readonly label: string;
}> = [
  { key: "blackClip", label: "暗部切り抜き" },
  { key: "blackFeather", label: "暗部フェザー" },
  { key: "whiteFeather", label: "明部フェザー" },
  { key: "whiteClip", label: "明部切り抜き" },
];

function resolveChannelGradientCss(channel: BlendIfChannel): string {
  switch (channel) {
    case "red":
      return "linear-gradient(to right, #08090c 0%, #e5484d 100%)";
    case "green":
      return "linear-gradient(to right, #08090c 0%, #30a46c 100%)";
    case "blue":
      return "linear-gradient(to right, #08090c 0%, #3b82f6 100%)";
    default:
      return "linear-gradient(to right, #08090c 0%, #f4f6fa 100%)";
  }
}

interface BlendIfRangeEditorProps {
  scopeKey: "this" | "underlying";
  title: string;
  channel: BlendIfChannel;
  range: BlendIfRange;
  enabled: boolean;
  disabled: boolean;
  sliderDrafts: ReturnType<typeof useStudioRangeSliderDrafts<undefined>>;
  onChange: (nextRange: BlendIfRange) => void;
}

function areBlendIfRangesEqual(a: BlendIfRange, b: BlendIfRange): boolean {
  return (
    a.blackClip === b.blackClip &&
    a.blackFeather === b.blackFeather &&
    a.whiteFeather === b.whiteFeather &&
    a.whiteClip === b.whiteClip
  );
}

function areBlendIfConfigsEqual(a: BlendIfConfig, b: BlendIfConfig): boolean {
  return (
    a.enabled === b.enabled &&
    a.channel === b.channel &&
    areBlendIfRangesEqual(a.thisLayer, b.thisLayer) &&
    areBlendIfRangesEqual(a.underlyingLayer, b.underlyingLayer)
  );
}

function BlendIfRangeEditor({
  scopeKey,
  title,
  channel,
  range,
  enabled,
  disabled,
  sliderDrafts,
  onChange,
}: BlendIfRangeEditorProps) {
  const effectiveRange: BlendIfRange = {
    blackClip: Math.round(sliderDrafts.getValue(`${scopeKey}:blackClip`, range.blackClip)),
    blackFeather: Math.round(sliderDrafts.getValue(`${scopeKey}:blackFeather`, range.blackFeather)),
    whiteFeather: Math.round(sliderDrafts.getValue(`${scopeKey}:whiteFeather`, range.whiteFeather)),
    whiteClip: Math.round(sliderDrafts.getValue(`${scopeKey}:whiteClip`, range.whiteClip)),
  };
  const { linePoints, areaPoints } = buildBlendIfCurveSvgPoints(effectiveRange, 255, 24, 2);

  return (
    <div
      data-testid={`blend-if-${scopeKey}-layer`}
      className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
    >
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="font-semibold text-[var(--text-primary)]">{title}</span>
        <span
          data-testid={`blend-if-${scopeKey}-summary`}
          className="shrink-0 font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
        >
          {effectiveRange.blackClip}–{effectiveRange.blackFeather} / {effectiveRange.whiteFeather}–
          {effectiveRange.whiteClip}
        </span>
      </div>

      {/* 輝度グラデーションバー＆不透明度カーブ表示 */}
      <div
        data-testid={`blend-if-${scopeKey}-gradient`}
        className="relative h-6 w-full overflow-hidden rounded-[2px] border border-[var(--border-default)]"
        style={{ backgroundImage: resolveChannelGradientCss(channel) }}
      >
        <svg
          viewBox="0 0 255 24"
          preserveAspectRatio="none"
          aria-hidden="true"
          data-testid={`blend-if-${scopeKey}-curve`}
          className="h-full w-full"
        >
          <polygon
            points={areaPoints}
            fill={enabled ? "rgba(59, 130, 246, 0.28)" : "rgba(148, 163, 184, 0.14)"}
          />
          <polyline
            points={linePoints}
            fill="none"
            stroke={enabled ? "#f4f6fa" : "#94a3b8"}
            strokeDasharray={enabled ? undefined : "3 3"}
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          <line
            x1={effectiveRange.blackClip}
            y1={0}
            x2={effectiveRange.blackClip}
            y2={24}
            stroke="rgba(244,246,250,0.45)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
          <line
            x1={effectiveRange.blackFeather}
            y1={0}
            x2={effectiveRange.blackFeather}
            y2={24}
            stroke="rgba(96,165,250,0.75)"
            strokeWidth="1"
          />
          <line
            x1={effectiveRange.whiteFeather}
            y1={0}
            x2={effectiveRange.whiteFeather}
            y2={24}
            stroke="rgba(96,165,250,0.75)"
            strokeWidth="1"
          />
          <line
            x1={effectiveRange.whiteClip}
            y1={0}
            x2={effectiveRange.whiteClip}
            y2={24}
            stroke="rgba(244,246,250,0.45)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        </svg>
      </div>

      {/* 4 段階スライダー（暗部切り抜き / 暗部フェザー / 明部フェザー / 明部切り抜き） */}
      <div className="space-y-1">
        {RANGE_STOP_FIELDS.map((stop) => {
          const displayValue = effectiveRange[stop.key];
          const binding = disabled
            ? undefined
            : sliderDrafts.bindRange(
                `${scopeKey}:${stop.key}`,
                range[stop.key],
                undefined,
                (next) => {
                  if (!Number.isFinite(next)) return;
                  const nextRange = updateBlendIfRangeStop(range, stop.key, Math.round(next));
                  if (!areBlendIfRangesEqual(range, nextRange)) {
                    onChange(nextRange);
                  }
                },
              );
          return (
            <label
              key={stop.key}
              className="grid grid-cols-[68px_minmax(0,1fr)_30px] items-center gap-1.5 text-[10px]"
            >
              <span className="truncate text-[var(--text-secondary)]">{stop.label}</span>
              <input
                type="range"
                min={0}
                max={255}
                step={1}
                disabled={disabled}
                value={displayValue}
                aria-label={`${title} ${stop.label}`}
                data-testid={`blend-if-${scopeKey}-${stop.key}`}
                {...binding}
                onChange={(e) => binding?.onChange(e)}
                className="st-range h-3 w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
              />
              <span className="text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums">
                {displayValue}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 輝度ブレンド条件（このレイヤー／下のレイヤーの暗部・明部フェザー合成）スタジオパネル。
 * 1280×720 でも窮屈にならないコンパクト設計・完全日本語表記・単一リセットボタン。
 */
export function BlendIfPanel({
  config,
  layerName,
  disabled = false,
  onChange,
  onReset,
}: BlendIfPanelProps) {
  const isActive = hasActiveBlendIf(config);
  const isDefault = isDefaultBlendIfConfig(config);
  const activePresetId = detectActiveBlendIfPreset(config);
  const sliderDrafts = useStudioRangeSliderDrafts();

  useEffect(() => {
    if (disabled) {
      sliderDrafts.cancelActive();
    }
  }, [disabled, sliderDrafts]);

  const handleToggleEnabled = () => {
    if (disabled) return;
    onChange(toggleBlendIfEnabled(config));
  };

  const handleChannelChange = (channel: BlendIfChannel) => {
    if (disabled || channel === config.channel) return;
    onChange({
      ...config,
      channel,
    });
  };

  const handlePresetClick = (presetId: BlendIfPresetId) => {
    if (disabled) return;
    const next = applyBlendIfPreset(presetId);
    if (areBlendIfConfigsEqual(config, next)) return;
    onChange(next);
  };

  const handleThisRangeChange = (nextRange: BlendIfRange) => {
    if (disabled || (config.enabled && areBlendIfRangesEqual(config.thisLayer, nextRange))) return;
    onChange({
      ...config,
      enabled: true,
      thisLayer: nextRange,
    });
  };

  const handleUnderlyingRangeChange = (nextRange: BlendIfRange) => {
    if (disabled || (config.enabled && areBlendIfRangesEqual(config.underlyingLayer, nextRange))) {
      return;
    }
    onChange({
      ...config,
      enabled: true,
      underlyingLayer: nextRange,
    });
  };

  const handleReset = () => {
    if (disabled || (isDefault && !onReset)) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(createDefaultBlendIfConfig());
  };

  return (
    <section
      data-testid="blend-if-panel"
      aria-label="輝度ブレンド条件"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* ヘッダー行：タイトル・状態・有効切替・単一リセット */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
            <span className="truncate">輝度ブレンド条件</span>
            {isActive && (
              <span
                data-testid="blend-if-active-badge"
                className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--text-primary)]"
              >
                適用中
              </span>
            )}
          </div>
          {layerName && (
            <div className="truncate text-[10px] text-[var(--text-muted)]">{layerName}</div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="blend-if-enabled-toggle"
            aria-pressed={config.enabled}
            aria-label="輝度ブレンド条件の有効切替"
            onClick={handleToggleEnabled}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {config.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>{config.enabled ? "有効" : "無効"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || isDefault}
            data-testid="blend-if-reset-btn"
            aria-label="輝度ブレンド条件をリセット"
            title="輝度ブレンド条件を初期状態へ戻す"
            onClick={handleReset}
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {/* 対象チャンネル選択：輝度 / 赤 / 緑 / 青 */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">対象チャンネル</div>
        <fieldset aria-label="対象チャンネル" className="m-0 grid grid-cols-4 gap-1 border-0 p-0">
          {BLEND_IF_CHANNELS.map((ch) => {
            const selected = config.channel === ch.id;
            return (
              <button
                key={ch.id}
                type="button"
                disabled={disabled}
                data-testid={`blend-if-channel-${ch.id}`}
                aria-pressed={selected}
                onClick={() => handleChannelChange(ch.id)}
                className={`h-[22px] shrink-0 rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {ch.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* 定番プリセット（4種） */}
      <div className="space-y-1">
        <div className="text-[10px] text-[var(--text-secondary)]">プリセット</div>
        <div className="grid grid-cols-2 gap-1">
          {BLEND_IF_PRESETS.map((preset) => {
            const selected = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`blend-if-preset-${preset.id}`}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => handlePresetClick(preset.id)}
                className={`h-[24px] shrink-0 truncate rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* このレイヤー */}
      <BlendIfRangeEditor
        scopeKey="this"
        title="このレイヤー"
        channel={config.channel}
        range={config.thisLayer}
        enabled={config.enabled}
        disabled={disabled}
        sliderDrafts={sliderDrafts}
        onChange={handleThisRangeChange}
      />

      {/* 下のレイヤー */}
      <BlendIfRangeEditor
        scopeKey="underlying"
        title="下のレイヤー"
        channel={config.channel}
        range={config.underlyingLayer}
        enabled={config.enabled}
        disabled={disabled}
        sliderDrafts={sliderDrafts}
        onChange={handleUnderlyingRangeChange}
      />
    </section>
  );
}
