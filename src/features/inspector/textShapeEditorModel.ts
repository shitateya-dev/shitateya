import type {
  LayerDto_Serialize,
  LayerEffectEntryDto,
  LayerTransformDto,
  ProjectSnapshotDto_Serialize,
  ShapeKindDto,
  ShapeLayerSpecDto_Serialize,
  TextAlignDto,
  TextLayerSpecDto_Serialize,
} from "../../generated/bindings";

export interface CanvasSize {
  width: number;
  height: number;
}

export interface FontFamilyPreset {
  id: string;
  label: string;
  category: "gothic" | "mincho" | "latin" | "mono";
}

export interface TextTypographyStyle {
  bold: boolean;
  italic: boolean;
  letterSpacingPx: number;
  vertical: boolean;
}

export interface TextDropShadowState {
  enabled: boolean;
  offsetX: number;
  offsetY: number;
  blurRadius: number;
  colorHex: string;
  opacity: number;
}

export interface TextLayerEditorState {
  text: string;
  fontFamily: string;
  fontSize: number;
  colorHex: string;
  bold: boolean;
  italic: boolean;
  align: TextAlignDto;
  letterSpacingPx: number;
  lineHeight: number;
  vertical: boolean;
  outlineEnabled: boolean;
  outlineColorHex: string;
  outlineWidth: number;
  dropShadow: TextDropShadowState;
}

export interface TextLayerUpdatePatch {
  layerId: string;
  kind: "text";
  recreateLayer: false;
  preserveTransform: true;
  textSpec: TextLayerSpecDto_Serialize;
  typography: TextTypographyStyle;
  dropShadow: TextDropShadowState;
  dropShadowEffect: LayerEffectEntryDto | null;
  nextEffects: LayerEffectEntryDto[];
}

export interface ShapeRectGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShapeLayerEditorState {
  kind: ShapeKindDto;
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
  fillEnabled: boolean;
  fillHex: string;
  strokeEnabled: boolean;
  strokeHex: string;
  strokeWidth: number;
}

export interface ShapeLayerUpdatePatch {
  layerId: string;
  kind: "shape";
  recreateLayer: false;
  shapeSpec: ShapeLayerSpecDto_Serialize;
  geometry: ShapeRectGeometry;
  transform: LayerTransformDto;
}

export interface EditorValidationIssue {
  field: string;
  message: string;
}

export interface ClampShapeRectOptions {
  /**
   * キャンバス境界内に完全に収めるかどうか（既定: true）。
   * false の場合は安全マージン内までキャンバス外配置を許容する。
   */
  strictInsideCanvas?: boolean;
}

export interface AspectLockSizeOptions {
  aspectRatio?: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
}

export const TEXT_FONT_FAMILY_PRESETS: readonly FontFamilyPreset[] = [
  { id: "Noto Sans JP", label: "Noto Sans JP（ゴシック）", category: "gothic" },
  { id: "Noto Serif JP", label: "Noto Serif JP（明朝）", category: "mincho" },
  { id: "Hiragino Sans", label: "ヒラギノ角ゴ", category: "gothic" },
  { id: "Hiragino Mincho ProN", label: "ヒラギノ明朝", category: "mincho" },
  { id: "Yu Gothic", label: "游ゴシック", category: "gothic" },
  { id: "Yu Mincho", label: "游明朝", category: "mincho" },
  { id: "Meiryo", label: "メイリオ", category: "gothic" },
  { id: "BIZ UDPGothic", label: "BIZ UDPゴシック", category: "gothic" },
  { id: "Inter", label: "Inter（欧文サンセリフ）", category: "latin" },
  { id: "monospace", label: "等幅 (Monospace)", category: "mono" },
];

export const TEXT_ALIGN_OPTIONS: readonly {
  id: TextAlignDto;
  label: string;
  shortLabel: string;
}[] = [
  { id: "left", label: "左揃え", shortLabel: "左" },
  { id: "center", label: "中央揃え", shortLabel: "中央" },
  { id: "right", label: "右揃え", shortLabel: "右" },
];

export const SHAPE_KIND_OPTIONS: readonly {
  id: ShapeKindDto;
  label: string;
  shortLabel: string;
}[] = [
  { id: "rectangle", label: "四角", shortLabel: "四角" },
  { id: "rounded_rect", label: "角丸四角", shortLabel: "角丸四角" },
  { id: "ellipse", label: "楕円", shortLabel: "楕円" },
  { id: "line", label: "直線", shortLabel: "直線" },
];

export const MIN_TEXT_FONT_SIZE = 8;
export const MAX_TEXT_FONT_SIZE = 480;
export const MIN_TEXT_LETTER_SPACING_PX = -20;
export const MAX_TEXT_LETTER_SPACING_PX = 120;
export const MIN_TEXT_LINE_HEIGHT = 0.6;
export const MAX_TEXT_LINE_HEIGHT = 3.5;
export const MIN_TEXT_OUTLINE_WIDTH = 0;
export const MAX_TEXT_OUTLINE_WIDTH = 64;
export const MIN_TEXT_SHADOW_OFFSET = -200;
export const MAX_TEXT_SHADOW_OFFSET = 200;
export const MIN_TEXT_SHADOW_BLUR = 0;
export const MAX_TEXT_SHADOW_BLUR = 64;

export const MIN_SHAPE_SIZE_PX = 4;
export const MAX_SHAPE_SIZE_PX = 8192;
export const MIN_SHAPE_STROKE_WIDTH = 0;
export const MAX_SHAPE_STROKE_WIDTH = 128;
export const MIN_SHAPE_CORNER_RADIUS = 0;
export const MAX_SHAPE_CORNER_RADIUS = 512;

export const DEFAULT_CANVAS_SIZE: CanvasSize = { width: 1920, height: 1080 };

export const DEFAULT_TEXT_TYPOGRAPHY: TextTypographyStyle = {
  bold: false,
  italic: false,
  letterSpacingPx: 0,
  vertical: false,
};

export const DEFAULT_TEXT_DROP_SHADOW: TextDropShadowState = {
  enabled: false,
  offsetX: 6,
  offsetY: 8,
  blurRadius: 12,
  colorHex: "#000000",
  opacity: 0.55,
};

export const DEFAULT_TEXT_EDITOR_STATE: TextLayerEditorState = {
  text: "新規タイトル",
  fontFamily: "Noto Sans JP",
  fontSize: 64,
  colorHex: "#f4f6fa",
  bold: false,
  italic: false,
  align: "center",
  letterSpacingPx: 0,
  lineHeight: 1.2,
  vertical: false,
  outlineEnabled: true,
  outlineColorHex: "#141518",
  outlineWidth: 2,
  dropShadow: { ...DEFAULT_TEXT_DROP_SHADOW },
};

export const DEFAULT_SHAPE_EDITOR_STATE: ShapeLayerEditorState = {
  kind: "rounded_rect",
  x: 614,
  y: 346,
  width: 691,
  height: 389,
  cornerRadius: 18,
  fillEnabled: true,
  fillHex: "#4b8df8",
  strokeEnabled: true,
  strokeHex: "#e6e8ec",
  strokeWidth: 2,
};

const HEX_6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX_3_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function roundToPrecision(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeCanvasSize(canvas?: CanvasSize | null): CanvasSize {
  const width =
    canvas && Number.isFinite(canvas.width) && canvas.width > 0
      ? Math.max(MIN_SHAPE_SIZE_PX, Math.round(canvas.width))
      : DEFAULT_CANVAS_SIZE.width;
  const height =
    canvas && Number.isFinite(canvas.height) && canvas.height > 0
      ? Math.max(MIN_SHAPE_SIZE_PX, Math.round(canvas.height))
      : DEFAULT_CANVAS_SIZE.height;
  return { width, height };
}

export function normalizeHexColor(input: string | null | undefined, fallback: string): string {
  const safeFallback = HEX_6_RE.test(fallback.trim()) ? fallback.trim().toLowerCase() : "#000000";
  if (!input) return safeFallback;
  const trimmed = input.trim();
  if (HEX_6_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  const shortMatch = HEX_3_RE.exec(trimmed);
  if (shortMatch) {
    const [, r, g, b] = shortMatch;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return safeFallback;
}

export function isEditableTextLayer(
  layer: LayerDto_Serialize | null | undefined,
  textSpecOverride?: TextLayerSpecDto_Serialize | null,
): boolean {
  if (!layer) return false;
  return layer.kind === "text" || Boolean(layer.textSpec) || Boolean(textSpecOverride);
}

export function isEditableShapeLayer(
  layer: LayerDto_Serialize | null | undefined,
  shapeSpecOverride?: ShapeLayerSpecDto_Serialize | null,
  textSpecOverride?: TextLayerSpecDto_Serialize | null,
): boolean {
  if (!layer) return false;
  if (isEditableTextLayer(layer, textSpecOverride)) return false;
  return Boolean(layer.shapeSpec) || Boolean(shapeSpecOverride);
}

export function estimateShapeBaseExtent(canvas?: CanvasSize | null): CanvasSize {
  const safe = normalizeCanvasSize(canvas);
  return {
    width: Math.max(24, Math.round(safe.width * 0.36)),
    height: Math.max(24, Math.round(safe.height * 0.36)),
  };
}

export function normalizeTextDropShadow(
  input?: Partial<TextDropShadowState> | null,
): TextDropShadowState {
  const base = DEFAULT_TEXT_DROP_SHADOW;
  if (!input) return { ...base };
  return {
    enabled: Boolean(input.enabled),
    offsetX: Math.round(
      clampNumber(
        input.offsetX ?? base.offsetX,
        MIN_TEXT_SHADOW_OFFSET,
        MAX_TEXT_SHADOW_OFFSET,
        base.offsetX,
      ),
    ),
    offsetY: Math.round(
      clampNumber(
        input.offsetY ?? base.offsetY,
        MIN_TEXT_SHADOW_OFFSET,
        MAX_TEXT_SHADOW_OFFSET,
        base.offsetY,
      ),
    ),
    blurRadius: Math.round(
      clampNumber(
        input.blurRadius ?? base.blurRadius,
        MIN_TEXT_SHADOW_BLUR,
        MAX_TEXT_SHADOW_BLUR,
        base.blurRadius,
      ),
    ),
    colorHex: normalizeHexColor(input.colorHex, base.colorHex),
    opacity: roundToPrecision(clampNumber(input.opacity ?? base.opacity, 0, 1, base.opacity), 2),
  };
}

export function normalizeTextEditorState(
  input?: Partial<TextLayerEditorState> | null,
): TextLayerEditorState {
  const base = DEFAULT_TEXT_EDITOR_STATE;
  const rawAlign = input?.align;
  const align: TextAlignDto =
    rawAlign === "left" || rawAlign === "center" || rawAlign === "right" ? rawAlign : base.align;
  const fontFamily = input?.fontFamily?.trim() ? input.fontFamily.trim() : base.fontFamily;
  const fontSize = Math.round(
    clampNumber(
      input?.fontSize ?? base.fontSize,
      MIN_TEXT_FONT_SIZE,
      MAX_TEXT_FONT_SIZE,
      base.fontSize,
    ),
  );
  const letterSpacingPx = roundToPrecision(
    clampNumber(
      input?.letterSpacingPx ?? base.letterSpacingPx,
      MIN_TEXT_LETTER_SPACING_PX,
      MAX_TEXT_LETTER_SPACING_PX,
      base.letterSpacingPx,
    ),
    1,
  );
  const lineHeight = roundToPrecision(
    clampNumber(
      input?.lineHeight ?? base.lineHeight,
      MIN_TEXT_LINE_HEIGHT,
      MAX_TEXT_LINE_HEIGHT,
      base.lineHeight,
    ),
    2,
  );
  const outlineWidth = roundToPrecision(
    clampNumber(
      input?.outlineWidth ?? base.outlineWidth,
      MIN_TEXT_OUTLINE_WIDTH,
      MAX_TEXT_OUTLINE_WIDTH,
      base.outlineWidth,
    ),
    1,
  );
  const outlineEnabled =
    input?.outlineEnabled !== undefined ? Boolean(input.outlineEnabled) : outlineWidth > 0;

  return {
    text: typeof input?.text === "string" ? input.text : base.text,
    fontFamily,
    fontSize,
    colorHex: normalizeHexColor(input?.colorHex, base.colorHex),
    bold: Boolean(input?.bold),
    italic: Boolean(input?.italic),
    align,
    letterSpacingPx,
    lineHeight,
    vertical: Boolean(input?.vertical),
    outlineEnabled,
    outlineColorHex: normalizeHexColor(input?.outlineColorHex, base.outlineColorHex),
    outlineWidth: outlineEnabled ? Math.max(0.5, outlineWidth) : 0,
    dropShadow: normalizeTextDropShadow(input?.dropShadow),
  };
}

export function validateTextEditorState(
  state: Partial<TextLayerEditorState>,
): EditorValidationIssue[] {
  const issues: EditorValidationIssue[] = [];
  if (typeof state.text === "string" && state.text.trim().length === 0) {
    issues.push({ field: "text", message: "テキスト本文が空です" });
  }
  if (
    state.fontSize !== undefined &&
    (!Number.isFinite(state.fontSize) ||
      state.fontSize < MIN_TEXT_FONT_SIZE ||
      state.fontSize > MAX_TEXT_FONT_SIZE)
  ) {
    issues.push({
      field: "fontSize",
      message: `フォントサイズは ${MIN_TEXT_FONT_SIZE}〜${MAX_TEXT_FONT_SIZE}px の範囲で指定してください`,
    });
  }
  if (
    state.letterSpacingPx !== undefined &&
    (!Number.isFinite(state.letterSpacingPx) ||
      state.letterSpacingPx < MIN_TEXT_LETTER_SPACING_PX ||
      state.letterSpacingPx > MAX_TEXT_LETTER_SPACING_PX)
  ) {
    issues.push({
      field: "letterSpacingPx",
      message: `字間は ${MIN_TEXT_LETTER_SPACING_PX}〜${MAX_TEXT_LETTER_SPACING_PX}px の範囲で指定してください`,
    });
  }
  if (
    state.lineHeight !== undefined &&
    (!Number.isFinite(state.lineHeight) ||
      state.lineHeight < MIN_TEXT_LINE_HEIGHT ||
      state.lineHeight > MAX_TEXT_LINE_HEIGHT)
  ) {
    issues.push({
      field: "lineHeight",
      message: `行間倍率は ${MIN_TEXT_LINE_HEIGHT}〜${MAX_TEXT_LINE_HEIGHT} の範囲で指定してください`,
    });
  }
  if (state.colorHex !== undefined && !HEX_6_RE.test(state.colorHex.trim())) {
    issues.push({ field: "colorHex", message: "文字色は #RRGGBB 形式で指定してください" });
  }
  return issues;
}

function extractDropShadowStateFromEffects(
  effects?: readonly LayerEffectEntryDto[] | null,
): TextDropShadowState {
  if (!effects || effects.length === 0) {
    return { ...DEFAULT_TEXT_DROP_SHADOW };
  }
  const entry = effects.find((item) => item.effect.type === "drop_shadow");
  if (entry?.effect.type !== "drop_shadow") {
    return { ...DEFAULT_TEXT_DROP_SHADOW };
  }
  return normalizeTextDropShadow({
    enabled: entry.enabled,
    offsetX: entry.effect.offsetX ?? DEFAULT_TEXT_DROP_SHADOW.offsetX,
    offsetY: entry.effect.offsetY ?? DEFAULT_TEXT_DROP_SHADOW.offsetY,
    blurRadius: entry.effect.blurRadius ?? DEFAULT_TEXT_DROP_SHADOW.blurRadius,
    colorHex: entry.effect.colorHex,
    opacity: entry.effect.opacity ?? DEFAULT_TEXT_DROP_SHADOW.opacity,
  });
}

export function resolveTextEditorStateFromLayer(
  layer: LayerDto_Serialize,
  options?: {
    textSpecOverride?: TextLayerSpecDto_Serialize | null;
    effects?: readonly LayerEffectEntryDto[] | null;
    typographyOverride?: Partial<TextTypographyStyle> | null;
  },
): TextLayerEditorState {
  const spec = options?.textSpecOverride ?? layer.textSpec;
  const effects = options?.effects ?? layer.effects ?? [];
  const typography = options?.typographyOverride ?? getTextLayerTypography(layer.id);
  const outlineWidth = spec?.outlineWidth ?? DEFAULT_TEXT_EDITOR_STATE.outlineWidth;
  const outlineEnabled = Boolean(spec?.outlineColorHex) && outlineWidth > 0;

  return normalizeTextEditorState({
    text: spec?.text ?? layer.name,
    fontFamily: spec?.fontFamily ?? DEFAULT_TEXT_EDITOR_STATE.fontFamily,
    fontSize: spec?.fontSize ?? DEFAULT_TEXT_EDITOR_STATE.fontSize,
    colorHex: spec?.colorHex ?? DEFAULT_TEXT_EDITOR_STATE.colorHex,
    bold: typography.bold,
    italic: typography.italic,
    align: spec?.align ?? DEFAULT_TEXT_EDITOR_STATE.align,
    letterSpacingPx: typography.letterSpacingPx,
    lineHeight: spec?.lineHeight ?? DEFAULT_TEXT_EDITOR_STATE.lineHeight,
    vertical: typography.vertical,
    outlineEnabled,
    outlineColorHex: spec?.outlineColorHex ?? DEFAULT_TEXT_EDITOR_STATE.outlineColorHex,
    outlineWidth,
    dropShadow: extractDropShadowStateFromEffects(effects),
  });
}

export function buildTextLayerUpdatePatch(
  layer: LayerDto_Serialize,
  nextState: Partial<TextLayerEditorState>,
  existingEffects?: readonly LayerEffectEntryDto[] | null,
): TextLayerUpdatePatch {
  const current = resolveTextEditorStateFromLayer(layer, { effects: existingEffects });
  const normalized = normalizeTextEditorState({
    ...current,
    ...nextState,
    dropShadow: nextState.dropShadow
      ? { ...current.dropShadow, ...nextState.dropShadow }
      : current.dropShadow,
  });

  const textSpec: TextLayerSpecDto_Serialize = {
    text: normalized.text,
    fontFamily: normalized.fontFamily,
    fontSize: normalized.fontSize,
    colorHex: normalized.colorHex,
    align: normalized.align,
    lineHeight: normalized.lineHeight,
    outlineColorHex: normalized.outlineEnabled ? normalized.outlineColorHex : null,
    outlineWidth: normalized.outlineEnabled ? normalized.outlineWidth : 0,
  };

  const typography: TextTypographyStyle = {
    bold: normalized.bold,
    italic: normalized.italic,
    letterSpacingPx: normalized.letterSpacingPx,
    vertical: normalized.vertical,
  };

  const baseEffects = [...(existingEffects ?? layer.effects ?? [])];
  const existingShadowIdx = baseEffects.findIndex((item) => item.effect.type === "drop_shadow");

  let dropShadowEffect: LayerEffectEntryDto | null = null;
  let nextEffects = baseEffects;

  if (normalized.dropShadow.enabled || existingShadowIdx >= 0) {
    const existingEntry = existingShadowIdx >= 0 ? baseEffects[existingShadowIdx] : null;
    dropShadowEffect = {
      id: existingEntry?.id ?? `fx_text_drop_shadow_${layer.id}`,
      enabled: normalized.dropShadow.enabled,
      effect: {
        type: "drop_shadow",
        offsetX: normalized.dropShadow.offsetX,
        offsetY: normalized.dropShadow.offsetY,
        blurRadius: normalized.dropShadow.blurRadius,
        colorHex: normalized.dropShadow.colorHex,
        opacity: normalized.dropShadow.opacity,
      },
    };
    if (existingShadowIdx >= 0) {
      nextEffects = baseEffects.map((item, idx) =>
        idx === existingShadowIdx ? (dropShadowEffect as LayerEffectEntryDto) : item,
      );
    } else {
      nextEffects = [...baseEffects, dropShadowEffect];
    }
  }

  return {
    layerId: layer.id,
    kind: "text",
    recreateLayer: false,
    preserveTransform: true,
    textSpec,
    typography,
    dropShadow: normalized.dropShadow,
    dropShadowEffect,
    nextEffects,
  };
}

export function clampShapeCornerRadius(
  cornerRadius: number,
  width: number,
  height: number,
): number {
  const safeW = Math.max(MIN_SHAPE_SIZE_PX, Number.isFinite(width) ? width : MIN_SHAPE_SIZE_PX);
  const safeH = Math.max(MIN_SHAPE_SIZE_PX, Number.isFinite(height) ? height : MIN_SHAPE_SIZE_PX);
  const maxByGeometry = Math.floor(Math.min(safeW, safeH) / 2);
  const upper = Math.max(0, Math.min(MAX_SHAPE_CORNER_RADIUS, maxByGeometry));
  return Math.round(clampNumber(cornerRadius, MIN_SHAPE_CORNER_RADIUS, upper, 0));
}

export function clampShapeRectToCanvas(
  rect: ShapeRectGeometry,
  canvas?: CanvasSize | null,
  options?: ClampShapeRectOptions,
): ShapeRectGeometry {
  const safeCanvas = normalizeCanvasSize(canvas);
  const strictInsideCanvas = options?.strictInsideCanvas ?? true;

  const maxW = strictInsideCanvas
    ? Math.min(MAX_SHAPE_SIZE_PX, safeCanvas.width)
    : Math.min(MAX_SHAPE_SIZE_PX, safeCanvas.width * 4);
  const maxH = strictInsideCanvas
    ? Math.min(MAX_SHAPE_SIZE_PX, safeCanvas.height)
    : Math.min(MAX_SHAPE_SIZE_PX, safeCanvas.height * 4);

  const width = Math.round(
    clampNumber(rect.width, MIN_SHAPE_SIZE_PX, Math.max(MIN_SHAPE_SIZE_PX, maxW), 200),
  );
  const height = Math.round(
    clampNumber(rect.height, MIN_SHAPE_SIZE_PX, Math.max(MIN_SHAPE_SIZE_PX, maxH), 120),
  );

  const minX = strictInsideCanvas ? 0 : -width;
  const maxX = strictInsideCanvas ? Math.max(0, safeCanvas.width - width) : safeCanvas.width;
  const minY = strictInsideCanvas ? 0 : -height;
  const maxY = strictInsideCanvas ? Math.max(0, safeCanvas.height - height) : safeCanvas.height;

  const x = Math.round(clampNumber(rect.x, minX, maxX, 0));
  const y = Math.round(clampNumber(rect.y, minY, maxY, 0));

  return { x, y, width, height };
}

export function computeAspectLockedShapeSize(
  currentWidth: number,
  currentHeight: number,
  changedAxis: "width" | "height",
  nextValue: number,
  options?: AspectLockSizeOptions,
): { width: number; height: number } {
  const minW = Math.max(MIN_SHAPE_SIZE_PX, options?.minWidth ?? MIN_SHAPE_SIZE_PX);
  const maxW = Math.max(minW, options?.maxWidth ?? MAX_SHAPE_SIZE_PX);
  const minH = Math.max(MIN_SHAPE_SIZE_PX, options?.minHeight ?? MIN_SHAPE_SIZE_PX);
  const maxH = Math.max(minH, options?.maxHeight ?? MAX_SHAPE_SIZE_PX);

  const safeCurrentW = clampNumber(currentWidth, minW, maxW, 200);
  const safeCurrentH = clampNumber(currentHeight, minH, maxH, 200);
  const ratio =
    options?.aspectRatio && Number.isFinite(options.aspectRatio) && options.aspectRatio > 0
      ? options.aspectRatio
      : safeCurrentW / safeCurrentH;

  if (changedAxis === "width") {
    let targetW = clampNumber(nextValue, minW, maxW, safeCurrentW);
    let targetH = targetW / ratio;
    if (targetH > maxH) {
      targetH = maxH;
      targetW = clampNumber(targetH * ratio, minW, maxW, targetW);
    } else if (targetH < minH) {
      targetH = minH;
      targetW = clampNumber(targetH * ratio, minW, maxW, targetW);
    }
    return {
      width: Math.round(clampNumber(targetW, minW, maxW, safeCurrentW)),
      height: Math.round(clampNumber(targetH, minH, maxH, safeCurrentH)),
    };
  }

  let targetH = clampNumber(nextValue, minH, maxH, safeCurrentH);
  let targetW = targetH * ratio;
  if (targetW > maxW) {
    targetW = maxW;
    targetH = clampNumber(targetW / ratio, minH, maxH, targetH);
  } else if (targetW < minW) {
    targetW = minW;
    targetH = clampNumber(targetW / ratio, minH, maxH, targetH);
  }
  return {
    width: Math.round(clampNumber(targetW, minW, maxW, safeCurrentW)),
    height: Math.round(clampNumber(targetH, minH, maxH, safeCurrentH)),
  };
}

export function validateShapeEditorState(
  state: Partial<ShapeLayerEditorState>,
  canvas?: CanvasSize | null,
): EditorValidationIssue[] {
  const safeCanvas = normalizeCanvasSize(canvas);
  const issues: EditorValidationIssue[] = [];
  if (
    state.width !== undefined &&
    (!Number.isFinite(state.width) ||
      state.width < MIN_SHAPE_SIZE_PX ||
      state.width > safeCanvas.width)
  ) {
    issues.push({
      field: "width",
      message: `幅は ${MIN_SHAPE_SIZE_PX}〜${safeCanvas.width}px の範囲で指定してください`,
    });
  }
  if (
    state.height !== undefined &&
    (!Number.isFinite(state.height) ||
      state.height < MIN_SHAPE_SIZE_PX ||
      state.height > safeCanvas.height)
  ) {
    issues.push({
      field: "height",
      message: `高さは ${MIN_SHAPE_SIZE_PX}〜${safeCanvas.height}px の範囲で指定してください`,
    });
  }
  if (state.x !== undefined && !Number.isFinite(state.x)) {
    issues.push({ field: "x", message: "位置 X は有効な数値で指定してください" });
  }
  if (state.y !== undefined && !Number.isFinite(state.y)) {
    issues.push({ field: "y", message: "位置 Y は有効な数値で指定してください" });
  }
  if (
    state.cornerRadius !== undefined &&
    (!Number.isFinite(state.cornerRadius) ||
      state.cornerRadius < MIN_SHAPE_CORNER_RADIUS ||
      state.cornerRadius > MAX_SHAPE_CORNER_RADIUS)
  ) {
    issues.push({
      field: "cornerRadius",
      message: `角丸半径は ${MIN_SHAPE_CORNER_RADIUS}〜${MAX_SHAPE_CORNER_RADIUS}px の範囲で指定してください`,
    });
  }
  if (
    state.strokeWidth !== undefined &&
    (!Number.isFinite(state.strokeWidth) ||
      state.strokeWidth < MIN_SHAPE_STROKE_WIDTH ||
      state.strokeWidth > MAX_SHAPE_STROKE_WIDTH)
  ) {
    issues.push({
      field: "strokeWidth",
      message: `線幅は ${MIN_SHAPE_STROKE_WIDTH}〜${MAX_SHAPE_STROKE_WIDTH}px の範囲で指定してください`,
    });
  }
  return issues;
}

export function normalizeShapeEditorState(
  input: Partial<ShapeLayerEditorState> | null | undefined,
  canvas?: CanvasSize | null,
  clampOptions?: ClampShapeRectOptions,
): ShapeLayerEditorState {
  const safeCanvas = normalizeCanvasSize(canvas);
  const baseExtent = estimateShapeBaseExtent(safeCanvas);
  const rawKind = input?.kind;
  const kind: ShapeKindDto =
    rawKind === "rectangle" ||
    rawKind === "rounded_rect" ||
    rawKind === "ellipse" ||
    rawKind === "line"
      ? rawKind
      : DEFAULT_SHAPE_EDITOR_STATE.kind;

  const defaultX = Math.round((safeCanvas.width - baseExtent.width) / 2);
  const defaultY = Math.round((safeCanvas.height - baseExtent.height) / 2);
  const rect = clampShapeRectToCanvas(
    {
      x: input?.x ?? defaultX,
      y: input?.y ?? defaultY,
      width: input?.width ?? baseExtent.width,
      height: input?.height ?? baseExtent.height,
    },
    safeCanvas,
    clampOptions,
  );

  const cornerRadius =
    kind === "rounded_rect"
      ? clampShapeCornerRadius(
          input?.cornerRadius ?? DEFAULT_SHAPE_EDITOR_STATE.cornerRadius,
          rect.width,
          rect.height,
        )
      : 0;

  const strokeWidthRaw = roundToPrecision(
    clampNumber(
      input?.strokeWidth ?? DEFAULT_SHAPE_EDITOR_STATE.strokeWidth,
      MIN_SHAPE_STROKE_WIDTH,
      MAX_SHAPE_STROKE_WIDTH,
      DEFAULT_SHAPE_EDITOR_STATE.strokeWidth,
    ),
    1,
  );

  const isLine = kind === "line";
  const fillEnabled = isLine
    ? false
    : input?.fillEnabled !== undefined
      ? Boolean(input.fillEnabled)
      : DEFAULT_SHAPE_EDITOR_STATE.fillEnabled;
  const strokeEnabled = isLine
    ? true
    : input?.strokeEnabled !== undefined
      ? Boolean(input.strokeEnabled)
      : strokeWidthRaw > 0;

  return {
    kind,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    cornerRadius,
    fillEnabled,
    fillHex: normalizeHexColor(input?.fillHex, DEFAULT_SHAPE_EDITOR_STATE.fillHex),
    strokeEnabled,
    strokeHex: normalizeHexColor(input?.strokeHex, DEFAULT_SHAPE_EDITOR_STATE.strokeHex),
    strokeWidth: strokeEnabled ? Math.max(isLine ? 1 : 0.5, strokeWidthRaw) : 0,
  };
}

export function resolveShapeEditorStateFromLayer(
  layer: LayerDto_Serialize,
  canvas?: CanvasSize | null,
  options?: {
    shapeSpecOverride?: ShapeLayerSpecDto_Serialize | null;
    transformOverride?: LayerTransformDto | null;
  },
): ShapeLayerEditorState {
  const safeCanvas = normalizeCanvasSize(canvas);
  const baseExtent = estimateShapeBaseExtent(safeCanvas);
  const spec = options?.shapeSpecOverride ?? layer.shapeSpec;
  const transform = options?.transformOverride ?? layer.transform;

  const baseWidth =
    spec?.widthPx !== undefined && spec?.widthPx !== null && spec.widthPx > 0
      ? spec.widthPx
      : baseExtent.width;
  const baseHeight =
    spec?.heightPx !== undefined && spec?.heightPx !== null && spec.heightPx > 0
      ? spec.heightPx
      : baseExtent.height;
  const scaleX = transform?.scaleX ?? 1;
  const scaleY = transform?.scaleY ?? 1;
  const width = Math.max(MIN_SHAPE_SIZE_PX, Math.round(baseWidth * scaleX));
  const height = Math.max(MIN_SHAPE_SIZE_PX, Math.round(baseHeight * scaleY));
  const centerX = safeCanvas.width / 2 + (transform?.offsetX ?? 0);
  const centerY = safeCanvas.height / 2 + (transform?.offsetY ?? 0);
  const x = Math.round(centerX - width / 2);
  const y = Math.round(centerY - height / 2);

  const kind: ShapeKindDto = spec?.kind ?? DEFAULT_SHAPE_EDITOR_STATE.kind;
  const fillEnabled = kind !== "line" && spec?.fillHex !== null && spec?.fillHex !== undefined;
  const strokeWidth = spec?.strokeWidth ?? DEFAULT_SHAPE_EDITOR_STATE.strokeWidth;
  const strokeEnabled = kind === "line" || (Boolean(spec?.strokeHex) && strokeWidth > 0);

  return normalizeShapeEditorState(
    {
      kind,
      x,
      y,
      width,
      height,
      cornerRadius: spec?.cornerRadius ?? DEFAULT_SHAPE_EDITOR_STATE.cornerRadius,
      fillEnabled,
      fillHex: spec?.fillHex ?? DEFAULT_SHAPE_EDITOR_STATE.fillHex,
      strokeEnabled,
      strokeHex: spec?.strokeHex ?? DEFAULT_SHAPE_EDITOR_STATE.strokeHex,
      strokeWidth,
    },
    safeCanvas,
    { strictInsideCanvas: false },
  );
}

export function buildShapeLayerUpdatePatch(
  layer: LayerDto_Serialize,
  nextState: Partial<ShapeLayerEditorState>,
  canvas?: CanvasSize | null,
  existingTransform?: LayerTransformDto | null,
  clampOptions?: ClampShapeRectOptions,
): ShapeLayerUpdatePatch {
  const safeCanvas = normalizeCanvasSize(canvas);
  const currentTransform = existingTransform ?? layer.transform;
  const current = resolveShapeEditorStateFromLayer(layer, safeCanvas, {
    transformOverride: currentTransform,
  });

  const normalized = normalizeShapeEditorState(
    {
      ...current,
      ...nextState,
    },
    safeCanvas,
    clampOptions,
  );

  const shapeSpec: ShapeLayerSpecDto_Serialize = {
    kind: normalized.kind,
    fillHex: normalized.fillEnabled && normalized.kind !== "line" ? normalized.fillHex : null,
    strokeHex: normalized.strokeEnabled ? normalized.strokeHex : null,
    strokeWidth: normalized.strokeEnabled ? normalized.strokeWidth : 0,
    cornerRadius: normalized.kind === "rounded_rect" ? normalized.cornerRadius : 0,
    widthPx: normalized.width,
    heightPx: normalized.height,
  };

  const geometry: ShapeRectGeometry = {
    x: normalized.x,
    y: normalized.y,
    width: normalized.width,
    height: normalized.height,
  };

  const centerX = geometry.x + geometry.width / 2;
  const centerY = geometry.y + geometry.height / 2;
  const offsetX = roundToPrecision(centerX - safeCanvas.width / 2, 2);
  const offsetY = roundToPrecision(centerY - safeCanvas.height / 2, 2);

  const transform: LayerTransformDto = {
    offsetX,
    offsetY,
    scaleX: 1,
    scaleY: 1,
    rotationDeg: currentTransform?.rotationDeg ?? 0,
    flipX: Boolean(currentTransform?.flipX),
    flipY: Boolean(currentTransform?.flipY),
  };

  return {
    layerId: layer.id,
    kind: "shape",
    recreateLayer: false,
    shapeSpec,
    geometry,
    transform,
  };
}

export function applyTextLayerUpdateToSnapshot(
  project: ProjectSnapshotDto_Serialize,
  patch: TextLayerUpdatePatch,
): ProjectSnapshotDto_Serialize {
  return {
    ...project,
    layers: project.layers.map((item) =>
      item.id === patch.layerId
        ? {
            ...item,
            textSpec: { ...patch.textSpec },
            effects: [...patch.nextEffects],
          }
        : item,
    ),
  };
}

export function applyShapeLayerUpdateToSnapshot(
  project: ProjectSnapshotDto_Serialize,
  patch: ShapeLayerUpdatePatch,
): ProjectSnapshotDto_Serialize {
  return {
    ...project,
    layers: project.layers.map((item) =>
      item.id === patch.layerId
        ? {
            ...item,
            shapeSpec: { ...patch.shapeSpec },
            transform: { ...patch.transform },
          }
        : item,
    ),
  };
}

// ---------------------------------------------------------------------------
// Extended text typography store (bold / italic / letterSpacingPx / vertical)
// ---------------------------------------------------------------------------

let typographyOverrides: Record<string, TextTypographyStyle> = {};
const typographyListeners = new Set<() => void>();

function emitTypographyChange(): void {
  for (const listener of typographyListeners) {
    listener();
  }
}

export function getTextLayerTypographySnapshot(): Record<string, TextTypographyStyle> {
  return typographyOverrides;
}

export function subscribeTextLayerTypography(listener: () => void): () => void {
  typographyListeners.add(listener);
  return () => {
    typographyListeners.delete(listener);
  };
}

export function getTextLayerTypography(layerId: string): TextTypographyStyle {
  return typographyOverrides[layerId] ?? DEFAULT_TEXT_TYPOGRAPHY;
}

export function setTextLayerTypography(layerId: string, style: TextTypographyStyle): void {
  typographyOverrides = {
    ...typographyOverrides,
    [layerId]: {
      bold: Boolean(style.bold),
      italic: Boolean(style.italic),
      letterSpacingPx: roundToPrecision(
        clampNumber(
          style.letterSpacingPx,
          MIN_TEXT_LETTER_SPACING_PX,
          MAX_TEXT_LETTER_SPACING_PX,
          0,
        ),
        1,
      ),
      vertical: Boolean(style.vertical),
    },
  };
  emitTypographyChange();
}

export function resetTextLayerTypographyStore(): void {
  typographyOverrides = {};
  emitTypographyChange();
}
