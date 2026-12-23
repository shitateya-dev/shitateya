import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Italic,
  Link2,
  Lock,
  Plus,
  RotateCcw,
  Shapes,
  Trash2,
  Type,
  Unlink2,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  LayerDto_Serialize,
  LayerEffectEntryDto,
  LayerEffectKindDto,
  LayerTransformDto,
  ShapeKindDto,
} from "../../generated/bindings";
import { ColorSwatchesPanel, type SwatchApplyTarget } from "../photo/ColorSwatchesPanel";
import { gradientPatternActions } from "../photo/gradientPatternStore";
import {
  executeAddLayerEffect,
  executeRemoveLayerEffect,
  executeSetLayerTransform,
  executeUpdateShapeLayer,
  executeUpdateTextLayer,
} from "../photo/photoLayerCommands";
import {
  createDefaultLayerEffect,
  DEFAULT_LAYER_TRANSFORM,
  photoProActions,
  resolveEffectiveLayerEffects,
  resolveEffectiveLayerTransform,
  usePhotoProState,
} from "../photo/photoProStore";
import { FontWarningBanner } from "./FontWarningBanner";
import { type FontResolutionDiagnostic, useFontResolutionDiagnostic } from "./fontDiagnostics";
import { InspectorSlider } from "./InspectorSlider";
import {
  buildShapeLayerUpdatePatch,
  buildTextLayerUpdatePatch,
  type CanvasSize,
  computeAspectLockedShapeSize,
  DEFAULT_CANVAS_SIZE,
  DEFAULT_TEXT_EDITOR_STATE,
  getTextLayerTypographySnapshot,
  isEditableShapeLayer,
  isEditableTextLayer,
  MAX_SHAPE_CORNER_RADIUS,
  MAX_SHAPE_STROKE_WIDTH,
  MAX_TEXT_FONT_SIZE,
  MAX_TEXT_LETTER_SPACING_PX,
  MAX_TEXT_LINE_HEIGHT,
  MAX_TEXT_OUTLINE_WIDTH,
  MIN_SHAPE_SIZE_PX,
  MIN_TEXT_FONT_SIZE,
  MIN_TEXT_LETTER_SPACING_PX,
  MIN_TEXT_LINE_HEIGHT,
  resolveShapeEditorStateFromLayer,
  resolveTextEditorStateFromLayer,
  SHAPE_KIND_OPTIONS,
  type ShapeLayerEditorState,
  type ShapeLayerUpdatePatch,
  setTextLayerTypography,
  subscribeTextLayerTypography,
  TEXT_ALIGN_OPTIONS,
  TEXT_FONT_FAMILY_PRESETS,
  type TextLayerEditorState,
  type TextLayerUpdatePatch,
} from "./textShapeEditorModel";

export interface LayerTransformEffectsPanelProps {
  studio: StudioStateController;
  layer: LayerDto_Serialize | null;
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  onAddLayerEffect?: (layerId: string, effect: LayerEffectEntryDto) => void | Promise<void>;
  onRemoveLayerEffect?: (layerId: string, effectId: string) => void | Promise<void>;
  onUpdateTextLayer?: (patch: TextLayerUpdatePatch) => void | Promise<void>;
  onUpdateShapeLayer?: (patch: ShapeLayerUpdatePatch) => void | Promise<void>;
  fontDiagnosticOverride?: FontResolutionDiagnostic | null;
}

const LAYER_EFFECT_CATALOG: readonly {
  type: LayerEffectKindDto["type"];
  label: string;
  shortLabel: string;
}[] = [
  { type: "blur", label: "ガウスぼかし", shortLabel: "ぼかし" },
  { type: "drop_shadow", label: "ドロップシャドウ", shortLabel: "影" },
  { type: "stroke", label: "枠線", shortLabel: "枠線" },
  { type: "rounded_mask", label: "角丸マスク", shortLabel: "角丸" },
];

function effectLabel(effect: LayerEffectKindDto): string {
  switch (effect.type) {
    case "blur":
      return "ガウスぼかし";
    case "drop_shadow":
      return "ドロップシャドウ";
    case "stroke":
      return "枠線 (ストローク)";
    case "rounded_mask":
      return "角丸マスク";
  }
}

interface TextLayerEditorSectionProps {
  state: TextLayerEditorState;
  disabled: boolean;
  onChange: (patch: Partial<TextLayerEditorState>) => void;
  onResetStyle: () => void;
  fontDiagnosticOverride?: FontResolutionDiagnostic | null;
}

function TextLayerEditorSection({
  state,
  disabled,
  onChange,
  onResetStyle,
  fontDiagnosticOverride,
}: TextLayerEditorSectionProps) {
  const [draftText, setDraftText] = useState(state.text);
  useEffect(() => {
    setDraftText(state.text);
  }, [state.text]);
  const textIsEmpty = draftText.trim().length === 0;
  const hasPresetFont = TEXT_FONT_FAMILY_PRESETS.some((preset) => preset.id === state.fontFamily);
  const fontDiagnostic = useFontResolutionDiagnostic(
    state.fontFamily,
    draftText,
    "photo_text",
    fontDiagnosticOverride,
  );

  const renderAlignIcon = (align: "left" | "center" | "right") => {
    switch (align) {
      case "left":
        return <AlignLeft className="h-3 w-3" />;
      case "center":
        return <AlignCenter className="h-3 w-3" />;
      case "right":
        return <AlignRight className="h-3 w-3" />;
    }
  };

  return (
    <div
      data-testid="layer-text-editor-section"
      className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
    >
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="flex items-center gap-1 font-semibold tracking-[0.02em] text-[var(--text-primary)]">
          <Type className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>テキスト編集</span>
        </span>
        {!disabled && (
          <button
            type="button"
            data-testid="text-editor-reset"
            onClick={onResetStyle}
            title="書体・装飾を初期値へ戻す"
            className="flex shrink-0 items-center gap-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>書式初期化</span>
          </button>
        )}
      </div>

      {/* Multiline Text Content */}
      <label className="block space-y-1">
        <span className="text-[10px] text-[var(--text-secondary)]">本文</span>
        <textarea
          aria-label="テキスト本文"
          data-testid="text-editor-content"
          rows={3}
          disabled={disabled}
          value={draftText}
          onChange={(e) => {
            const nextText = e.target.value;
            setDraftText(nextText);
            if (nextText.trim().length > 0) {
              onChange({ text: nextText });
            }
          }}
          placeholder="見出しや本文を入力（改行可）"
          className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[11px] leading-snug text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        />
        {textIsEmpty && (
          <p data-testid="text-editor-empty-hint" className="text-[10px] text-[var(--status-warn)]">
            テキスト本文を 1 文字以上入力してください
          </p>
        )}
      </label>

      {/* Font Family Select */}
      <label className="block space-y-1">
        <span className="text-[10px] text-[var(--text-secondary)]">書体</span>
        <select
          aria-label="書体"
          data-testid="text-editor-font-family"
          disabled={disabled}
          value={state.fontFamily}
          onChange={(e) => onChange({ fontFamily: e.target.value })}
          className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          {!hasPresetFont && <option value={state.fontFamily}>{state.fontFamily}</option>}
          {TEXT_FONT_FAMILY_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>
      </label>

      <FontWarningBanner diagnostic={fontDiagnostic} scope="photo" />

      {/* Font Size (px) & Text Color */}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
          <span className="text-[10px] text-[var(--text-muted)]">サイズ</span>
          <span className="flex items-center gap-0.5">
            <input
              type="number"
              aria-label="フォントサイズ (px)"
              data-testid="text-editor-font-size"
              min={MIN_TEXT_FONT_SIZE}
              max={MAX_TEXT_FONT_SIZE}
              disabled={disabled}
              value={Math.round(state.fontSize)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) onChange({ fontSize: v });
              }}
              className="border border-transparent w-12 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <span className="text-[10px] text-[var(--text-muted)]">px</span>
          </span>
        </label>

        <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px]">
          <span className="text-[var(--text-muted)]">文字色</span>
          <span className="flex items-center gap-1">
            <span className="font-mono text-[10px] text-[var(--text-secondary)]">
              {state.colorHex.toUpperCase()}
            </span>
            <input
              type="color"
              aria-label="文字色"
              data-testid="text-editor-color"
              disabled={disabled}
              value={state.colorHex}
              onChange={(e) => onChange({ colorHex: e.target.value })}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </span>
        </label>
      </div>

      {/* Bold / Italic / Vertical Toggle & Alignment */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="text-editor-bold"
            aria-label="太字"
            aria-pressed={state.bold}
            title="太字"
            onClick={() => onChange({ bold: !state.bold })}
            className={`flex h-[24px] w-[26px] items-center justify-center rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.bold
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Bold className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="text-editor-italic"
            aria-label="斜体"
            aria-pressed={state.italic}
            title="斜体"
            onClick={() => onChange({ italic: !state.italic })}
            className={`flex h-[24px] w-[26px] items-center justify-center rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.italic
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Italic className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="text-editor-vertical"
            aria-label="縦書き切替"
            aria-pressed={state.vertical}
            title={state.vertical ? "縦書き ON" : "横書き（クリックで縦書き）"}
            onClick={() => onChange({ vertical: !state.vertical })}
            className={`flex h-[24px] items-center justify-center rounded-[2px] border px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.vertical
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            縦書き
          </button>
        </div>

        <div className="flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5">
          {TEXT_ALIGN_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={disabled}
              data-testid={`text-editor-align-${opt.id}`}
              aria-label={opt.label}
              aria-pressed={state.align === opt.id}
              title={opt.label}
              onClick={() => onChange({ align: opt.id })}
              className={`flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-transparent px-1 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                state.align === opt.id
                  ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {renderAlignIcon(opt.id)}
              <span className="shrink-0">{opt.shortLabel}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Letter Spacing (Tracking px) & Line Height */}
      <div className="space-y-1">
        <InspectorSlider
          label="字間"
          value={state.letterSpacingPx}
          min={MIN_TEXT_LETTER_SPACING_PX}
          max={MAX_TEXT_LETTER_SPACING_PX}
          step={0.5}
          defaultValue={0}
          bipolar
          precision={1}
          unit="px"
          disabled={disabled}
          onChange={(letterSpacingPx) => onChange({ letterSpacingPx })}
        />
        <InspectorSlider
          label="行間倍率"
          value={state.lineHeight}
          min={MIN_TEXT_LINE_HEIGHT}
          max={MAX_TEXT_LINE_HEIGHT}
          step={0.05}
          defaultValue={1.2}
          precision={2}
          unit="x"
          disabled={disabled}
          onChange={(lineHeight) => onChange({ lineHeight })}
        />
      </div>

      {/* Text Outline */}
      <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <button
            type="button"
            disabled={disabled}
            data-testid="text-editor-outline-toggle"
            aria-pressed={state.outlineEnabled}
            onClick={() =>
              onChange({
                outlineEnabled: !state.outlineEnabled,
                outlineWidth: !state.outlineEnabled ? Math.max(2, state.outlineWidth) : 0,
              })
            }
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.outlineEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            縁取り {state.outlineEnabled ? "ON" : "OFF"}
          </button>
          <label className="flex items-center gap-1 text-[10px]">
            <span className="font-mono text-[var(--text-muted)]">
              {state.outlineColorHex.toUpperCase()}
            </span>
            <input
              type="color"
              aria-label="文字の縁取り色"
              data-testid="text-editor-outline-color"
              disabled={disabled || !state.outlineEnabled}
              value={state.outlineColorHex}
              onChange={(e) => onChange({ outlineColorHex: e.target.value })}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>
        <InspectorSlider
          label="縁取り幅"
          value={state.outlineEnabled ? state.outlineWidth : 0}
          min={0}
          max={MAX_TEXT_OUTLINE_WIDTH}
          step={0.5}
          defaultValue={2}
          precision={1}
          unit="px"
          disabled={disabled || !state.outlineEnabled}
          onChange={(outlineWidth) =>
            onChange({
              outlineEnabled: outlineWidth > 0,
              outlineWidth,
            })
          }
        />
      </div>

      {/* Text Drop Shadow */}
      <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <button
            type="button"
            disabled={disabled}
            data-testid="text-editor-shadow-toggle"
            aria-pressed={state.dropShadow.enabled}
            onClick={() =>
              onChange({
                dropShadow: {
                  ...state.dropShadow,
                  enabled: !state.dropShadow.enabled,
                },
              })
            }
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.dropShadow.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            ドロップシャドウ {state.dropShadow.enabled ? "ON" : "OFF"}
          </button>
          <label className="flex items-center gap-1 text-[10px]">
            <span className="font-mono text-[var(--text-muted)]">
              {state.dropShadow.colorHex.toUpperCase()}
            </span>
            <input
              type="color"
              aria-label="文字ドロップシャドウ色"
              data-testid="text-editor-shadow-color"
              disabled={disabled || !state.dropShadow.enabled}
              value={state.dropShadow.colorHex}
              onChange={(e) =>
                onChange({
                  dropShadow: { ...state.dropShadow, colorHex: e.target.value },
                })
              }
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-1.5 text-[10px]">
          <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5">
            <span className="text-[var(--text-muted)]">影 X</span>
            <input
              type="number"
              aria-label="ドロップシャドウ X"
              data-testid="text-editor-shadow-x"
              disabled={disabled || !state.dropShadow.enabled}
              value={Math.round(state.dropShadow.offsetX)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) {
                  onChange({ dropShadow: { ...state.dropShadow, offsetX: v } });
                }
              }}
              className="border border-transparent w-12 bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
          <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5">
            <span className="text-[var(--text-muted)]">影 Y</span>
            <input
              type="number"
              aria-label="ドロップシャドウ Y"
              data-testid="text-editor-shadow-y"
              disabled={disabled || !state.dropShadow.enabled}
              value={Math.round(state.dropShadow.offsetY)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) {
                  onChange({ dropShadow: { ...state.dropShadow, offsetY: v } });
                }
              }}
              className="border border-transparent w-12 bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        <InspectorSlider
          label="影ぼかし"
          value={state.dropShadow.blurRadius}
          min={0}
          max={64}
          step={1}
          defaultValue={12}
          precision={0}
          unit="px"
          disabled={disabled || !state.dropShadow.enabled}
          onChange={(blurRadius) => onChange({ dropShadow: { ...state.dropShadow, blurRadius } })}
        />
        <InspectorSlider
          label="影の濃さ"
          value={Math.round(state.dropShadow.opacity * 100)}
          min={0}
          max={100}
          step={1}
          defaultValue={55}
          precision={0}
          unit="%"
          disabled={disabled || !state.dropShadow.enabled}
          onChange={(pct) => onChange({ dropShadow: { ...state.dropShadow, opacity: pct / 100 } })}
        />
      </div>
    </div>
  );
}

interface ShapeLayerEditorSectionProps {
  state: ShapeLayerEditorState;
  canvasSize: CanvasSize;
  disabled: boolean;
  aspectLocked: boolean;
  onToggleAspectLock: () => void;
  onChange: (patch: Partial<ShapeLayerEditorState>) => void;
}

function ShapeLayerEditorSection({
  state,
  canvasSize,
  disabled,
  aspectLocked,
  onToggleAspectLock,
  onChange,
}: ShapeLayerEditorSectionProps) {
  const isLine = state.kind === "line";
  const canAdjustCornerRadius = state.kind === "rounded_rect" || state.kind === "rectangle";
  const maxCornerRadius = Math.max(
    0,
    Math.min(MAX_SHAPE_CORNER_RADIUS, Math.floor(Math.min(state.width, state.height) / 2)),
  );

  const handleKindChange = (kind: ShapeKindDto) => {
    if (kind === "line") {
      onChange({
        kind,
        fillEnabled: false,
        strokeEnabled: true,
        strokeWidth: Math.max(2, state.strokeWidth),
      });
      return;
    }
    if (kind === "rounded_rect") {
      onChange({
        kind,
        cornerRadius: state.cornerRadius > 0 ? state.cornerRadius : 18,
      });
      return;
    }
    onChange({ kind });
  };

  const handleWidthChange = (rawWidth: number) => {
    if (!Number.isFinite(rawWidth)) return;
    if (aspectLocked) {
      const sized = computeAspectLockedShapeSize(state.width, state.height, "width", rawWidth, {
        minWidth: MIN_SHAPE_SIZE_PX,
        maxWidth: canvasSize.width,
        minHeight: MIN_SHAPE_SIZE_PX,
        maxHeight: canvasSize.height,
      });
      onChange({ width: sized.width, height: sized.height });
      return;
    }
    onChange({ width: rawWidth });
  };

  const handleHeightChange = (rawHeight: number) => {
    if (!Number.isFinite(rawHeight)) return;
    if (aspectLocked) {
      const sized = computeAspectLockedShapeSize(state.width, state.height, "height", rawHeight, {
        minWidth: MIN_SHAPE_SIZE_PX,
        maxWidth: canvasSize.width,
        minHeight: MIN_SHAPE_SIZE_PX,
        maxHeight: canvasSize.height,
      });
      onChange({ width: sized.width, height: sized.height });
      return;
    }
    onChange({ height: rawHeight });
  };

  return (
    <div
      data-testid="layer-shape-editor-section"
      className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
    >
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="flex items-center gap-1 font-semibold tracking-[0.02em] text-[var(--text-primary)]">
          <Shapes className="h-3 w-3 text-[var(--accent-focus)]" />
          <span>図形プロパティ</span>
        </span>
        <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
          {canvasSize.width}×{canvasSize.height}px
        </span>
      </div>

      {/* Shape Kind */}
      <div className="grid grid-cols-2 gap-1">
        {SHAPE_KIND_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            disabled={disabled}
            data-testid={`shape-editor-kind-${opt.id}`}
            aria-pressed={state.kind === opt.id}
            onClick={() => handleKindChange(opt.id)}
            className={`flex h-[22px] shrink-0 items-center justify-center rounded-[2px] border px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.kind === opt.id
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="shrink-0">{opt.shortLabel}</span>
          </button>
        ))}
      </div>

      {/* Position X / Y (px) */}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
          <span className="text-[10px] text-[var(--text-muted)]">位置 X</span>
          <span className="flex items-center gap-0.5">
            <input
              type="number"
              aria-label="図形位置 X (px)"
              data-testid="shape-editor-x"
              disabled={disabled}
              value={Math.round(state.x)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) onChange({ x: v });
              }}
              className="border border-transparent w-14 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <span className="text-[10px] text-[var(--text-muted)]">px</span>
          </span>
        </label>
        <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
          <span className="text-[10px] text-[var(--text-muted)]">位置 Y</span>
          <span className="flex items-center gap-0.5">
            <input
              type="number"
              aria-label="図形位置 Y (px)"
              data-testid="shape-editor-y"
              disabled={disabled}
              value={Math.round(state.y)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) onChange({ y: v });
              }}
              className="border border-transparent w-14 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
            <span className="text-[10px] text-[var(--text-muted)]">px</span>
          </span>
        </label>
      </div>

      {/* Width / Height (px) + Aspect Lock */}
      <div className="flex items-center gap-1">
        <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
          <span className="shrink-0 text-[10px] text-[var(--text-muted)]">幅 (px)</span>
          <input
            type="number"
            aria-label="幅 (px)"
            data-testid="shape-editor-width"
            min={MIN_SHAPE_SIZE_PX}
            max={canvasSize.width}
            disabled={disabled}
            value={Math.round(state.width)}
            onChange={(e) => handleWidthChange(Number.parseFloat(e.target.value))}
            className="border border-transparent w-12 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
        </label>
        <button
          type="button"
          disabled={disabled}
          data-testid="shape-editor-aspect-lock"
          aria-label="図形の縦横比ロック切替"
          aria-pressed={aspectLocked}
          title={aspectLocked ? "縦横比ロック中" : "縦横比の独立指定"}
          onClick={onToggleAspectLock}
          className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            aspectLocked
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
          }`}
        >
          {aspectLocked ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
        </button>
        <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
          <span className="shrink-0 text-[10px] text-[var(--text-muted)]">高さ (px)</span>
          <input
            type="number"
            aria-label="高さ (px)"
            data-testid="shape-editor-height"
            min={MIN_SHAPE_SIZE_PX}
            max={canvasSize.height}
            disabled={disabled}
            value={Math.round(state.height)}
            onChange={(e) => handleHeightChange(Number.parseFloat(e.target.value))}
            className="border border-transparent w-12 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
        </label>
      </div>

      {/* Corner Radius (px) */}
      <div data-testid="shape-editor-corner-radius">
        <InspectorSlider
          label="角丸半径"
          value={state.kind === "rounded_rect" ? state.cornerRadius : 0}
          min={0}
          max={Math.max(1, maxCornerRadius)}
          step={1}
          defaultValue={state.kind === "rounded_rect" ? 18 : 0}
          precision={0}
          unit="px"
          disabled={disabled || !canAdjustCornerRadius}
          onChange={(cornerRadius) =>
            onChange({
              kind: cornerRadius > 0 ? "rounded_rect" : state.kind,
              cornerRadius,
            })
          }
        />
      </div>

      {/* Fill Toggle & Color */}
      <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <button
            type="button"
            disabled={disabled || isLine}
            data-testid="shape-editor-fill-toggle"
            aria-pressed={!isLine && state.fillEnabled}
            onClick={() => onChange({ fillEnabled: !state.fillEnabled })}
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              !isLine && state.fillEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            塗り {!isLine && state.fillEnabled ? "あり" : "なし"}
          </button>
          <label className="flex items-center gap-1 text-[10px]">
            <span className="font-mono text-[var(--text-muted)]">
              {state.fillHex.toUpperCase()}
            </span>
            <input
              type="color"
              aria-label="図形の塗り色"
              data-testid="shape-editor-fill-color"
              disabled={disabled || isLine || !state.fillEnabled}
              value={state.fillHex}
              onChange={(e) => onChange({ fillHex: e.target.value, fillEnabled: true })}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        {/* Stroke Toggle, Color & Width (px) */}
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <button
            type="button"
            disabled={disabled || isLine}
            data-testid="shape-editor-stroke-toggle"
            aria-pressed={state.strokeEnabled}
            onClick={() =>
              onChange({
                strokeEnabled: !state.strokeEnabled,
                strokeWidth: !state.strokeEnabled ? Math.max(2, state.strokeWidth) : 0,
              })
            }
            className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              state.strokeEnabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            線・縁取り {state.strokeEnabled ? "あり" : "なし"}
          </button>
          <label className="flex items-center gap-1 text-[10px]">
            <span className="font-mono text-[var(--text-muted)]">
              {state.strokeHex.toUpperCase()}
            </span>
            <input
              type="color"
              aria-label="図形の線色"
              data-testid="shape-editor-stroke-color"
              disabled={disabled || !state.strokeEnabled}
              value={state.strokeHex}
              onChange={(e) => onChange({ strokeHex: e.target.value, strokeEnabled: true })}
              className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        <div data-testid="shape-editor-stroke-width">
          <InspectorSlider
            label="線幅"
            value={state.strokeEnabled ? state.strokeWidth : 0}
            min={isLine ? 1 : 0}
            max={MAX_SHAPE_STROKE_WIDTH}
            step={1}
            defaultValue={2}
            precision={0}
            unit="px"
            disabled={disabled || !state.strokeEnabled}
            onChange={(strokeWidth) =>
              onChange({
                strokeEnabled: isLine || strokeWidth > 0,
                strokeWidth,
              })
            }
          />
        </div>
      </div>
    </div>
  );
}

export function LayerTransformEffectsPanel({
  studio,
  layer,
  onSetLayerTransform,
  onAddLayerEffect,
  onRemoveLayerEffect,
  onUpdateTextLayer,
  onUpdateShapeLayer,
  fontDiagnosticOverride,
}: LayerTransformEffectsPanelProps) {
  const proState = usePhotoProState();
  const typographyMap = useSyncExternalStore(
    subscribeTextLayerTypography,
    getTextLayerTypographySnapshot,
    getTextLayerTypographySnapshot,
  );
  const [lockAspect, setLockAspect] = useState(true);
  const [shapeAspectLock, setShapeAspectLock] = useState(true);

  if (!layer) {
    return (
      <div data-testid="layer-transform-effects-panel" className="space-y-2.5 px-2.5 py-2">
        <div className="text-[11px] text-[var(--text-muted)]">
          レイヤーを選択すると自由変形とエフェクトを編集できます。
        </div>
        <ColorSwatchesPanel
          studio={studio}
          layer={null}
          currentLayerColorHex={proState.foregroundHex}
          onApplyColorToTarget={(_target, hex) => {
            photoProActions.setForegroundHex(hex);
            photoProActions.setTextDraft({ colorHex: hex.toLowerCase() });
            photoProActions.setShapeDraft({ fillHex: hex.toLowerCase() });
          }}
        />
      </div>
    );
  }

  const disabled = layer.locked;
  const transform = resolveEffectiveLayerTransform(layer, proState);
  const effects = resolveEffectiveLayerEffects(layer, proState);
  const textSpecOverride = proState.layerTextSpecs[layer.id];
  const shapeSpecOverride = proState.layerShapeSpecs[layer.id];
  const effectiveLayer: LayerDto_Serialize = {
    ...layer,
    transform,
    effects,
    ...(textSpecOverride ? { textSpec: textSpecOverride } : {}),
    ...(shapeSpecOverride ? { shapeSpec: shapeSpecOverride } : {}),
  };

  const showTextEditor = isEditableTextLayer(effectiveLayer, textSpecOverride);
  const showShapeEditor = isEditableShapeLayer(effectiveLayer, shapeSpecOverride, textSpecOverride);
  const canvasSize: CanvasSize = studio.project?.canvas
    ? { width: studio.project.canvas.width, height: studio.project.canvas.height }
    : DEFAULT_CANVAS_SIZE;

  const textEditorState = showTextEditor
    ? resolveTextEditorStateFromLayer(effectiveLayer, {
        textSpecOverride,
        effects,
        typographyOverride: typographyMap[layer.id],
      })
    : null;

  const shapeEditorState = showShapeEditor
    ? resolveShapeEditorStateFromLayer(effectiveLayer, canvasSize, {
        shapeSpecOverride,
        transformOverride: transform,
      })
    : null;

  const commitTransform = (patch: Partial<LayerTransformDto>) => {
    if (disabled) return;
    const next: LayerTransformDto = {
      ...transform,
      ...patch,
    };
    void executeSetLayerTransform(studio, layer, next, onSetLayerTransform);
  };

  const commitTextEdit = (patchInput: Partial<TextLayerEditorState>) => {
    if (disabled || !textEditorState) return;
    const nextState: TextLayerEditorState = {
      ...textEditorState,
      ...patchInput,
      dropShadow: patchInput.dropShadow
        ? { ...textEditorState.dropShadow, ...patchInput.dropShadow }
        : textEditorState.dropShadow,
    };
    const updatePatch = buildTextLayerUpdatePatch(effectiveLayer, nextState, effects);
    setTextLayerTypography(layer.id, updatePatch.typography);
    const hasSpecFieldChange =
      patchInput.text !== undefined ||
      patchInput.fontFamily !== undefined ||
      patchInput.fontSize !== undefined ||
      patchInput.colorHex !== undefined ||
      patchInput.align !== undefined ||
      patchInput.lineHeight !== undefined ||
      patchInput.outlineEnabled !== undefined ||
      patchInput.outlineColorHex !== undefined ||
      patchInput.outlineWidth !== undefined;
    if (hasSpecFieldChange) {
      void executeUpdateTextLayer(studio, layer, updatePatch, onUpdateTextLayer);
    } else {
      void onUpdateTextLayer?.(updatePatch);
    }
    if (patchInput.dropShadow !== undefined && updatePatch.dropShadowEffect) {
      void executeAddLayerEffect(studio, layer, updatePatch.dropShadowEffect, onAddLayerEffect);
    }
  };

  const commitShapeEdit = (patchInput: Partial<ShapeLayerEditorState>) => {
    if (disabled || !shapeEditorState) return;
    const nextState: ShapeLayerEditorState = {
      ...shapeEditorState,
      ...patchInput,
    };
    const updatePatch = buildShapeLayerUpdatePatch(
      effectiveLayer,
      nextState,
      canvasSize,
      transform,
    );
    const hasSpecOrGeometryChange =
      patchInput.kind !== undefined ||
      patchInput.fillEnabled !== undefined ||
      patchInput.fillHex !== undefined ||
      patchInput.strokeEnabled !== undefined ||
      patchInput.strokeHex !== undefined ||
      patchInput.strokeWidth !== undefined ||
      patchInput.cornerRadius !== undefined ||
      patchInput.width !== undefined ||
      patchInput.height !== undefined ||
      patchInput.x !== undefined ||
      patchInput.y !== undefined;
    const needsScaleReset =
      (patchInput.width !== undefined || patchInput.height !== undefined) &&
      (Math.abs((transform.scaleX ?? 1) - 1) > 1e-4 ||
        Math.abs((transform.scaleY ?? 1) - 1) > 1e-4);
    if (hasSpecOrGeometryChange) {
      void executeUpdateShapeLayer(studio, layer, updatePatch, onUpdateShapeLayer);
    } else {
      void onUpdateShapeLayer?.(updatePatch);
    }
    if (needsScaleReset) {
      void executeSetLayerTransform(studio, layer, updatePatch.transform, onSetLayerTransform);
    }
  };

  const handleAddEffect = (type: LayerEffectKindDto["type"]) => {
    if (disabled) return;
    const created = createDefaultLayerEffect(type);
    void executeAddLayerEffect(studio, layer, created, onAddLayerEffect);
  };

  const handleUpdateEffect = (updated: LayerEffectEntryDto) => {
    if (disabled) return;
    void executeAddLayerEffect(studio, layer, updated, onAddLayerEffect);
  };

  const handleRemoveEffect = (effectId: string) => {
    if (disabled) return;
    void executeRemoveLayerEffect(studio, layer, effectId, onRemoveLayerEffect);
  };

  const scaleXPct = Math.round((transform.scaleX ?? 1) * 100);
  const scaleYPct = Math.round((transform.scaleY ?? 1) * 100);
  const hasSolidFillTarget = !showTextEditor && !showShapeEditor && layer.kind === "solid_fill";
  const currentLayerColorHex =
    textEditorState?.colorHex ??
    shapeEditorState?.fillHex ??
    layer.fillHex ??
    proState.foregroundHex;

  const handleApplyColorSwatch = (target: SwatchApplyTarget, hex: string) => {
    const lowerHex = hex.toLowerCase();
    photoProActions.setForegroundHex(hex);
    if (target === "text_color" && textEditorState) {
      commitTextEdit({ colorHex: lowerHex });
      return;
    }
    if (target === "text_outline" && textEditorState) {
      commitTextEdit({
        outlineEnabled: true,
        outlineColorHex: lowerHex,
        outlineWidth: Math.max(2, textEditorState.outlineWidth),
      });
      return;
    }
    if (target === "shape_fill" && shapeEditorState) {
      commitShapeEdit({ fillEnabled: true, fillHex: lowerHex });
      return;
    }
    if (target === "shape_stroke" && shapeEditorState) {
      commitShapeEdit({
        strokeEnabled: true,
        strokeWidth: Math.max(2, shapeEditorState.strokeWidth),
        strokeHex: lowerHex,
      });
      return;
    }
    if (target === "solid_fill" && hasSolidFillTarget && !disabled) {
      gradientPatternActions.updateLayerGradient(
        layer.id,
        {
          enabled: true,
          kind: "linear",
          opacity: 1,
          blendMode: "normal",
          reverse: false,
          stops: [
            { offset: 0, color: lowerHex, opacity: 1 },
            { offset: 1, color: lowerHex, opacity: 1 },
          ],
        },
        studio.project?.id ?? null,
      );
      return;
    }
    photoProActions.setTextDraft({ colorHex: lowerHex });
    photoProActions.setShapeDraft({ fillHex: lowerHex });
  };

  return (
    <div data-testid="layer-transform-effects-panel" className="space-y-2.5 px-2.5 py-2">
      {/* Target Layer Header */}
      <div className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[10px]">
        <span className="truncate font-medium text-[var(--text-primary)]">{layer.name}</span>
        {disabled ? (
          <span className="flex shrink-0 items-center gap-0.5 text-[var(--status-warn)]">
            <Lock className="h-2.5 w-2.5" />
            ロック中
          </span>
        ) : (
          <button
            type="button"
            onClick={() => commitTransform({ ...DEFAULT_LAYER_TRANSFORM })}
            title="自由変形を初期化"
            className="flex shrink-0 items-center gap-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>変形初期化</span>
          </button>
        )}
      </div>

      {/* Text Layer Direct Editor (Issue #74) */}
      {textEditorState && (
        <TextLayerEditorSection
          state={textEditorState}
          disabled={disabled}
          fontDiagnosticOverride={fontDiagnosticOverride}
          onChange={commitTextEdit}
          onResetStyle={() =>
            commitTextEdit({
              ...DEFAULT_TEXT_EDITOR_STATE,
              text: textEditorState.text,
            })
          }
        />
      )}

      {/* Shape Layer Precision Editor (Issue #73) */}
      {shapeEditorState && (
        <ShapeLayerEditorSection
          state={shapeEditorState}
          canvasSize={canvasSize}
          disabled={disabled}
          aspectLocked={shapeAspectLock}
          onToggleAspectLock={() => setShapeAspectLock((v) => !v)}
          onChange={commitShapeEdit}
        />
      )}

      {/* Photoshop-Grade Color Swatches, Dominant Extractor & WCAG Contrast Checker (Issue #328) */}
      <ColorSwatchesPanel
        studio={studio}
        layer={effectiveLayer}
        disabled={disabled}
        hasTextTarget={Boolean(textEditorState)}
        hasShapeTarget={Boolean(shapeEditorState)}
        shapeIsLine={shapeEditorState?.kind === "line"}
        hasSolidFillTarget={hasSolidFillTarget}
        currentLayerColorHex={currentLayerColorHex}
        onApplyColorToTarget={handleApplyColorSwatch}
      />

      {/* Position X / Y */}
      <div className="space-y-1.5">
        <div className="text-[10px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
          位置・拡大縮小・回転
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">X</span>
            <input
              type="number"
              aria-label="レイヤー移動 X"
              disabled={disabled}
              value={Math.round(transform.offsetX ?? 0)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) commitTransform({ offsetX: v });
              }}
              className="border border-transparent w-16 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
          <label className="flex items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">Y</span>
            <input
              type="number"
              aria-label="レイヤー移動 Y"
              disabled={disabled}
              value={Math.round(transform.offsetY ?? 0)}
              onChange={(e) => {
                const v = Number.parseFloat(e.target.value);
                if (Number.isFinite(v)) commitTransform({ offsetY: v });
              }}
              className="border border-transparent w-16 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        {/* Scale X / Y + Aspect Lock */}
        <div className="flex items-center gap-1">
          <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">幅%</span>
            <input
              type="number"
              aria-label="レイヤー拡大縮小 X"
              min={5}
              max={500}
              disabled={disabled}
              value={scaleXPct}
              onChange={(e) => {
                const pct = Number.parseFloat(e.target.value);
                if (!Number.isFinite(pct)) return;
                const s = Math.max(0.05, Math.min(5, pct / 100));
                commitTransform(lockAspect ? { scaleX: s, scaleY: s } : { scaleX: s });
              }}
              className="border border-transparent w-12 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
          <button
            type="button"
            aria-label="縦横比固定切替"
            aria-pressed={lockAspect}
            title={lockAspect ? "縦横比固定中" : "縦横比の独立編集"}
            onClick={() => setLockAspect((v) => !v)}
            className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border ${
              lockAspect
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
            }`}
          >
            {lockAspect ? <Link2 className="h-3 w-3" /> : <Unlink2 className="h-3 w-3" />}
          </button>
          <label className="flex min-w-0 flex-1 items-center justify-between rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px]">
            <span className="text-[var(--text-muted)]">高%</span>
            <input
              type="number"
              aria-label="レイヤー拡大縮小 Y"
              min={5}
              max={500}
              disabled={disabled}
              value={scaleYPct}
              onChange={(e) => {
                const pct = Number.parseFloat(e.target.value);
                if (!Number.isFinite(pct)) return;
                const s = Math.max(0.05, Math.min(5, pct / 100));
                commitTransform(lockAspect ? { scaleX: s, scaleY: s } : { scaleY: s });
              }}
              className="border border-transparent w-12 bg-transparent text-right text-[11px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        </div>

        {/* Rotation Slider */}
        <InspectorSlider
          label="回転"
          value={transform.rotationDeg ?? 0}
          min={-180}
          max={180}
          step={1}
          defaultValue={0}
          bipolar
          precision={0}
          unit="°"
          disabled={disabled}
          onChange={(deg) => commitTransform({ rotationDeg: deg })}
        />

        {/* Flip X / Flip Y Toggles */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={disabled}
            aria-pressed={transform.flipX}
            onClick={() => commitTransform({ flipX: !transform.flipX })}
            className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              transform.flipX
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipHorizontal2 className="h-3 w-3" />
            <span>左右反転</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-pressed={transform.flipY}
            onClick={() => commitTransform({ flipY: !transform.flipY })}
            className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              transform.flipY
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FlipVertical2 className="h-3 w-3" />
            <span>上下反転</span>
          </button>
        </div>
      </div>

      {/* Layer Effects Stack */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
        <div className="flex items-center justify-between text-[10px]">
          <span className="font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
            レイヤーエフェクト ({effects.length})
          </span>
        </div>

        {/* Add Effect Buttons */}
        <div className="grid grid-cols-2 gap-1">
          {LAYER_EFFECT_CATALOG.map((item) => (
            <button
              key={item.type}
              type="button"
              disabled={disabled}
              data-add-layer-effect={item.type}
              onClick={() => handleAddEffect(item.type)}
              className="flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Plus className="h-2.5 w-2.5" />
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Active Effect Cards */}
        {effects.length === 0 ? (
          <div className="rounded-[2px] border border-dashed border-[var(--border-subtle)] px-2 py-1.5 text-center text-[10px] text-[var(--text-muted)]">
            エフェクト未追加
          </div>
        ) : (
          <div className="space-y-1.5">
            {effects.map((entry) => {
              const fx = entry.effect;
              return (
                <div
                  key={entry.id}
                  data-layer-effect-id={entry.id}
                  className="space-y-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1.5"
                >
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`${effectLabel(fx)} の有効切替`}
                        aria-pressed={entry.enabled}
                        onClick={() => handleUpdateEffect({ ...entry, enabled: !entry.enabled })}
                        className="border border-transparent flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        {entry.enabled ? (
                          <Eye className="h-3 w-3" />
                        ) : (
                          <EyeOff className="h-3 w-3 text-[var(--text-muted)]" />
                        )}
                      </button>
                      <span
                        className={`font-medium ${
                          entry.enabled ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                        }`}
                      >
                        {effectLabel(fx)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`${effectLabel(fx)} を削除`}
                      onClick={() => handleRemoveEffect(entry.id)}
                      className="border border-transparent flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  {fx.type === "blur" && (
                    <InspectorSlider
                      label="半径"
                      value={fx.radius ?? 6}
                      min={0}
                      max={64}
                      step={0.5}
                      defaultValue={6}
                      precision={1}
                      unit="px"
                      disabled={disabled || !entry.enabled}
                      onChange={(radius) =>
                        handleUpdateEffect({ ...entry, effect: { type: "blur", radius } })
                      }
                    />
                  )}

                  {fx.type === "drop_shadow" && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 text-[10px]">
                        <label className="flex flex-1 items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5">
                          <span className="text-[var(--text-muted)]">X</span>
                          <input
                            type="number"
                            disabled={disabled || !entry.enabled}
                            value={Math.round(fx.offsetX ?? 8)}
                            onChange={(e) => {
                              const v = Number.parseFloat(e.target.value);
                              if (Number.isFinite(v)) {
                                handleUpdateEffect({
                                  ...entry,
                                  effect: { ...fx, offsetX: v },
                                });
                              }
                            }}
                            className="w-10 rounded-[2px] border border-transparent bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <label className="flex flex-1 items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0.5">
                          <span className="text-[var(--text-muted)]">Y</span>
                          <input
                            type="number"
                            disabled={disabled || !entry.enabled}
                            value={Math.round(fx.offsetY ?? 10)}
                            onChange={(e) => {
                              const v = Number.parseFloat(e.target.value);
                              if (Number.isFinite(v)) {
                                handleUpdateEffect({
                                  ...entry,
                                  effect: { ...fx, offsetY: v },
                                });
                              }
                            }}
                            className="w-10 rounded-[2px] border border-transparent bg-transparent text-right text-[10px] text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                          />
                        </label>
                        <input
                          type="color"
                          aria-label="影の色"
                          disabled={disabled || !entry.enabled}
                          value={fx.colorHex || "#000000"}
                          onChange={(e) =>
                            handleUpdateEffect({
                              ...entry,
                              effect: { ...fx, colorHex: e.target.value },
                            })
                          }
                          className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                        />
                      </div>
                      <InspectorSlider
                        label="ぼかし"
                        value={fx.blurRadius ?? 14}
                        min={0}
                        max={64}
                        step={1}
                        defaultValue={14}
                        precision={0}
                        unit="px"
                        disabled={disabled || !entry.enabled}
                        onChange={(blurRadius) =>
                          handleUpdateEffect({ ...entry, effect: { ...fx, blurRadius } })
                        }
                      />
                      <InspectorSlider
                        label="濃さ"
                        value={Math.round((fx.opacity ?? 0.55) * 100)}
                        min={0}
                        max={100}
                        step={1}
                        defaultValue={55}
                        precision={0}
                        unit="%"
                        disabled={disabled || !entry.enabled}
                        onChange={(pct) =>
                          handleUpdateEffect({ ...entry, effect: { ...fx, opacity: pct / 100 } })
                        }
                      />
                    </div>
                  )}

                  {fx.type === "stroke" && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="text-[var(--text-secondary)]">枠線色</span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[var(--text-muted)]">
                            {(fx.colorHex || "#e6e8ec").toUpperCase()}
                          </span>
                          <input
                            type="color"
                            aria-label="枠線の色"
                            disabled={disabled || !entry.enabled}
                            value={fx.colorHex || "#e6e8ec"}
                            onChange={(e) =>
                              handleUpdateEffect({
                                ...entry,
                                effect: { ...fx, colorHex: e.target.value },
                              })
                            }
                            className="h-5 w-6 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                          />
                        </div>
                      </div>
                      <InspectorSlider
                        label="太さ"
                        value={fx.width ?? 4}
                        min={1}
                        max={64}
                        step={1}
                        defaultValue={4}
                        precision={0}
                        unit="px"
                        disabled={disabled || !entry.enabled}
                        onChange={(width) =>
                          handleUpdateEffect({ ...entry, effect: { ...fx, width } })
                        }
                      />
                    </div>
                  )}

                  {fx.type === "rounded_mask" && (
                    <InspectorSlider
                      label="角丸半径"
                      value={fx.cornerRadius ?? 24}
                      min={0}
                      max={240}
                      step={2}
                      defaultValue={24}
                      precision={0}
                      unit="px"
                      disabled={disabled || !entry.enabled}
                      onChange={(cornerRadius) =>
                        handleUpdateEffect({
                          ...entry,
                          effect: { type: "rounded_mask", cornerRadius },
                        })
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
