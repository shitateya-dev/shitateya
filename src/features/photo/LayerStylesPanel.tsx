import { ClipboardCopy, ClipboardPaste, Eye, EyeOff, RotateCcw, Sparkles } from "lucide-react";
import { useState } from "react";
import { InspectorSlider } from "../inspector/InspectorSlider";
import {
  applyLayerStylePreset,
  cloneLayerStyleConfig,
  countEnabledLayerStyles,
  createDefaultLayerStyleConfig,
  hasActiveLayerStyles,
  isMatchingLayerStylePreset,
  LAYER_BEVEL_STYLES,
  LAYER_STROKE_POSITIONS,
  LAYER_STYLE_BLEND_MODES,
  LAYER_STYLE_CATALOG,
  LAYER_STYLE_PRESETS,
  type LayerBevelStyle,
  type LayerStrokePosition,
  type LayerStyleBlendMode,
  type LayerStyleConfig,
  type LayerStyleKey,
  type LayerStylePresetId,
  serializeLayerStyleCssPreview,
  toggleLayerStyleEffect,
  toggleLayerStyleMaster,
  updateLayerStyleEffect,
} from "./layerStylesEngine";

export interface LayerStylesPanelProps {
  config: LayerStyleConfig;
  copiedStyle?: LayerStyleConfig | null;
  layerName?: string;
  disabled?: boolean;
  /** Optional initial active style tab in the editor (useful for inspection & testing). */
  defaultActiveStyle?: LayerStyleKey;
  onChange: (next: LayerStyleConfig) => void;
  onCopyStyle?: (style: LayerStyleConfig) => void;
  onPasteStyle?: () => void;
  onReset?: () => void;
}

interface ColorRowProps {
  label: string;
  value: string;
  testId: string;
  disabled?: boolean;
  onChange: (hex: string) => void;
}

function StyleColorRow({ label, value, testId, disabled = false, onChange }: ColorRowProps) {
  return (
    <div className="flex items-center justify-between gap-2 py-0.5 text-[11px]">
      <span className="truncate text-[var(--text-secondary)]">{label}</span>
      <label className="flex items-center gap-1.5">
        <input
          type="color"
          data-testid={testId}
          aria-label={label}
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-5 w-7 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-0.5 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        />
        <span className="w-[54px] text-right font-mono text-[10px] uppercase text-[var(--text-primary)] tabular-nums">
          {value}
        </span>
      </label>
    </div>
  );
}

interface SegmentedRowProps<T extends string> {
  label: string;
  value: T;
  options: readonly { readonly id: T; readonly label: string }[];
  dataAttrPrefix: string;
  disabled?: boolean;
  onChange: (next: T) => void;
}

function SegmentedOptionRow<T extends string>({
  label,
  value,
  options,
  dataAttrPrefix,
  disabled = false,
  onChange,
}: SegmentedRowProps<T>) {
  return (
    <div className="space-y-1 py-0.5">
      <div className="text-[11px] text-[var(--text-secondary)]">{label}</div>
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((option) => {
          const selected = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              data-testid={`${dataAttrPrefix}-${option.id}`}
              aria-pressed={selected}
              onClick={() => onChange(option.id)}
              className={`h-[22px] rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                selected
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Classic Photoshop Layer Styles (`fx`) Studio Panel.
 * Dark neutral studio layout with master fx toggle, presets, Copy/Paste/Reset,
 * 6-style checklist, per-style parameter editor, and live miniature preview badge.
 */
export function LayerStylesPanel({
  config,
  copiedStyle = null,
  layerName,
  disabled = false,
  defaultActiveStyle = "dropShadow",
  onChange,
  onCopyStyle,
  onPasteStyle,
  onReset,
}: LayerStylesPanelProps) {
  const [activeStyle, setActiveStyle] = useState<LayerStyleKey>(defaultActiveStyle);

  const enabledCount = countEnabledLayerStyles(config);
  const fxActive = hasActiveLayerStyles(config);
  const preview = serializeLayerStyleCssPreview(config);
  const activeMeta =
    LAYER_STYLE_CATALOG.find((item) => item.key === activeStyle) ?? LAYER_STYLE_CATALOG[0];

  const handleToggleMaster = () => {
    if (disabled) return;
    onChange(toggleLayerStyleMaster(config));
  };

  const handlePresetClick = (presetId: LayerStylePresetId) => {
    if (disabled) return;
    const nextConfig = applyLayerStylePreset(presetId);
    onChange(nextConfig);
    const firstEnabled = LAYER_STYLE_CATALOG.find((item) => nextConfig[item.key].enabled);
    if (firstEnabled) {
      setActiveStyle(firstEnabled.key);
    }
  };

  const handleCopy = () => {
    if (disabled) return;
    onCopyStyle?.(cloneLayerStyleConfig(config));
  };

  const handlePaste = () => {
    if (disabled || !copiedStyle) return;
    if (onPasteStyle) {
      onPasteStyle();
      return;
    }
    onChange(cloneLayerStyleConfig(copiedStyle));
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(createDefaultLayerStyleConfig());
  };

  const handleToggleSubStyle = (key: LayerStyleKey) => {
    if (disabled) return;
    const willEnable = !config[key].enabled;
    onChange(toggleLayerStyleEffect(config, key, willEnable));
    if (willEnable) {
      setActiveStyle(key);
    }
  };

  const editorControlsDisabled = disabled || !config.enabled || !config[activeStyle].enabled;

  return (
    <section
      data-testid="layer-styles-panel"
      aria-label="レイヤースタイル"
      className="space-y-2 px-2.5 py-2 text-[var(--text-primary)]"
    >
      {/* Header Bar: fx Badge + Title + Active Count + Master Toggle */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 min-w-[20px] shrink-0 items-center justify-center rounded-[2px] border px-1 font-serif text-[10px] font-bold italic ${
              fxActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            fx
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold leading-tight">
              <span className="truncate">レイヤースタイル</span>
              <span
                data-testid="layer-styles-count"
                className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
              >
                {enabledCount}/{LAYER_STYLE_CATALOG.length}
              </span>
            </div>
            {layerName && (
              <div className="truncate text-[10px] text-[var(--text-muted)]">{layerName}</div>
            )}
          </div>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-testid="layer-styles-master-toggle"
          aria-pressed={config.enabled}
          aria-label="レイヤースタイル全体有効切替"
          title={config.enabled ? "全レイヤースタイルを一時無効化" : "レイヤースタイルを有効化"}
          onClick={handleToggleMaster}
          className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            config.enabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {config.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
          <span>{config.enabled ? "fx 有効" : "fx 無効"}</span>
        </button>
      </div>

      {/* Action Bar: Copy Style / Paste Style / Reset */}
      <div className="grid grid-cols-3 gap-1">
        <button
          type="button"
          disabled={disabled}
          data-testid="layer-styles-copy-button"
          onClick={handleCopy}
          title="このレイヤーのスタイルをクリップボードへコピー"
          className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <ClipboardCopy className="h-3 w-3 shrink-0" />
          <span className="truncate">コピー</span>
        </button>
        <button
          type="button"
          disabled={disabled || !copiedStyle}
          data-testid="layer-styles-paste-button"
          onClick={handlePaste}
          title={
            copiedStyle
              ? "コピー済みのレイヤースタイルを適用"
              : "先に別レイヤーでスタイルをコピーしてください"
          }
          className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <ClipboardPaste className="h-3 w-3 shrink-0" />
          <span className="truncate">貼付</span>
        </button>
        <button
          type="button"
          disabled={disabled}
          data-testid="layer-styles-reset-button"
          onClick={handleReset}
          title="全レイヤースタイルを初期状態へリセット"
          className="flex h-[24px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span className="truncate">リセット</span>
        </button>
      </div>

      {/* Live Miniature Preview Badge */}
      <div
        data-testid="layer-styles-preview-badge"
        className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2"
      >
        <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>ライブ fx プレビュー</span>
          <span className="truncate font-mono">
            {!config.enabled
              ? "バイパス中"
              : preview.activeLabels.length > 0
                ? preview.activeLabels.join(" + ")
                : "スタイル未適用"}
          </span>
        </div>
        <div
          className="flex h-[54px] items-center justify-center overflow-hidden rounded-[2px] border border-[var(--border-subtle)]"
          style={{
            backgroundImage:
              "linear-gradient(45deg, var(--checker-a) 25%, transparent 25%), linear-gradient(-45deg, var(--checker-a) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--checker-a) 75%), linear-gradient(-45deg, transparent 75%, var(--checker-a) 75%)",
            backgroundSize: "12px 12px",
            backgroundPosition: "0 0, 0 6px, 6px -6px, -6px 0",
            backgroundColor: "var(--checker-b)",
          }}
        >
          <div
            data-testid="layer-styles-preview-sample"
            style={{
              filter: preview.filter,
              boxShadow: preview.boxShadow,
              backgroundColor:
                preview.backgroundImage === "none" ? preview.backgroundColor : "transparent",
              backgroundImage: preview.backgroundImage,
            }}
            className="flex h-[30px] min-w-[96px] items-center justify-center rounded-[4px] px-3 text-[13px] font-extrabold tracking-wider text-[#141518]"
          >
            <span style={{ textShadow: preview.textShadow }}>Aa 立体</span>
          </div>
        </div>
      </div>

      {/* Bypass Banner */}
      {!config.enabled && enabledCount > 0 && (
        <div
          data-testid="layer-styles-bypass-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          レイヤースタイル全体を一時無効化しています（元画素を劣化なしで表示中）
        </div>
      )}

      {/* Pro Thumbnail / Title Preset Strip */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
          <Sparkles className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>プロ用プリセット</span>
        </div>
        <div data-testid="layer-styles-presets" className="grid grid-cols-1 gap-1">
          {LAYER_STYLE_PRESETS.map((preset) => {
            const isMatched = isMatchingLayerStylePreset(config, preset.id);
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-layer-style-preset={preset.id}
                aria-pressed={isMatched}
                onClick={() => handlePresetClick(preset.id)}
                title={preset.description}
                className={`flex items-center justify-between gap-2 rounded-[2px] border px-2 py-1 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  isMatched
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="truncate text-[10px] font-medium">{preset.label}</span>
                <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                  {preset.englishLabel}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Classic 6-Style Checklist */}
      <div
        data-testid="layer-styles-checklist"
        className={`rounded-[2px] border p-1 transition-colors ${
          config.enabled
            ? "border-[var(--border-default)] bg-[var(--bg-panel)]"
            : "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
        }`}
      >
        <div
          className={`px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wide ${
            config.enabled ? "text-[var(--text-muted)]" : "text-[var(--select-fg-disabled)]"
          }`}
        >
          スタイル一覧 (fx)
        </div>
        <div className="space-y-0.5">
          {LAYER_STYLE_CATALOG.map((item) => {
            const isChecked = config[item.key].enabled;
            const isSelected = activeStyle === item.key;

            return (
              <div
                key={item.key}
                data-layer-style-row={item.key}
                data-layer-style-enabled={isChecked ? "true" : "false"}
                className={`flex items-center gap-1.5 rounded-[2px] px-1.5 py-1 transition-colors ${
                  !config.enabled
                    ? isSelected
                      ? "bg-[var(--bg-active)] text-[var(--select-fg-disabled)]"
                      : "text-[var(--select-fg-disabled)] hover:bg-[var(--bg-hover)]"
                    : isSelected
                      ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                      : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={isChecked}
                  data-layer-style-checkbox={item.key}
                  aria-label={`${item.label} を有効化`}
                  onChange={() => handleToggleSubStyle(item.key)}
                  className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-layer-style-select={item.key}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => setActiveStyle(item.key)}
                  className="flex min-w-0 flex-1 items-center justify-between gap-1 text-left disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <span
                    className={`truncate text-[11px] ${
                      !config.enabled
                        ? "text-[var(--select-fg-disabled)]"
                        : isChecked
                          ? "font-medium text-[var(--text-primary)]"
                          : ""
                    }`}
                  >
                    {item.label}
                  </span>
                  <span
                    className={`shrink-0 font-mono text-[10px] ${
                      config.enabled && !disabled
                        ? "text-[var(--text-muted)]"
                        : "text-[var(--select-fg-disabled)]"
                    }`}
                  >
                    {item.englishLabel}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Active Style Parameter Editor */}
      <div
        data-testid="layer-styles-editor"
        data-active-style={activeStyle}
        className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-1.5">
          <div className="min-w-0">
            <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
              {activeMeta.label}
            </div>
            <div className="truncate text-[10px] text-[var(--text-muted)]">
              {activeMeta.summary}
            </div>
          </div>
          <span
            className={`shrink-0 rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold ${
              config[activeStyle].enabled && config.enabled
                ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {config[activeStyle].enabled ? "ON" : "OFF"}
          </span>
        </div>

        {activeStyle === "dropShadow" && (
          <div className="space-y-1">
            <StyleColorRow
              label="シャドウ色"
              value={config.dropShadow.colorHex}
              testId="drop-shadow-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { colorHex }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.dropShadow.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={72}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { opacity: pct / 100 }))
              }
            />
            <InspectorSlider
              label="角度"
              value={config.dropShadow.angleDeg}
              min={-180}
              max={180}
              step={1}
              defaultValue={135}
              precision={0}
              unit="°"
              bipolar
              disabled={editorControlsDisabled}
              onChange={(angleDeg) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { angleDeg }))
              }
            />
            <InspectorSlider
              label="距離"
              value={config.dropShadow.distancePx}
              min={0}
              max={64}
              step={1}
              defaultValue={6}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(distancePx) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { distancePx }))
              }
            />
            <InspectorSlider
              label="スプレッド"
              value={config.dropShadow.spreadPct}
              min={0}
              max={100}
              step={1}
              defaultValue={12}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(spreadPct) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { spreadPct }))
              }
            />
            <InspectorSlider
              label="ぼかし"
              value={config.dropShadow.blurPx}
              min={0}
              max={64}
              step={1}
              defaultValue={10}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(blurPx) =>
                onChange(updateLayerStyleEffect(config, "dropShadow", { blurPx }))
              }
            />
          </div>
        )}

        {activeStyle === "stroke" && (
          <div className="space-y-1">
            <StyleColorRow
              label="縁取り色"
              value={config.stroke.colorHex}
              testId="stroke-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "stroke", { colorHex }))
              }
            />
            <SegmentedOptionRow<LayerStrokePosition>
              label="位置"
              value={config.stroke.position}
              options={LAYER_STROKE_POSITIONS}
              dataAttrPrefix="stroke-position"
              disabled={editorControlsDisabled}
              onChange={(position) =>
                onChange(updateLayerStyleEffect(config, "stroke", { position }))
              }
            />
            <InspectorSlider
              label="サイズ"
              value={config.stroke.sizePx}
              min={1}
              max={40}
              step={1}
              defaultValue={4}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(sizePx) => onChange(updateLayerStyleEffect(config, "stroke", { sizePx }))}
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.stroke.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={100}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "stroke", { opacity: pct / 100 }))
              }
            />
          </div>
        )}

        {activeStyle === "outerGlow" && (
          <div className="space-y-1">
            <StyleColorRow
              label="発光色"
              value={config.outerGlow.colorHex}
              testId="outer-glow-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { colorHex }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.outerGlow.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={85}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { opacity: pct / 100 }))
              }
            />
            <InspectorSlider
              label="スプレッド"
              value={config.outerGlow.spreadPct}
              min={0}
              max={100}
              step={1}
              defaultValue={15}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(spreadPct) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { spreadPct }))
              }
            />
            <InspectorSlider
              label="ぼかし"
              value={config.outerGlow.blurPx}
              min={0}
              max={64}
              step={1}
              defaultValue={12}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(blurPx) =>
                onChange(updateLayerStyleEffect(config, "outerGlow", { blurPx }))
              }
            />
          </div>
        )}

        {activeStyle === "colorOverlay" && (
          <div className="space-y-1">
            <StyleColorRow
              label="オーバーレイ色"
              value={config.colorOverlay.colorHex}
              testId="color-overlay-color"
              disabled={editorControlsDisabled}
              onChange={(colorHex) =>
                onChange(updateLayerStyleEffect(config, "colorOverlay", { colorHex }))
              }
            />
            <SegmentedOptionRow<LayerStyleBlendMode>
              label="ブレンドモード"
              value={config.colorOverlay.blendMode}
              options={LAYER_STYLE_BLEND_MODES}
              dataAttrPrefix="color-overlay-blend"
              disabled={editorControlsDisabled}
              onChange={(blendMode) =>
                onChange(updateLayerStyleEffect(config, "colorOverlay", { blendMode }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.colorOverlay.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={85}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "colorOverlay", { opacity: pct / 100 }))
              }
            />
          </div>
        )}

        {activeStyle === "gradientOverlay" && (
          <div className="space-y-1">
            <div
              data-testid="gradient-overlay-preview-bar"
              className="h-3.5 w-full rounded-[2px] border border-[var(--border-default)]"
              style={{
                backgroundImage: `linear-gradient(90deg, ${config.gradientOverlay.startHex}, ${config.gradientOverlay.endHex})`,
              }}
            />
            <StyleColorRow
              label="開始色"
              value={config.gradientOverlay.startHex}
              testId="gradient-overlay-start-color"
              disabled={editorControlsDisabled}
              onChange={(startHex) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { startHex }))
              }
            />
            <StyleColorRow
              label="終了色"
              value={config.gradientOverlay.endHex}
              testId="gradient-overlay-end-color"
              disabled={editorControlsDisabled}
              onChange={(endHex) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { endHex }))
              }
            />
            <SegmentedOptionRow<LayerStyleBlendMode>
              label="ブレンドモード"
              value={config.gradientOverlay.blendMode}
              options={LAYER_STYLE_BLEND_MODES}
              dataAttrPrefix="gradient-overlay-blend"
              disabled={editorControlsDisabled}
              onChange={(blendMode) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { blendMode }))
              }
            />
            <InspectorSlider
              label="角度"
              value={config.gradientOverlay.angleDeg}
              min={-180}
              max={180}
              step={1}
              defaultValue={90}
              precision={0}
              unit="°"
              bipolar
              disabled={editorControlsDisabled}
              onChange={(angleDeg) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { angleDeg }))
              }
            />
            <InspectorSlider
              label="不透明度"
              value={Math.round(config.gradientOverlay.opacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={90}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(updateLayerStyleEffect(config, "gradientOverlay", { opacity: pct / 100 }))
              }
            />
          </div>
        )}

        {activeStyle === "bevelEmboss" && (
          <div className="space-y-1">
            <SegmentedOptionRow<LayerBevelStyle>
              label="ベベルスタイル"
              value={config.bevelEmboss.style}
              options={LAYER_BEVEL_STYLES}
              dataAttrPrefix="bevel-style"
              disabled={editorControlsDisabled}
              onChange={(style) =>
                onChange(updateLayerStyleEffect(config, "bevelEmboss", { style }))
              }
            />
            <InspectorSlider
              label="深さ"
              value={config.bevelEmboss.depthPx}
              min={1}
              max={32}
              step={1}
              defaultValue={4}
              precision={0}
              unit="px"
              disabled={editorControlsDisabled}
              onChange={(depthPx) =>
                onChange(updateLayerStyleEffect(config, "bevelEmboss", { depthPx }))
              }
            />
            <InspectorSlider
              label="光源角度"
              value={config.bevelEmboss.angleDeg}
              min={-180}
              max={180}
              step={1}
              defaultValue={135}
              precision={0}
              unit="°"
              bipolar
              disabled={editorControlsDisabled}
              onChange={(angleDeg) =>
                onChange(updateLayerStyleEffect(config, "bevelEmboss", { angleDeg }))
              }
            />
            <InspectorSlider
              label="ハイライト"
              value={Math.round(config.bevelEmboss.highlightOpacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={85}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(
                  updateLayerStyleEffect(config, "bevelEmboss", { highlightOpacity: pct / 100 }),
                )
              }
            />
            <InspectorSlider
              label="シャドウ"
              value={Math.round(config.bevelEmboss.shadowOpacity * 100)}
              min={0}
              max={100}
              step={1}
              defaultValue={65}
              precision={0}
              unit="%"
              disabled={editorControlsDisabled}
              onChange={(pct) =>
                onChange(
                  updateLayerStyleEffect(config, "bevelEmboss", { shadowOpacity: pct / 100 }),
                )
              }
            />
          </div>
        )}
      </div>
    </section>
  );
}
