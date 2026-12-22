import { Eye, EyeOff, RotateCcw } from "lucide-react";
import {
  applyTelopStylePreset,
  buildTextGradientCss,
  createDefaultTextWarpTelopConfig,
  hasActiveTextWarpTelop,
  isDefaultTextWarpTelopConfig,
  TELOP_STYLE_PRESETS,
  TEXT_WARP_KINDS,
  type TelopPresetId,
  type TelopStrokeSlotId,
  type TelopStrokeSpec,
  type TextWarpKind,
  type TextWarpTelopConfig,
} from "./textWarpTelopEngine";

export interface TextWarpTelopPanelProps {
  config: TextWarpTelopConfig;
  layerName?: string;
  isTextLayer?: boolean;
  disabled?: boolean;
  onChange: (next: TextWarpTelopConfig) => void;
  onReset?: () => void;
}

/**
 * YouTubeサムネイル向けの非破壊ワープ文字変形・二重／三重袋文字縁取り・文字グラデーション塗りパネル。
 * 1280×720 でも崩れない省スペース設計・純日本語表記・単一リセットボタン。
 */
export function TextWarpTelopPanel({
  config,
  layerName,
  isTextLayer = true,
  disabled = false,
  onChange,
  onReset,
}: TextWarpTelopPanelProps) {
  const isActive = hasActiveTextWarpTelop(config);
  const isDefault = isDefaultTextWarpTelopConfig(config);

  const stops = config.gradientFill.stops;
  const startColor = stops[0]?.color ?? "#fff7b2";
  const midColor = stops[1]?.color ?? "#ffbe1a";
  const endColor = stops[2]?.color ?? stops[stops.length - 1]?.color ?? "#c96a00";

  const handleToggleEnabled = () => {
    if (disabled) return;
    onChange({
      ...config,
      enabled: !config.enabled,
    });
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(createDefaultTextWarpTelopConfig());
  };

  const handleApplyPreset = (presetId: TelopPresetId) => {
    if (disabled) return;
    onChange(applyTelopStylePreset(presetId));
  };

  const handleSelectWarpKind = (kind: TextWarpKind) => {
    if (disabled) return;
    const nextBend =
      kind === "none" ? 0 : config.warp.bendPercent === 0 ? 25 : config.warp.bendPercent;
    onChange({
      ...config,
      enabled: kind === "none" ? config.enabled : true,
      presetId: null,
      warp: {
        ...config.warp,
        kind,
        bendPercent: nextBend,
      },
    });
  };

  const handleWarpField = (
    field: "bendPercent" | "horizontalDistort" | "verticalDistort",
    value: number,
  ) => {
    if (disabled) return;
    onChange({
      ...config,
      enabled: true,
      presetId: null,
      warp: {
        ...config.warp,
        [field]: value,
      },
    });
  };

  const handleOutlinePatch = (
    slotId: TelopStrokeSlotId,
    patch: Partial<Pick<TelopStrokeSpec, "enabled" | "color" | "widthPx">>,
  ) => {
    if (disabled) return;
    const nextOutlines = config.outlines.map((stroke) =>
      stroke.id === slotId ? { ...stroke, ...patch } : stroke,
    ) as unknown as readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec];
    onChange({
      ...config,
      enabled: true,
      presetId: null,
      outlines: nextOutlines,
    });
  };

  const handleGradientStopColor = (stopIndex: 0 | 1 | 2, color: string) => {
    if (disabled) return;
    const nextColors: [string, string, string] = [startColor, midColor, endColor];
    nextColors[stopIndex] = color;
    onChange({
      ...config,
      enabled: true,
      presetId: null,
      gradientFill: {
        ...config.gradientFill,
        enabled: true,
        stops: [
          { offset: 0, color: nextColors[0] },
          { offset: 0.5, color: nextColors[1] },
          { offset: 1, color: nextColors[2] },
        ],
      },
    });
  };

  return (
    <section
      data-testid="text-warp-telop-panel"
      aria-label="ワープ文字・多重縁取り装飾"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* ヘッダー行：対象レイヤー・状態・有効切替・リセット */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[11px] font-semibold leading-tight">
            <span className="truncate whitespace-nowrap">ワープ・袋文字</span>
            {isActive && (
              <span
                data-testid="text-warp-telop-active-badge"
                className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--text-primary)]"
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
            data-testid="text-warp-telop-enabled-toggle"
            aria-pressed={config.enabled}
            aria-label="ワープ文字・多重縁取りの有効切替"
            onClick={handleToggleEnabled}
            className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              config.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {config.enabled ? (
              <Eye className="h-3 w-3 shrink-0" />
            ) : (
              <EyeOff className="h-3 w-3 shrink-0" />
            )}
            <span>{config.enabled ? "有効" : "無効"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || isDefault}
            data-testid="text-warp-telop-reset-btn"
            aria-label="ワープ文字・多重縁取りをリセット"
            title="ワープ変形・多重縁取り・文字グラデーションを初期状態へ戻す"
            onClick={handleReset}
            className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {!isTextLayer && (
        <div
          data-testid="text-warp-telop-non-text-hint"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] text-[var(--text-muted)]"
        >
          テキストレイヤーを選択するとキャンバスへリアルタイム反映されます。
        </div>
      )}

      {/* 定番サムネ文字スタイルプリセット（6種） */}
      <div className="space-y-1">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          定番サムネ文字プリセット
        </div>
        <div className="grid grid-cols-2 gap-1">
          {TELOP_STYLE_PRESETS.map((preset) => {
            const selected = config.enabled && config.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`telop-preset-${preset.id}`}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => handleApplyPreset(preset.id)}
                className={`flex items-center gap-1 overflow-hidden rounded-[2px] border px-1 py-1 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border text-[10px] font-black leading-none"
                  style={{
                    background: preset.previewBgCss,
                    borderColor: preset.previewStrokeColor,
                  }}
                >
                  <span
                    style={{
                      backgroundImage: preset.previewTextGradientCss,
                      WebkitBackgroundClip: "text",
                      backgroundClip: "text",
                      color: "transparent",
                    }}
                  >
                    あ
                  </span>
                </span>
                <span className="truncate whitespace-nowrap text-[10px] font-medium">
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ワープ変形 */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between text-[10px] font-semibold text-[var(--text-secondary)]">
          <span>ワープ変形</span>
          <span className="tabular-nums text-[var(--text-muted)]">
            {config.warp.bendPercent > 0
              ? `+${config.warp.bendPercent}%`
              : `${config.warp.bendPercent}%`}
          </span>
        </div>

        <fieldset aria-label="ワープ形状" className="m-0 grid grid-cols-4 gap-1 border-0 p-0">
          {TEXT_WARP_KINDS.map((kind) => {
            const active = config.warp.kind === kind.id;
            return (
              <button
                key={kind.id}
                type="button"
                disabled={disabled}
                data-testid={`telop-warp-kind-${kind.id}`}
                aria-pressed={active}
                onClick={() => handleSelectWarpKind(kind.id)}
                className={`h-[22px] whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {kind.label}
              </button>
            );
          })}
        </fieldset>

        <label className="block space-y-0.5">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
            <span>曲がり強さ</span>
            <span className="tabular-nums text-[var(--text-muted)]">
              {config.warp.bendPercent}%
            </span>
          </div>
          <input
            type="range"
            min={-100}
            max={100}
            step={1}
            disabled={disabled || config.warp.kind === "none"}
            data-testid="telop-warp-bend-slider"
            aria-label="曲がり強さ"
            value={config.warp.bendPercent}
            onChange={(e) => handleWarpField("bendPercent", Number(e.target.value))}
            className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block space-y-0.5">
            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span>水平歪み</span>
              <span className="tabular-nums">{config.warp.horizontalDistort}%</span>
            </div>
            <input
              type="range"
              min={-50}
              max={50}
              step={1}
              disabled={disabled || config.warp.kind === "none"}
              data-testid="telop-warp-hdistort-slider"
              aria-label="水平歪み"
              value={config.warp.horizontalDistort}
              onChange={(e) => handleWarpField("horizontalDistort", Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
          </label>

          <label className="block space-y-0.5">
            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span>垂直歪み</span>
              <span className="tabular-nums">{config.warp.verticalDistort}%</span>
            </div>
            <input
              type="range"
              min={-50}
              max={50}
              step={1}
              disabled={disabled || config.warp.kind === "none"}
              data-testid="telop-warp-vdistort-slider"
              aria-label="垂直歪み"
              value={config.warp.verticalDistort}
              onChange={(e) => handleWarpField("verticalDistort", Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
          </label>
        </div>
      </div>

      {/* 多重縁取り（袋文字：内側・中間・外側） */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
          多重縁取り（袋文字）
        </div>
        <div className="space-y-1.5">
          {config.outlines.map((stroke) => (
            <div
              key={stroke.id}
              data-testid={`telop-outline-row-${stroke.id}`}
              className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1"
            >
              <div className="flex items-center justify-between gap-1.5">
                <label className="flex cursor-pointer items-center gap-1 text-[10px] font-medium text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    data-testid={`telop-outline-toggle-${stroke.id}`}
                    checked={stroke.enabled}
                    onChange={(e) => handleOutlinePatch(stroke.id, { enabled: e.target.checked })}
                    className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                  />
                  <span className="whitespace-nowrap">{stroke.label}</span>
                </label>

                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    disabled={disabled}
                    data-testid={`telop-outline-color-${stroke.id}`}
                    aria-label={`${stroke.label}の色`}
                    value={stroke.color}
                    onChange={(e) =>
                      handleOutlinePatch(stroke.id, { color: e.target.value, enabled: true })
                    }
                    className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
                  />
                  <span className="w-7 text-right tabular-nums text-[10px] text-[var(--text-muted)]">
                    {stroke.widthPx}px
                  </span>
                </div>
              </div>

              <input
                type="range"
                min={0}
                max={32}
                step={1}
                disabled={disabled || !stroke.enabled}
                data-testid={`telop-outline-width-${stroke.id}`}
                aria-label={`${stroke.label}の太さ`}
                value={stroke.widthPx}
                onChange={(e) => handleOutlinePatch(stroke.id, { widthPx: Number(e.target.value) })}
                className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
            </div>
          ))}
        </div>

        {/* 影（ドロップシャドウ） */}
        <div className="flex items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-1.5">
          <label className="flex cursor-pointer items-center gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
            <input
              type="checkbox"
              disabled={disabled}
              data-testid="telop-shadow-toggle"
              checked={config.shadow.enabled}
              onChange={(e) =>
                onChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  shadow: { ...config.shadow, enabled: e.target.checked },
                })
              }
              className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
            <span className="whitespace-nowrap">影を落とす</span>
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              disabled={disabled}
              data-testid="telop-shadow-color"
              aria-label="影の色"
              value={config.shadow.color}
              onChange={(e) =>
                onChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  shadow: { ...config.shadow, enabled: true, color: e.target.value },
                })
              }
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
            />
            <input
              type="range"
              min={0}
              max={32}
              step={1}
              disabled={disabled || !config.shadow.enabled}
              data-testid="telop-shadow-blur"
              aria-label="影のぼかし"
              value={config.shadow.blurPx}
              onChange={(e) =>
                onChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  shadow: { ...config.shadow, blurPx: Number(e.target.value) },
                })
              }
              className="h-1.5 w-16 cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>
      </div>

      {/* 文字グラデーション塗り */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
        <div className="flex items-center justify-between gap-1.5">
          <label className="flex cursor-pointer items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
            <input
              type="checkbox"
              disabled={disabled}
              data-testid="telop-gradient-toggle"
              checked={config.gradientFill.enabled}
              onChange={(e) =>
                onChange({
                  ...config,
                  enabled: true,
                  presetId: null,
                  gradientFill: {
                    ...config.gradientFill,
                    enabled: e.target.checked,
                  },
                })
              }
              className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
            <span className="whitespace-nowrap">文字グラデーション塗り</span>
          </label>
          <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
            {config.gradientFill.angleDeg}°
          </span>
        </div>

        <div
          aria-hidden="true"
          className="h-2.5 w-full rounded-[2px] border border-[var(--border-default)]"
          style={{ background: buildTextGradientCss(config.gradientFill) }}
        />

        <label className="block space-y-0.5">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
            <span>グラデーション角度</span>
            <span className="tabular-nums">{config.gradientFill.angleDeg}°</span>
          </div>
          <input
            type="range"
            min={0}
            max={360}
            step={5}
            disabled={disabled || !config.gradientFill.enabled}
            data-testid="telop-gradient-angle-slider"
            aria-label="グラデーション角度"
            value={config.gradientFill.angleDeg}
            onChange={(e) =>
              onChange({
                ...config,
                enabled: true,
                presetId: null,
                gradientFill: {
                  ...config.gradientFill,
                  angleDeg: Number(e.target.value),
                },
              })
            }
            className="h-1.5 w-full cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { idx: 0 as const, label: "開始色", color: startColor, testId: "telop-grad-start" },
              { idx: 1 as const, label: "中間色", color: midColor, testId: "telop-grad-mid" },
              { idx: 2 as const, label: "終了色", color: endColor, testId: "telop-grad-end" },
            ] as const
          ).map((item) => (
            <label
              key={item.testId}
              className="flex flex-col items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] py-1 text-[10px] text-[var(--text-muted)]"
            >
              <span className="whitespace-nowrap">{item.label}</span>
              <input
                type="color"
                disabled={disabled}
                data-testid={item.testId}
                aria-label={item.label}
                value={item.color}
                onChange={(e) => handleGradientStopColor(item.idx, e.target.value)}
                className="h-4 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-100"
              />
            </label>
          ))}
        </div>
      </div>
    </section>
  );
}
