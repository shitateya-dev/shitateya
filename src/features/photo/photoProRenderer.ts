import { applyColorGradeToImageData } from "../../app/canvasRenderer";
import type { HistogramBuckets } from "../../app/studioTypes";
import type {
  BlendModeDto,
  LayerDto_Serialize,
  LayerEffectEntryDto,
  ProjectSnapshotDto_Serialize,
  ShapeLayerSpecDto_Serialize,
  TextLayerSpecDto_Serialize,
} from "../../generated/bindings";
import {
  type ColorMatchWipeState,
  hasActiveAutoWhiteBalance,
  hasActiveShotColorMatch,
} from "../color/clipColorMatchStore";
import {
  applyShotColorMatchToRgbaBuffer,
  applyWhiteBalanceToRgbaBuffer,
  compositeSplitScreenWipe,
  type RgbaFrameBuffer,
} from "../color/colorMatchEngine";
import { clampLutIntensity, type LutGradingState } from "../color/LutBrowserPanel";
import { applyLutToRgbaBuffer, type ParsedLut, resolveActiveLut } from "../color/lutCubeEngine";
import { mapBlendModeToCanvasOperation } from "../inspector/blendModeCatalog";
import {
  applyHslMixerToRgb,
  applyLevelsToRgb,
  type HslMixerState,
  isHslMixerNeutral,
  isLevelsStateNeutral,
  type LevelsState,
} from "../inspector/PhotoLevelsHslPanel";
import {
  buildCompositeToneCurveLuts,
  createDefaultToneCurve,
  type ToneCurveState,
} from "../inspector/toneCurveMath";
import { applyBlendIfToRgba, type BlendIfConfig, hasActiveBlendIf } from "./blendIfEngine";
import type { CanvasExtensionFillConfig } from "./canvasSizeEngine";
import {
  applyCropStraightenToRgbaBuffer,
  type CropStraightenConfig,
  type CropStraightenRgbaResult,
  hasActiveCropStraighten,
} from "./cropStraightenEngine";
import {
  applyDodgeBurnStrokesToImageData,
  type DodgeBurnStroke,
  hasActiveDodgeBurn,
  type LayerDodgeBurnState,
} from "./dodgeBurnEngine";
import { getDodgeBurnState, resolveProjectDodgeBurnMap } from "./dodgeBurnStore";
import {
  applyGradientPatternToImageData,
  applyGradientPatternToRgbaBuffer,
  hasActiveGradientPattern,
  type LayerGradientPatternConfig,
} from "./gradientPatternEngine";
import { getGradientPatternState, resolveProjectGradientPatternMap } from "./gradientPatternStore";
import {
  applyGroundShadowAndReflectionToImageData,
  type GroundReflectionConfig,
  hasActiveGroundReflection,
} from "./groundReflectionEngine";
import {
  applyLayerStylesToRgbaBuffer,
  hasActiveLayerStyles,
  type LayerStyleConfig,
} from "./layerStylesEngine";
import {
  applyLensPerspectiveToRgbaBuffer,
  hasActiveLensPerspective,
  type LensPerspectiveConfig,
} from "./lensPerspectiveEngine";
import { applyLiquifyWarpToRgba, hasActiveLiquify, type LiquifyConfig } from "./liquifyWarpEngine";
import {
  applyRefinedMaskToRgbaBuffer,
  type MagicWandConfig,
  type MagicWandPreviewSample,
} from "./magicWandRefineEngine";
import {
  exportOnionSkinFramePixels,
  hasActiveOnionSkinContent,
  type OnionSkinProjectState,
  type PressureStroke,
  renderOnionSkinPreviewFrame,
} from "./onionSkinEngine";
import { getOnionSkinState, resolveProjectOnionSkin } from "./onionSkinStore";
import {
  applyPenCutoutToImageData,
  hasActivePenCutout,
  type PenCutoutConfig,
} from "./penCutoutEngine";
import {
  applyPerspectiveWarpToImageData,
  hasActivePerspectiveWarp,
  type PerspectiveWarpConfig,
} from "./perspectiveWarpEngine";
import {
  applyPhotoDetailDehazeToImageData,
  hasActivePhotoDetailDehaze,
  type PhotoDetailDehazeSpec,
} from "./photoDetailDehazeEngine";
import {
  getPhotoDetailDehazeState,
  resolveProjectPhotoDetailDehazeMap,
} from "./photoDetailDehazeStore";
import {
  applyLayerMaskRubylithOverlayToRgbaBuffer,
  applyLayerMaskStrokesToRgbaBuffer,
  collectLayerMaskStrokes,
  computeLayerMaskAlphaBuffer,
  DEFAULT_LAYER_MASK_DISPLAY_STATE,
  type LayerMaskDisplayState,
} from "./photoLayerMaskEngine";
import type { LayerSelectionMaskOverlay } from "./photoProStore";
import {
  type CloneStampStrokeRecord,
  getPhotoProState,
  type RetouchPoint,
  resolveProjectBlendIfMap,
  resolveProjectCanvasExtensionFill,
  resolveProjectColorMatchWipe,
  resolveProjectCropStraighten,
  resolveProjectGroundReflectionMap,
  resolveProjectLensPerspective,
  resolveProjectLiquifyMap,
  resolveProjectLutGrading,
  resolveProjectMagicWand,
  resolveProjectPenCutoutMap,
  resolveProjectPerspectiveWarpMap,
  resolveProjectSmartFilters,
  type SpotHealingPatchRecord,
} from "./photoProStore";
import {
  applyRetouchStrokesToImageData,
  hasActiveRetouchHeal,
  type LayerRetouchHealState,
  type RetouchStroke,
} from "./retouchHealEngine";
import { getRetouchHealState, resolveProjectRetouchHealMap } from "./retouchHealStore";
import { applySavedSelectionMaskToRgba } from "./savedSelectionEngine";
import {
  type BrushStrokeRecord,
  hexToRgba,
  isPointInSelection,
  type SelectionRegion,
} from "./selectionGeometry";
import {
  applySemanticPaintToImageData,
  hasActiveSemanticPaintForLayer,
  type SemanticPaintLayerMap,
  type SemanticPaintProjectState,
} from "./semanticPaintEngine";
import { getSemanticPaintState, resolveProjectSemanticPaint } from "./semanticPaintStore";
import {
  applySmartFilterStack,
  hasActiveSmartFilters,
  type SmartFilterStack,
} from "./smartFilterMath";
import {
  hasActiveTextWarpTelop,
  renderWarpedTelopTextToCanvas,
  type TextWarpTelopConfig,
} from "./textWarpTelopEngine";
import { getTextWarpTelopState, resolveProjectTextWarpTelopMap } from "./textWarpTelopStore";

export interface PixelBufferLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PhotoProRenderOptions {
  bypassAdjustment: boolean;
  toneCurve: ToneCurveState;
  levels?: LevelsState | null;
  hslMixer?: HslMixerState | null;
  smartFilters?: SmartFilterStack | null;
  lutGrading?: LutGradingState | null;
  customLuts?: readonly ParsedLut[];
  colorMatchWipe?: ColorMatchWipeState | null;
  magicWand?: MagicWandConfig | null;
  layerStyles?: Readonly<Record<string, LayerStyleConfig>> | null;
  layerLiquify?: Readonly<Record<string, LiquifyConfig>> | null;
  layerPerspectiveWarp?: Readonly<Record<string, PerspectiveWarpConfig>> | null;
  layerPenCutout?: Readonly<Record<string, PenCutoutConfig>> | null;
  layerGroundReflection?: Readonly<Record<string, GroundReflectionConfig>> | null;
  layerBlendIf?: Readonly<Record<string, BlendIfConfig>> | null;
  layerGradientPattern?: Readonly<Record<string, LayerGradientPatternConfig>> | null;
  layerTextWarpTelop?: Readonly<Record<string, TextWarpTelopConfig>> | null;
  layerRetouchHeal?: Readonly<Record<string, LayerRetouchHealState>> | null;
  activeRetouchHealStroke?: RetouchStroke | null;
  layerDodgeBurn?: Readonly<Record<string, LayerDodgeBurnState>> | null;
  activeDodgeBurnStroke?: DodgeBurnStroke | null;
  layerDetailDehaze?: Readonly<Record<string, PhotoDetailDehazeSpec>> | null;
  semanticPaint?: SemanticPaintProjectState | null;
  onionSkin?: OnionSkinProjectState | null;
  activeOnionSkinStroke?: PressureStroke | null;
  /**
   * プレビュー専用フラグ。既定は false とし、書き出し経路では常にオニオンスキンの
   * 透過参照絵を 1 ピクセルも混入させないことを構造的に保証する。
   */
  includeOnionSkinOverlay?: boolean;
  /** コマ単位書き出し時の対象フレームインデックス（オニオンスキンは常に除外） */
  onionSkinFrameIndex?: number;
  lensPerspective?: LensPerspectiveConfig | null;
  cropStraighten?: CropStraightenConfig | null;
  canvasExtensionFill?: CanvasExtensionFillConfig | null;
  activeLayerId?: string | null;
  strokes: readonly BrushStrokeRecord[];
  activeStroke?: BrushStrokeRecord | null;
  layerMaskOptions?: Readonly<Record<string, LayerMaskDisplayState>> | null;
  layerSelectionMasks?: Readonly<Record<string, LayerSelectionMaskOverlay>> | null;
  healingPatches?: readonly SpotHealingPatchRecord[];
  activeHealingPatch?: SpotHealingPatchRecord | null;
  cloneStrokes?: readonly CloneStampStrokeRecord[];
  activeCloneStroke?: CloneStampStrokeRecord | null;
  /** When running inside Tauri, draw the Rust-rendered composite image instead of browser fallback layers. */
  tauriPreviewImage?: HTMLImageElement | null;
  /** When true (Tauri mode while preview image is still loading), keep canvas transparent so the underlying <img> remains visible. */
  isTauriMode?: boolean;
  /** Optional factory for offscreen per-layer compositing canvases (defaults to document.createElement("canvas")). */
  createOffscreenCanvas?: (width: number, height: number) => HTMLCanvasElement | null;
}

function mapBlendMode(mode: BlendModeDto): GlobalCompositeOperation {
  if (mode === "linear_burn") {
    return "multiply";
  }
  return mapBlendModeToCanvasOperation(mode);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, Math.min(w, h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawFallbackLandscape(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, "#243043");
  sky.addColorStop(0.55, "#6b5a5c");
  sky.addColorStop(1, "#c98b5b");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.62);

  const sun = ctx.createRadialGradient(w * 0.68, h * 0.48, 4, w * 0.68, h * 0.48, w * 0.34);
  sun.addColorStop(0, "rgba(255, 224, 178, 0.72)");
  sun.addColorStop(0.35, "rgba(229, 152, 92, 0.28)");
  sun.addColorStop(1, "rgba(229, 152, 92, 0)");
  ctx.fillStyle = sun;
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = "#2b303a";
  ctx.beginPath();
  ctx.moveTo(0, h * 0.6);
  ctx.lineTo(w * 0.14, h * 0.49);
  ctx.lineTo(w * 0.28, h * 0.54);
  ctx.lineTo(w * 0.45, h * 0.46);
  ctx.lineTo(w * 0.61, h * 0.52);
  ctx.lineTo(w * 0.82, h * 0.44);
  ctx.lineTo(w, h * 0.51);
  ctx.lineTo(w, h * 0.66);
  ctx.lineTo(0, h * 0.66);
  ctx.closePath();
  ctx.fill();

  const road = ctx.createLinearGradient(0, h * 0.6, 0, h);
  road.addColorStop(0, "#24272f");
  road.addColorStop(1, "#15171c");
  ctx.fillStyle = road;
  ctx.fillRect(0, h * 0.6, w, h * 0.4);
}

function drawTextLayerSpec(
  ctx: CanvasRenderingContext2D,
  layer: LayerDto_Serialize,
  spec: TextLayerSpecDto_Serialize,
  w: number,
  h: number,
  docWidth: number,
): void {
  const scaleRatio = w / Math.max(1, docWidth);
  const fontSize = Math.max(12, Math.round((spec.fontSize ?? 64) * scaleRatio));
  const lineHeight = fontSize * (spec.lineHeight ?? 1.2);
  const lines = (spec.text || layer.name).split("\n");
  ctx.font = `600 ${fontSize}px "${spec.fontFamily}", "Noto Sans JP", system-ui, sans-serif`;
  ctx.textAlign = spec.align;
  ctx.textBaseline = "middle";

  const anchorX = spec.align === "left" ? w * 0.1 : spec.align === "right" ? w * 0.9 : w * 0.5;
  const totalHeight = lines.length * lineHeight;
  const startY = h * 0.5 - totalHeight / 2 + lineHeight / 2;

  for (let i = 0; i < lines.length; i += 1) {
    const ly = startY + i * lineHeight;
    if (spec.outlineColorHex && (spec.outlineWidth ?? 0) > 0) {
      ctx.strokeStyle = spec.outlineColorHex;
      ctx.lineWidth = Math.max(1, (spec.outlineWidth ?? 2) * scaleRatio * 2);
      ctx.lineJoin = "round";
      ctx.strokeText(lines[i], anchorX, ly);
    }
    ctx.fillStyle = spec.colorHex || "#f4f6fa";
    ctx.fillText(lines[i], anchorX, ly);
  }
}

function drawShapeLayerSpec(
  ctx: CanvasRenderingContext2D,
  spec: ShapeLayerSpecDto_Serialize,
  w: number,
  h: number,
  docWidth: number,
): void {
  const scaleRatio = w / Math.max(1, docWidth);
  const boxW =
    spec.widthPx !== undefined && spec.widthPx !== null && spec.widthPx > 0
      ? spec.widthPx * scaleRatio
      : w * 0.36;
  const boxH =
    spec.heightPx !== undefined && spec.heightPx !== null && spec.heightPx > 0
      ? spec.heightPx * scaleRatio
      : h * 0.36;
  const x = (w - boxW) / 2;
  const y = (h - boxH) / 2;
  const strokeW = Math.max(1, (spec.strokeWidth ?? 2) * scaleRatio);

  if (spec.kind === "line") {
    const hasExactWidth = spec.widthPx !== undefined && spec.widthPx !== null && spec.widthPx > 0;
    const hasExactHeight =
      spec.heightPx !== undefined && spec.heightPx !== null && spec.heightPx > 0;
    const isVertical = hasExactWidth && hasExactHeight && boxH > boxW;
    const lineThickness = isVertical
      ? boxW
      : hasExactHeight
        ? Math.min(boxH, boxW)
        : Math.max(2, strokeW * 1.5);
    const capInset = hasExactWidth || hasExactHeight ? lineThickness * 0.5 : 0;
    ctx.beginPath();
    if (isVertical) {
      const y0 = y + Math.min(capInset, boxH * 0.5);
      const y1 = y + boxH - Math.min(capInset, boxH * 0.5);
      ctx.moveTo(x + boxW * 0.5, y0);
      ctx.lineTo(x + boxW * 0.5, y1);
    } else {
      const x0 = x + Math.min(capInset, boxW * 0.5);
      const x1 = x + boxW - Math.min(capInset, boxW * 0.5);
      ctx.moveTo(x0, y + boxH * 0.5);
      ctx.lineTo(x1, y + boxH * 0.5);
    }
    ctx.strokeStyle = spec.strokeHex || spec.fillHex || "#e6e8ec";
    ctx.lineWidth = Math.max(1, lineThickness);
    ctx.lineCap = "round";
    ctx.stroke();
    return;
  }

  if (spec.kind === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(w / 2, h / 2, boxW / 2, boxH / 2, 0, 0, Math.PI * 2);
  } else if (spec.kind === "rounded_rect") {
    drawRoundedRectPath(ctx, x, y, boxW, boxH, (spec.cornerRadius ?? 18) * scaleRatio);
  } else {
    ctx.beginPath();
    ctx.rect(x, y, boxW, boxH);
  }

  if (spec.fillHex) {
    ctx.fillStyle = spec.fillHex;
    ctx.fill();
  }
  if (spec.strokeHex && (spec.strokeWidth ?? 0) > 0) {
    ctx.strokeStyle = spec.strokeHex;
    ctx.lineWidth = strokeW;
    ctx.stroke();
  }
}

function drawBaseLayerVisual(
  ctx: CanvasRenderingContext2D,
  layer: LayerDto_Serialize,
  w: number,
  h: number,
  docWidth: number,
  loadedImages: Map<string, HTMLImageElement>,
  textWarpTelopConfig?: TextWarpTelopConfig | null,
  createOffscreenCanvas?: (width: number, height: number) => HTMLCanvasElement | null,
): void {
  if (layer.sourcePath) {
    const img = loadedImages.get(layer.sourcePath);
    if (img?.complete && img.naturalWidth > 0) {
      const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
      return;
    }
  }

  if (layer.textSpec) {
    if (
      textWarpTelopConfig &&
      hasActiveTextWarpTelop(textWarpTelopConfig) &&
      renderWarpedTelopTextToCanvas(
        ctx,
        layer.textSpec,
        textWarpTelopConfig,
        { width: w, height: h, docWidth, fallbackText: layer.name },
        { createOffscreenCanvas },
      )
    ) {
      return;
    }
    drawTextLayerSpec(ctx, layer, layer.textSpec, w, h, docWidth);
    return;
  }

  if (layer.shapeSpec) {
    drawShapeLayerSpec(ctx, layer.shapeSpec, w, h, docWidth);
    return;
  }

  if (layer.kind === "text") {
    if (textWarpTelopConfig && hasActiveTextWarpTelop(textWarpTelopConfig)) {
      const fallbackSpec: TextLayerSpecDto_Serialize = {
        text: layer.name,
        fontFamily: "Noto Sans JP",
        fontSize: 64,
        colorHex: "#f4f6fa",
        align: "center",
        lineHeight: 1.2,
        outlineColorHex: null,
        outlineWidth: null,
      };
      if (
        renderWarpedTelopTextToCanvas(
          ctx,
          fallbackSpec,
          textWarpTelopConfig,
          { width: w, height: h, docWidth, fallbackText: layer.name },
          { createOffscreenCanvas },
        )
      ) {
        return;
      }
    }
    ctx.fillStyle = "rgba(244, 246, 250, 0.94)";
    const fontSize = Math.max(18, Math.round(Math.min(w, h) * 0.055));
    ctx.font = `600 ${fontSize}px system-ui, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(layer.name, w * 0.06, h * 0.9);
    return;
  }

  if (layer.kind === "solid_fill") {
    ctx.fillStyle = layer.fillHex ?? "#262a33";
    ctx.fillRect(0, 0, w, h);
    return;
  }

  if (layer.kind === "adjustment") {
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "rgba(196, 152, 110, 0.22)");
    grad.addColorStop(1, "rgba(54, 72, 102, 0.24)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    return;
  }

  drawFallbackLandscape(ctx, w, h);
}

function renderLayerWithEffects(
  targetCtx: CanvasRenderingContext2D,
  layer: LayerDto_Serialize,
  w: number,
  h: number,
  docWidth: number,
  docHeight: number,
  loadedImages: Map<string, HTMLImageElement>,
  textWarpTelopConfig?: TextWarpTelopConfig | null,
  createOffscreenCanvas?: (width: number, height: number) => HTMLCanvasElement | null,
): void {
  const scaleXRatio = w / Math.max(1, docWidth);
  const scaleYRatio = h / Math.max(1, docHeight);
  const tr = layer.transform;
  const enabledEffects: LayerEffectEntryDto[] = (layer.effects ?? []).filter((fx) => fx.enabled);

  const blurFx = enabledEffects.find((fx) => fx.effect.type === "blur");
  const shadowFx = enabledEffects.find((fx) => fx.effect.type === "drop_shadow");
  const strokeFx = enabledEffects.find((fx) => fx.effect.type === "stroke");
  const roundedFx = enabledEffects.find((fx) => fx.effect.type === "rounded_mask");

  targetCtx.save();
  targetCtx.globalAlpha = Math.max(0, Math.min(1, layer.opacity ?? 1));
  targetCtx.globalCompositeOperation = mapBlendMode(layer.blendMode);

  // Layer Free Transform around canvas center
  const offX = (tr?.offsetX ?? 0) * scaleXRatio;
  const offY = (tr?.offsetY ?? 0) * scaleYRatio;
  const sx = (tr?.scaleX ?? 1) * (tr?.flipX ? -1 : 1);
  const sy = (tr?.scaleY ?? 1) * (tr?.flipY ? -1 : 1);
  const rotRad = ((tr?.rotationDeg ?? 0) * Math.PI) / 180;

  targetCtx.translate(w / 2 + offX, h / 2 + offY);
  if (rotRad !== 0) {
    targetCtx.rotate(rotRad);
  }
  if (sx !== 1 || sy !== 1) {
    targetCtx.scale(sx, sy);
  }
  targetCtx.translate(-w / 2, -h / 2);

  if (roundedFx && roundedFx.effect.type === "rounded_mask") {
    const r = Math.max(0, (roundedFx.effect.cornerRadius ?? 0) * scaleXRatio);
    if (r > 0) {
      drawRoundedRectPath(targetCtx, 0, 0, w, h, r);
      targetCtx.clip();
    }
  }

  if (shadowFx && shadowFx.effect.type === "drop_shadow") {
    const [sr, sg, sb] = hexToRgba(shadowFx.effect.colorHex || "#000000");
    const alpha = Math.max(0, Math.min(1, shadowFx.effect.opacity ?? 0.55));
    targetCtx.shadowColor = `rgba(${sr}, ${sg}, ${sb}, ${alpha})`;
    targetCtx.shadowOffsetX = (shadowFx.effect.offsetX ?? 8) * scaleXRatio;
    targetCtx.shadowOffsetY = (shadowFx.effect.offsetY ?? 10) * scaleYRatio;
    targetCtx.shadowBlur = Math.max(0, (shadowFx.effect.blurRadius ?? 12) * scaleXRatio);
  }

  if (blurFx && blurFx.effect.type === "blur") {
    const radius = Math.max(0, (blurFx.effect.radius ?? 0) * scaleXRatio);
    if (radius > 0.2) {
      targetCtx.filter = `blur(${radius.toFixed(1)}px)`;
    }
  }

  drawBaseLayerVisual(
    targetCtx,
    layer,
    w,
    h,
    docWidth,
    loadedImages,
    textWarpTelopConfig,
    createOffscreenCanvas,
  );

  targetCtx.filter = "none";
  targetCtx.shadowColor = "transparent";
  targetCtx.shadowBlur = 0;

  if (strokeFx && strokeFx.effect.type === "stroke") {
    const widthPx = Math.max(1, (strokeFx.effect.width ?? 2) * scaleXRatio);
    const [sr, sg, sb] = hexToRgba(strokeFx.effect.colorHex || "#e6e8ec");
    const alpha = Math.max(0, Math.min(1, strokeFx.effect.opacity ?? 1));
    targetCtx.strokeStyle = `rgba(${sr}, ${sg}, ${sb}, ${alpha})`;
    targetCtx.lineWidth = widthPx;
    const inset = widthPx / 2;
    if (roundedFx && roundedFx.effect.type === "rounded_mask") {
      const r = Math.max(0, (roundedFx.effect.cornerRadius ?? 0) * scaleXRatio);
      drawRoundedRectPath(targetCtx, inset, inset, w - widthPx, h - widthPx, r);
      targetCtx.stroke();
    } else {
      targetCtx.strokeRect(inset, inset, w - widthPx, h - widthPx);
    }
  }

  targetCtx.restore();
}

function clipToSelection(
  ctx: CanvasRenderingContext2D,
  selection: SelectionRegion,
  scaleX: number,
  scaleY: number,
): void {
  const x = selection.x * scaleX;
  const y = selection.y * scaleY;
  const w = selection.width * scaleX;
  const h = selection.height * scaleY;
  ctx.beginPath();
  if (selection.shape === "ellipse") {
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.clip();
}

function drawBrushStroke(
  ctx: CanvasRenderingContext2D,
  stroke: BrushStrokeRecord,
  scaleX: number,
  scaleY: number,
): void {
  if (stroke.points.length === 0) return;

  ctx.save();
  if (stroke.clipSelection) {
    clipToSelection(ctx, stroke.clipSelection, scaleX, scaleY);
  }

  const diameter = Math.max(1.5, stroke.radiusPx * 2 * Math.min(scaleX, scaleY));
  const softBlur = Math.max(0, (1 - stroke.hardness) * diameter * 0.45);
  const strokeColor =
    stroke.mode === "mask_hide"
      ? "#d95b5b"
      : stroke.mode === "mask_reveal"
        ? "#e6e8ec"
        : stroke.colorHex;
  const effectiveOpacity =
    stroke.mode === "mask_hide"
      ? Math.min(0.45, stroke.opacity * 0.5)
      : stroke.mode === "mask_reveal"
        ? Math.min(0.35, stroke.opacity * 0.4)
        : stroke.opacity;

  ctx.globalAlpha = Math.max(0.02, Math.min(1, effectiveOpacity));
  ctx.strokeStyle = strokeColor;
  ctx.fillStyle = strokeColor;
  ctx.lineWidth = diameter;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (softBlur > 0.3) {
    ctx.shadowColor = strokeColor;
    ctx.shadowBlur = softBlur;
  }

  if (stroke.points.length === 1) {
    const pt = stroke.points[0];
    ctx.beginPath();
    ctx.arc(pt.x * scaleX, pt.y * scaleY, diameter / 2, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x * scaleX, stroke.points[0].y * scaleY);
    for (let i = 1; i < stroke.points.length - 1; i += 1) {
      const curr = stroke.points[i];
      const next = stroke.points[i + 1];
      const midX = ((curr.x + next.x) / 2) * scaleX;
      const midY = ((curr.y + next.y) / 2) * scaleY;
      ctx.quadraticCurveTo(curr.x * scaleX, curr.y * scaleY, midX, midY);
    }
    const last = stroke.points[stroke.points.length - 1];
    ctx.lineTo(last.x * scaleX, last.y * scaleY);
    ctx.stroke();
  }

  ctx.restore();
}

function computeSoftBrushFeather(dist: number, radius: number, hardness: number): number {
  if (radius <= 0) return 0;
  const t = dist / radius;
  if (t >= 1) return 0;
  const clampedHardness = Math.max(0, Math.min(1, hardness));
  const inner = clampedHardness * 0.85;
  if (t <= inner) return 1;
  const u = (t - inner) / Math.max(1e-4, 1 - inner);
  return 1 - u * u * (3 - 2 * u);
}

function interpolateDabCenters(
  points: readonly RetouchPoint[],
  scaleX: number,
  scaleY: number,
  stepPx: number,
): RetouchPoint[] {
  if (points.length === 0) return [];
  const dabs: RetouchPoint[] = [{ x: points[0].x * scaleX, y: points[0].y * scaleY }];
  const safeStep = Math.max(1, stepPx);

  for (let i = 1; i < points.length; i += 1) {
    const prev = { x: points[i - 1].x * scaleX, y: points[i - 1].y * scaleY };
    const curr = { x: points[i].x * scaleX, y: points[i].y * scaleY };
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (dist < 0.5) continue;
    const steps = Math.max(1, Math.ceil(dist / safeStep));
    for (let s = 1; s <= steps; s += 1) {
      const f = s / steps;
      dabs.push({
        x: prev.x + (curr.x - prev.x) * f,
        y: prev.y + (curr.y - prev.y) * f,
      });
    }
  }
  return dabs;
}

function sampleBilinearRgba(
  srcData: Uint8ClampedArray,
  w: number,
  h: number,
  sx: number,
  sy: number,
): [number, number, number, number] {
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(sx)));
  const y0 = Math.max(0, Math.min(h - 1, Math.floor(sy)));
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, sx - x0));
  const fy = Math.max(0, Math.min(1, sy - y0));

  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  return [
    srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11,
    srcData[i00 + 1] * w00 +
      srcData[i10 + 1] * w10 +
      srcData[i01 + 1] * w01 +
      srcData[i11 + 1] * w11,
    srcData[i00 + 2] * w00 +
      srcData[i10 + 2] * w10 +
      srcData[i01 + 2] * w01 +
      srcData[i11 + 2] * w11,
    srcData[i00 + 3] * w00 +
      srcData[i10 + 3] * w10 +
      srcData[i01 + 3] * w01 +
      srcData[i11 + 3] * w11,
  ];
}

export function applySpotHealingToImageData(
  imageData: PixelBufferLike,
  patches: readonly SpotHealingPatchRecord[],
  docWidth: number,
  docHeight: number,
): void {
  if (patches.length === 0) return;
  const { width: w, height: h, data } = imageData;
  if (w <= 0 || h <= 0) return;

  const scaleX = w / Math.max(1, docWidth);
  const scaleY = h / Math.max(1, docHeight);
  const scaleAvg = Math.min(scaleX, scaleY);

  for (const patch of patches) {
    if (patch.points.length === 0) continue;
    const rPx = Math.max(1.5, patch.radiusPx * scaleAvg);
    const opacity = Math.max(0.01, Math.min(1, patch.opacity));
    const ringMult = Math.max(1.35, Math.min(3, patch.sampleRingMultiplier ?? 1.75));
    const rInner = Math.max(rPx + 1.5, rPx * 1.15);
    const rOuter = Math.max(rInner + 2, rPx * ringMult);
    const rInnerSq = rInner * rInner;
    const rOuterSq = rOuter * rOuter;
    const rPxSq = rPx * rPx;

    const dabs = interpolateDabCenters(patch.points, scaleX, scaleY, Math.max(1.5, rPx * 0.35));
    const srcData = new Uint8ClampedArray(data);
    const patchMask = new Uint8Array(w * h);

    // Mark all pixels covered by this healing stroke so ring sampling excludes the blemish stroke itself
    for (const dab of dabs) {
      const minX = Math.max(0, Math.floor(dab.x - rPx));
      const maxX = Math.min(w - 1, Math.ceil(dab.x + rPx));
      const minY = Math.max(0, Math.floor(dab.y - rPx));
      const maxY = Math.min(h - 1, Math.ceil(dab.y + rPx));
      for (let py = minY; py <= maxY; py += 1) {
        const dy = py - dab.y;
        for (let px = minX; px <= maxX; px += 1) {
          const dx = px - dab.x;
          if (dx * dx + dy * dy <= rPxSq) {
            patchMask[py * w + px] = 1;
          }
        }
      }
    }

    const appliedMask = new Float32Array(w * h);

    for (const dab of dabs) {
      const ringMinX = Math.max(0, Math.floor(dab.x - rOuter));
      const ringMaxX = Math.min(w - 1, Math.ceil(dab.x + rOuter));
      const ringMinY = Math.max(0, Math.floor(dab.y - rOuter));
      const ringMaxY = Math.min(h - 1, Math.ceil(dab.y + rOuter));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let weightSum = 0;

      for (let sy = ringMinY; sy <= ringMaxY; sy += 1) {
        const dy = sy - dab.y;
        for (let sx = ringMinX; sx <= ringMaxX; sx += 1) {
          if (patchMask[sy * w + sx] === 1) continue;
          const dx = sx - dab.x;
          const dSq = dx * dx + dy * dy;
          if (dSq < rInnerSq || dSq > rOuterSq) continue;
          const idx = (sy * w + sx) * 4;
          const alphaWeight = srcData[idx + 3] / 255;
          if (alphaWeight <= 0) continue;
          sumR += srcData[idx] * alphaWeight;
          sumG += srcData[idx + 1] * alphaWeight;
          sumB += srcData[idx + 2] * alphaWeight;
          sumA += srcData[idx + 3];
          weightSum += alphaWeight;
        }
      }

      if (weightSum <= 0) continue;
      const avgR = sumR / weightSum;
      const avgG = sumG / weightSum;
      const avgB = sumB / weightSum;
      const avgA = Math.min(255, sumA / weightSum);

      const minX = Math.max(0, Math.floor(dab.x - rPx));
      const maxX = Math.min(w - 1, Math.ceil(dab.x + rPx));
      const minY = Math.max(0, Math.floor(dab.y - rPx));
      const maxY = Math.min(h - 1, Math.ceil(dab.y + rPx));
      const dirSampleRadius = (rInner + rOuter) * 0.5;

      for (let py = minY; py <= maxY; py += 1) {
        const dy = py - dab.y;
        for (let px = minX; px <= maxX; px += 1) {
          const dx = px - dab.x;
          const dist = Math.hypot(dx, dy);
          if (dist > rPx) continue;

          if (patch.clipSelection) {
            const docX = px / Math.max(1e-6, scaleX);
            const docY = py / Math.max(1e-6, scaleY);
            if (!isPointInSelection(docX, docY, patch.clipSelection)) continue;
          }

          const feather = computeSoftBrushFeather(dist, rPx, patch.hardness);
          const alpha = feather * opacity;
          const pixelIndex = py * w + px;
          if (alpha <= appliedMask[pixelIndex]) continue;
          appliedMask[pixelIndex] = alpha;

          let targetR = avgR;
          let targetG = avgG;
          let targetB = avgB;
          let targetA = avgA;

          // Blend slightly toward directional ring color near boundary to preserve natural gradients
          if (dist > 0.5) {
            const sampleX = dab.x + (dx / dist) * dirSampleRadius;
            const sampleY = dab.y + (dy / dist) * dirSampleRadius;
            if (sampleX >= 0 && sampleX <= w - 1 && sampleY >= 0 && sampleY <= h - 1) {
              const sxi = Math.round(sampleX);
              const syi = Math.round(sampleY);
              if (patchMask[syi * w + sxi] === 0) {
                const [dr, dg, db, da] = sampleBilinearRgba(srcData, w, h, sampleX, sampleY);
                const dirBlend = 0.35 * (dist / rPx);
                targetR = avgR * (1 - dirBlend) + dr * dirBlend;
                targetG = avgG * (1 - dirBlend) + dg * dirBlend;
                targetB = avgB * (1 - dirBlend) + db * dirBlend;
                targetA = avgA * (1 - dirBlend) + da * dirBlend;
              }
            }
          }

          const idx = pixelIndex * 4;
          const inv = 1 - alpha;
          data[idx] = Math.round(srcData[idx] * inv + targetR * alpha);
          data[idx + 1] = Math.round(srcData[idx + 1] * inv + targetG * alpha);
          data[idx + 2] = Math.round(srcData[idx + 2] * inv + targetB * alpha);
          data[idx + 3] = Math.round(srcData[idx + 3] * inv + targetA * alpha);
        }
      }
    }
  }
}

export function applyCloneStampToImageData(
  imageData: PixelBufferLike,
  strokes: readonly CloneStampStrokeRecord[],
  docWidth: number,
  docHeight: number,
): void {
  if (strokes.length === 0) return;
  const { width: w, height: h, data } = imageData;
  if (w <= 0 || h <= 0) return;

  const scaleX = w / Math.max(1, docWidth);
  const scaleY = h / Math.max(1, docHeight);
  const scaleAvg = Math.min(scaleX, scaleY);

  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue;
    const rPx = Math.max(1.5, stroke.radiusPx * scaleAvg);
    const opacity = Math.max(0.01, Math.min(1, stroke.opacity));
    const offsetX = (stroke.sourceOrigin.x - stroke.destOrigin.x) * scaleX;
    const offsetY = (stroke.sourceOrigin.y - stroke.destOrigin.y) * scaleY;

    const dabs = interpolateDabCenters(stroke.points, scaleX, scaleY, Math.max(1, rPx * 0.3));
    const srcData = new Uint8ClampedArray(data);
    const appliedMask = new Float32Array(w * h);

    for (const dab of dabs) {
      const minX = Math.max(0, Math.floor(dab.x - rPx));
      const maxX = Math.min(w - 1, Math.ceil(dab.x + rPx));
      const minY = Math.max(0, Math.floor(dab.y - rPx));
      const maxY = Math.min(h - 1, Math.ceil(dab.y + rPx));

      for (let py = minY; py <= maxY; py += 1) {
        const dy = py - dab.y;
        for (let px = minX; px <= maxX; px += 1) {
          const dx = px - dab.x;
          const dist = Math.hypot(dx, dy);
          if (dist > rPx) continue;

          if (stroke.clipSelection) {
            const docX = px / Math.max(1e-6, scaleX);
            const docY = py / Math.max(1e-6, scaleY);
            if (!isPointInSelection(docX, docY, stroke.clipSelection)) continue;
          }

          const sx = px + offsetX;
          const sy = py + offsetY;
          if (sx < 0 || sx > w - 1 || sy < 0 || sy > h - 1) continue;

          const feather = computeSoftBrushFeather(dist, rPx, stroke.hardness);
          const alpha = feather * opacity;
          const pixelIndex = py * w + px;
          if (alpha <= appliedMask[pixelIndex]) continue;
          appliedMask[pixelIndex] = alpha;

          const [sr, sg, sb, sa] = sampleBilinearRgba(srcData, w, h, sx, sy);
          const idx = pixelIndex * 4;
          const inv = 1 - alpha;
          data[idx] = Math.round(srcData[idx] * inv + sr * alpha);
          data[idx + 1] = Math.round(srcData[idx + 1] * inv + sg * alpha);
          data[idx + 2] = Math.round(srcData[idx + 2] * inv + sb * alpha);
          data[idx + 3] = Math.round(srcData[idx + 3] * inv + sa * alpha);
        }
      }
    }
  }
}

export function applyLevelsAndHslToImageData(
  imageData: PixelBufferLike,
  levels?: LevelsState | null,
  hslMixer?: HslMixerState | null,
): HistogramBuckets {
  const applyLevels = Boolean(levels && !isLevelsStateNeutral(levels));
  const applyHsl = Boolean(hslMixer && !isHslMixerNeutral(hslMixer));

  let levelsLutR: Uint8Array | null = null;
  let levelsLutG: Uint8Array | null = null;
  let levelsLutB: Uint8Array | null = null;
  if (applyLevels && levels) {
    levelsLutR = new Uint8Array(256);
    levelsLutG = new Uint8Array(256);
    levelsLutB = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) {
      const v = i / 255;
      const [lr, lg, lb] = applyLevelsToRgb([v, v, v], levels);
      levelsLutR[i] = Math.max(0, Math.min(255, Math.round(lr * 255)));
      levelsLutG[i] = Math.max(0, Math.min(255, Math.round(lg * 255)));
      levelsLutB[i] = Math.max(0, Math.min(255, Math.round(lb * 255)));
    }
  }

  const data = imageData.data;
  const pixelCount = Math.max(1, imageData.width * imageData.height);
  const rHist = new Uint32Array(256);
  const gHist = new Uint32Array(256);
  const bHist = new Uint32Array(256);
  const lumaHist = new Uint32Array(256);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let i = 0; i < data.length; i += 4) {
    let cr = data[i];
    let cg = data[i + 1];
    let cb = data[i + 2];

    if (levelsLutR && levelsLutG && levelsLutB) {
      cr = levelsLutR[cr];
      cg = levelsLutG[cg];
      cb = levelsLutB[cb];
    }

    if (applyHsl && hslMixer) {
      const [hr, hg, hb] = applyHslMixerToRgb([cr / 255, cg / 255, cb / 255], hslMixer);
      cr = Math.max(0, Math.min(255, Math.round(hr * 255)));
      cg = Math.max(0, Math.min(255, Math.round(hg * 255)));
      cb = Math.max(0, Math.min(255, Math.round(hb * 255)));
    }

    if (applyLevels || applyHsl) {
      data[i] = cr;
      data[i + 1] = cg;
      data[i + 2] = cb;
    }

    const cl = Math.max(0, Math.min(255, Math.round(0.2126 * cr + 0.7152 * cg + 0.0722 * cb)));
    rHist[cr] += 1;
    gHist[cg] += 1;
    bHist[cb] += 1;
    lumaHist[cl] += 1;
    sumR += cr;
    sumG += cg;
    sumB += cb;
  }

  let maxCount = 1;
  for (let i = 4; i < 252; i += 1) {
    maxCount = Math.max(maxCount, rHist[i], gHist[i], bHist[i], lumaHist[i]);
  }

  return {
    r: rHist,
    g: gHist,
    b: bHist,
    luma: lumaHist,
    maxCount,
    shadowClipped: lumaHist[0] + lumaHist[1] > pixelCount * 0.015,
    highlightClipped: lumaHist[254] + lumaHist[255] > pixelCount * 0.015,
    meanRgb: [
      Math.round(sumR / pixelCount),
      Math.round(sumG / pixelCount),
      Math.round(sumB / pixelCount),
    ],
  };
}

export function applyToneCurveToImageData(
  imageData: ImageData,
  toneCurve: ToneCurveState,
): HistogramBuckets {
  const { r: rLut, g: gLut, b: bLut, isIdentity } = buildCompositeToneCurveLuts(toneCurve);
  const data = imageData.data;
  const pixelCount = Math.max(1, imageData.width * imageData.height);

  const rHist = new Uint32Array(256);
  const gHist = new Uint32Array(256);
  const bHist = new Uint32Array(256);
  const lumaHist = new Uint32Array(256);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let i = 0; i < data.length; i += 4) {
    const cr = isIdentity ? data[i] : rLut[data[i]];
    const cg = isIdentity ? data[i + 1] : gLut[data[i + 1]];
    const cb = isIdentity ? data[i + 2] : bLut[data[i + 2]];
    if (!isIdentity) {
      data[i] = cr;
      data[i + 1] = cg;
      data[i + 2] = cb;
    }
    const cl = Math.max(0, Math.min(255, Math.round(0.2126 * cr + 0.7152 * cg + 0.0722 * cb)));
    rHist[cr] += 1;
    gHist[cg] += 1;
    bHist[cb] += 1;
    lumaHist[cl] += 1;
    sumR += cr;
    sumG += cg;
    sumB += cb;
  }

  let maxCount = 1;
  for (let i = 4; i < 252; i += 1) {
    maxCount = Math.max(maxCount, rHist[i], gHist[i], bHist[i], lumaHist[i]);
  }

  return {
    r: rHist,
    g: gHist,
    b: bHist,
    luma: lumaHist,
    maxCount,
    shadowClipped: lumaHist[0] + lumaHist[1] > pixelCount * 0.015,
    highlightClipped: lumaHist[254] + lumaHist[255] > pixelCount * 0.015,
    meanRgb: [
      Math.round(sumR / pixelCount),
      Math.round(sumG / pixelCount),
      Math.round(sumB / pixelCount),
    ],
  };
}

function computeHistogramFromRgba(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): HistogramBuckets {
  const pixelCount = Math.max(1, width * height);
  const rHist = new Uint32Array(256);
  const gHist = new Uint32Array(256);
  const bHist = new Uint32Array(256);
  const lumaHist = new Uint32Array(256);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let i = 0; i < data.length; i += 4) {
    const cr = data[i];
    const cg = data[i + 1];
    const cb = data[i + 2];
    const cl = Math.max(0, Math.min(255, Math.round(0.2126 * cr + 0.7152 * cg + 0.0722 * cb)));
    rHist[cr] += 1;
    gHist[cg] += 1;
    bHist[cb] += 1;
    lumaHist[cl] += 1;
    sumR += cr;
    sumG += cg;
    sumB += cb;
  }

  let maxCount = 1;
  for (let i = 4; i < 252; i += 1) {
    maxCount = Math.max(maxCount, rHist[i], gHist[i], bHist[i], lumaHist[i]);
  }

  return {
    r: rHist,
    g: gHist,
    b: bHist,
    luma: lumaHist,
    maxCount,
    shadowClipped: lumaHist[0] + lumaHist[1] > pixelCount * 0.015,
    highlightClipped: lumaHist[254] + lumaHist[255] > pixelCount * 0.015,
    meanRgb: [
      Math.round(sumR / pixelCount),
      Math.round(sumG / pixelCount),
      Math.round(sumB / pixelCount),
    ],
  };
}

function resizeReferencePreviewNearest(
  src: RgbaFrameBuffer,
  targetWidth: number,
  targetHeight: number,
): Uint8ClampedArray {
  if (src.width === targetWidth && src.height === targetHeight) {
    return src.data;
  }
  const out = new Uint8ClampedArray(targetWidth * targetHeight * 4);
  for (let y = 0; y < targetHeight; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor((y / targetHeight) * src.height));
    for (let x = 0; x < targetWidth; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor((x / targetWidth) * src.width));
      const srcOffset = (sy * src.width + sx) * 4;
      const dstOffset = (y * targetWidth + x) * 4;
      out[dstOffset] = src.data[srcOffset];
      out[dstOffset + 1] = src.data[srcOffset + 1];
      out[dstOffset + 2] = src.data[srcOffset + 2];
      out[dstOffset + 3] = src.data[srcOffset + 3];
    }
  }
  return out;
}

export function applyColorMatchToImageData(
  imageData: PixelBufferLike,
  colorMatch?: ColorMatchWipeState | null,
): HistogramBuckets {
  if (colorMatch && !colorMatch.bypassed) {
    let working = imageData.data;
    if (hasActiveAutoWhiteBalance(colorMatch)) {
      working = applyWhiteBalanceToRgbaBuffer(
        working,
        colorMatch.whiteBalance,
        colorMatch.whiteBalanceStrength,
      );
    }
    if (hasActiveShotColorMatch(colorMatch) && colorMatch.referenceShot) {
      working = applyShotColorMatchToRgbaBuffer(
        working,
        colorMatch.referenceShot.stats,
        colorMatch.matchStrength,
      );
    }
    if (working !== imageData.data) {
      imageData.data.set(working);
    }
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applySplitScreenWipeToImageData(
  imageData: PixelBufferLike,
  beforeRgba: Uint8ClampedArray,
  colorMatch?: ColorMatchWipeState | null,
): HistogramBuckets {
  if (colorMatch && !colorMatch.bypassed && colorMatch.wipeEnabled) {
    const firstSideRgba =
      colorMatch.wipeCompareMode === "reference-current" && colorMatch.referenceShot?.previewRgba
        ? resizeReferencePreviewNearest(
            colorMatch.referenceShot.previewRgba,
            imageData.width,
            imageData.height,
          )
        : beforeRgba;
    const composited = compositeSplitScreenWipe(
      firstSideRgba,
      imageData.data,
      imageData.width,
      imageData.height,
      colorMatch.wipePositionPct,
      colorMatch.wipeOrientation,
    );
    imageData.data.set(composited);
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applyColorMatchWipeToImageData(
  imageData: PixelBufferLike,
  colorMatch?: ColorMatchWipeState | null,
  beforeRgbaOverride?: Uint8ClampedArray,
): HistogramBuckets {
  if (!colorMatch || colorMatch.bypassed) {
    return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
  }
  const beforeRgba = colorMatch.wipeEnabled
    ? (beforeRgbaOverride ?? new Uint8ClampedArray(imageData.data))
    : null;
  let hist = applyColorMatchToImageData(imageData, colorMatch);
  if (beforeRgba) {
    hist = applySplitScreenWipeToImageData(imageData, beforeRgba, colorMatch);
  }
  return hist;
}

export function applyLutToImageData(
  imageData: PixelBufferLike,
  lut: ParsedLut | null | undefined,
  intensity: number,
): HistogramBuckets {
  const mix = clampLutIntensity(intensity);
  if (lut && mix > 0) {
    const graded = applyLutToRgbaBuffer(imageData.data, lut, mix);
    imageData.data.set(graded);
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applySmartFiltersToImageData(
  imageData: PixelBufferLike,
  stack?: SmartFilterStack | null,
): HistogramBuckets {
  if (stack && hasActiveSmartFilters(stack)) {
    const filtered = applySmartFilterStack(
      imageData.data,
      imageData.width,
      imageData.height,
      stack,
    );
    imageData.data.set(filtered);
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applyMagicWandToImageData(
  imageData: PixelBufferLike,
  config?: MagicWandConfig | null,
): HistogramBuckets {
  if (config?.enabled) {
    const masked = applyRefinedMaskToRgbaBuffer(
      imageData.data,
      imageData.width,
      imageData.height,
      config,
    );
    imageData.data.set(masked);
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applyLayerStylesToImageData(
  imageData: PixelBufferLike,
  config?: LayerStyleConfig | null,
): HistogramBuckets {
  if (config && hasActiveLayerStyles(config)) {
    const styled = applyLayerStylesToRgbaBuffer(
      imageData.data,
      imageData.width,
      imageData.height,
      config,
    );
    imageData.data.set(styled);
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applyLiquifyWarpToImageData(
  imageData: PixelBufferLike,
  config?: LiquifyConfig | null,
): HistogramBuckets {
  if (config && hasActiveLiquify(config)) {
    const warped = applyLiquifyWarpToRgba(
      imageData.data,
      imageData.width,
      imageData.height,
      config,
    );
    if (warped !== imageData.data) {
      imageData.data.set(warped);
    }
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applyBlendIfToImageData(
  imageData: PixelBufferLike,
  underlyingRgba: Uint8ClampedArray,
  config?: BlendIfConfig | null,
): HistogramBuckets {
  if (config && hasActiveBlendIf(config)) {
    const blended = applyBlendIfToRgba(
      imageData.data,
      underlyingRgba,
      imageData.width,
      imageData.height,
      config,
    );
    if (blended !== imageData.data) {
      imageData.data.set(blended);
    }
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export function applyLensPerspectiveToImageData(
  imageData: PixelBufferLike,
  config?: LensPerspectiveConfig | null,
): HistogramBuckets {
  if (config && hasActiveLensPerspective(config)) {
    const warped = applyLensPerspectiveToRgbaBuffer(
      imageData.data,
      imageData.width,
      imageData.height,
      config,
    );
    imageData.data.set(warped);
  }
  return computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
}

export interface CropStraightenRenderOutput {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  histogram: HistogramBuckets;
  applied: boolean;
}

export function applyCropStraightenToImageData(
  imageData: PixelBufferLike,
  config?: CropStraightenConfig | null,
): CropStraightenRenderOutput {
  if (config && hasActiveCropStraighten(config)) {
    const cropped = applyCropStraightenToRgbaBuffer(
      imageData.data,
      imageData.width,
      imageData.height,
      config,
    );
    return {
      width: cropped.width,
      height: cropped.height,
      data: cropped.data,
      histogram: computeHistogramFromRgba(cropped.data, cropped.width, cropped.height),
      applied: true,
    };
  }
  return {
    width: imageData.width,
    height: imageData.height,
    data: imageData.data,
    histogram: computeHistogramFromRgba(imageData.data, imageData.width, imageData.height),
    applied: false,
  };
}

function commitCroppedRgbaToCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  originalImageData: ImageData,
  cropped: CropStraightenRgbaResult,
): void {
  if (cropped.width === originalImageData.width && cropped.height === originalImageData.height) {
    originalImageData.data.set(cropped.data);
    ctx.putImageData(originalImageData, 0, 0);
    return;
  }
  if (canvas.width !== cropped.width) {
    canvas.width = cropped.width;
  }
  if (canvas.height !== cropped.height) {
    canvas.height = cropped.height;
  }
  let nextImageData: ImageData;
  if (typeof ctx.createImageData === "function") {
    nextImageData = ctx.createImageData(cropped.width, cropped.height);
    nextImageData.data.set(cropped.data);
  } else if (typeof ImageData === "function") {
    const copy = new Uint8ClampedArray(cropped.data.length);
    copy.set(cropped.data);
    nextImageData = new ImageData(copy, cropped.width, cropped.height);
  } else {
    nextImageData = {
      width: cropped.width,
      height: cropped.height,
      data: cropped.data,
    } as unknown as ImageData;
  }
  ctx.putImageData(nextImageData, 0, 0);
}

function createOffscreenStyleCanvas(
  width: number,
  height: number,
  factory?: (width: number, height: number) => HTMLCanvasElement | null,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  try {
    const offCanvas = factory
      ? factory(width, height)
      : typeof document !== "undefined" && typeof document.createElement === "function"
        ? document.createElement("canvas")
        : null;
    if (!offCanvas) return null;
    offCanvas.width = width;
    offCanvas.height = height;
    const offCtx = offCanvas.getContext("2d", { willReadFrequently: true });
    if (!offCtx) return null;
    return { canvas: offCanvas, ctx: offCtx };
  } catch {
    return null;
  }
}

function resolveFallbackLayerStylesToApply(
  project: ProjectSnapshotDto_Serialize,
  layerStyles: Readonly<Record<string, LayerStyleConfig>>,
  activeLayerId?: string | null,
): LayerStyleConfig[] {
  if (activeLayerId) {
    const target = project.layers.find((layer) => layer.id === activeLayerId);
    if (!target?.visible) return [];
    const style = layerStyles[target.id];
    return style && hasActiveLayerStyles(style) ? [style] : [];
  }
  const active: LayerStyleConfig[] = [];
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const style = layerStyles[layer.id];
    if (style && hasActiveLayerStyles(style)) {
      active.push(style);
    }
  }
  return active;
}

function resolveFallbackLayerLiquifyToApply(
  project: ProjectSnapshotDto_Serialize,
  layerLiquify: Readonly<Record<string, LiquifyConfig>>,
  activeLayerId?: string | null,
): LiquifyConfig[] {
  if (activeLayerId) {
    const target = project.layers.find((layer) => layer.id === activeLayerId);
    if (!target?.visible) return [];
    const liquify = layerLiquify[target.id];
    return liquify && hasActiveLiquify(liquify) ? [liquify] : [];
  }
  const active: LiquifyConfig[] = [];
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const liquify = layerLiquify[layer.id];
    if (liquify && hasActiveLiquify(liquify)) {
      active.push(liquify);
    }
  }
  return active;
}

function resolveFallbackLayerPerspectiveWarpToApply(
  project: ProjectSnapshotDto_Serialize,
  layerPerspectiveWarp: Readonly<Record<string, PerspectiveWarpConfig>>,
  activeLayerId?: string | null,
): PerspectiveWarpConfig[] {
  if (activeLayerId) {
    const target = project.layers.find((layer) => layer.id === activeLayerId);
    if (!target?.visible) return [];
    const warp = layerPerspectiveWarp[target.id];
    return warp && hasActivePerspectiveWarp(warp) ? [warp] : [];
  }
  const active: PerspectiveWarpConfig[] = [];
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const warp = layerPerspectiveWarp[layer.id];
    if (warp && hasActivePerspectiveWarp(warp)) {
      active.push(warp);
    }
  }
  return active;
}

function resolveFallbackLayerPenCutoutToApply(
  project: ProjectSnapshotDto_Serialize,
  layerPenCutout: Readonly<Record<string, PenCutoutConfig>>,
  activeLayerId?: string | null,
): PenCutoutConfig[] {
  if (activeLayerId) {
    const target = project.layers.find((layer) => layer.id === activeLayerId);
    if (!target?.visible) return [];
    const cutout = layerPenCutout[target.id];
    return cutout && hasActivePenCutout(cutout) ? [cutout] : [];
  }
  const active: PenCutoutConfig[] = [];
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const cutout = layerPenCutout[layer.id];
    if (cutout && hasActivePenCutout(cutout)) {
      active.push(cutout);
    }
  }
  return active;
}

function resolveFallbackLayerGroundReflectionToApply(
  project: ProjectSnapshotDto_Serialize,
  layerGroundReflection: Readonly<Record<string, GroundReflectionConfig>>,
  activeLayerId?: string | null,
): GroundReflectionConfig[] {
  if (activeLayerId) {
    const target = project.layers.find((layer) => layer.id === activeLayerId);
    if (!target?.visible) return [];
    const reflection = layerGroundReflection[target.id];
    return reflection && hasActiveGroundReflection(reflection) ? [reflection] : [];
  }
  const active: GroundReflectionConfig[] = [];
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const reflection = layerGroundReflection[layer.id];
    if (reflection && hasActiveGroundReflection(reflection)) {
      active.push(reflection);
    }
  }
  return active;
}

function resolveFallbackLayerBlendIfToApply(
  project: ProjectSnapshotDto_Serialize,
  layerBlendIf: Readonly<Record<string, BlendIfConfig>>,
  activeLayerId?: string | null,
): BlendIfConfig[] {
  if (activeLayerId) {
    const target = project.layers.find((layer) => layer.id === activeLayerId);
    if (!target?.visible) return [];
    const blendIf = layerBlendIf[target.id];
    return blendIf && hasActiveBlendIf(blendIf) ? [blendIf] : [];
  }
  const active: BlendIfConfig[] = [];
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const blendIf = layerBlendIf[layer.id];
    if (blendIf && hasActiveBlendIf(blendIf)) {
      active.push(blendIf);
    }
  }
  return active;
}

function resolveFallbackLayerGradientPatternToApply(
  project: ProjectSnapshotDto_Serialize,
  layerGradientPattern: Readonly<Record<string, LayerGradientPatternConfig>>,
  activeLayerId?: string | null,
): LayerGradientPatternConfig[] {
  if (activeLayerId) {
    const target = project.layers.find((layer) => layer.id === activeLayerId);
    if (!target?.visible) return [];
    const gradPat = layerGradientPattern[target.id];
    return gradPat && hasActiveGradientPattern(gradPat) ? [gradPat] : [];
  }
  const active: LayerGradientPatternConfig[] = [];
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const gradPat = layerGradientPattern[layer.id];
    if (gradPat && hasActiveGradientPattern(gradPat)) {
      active.push(gradPat);
    }
  }
  return active;
}

function collectLayerRetouchStrokes(
  state: LayerRetouchHealState | undefined,
  activeStroke: RetouchStroke | null | undefined,
): RetouchStroke[] {
  if (state && (!state.enabled || state.showBeforeOriginal)) {
    return [];
  }
  const strokes: RetouchStroke[] = [];
  if (state && hasActiveRetouchHeal(state)) {
    strokes.push(...state.strokes);
  }
  if (activeStroke) {
    strokes.push(activeStroke);
  }
  return strokes;
}

function resolveFallbackLayerRetouchStrokesToApply(
  project: ProjectSnapshotDto_Serialize,
  layerRetouchHeal: Readonly<Record<string, LayerRetouchHealState>>,
  activeLayerId?: string | null,
  activeStroke?: RetouchStroke | null,
): RetouchStroke[] {
  const visibleLayers = project.layers.filter((layer) => layer.visible);
  const targetActiveId =
    activeLayerId && visibleLayers.some((layer) => layer.id === activeLayerId)
      ? activeLayerId
      : (visibleLayers[visibleLayers.length - 1]?.id ?? null);

  const strokes: RetouchStroke[] = [];
  for (const layer of visibleLayers) {
    const cfg = layerRetouchHeal[layer.id];
    const extra = layer.id === targetActiveId ? activeStroke : null;
    strokes.push(...collectLayerRetouchStrokes(cfg, extra));
  }
  return strokes;
}

function collectLayerDodgeBurnStrokes(
  state: LayerDodgeBurnState | undefined,
  activeStroke: DodgeBurnStroke | null | undefined,
): DodgeBurnStroke[] {
  if (state && (!state.enabled || state.showBeforeOriginal)) {
    return [];
  }
  const strokes: DodgeBurnStroke[] = [];
  if (state && hasActiveDodgeBurn(state)) {
    strokes.push(...state.strokes);
  }
  if (activeStroke) {
    strokes.push(activeStroke);
  }
  return strokes;
}

function resolveFallbackLayerDodgeBurnStrokesToApply(
  project: ProjectSnapshotDto_Serialize,
  layerDodgeBurn: Readonly<Record<string, LayerDodgeBurnState>>,
  activeLayerId?: string | null,
  activeStroke?: DodgeBurnStroke | null,
): DodgeBurnStroke[] {
  const visibleLayers = project.layers.filter((layer) => layer.visible);
  const targetActiveId =
    activeLayerId && visibleLayers.some((layer) => layer.id === activeLayerId)
      ? activeLayerId
      : (visibleLayers[visibleLayers.length - 1]?.id ?? null);

  const strokes: DodgeBurnStroke[] = [];
  for (const layer of visibleLayers) {
    const cfg = layerDodgeBurn[layer.id];
    const extra = layer.id === targetActiveId ? activeStroke : null;
    strokes.push(...collectLayerDodgeBurnStrokes(cfg, extra));
  }
  return strokes;
}

function resolveFallbackLayerDetailDehazeToApply(
  project: ProjectSnapshotDto_Serialize,
  layerDetailDehaze: Readonly<Record<string, PhotoDetailDehazeSpec>>,
): PhotoDetailDehazeSpec[] {
  const visibleLayers = project.layers.filter((layer) => layer.visible);
  const specs: PhotoDetailDehazeSpec[] = [];
  for (const layer of visibleLayers) {
    const spec = layerDetailDehaze[layer.id];
    if (spec && hasActivePhotoDetailDehaze(spec)) {
      specs.push(spec);
    }
  }
  return specs;
}

function resolveFallbackLayerSemanticPaintToApply(
  project: ProjectSnapshotDto_Serialize,
  semanticPaint: SemanticPaintProjectState | null,
): SemanticPaintLayerMap[] {
  if (!semanticPaint) return [];
  const visibleLayers = project.layers.filter((layer) => layer.visible);
  const active: SemanticPaintLayerMap[] = [];
  for (const layer of visibleLayers) {
    const layerMap = semanticPaint.layers[layer.id];
    if (layerMap && hasActiveSemanticPaintForLayer(layerMap)) {
      active.push(layerMap);
    }
  }
  return active;
}

function createSolidRgbaBuffer(width: number, height: number, hex: string): Uint8ClampedArray {
  const [r, g, b] = hexToRgba(hex || "#141518");
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = 255;
  }
  return out;
}

function drawBlurFitCanvasBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  docWidth: number,
  blurRadiusPx: number,
  sourceImage: HTMLImageElement | null,
): void {
  const scaleRatio = w / Math.max(1, docWidth);
  const effectiveBlur = Math.max(
    4,
    Math.min(48, Math.round(blurRadiusPx * Math.max(0.35, scaleRatio))),
  );
  ctx.save();
  ctx.filter = `blur(${effectiveBlur}px) saturate(1.12)`;
  if (sourceImage?.complete && sourceImage.naturalWidth > 0 && sourceImage.naturalHeight > 0) {
    const coverScale = Math.max(w / sourceImage.naturalWidth, h / sourceImage.naturalHeight) * 1.12;
    const dw = sourceImage.naturalWidth * coverScale;
    const dh = sourceImage.naturalHeight * coverScale;
    ctx.drawImage(sourceImage, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else {
    const padX = w * 0.08;
    const padY = h * 0.08;
    ctx.translate(-padX, -padY);
    drawFallbackLandscape(ctx, w + padX * 2, h + padY * 2);
  }
  ctx.filter = "none";
  ctx.fillStyle = "rgba(12, 14, 18, 0.28)";
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

export function renderPhotoProToCanvas(
  canvas: HTMLCanvasElement,
  project: ProjectSnapshotDto_Serialize,
  loadedImages: Map<string, HTMLImageElement>,
  options: PhotoProRenderOptions,
): HistogramBuckets | null {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const w = canvas.width;
  const h = canvas.height;
  const docW = Math.max(1, project.canvas.width);
  const docH = Math.max(1, project.canvas.height);
  ctx.clearRect(0, 0, w, h);

  const scaleX = w / docW;
  const scaleY = h / docH;

  const effectiveHealingPatches: SpotHealingPatchRecord[] = [
    ...(options.healingPatches ?? []),
    ...(options.activeHealingPatch ? [options.activeHealingPatch] : []),
  ];
  const effectiveCloneStrokes: CloneStampStrokeRecord[] = [
    ...(options.cloneStrokes ?? []),
    ...(options.activeCloneStroke ? [options.activeCloneStroke] : []),
  ];
  const hasRetouchOps = effectiveHealingPatches.length > 0 || effectiveCloneStrokes.length > 0;
  const hasLevelsOrHsl =
    Boolean(options.levels && !isLevelsStateNeutral(options.levels)) ||
    Boolean(options.hslMixer && !isHslMixerNeutral(options.hslMixer));
  const proState = getPhotoProState();
  const effectiveSmartFilters: SmartFilterStack | null =
    options.smartFilters !== undefined
      ? options.smartFilters
      : resolveProjectSmartFilters(proState, project.id);
  const hasSmartFilters = Boolean(
    effectiveSmartFilters && hasActiveSmartFilters(effectiveSmartFilters),
  );
  const effectiveLutGrading: LutGradingState | null =
    options.lutGrading !== undefined
      ? options.lutGrading
      : resolveProjectLutGrading(proState, project.id);
  const effectiveCustomLuts = options.customLuts ?? proState.customLuts;
  const effectiveLutIntensity =
    effectiveLutGrading && !effectiveLutGrading.bypassed
      ? clampLutIntensity(effectiveLutGrading.intensity)
      : 0;
  const effectiveActiveLut: ParsedLut | null =
    effectiveLutGrading && effectiveLutIntensity > 0
      ? resolveActiveLut(effectiveLutGrading.selectedLutId, effectiveCustomLuts)
      : null;
  const effectiveLayerStyles: Readonly<Record<string, LayerStyleConfig>> =
    options.layerStyles !== undefined ? (options.layerStyles ?? {}) : proState.layerStyles;
  const effectiveLayerSelectionMasks: Readonly<Record<string, LayerSelectionMaskOverlay>> =
    options.layerSelectionMasks !== undefined
      ? (options.layerSelectionMasks ?? {})
      : proState.layerSelectionMasks;
  const effectiveLayerLiquify: Readonly<Record<string, LiquifyConfig>> =
    options.layerLiquify !== undefined
      ? (options.layerLiquify ?? {})
      : resolveProjectLiquifyMap(proState, project.id);
  const effectiveLayerPerspectiveWarp: Readonly<Record<string, PerspectiveWarpConfig>> =
    options.layerPerspectiveWarp !== undefined
      ? (options.layerPerspectiveWarp ?? {})
      : resolveProjectPerspectiveWarpMap(proState, project.id);
  const effectiveLayerPenCutout: Readonly<Record<string, PenCutoutConfig>> =
    options.layerPenCutout !== undefined
      ? (options.layerPenCutout ?? {})
      : resolveProjectPenCutoutMap(proState, project.id);
  const effectiveLayerGroundReflection: Readonly<Record<string, GroundReflectionConfig>> =
    options.layerGroundReflection !== undefined
      ? (options.layerGroundReflection ?? {})
      : resolveProjectGroundReflectionMap(proState, project.id);
  const effectiveLayerBlendIf: Readonly<Record<string, BlendIfConfig>> =
    options.layerBlendIf !== undefined
      ? (options.layerBlendIf ?? {})
      : resolveProjectBlendIfMap(proState, project.id);
  const effectiveLayerGradientPattern: Readonly<Record<string, LayerGradientPatternConfig>> =
    options.layerGradientPattern !== undefined
      ? (options.layerGradientPattern ?? {})
      : resolveProjectGradientPatternMap(getGradientPatternState(), project.id);
  const effectiveLayerTextWarpTelop: Readonly<Record<string, TextWarpTelopConfig>> =
    options.layerTextWarpTelop !== undefined
      ? (options.layerTextWarpTelop ?? {})
      : resolveProjectTextWarpTelopMap(getTextWarpTelopState(), project.id);
  const effectiveLayerRetouchHeal: Readonly<Record<string, LayerRetouchHealState>> =
    options.layerRetouchHeal !== undefined
      ? (options.layerRetouchHeal ?? {})
      : resolveProjectRetouchHealMap(getRetouchHealState(), project.id);
  const effectiveLayerDodgeBurn: Readonly<Record<string, LayerDodgeBurnState>> =
    options.layerDodgeBurn !== undefined
      ? (options.layerDodgeBurn ?? {})
      : resolveProjectDodgeBurnMap(getDodgeBurnState(), project.id);
  const effectiveLayerDetailDehaze: Readonly<Record<string, PhotoDetailDehazeSpec>> =
    options.layerDetailDehaze !== undefined
      ? (options.layerDetailDehaze ?? {})
      : resolveProjectPhotoDetailDehazeMap(getPhotoDetailDehazeState(), project.id);
  const effectiveSemanticPaint: SemanticPaintProjectState | null =
    options.semanticPaint !== undefined
      ? options.semanticPaint
      : resolveProjectSemanticPaint(getSemanticPaintState(), project.id);
  const effectiveOnionSkin: OnionSkinProjectState | null =
    options.onionSkin !== undefined
      ? options.onionSkin
      : resolveProjectOnionSkin(getOnionSkinState(), project.id);
  const hasOnionSkinToComposite = Boolean(
    !options.bypassAdjustment &&
      effectiveOnionSkin &&
      hasActiveOnionSkinContent(effectiveOnionSkin, options.activeOnionSkinStroke),
  );
  const effectiveMagicWand: MagicWandConfig | null =
    options.magicWand !== undefined
      ? options.magicWand
      : resolveProjectMagicWand(proState, project.id);
  const hasMagicWand = Boolean(!options.bypassAdjustment && effectiveMagicWand?.enabled);
  const effectiveLensPerspective: LensPerspectiveConfig | null =
    options.lensPerspective !== undefined
      ? options.lensPerspective
      : resolveProjectLensPerspective(proState, project.id);
  const hasLensPerspective = Boolean(
    !options.bypassAdjustment &&
      effectiveLensPerspective &&
      hasActiveLensPerspective(effectiveLensPerspective),
  );
  const effectiveCropStraighten: CropStraightenConfig | null =
    options.cropStraighten !== undefined
      ? options.cropStraighten
      : resolveProjectCropStraighten(proState, project.id);
  const effectiveCanvasExtensionFill: CanvasExtensionFillConfig | null =
    options.canvasExtensionFill !== undefined
      ? options.canvasExtensionFill
      : resolveProjectCanvasExtensionFill(proState, project.id);
  const hasCropStraighten = Boolean(
    !options.bypassAdjustment &&
      effectiveCropStraighten &&
      hasActiveCropStraighten(effectiveCropStraighten),
  );
  const effectiveColorMatchWipe: ColorMatchWipeState | null =
    options.colorMatchWipe !== undefined
      ? options.colorMatchWipe
      : resolveProjectColorMatchWipe(proState, project.id);
  const hasColorMatchGrading = Boolean(
    !options.bypassAdjustment &&
      effectiveColorMatchWipe &&
      !effectiveColorMatchWipe.bypassed &&
      (hasActiveAutoWhiteBalance(effectiveColorMatchWipe) ||
        hasActiveShotColorMatch(effectiveColorMatchWipe)),
  );
  const hasSplitScreenWipe = Boolean(
    !options.bypassAdjustment &&
      effectiveColorMatchWipe &&
      !effectiveColorMatchWipe.bypassed &&
      effectiveColorMatchWipe.wipeEnabled,
  );

  const hasLocalBrowserImage = project.layers.some((layer) =>
    Boolean(layer.sourcePath && loadedImages.has(layer.sourcePath)),
  );

  if (options.isTauriMode && !hasLocalBrowserImage) {
    const previewImg = options.tauriPreviewImage;
    const hasLoadedPreview = Boolean(previewImg?.complete && previewImg.naturalWidth > 0);
    if (!hasLoadedPreview) {
      // Keep canvas transparent while the Rust shitateya-media:// <img> loads so we never hide real photos under a placeholder.
      for (const stroke of options.strokes) {
        drawBrushStroke(ctx, stroke, scaleX, scaleY);
      }
      if (options.activeStroke) {
        drawBrushStroke(ctx, options.activeStroke, scaleX, scaleY);
      }
      return null;
    }

    if (!hasMagicWand && effectiveCanvasExtensionFill?.mode !== "transparent") {
      if (effectiveCanvasExtensionFill?.mode === "blur_fit") {
        drawBlurFitCanvasBackdrop(
          ctx,
          w,
          h,
          docW,
          effectiveCanvasExtensionFill.blurRadiusPx,
          previewImg ?? null,
        );
      } else {
        ctx.fillStyle = project.canvas.backgroundHex || "#141518";
        ctx.fillRect(0, 0, w, h);
      }
    }
    if (previewImg) {
      const scale = Math.min(w / previewImg.naturalWidth, h / previewImg.naturalHeight);
      const dw = previewImg.naturalWidth * scale;
      const dh = previewImg.naturalHeight * scale;
      ctx.drawImage(previewImg, (w - dw) / 2, (h - dh) / 2, dw, dh);
    }

    if (hasRetouchOps && !options.bypassAdjustment) {
      try {
        const retouchData = ctx.getImageData(0, 0, w, h);
        applySpotHealingToImageData(retouchData, effectiveHealingPatches, docW, docH);
        applyCloneStampToImageData(retouchData, effectiveCloneStrokes, docW, docH);
        ctx.putImageData(retouchData, 0, 0);
      } catch {
        // Ignore tainted canvas on strict WebKit builds.
      }
    }

    for (const stroke of options.strokes) {
      drawBrushStroke(ctx, stroke, scaleX, scaleY);
    }
    if (options.activeStroke) {
      drawBrushStroke(ctx, options.activeStroke, scaleX, scaleY);
    }

    if (!options.bypassAdjustment) {
      try {
        const imageData = ctx.getImageData(0, 0, w, h);
        const beforeWipeSnapshot = hasSplitScreenWipe
          ? new Uint8ClampedArray(imageData.data)
          : null;
        const fallbackRetouchStrokes = resolveFallbackLayerRetouchStrokesToApply(
          project,
          effectiveLayerRetouchHeal,
          options.activeLayerId,
          options.activeRetouchHealStroke,
        );
        if (fallbackRetouchStrokes.length > 0) {
          applyRetouchStrokesToImageData(imageData, fallbackRetouchStrokes);
        }
        const fallbackDodgeBurnStrokes = resolveFallbackLayerDodgeBurnStrokesToApply(
          project,
          effectiveLayerDodgeBurn,
          options.activeLayerId,
          options.activeDodgeBurnStroke,
        );
        if (fallbackDodgeBurnStrokes.length > 0) {
          applyDodgeBurnStrokesToImageData(imageData, fallbackDodgeBurnStrokes);
        }
        const fallbackLayerDetailDehaze = resolveFallbackLayerDetailDehazeToApply(
          project,
          effectiveLayerDetailDehaze,
        );
        for (const detailSpec of fallbackLayerDetailDehaze) {
          applyPhotoDetailDehazeToImageData(imageData, detailSpec);
        }
        if (effectiveSemanticPaint) {
          const fallbackSemanticLayers = resolveFallbackLayerSemanticPaintToApply(
            project,
            effectiveSemanticPaint,
          );
          for (const layerMap of fallbackSemanticLayers) {
            applySemanticPaintToImageData(imageData, effectiveSemanticPaint.palette, layerMap, {
              preserveLineArt: effectiveSemanticPaint.preserveLineArt,
              lineThreshold: effectiveSemanticPaint.lineThreshold,
            });
          }
        }
        if (hasMagicWand && effectiveMagicWand) {
          applyMagicWandToImageData(imageData, effectiveMagicWand);
        }
        const fallbackLayerLiquify = resolveFallbackLayerLiquifyToApply(
          project,
          effectiveLayerLiquify,
          options.activeLayerId,
        );
        for (const liquifyConfig of fallbackLayerLiquify) {
          applyLiquifyWarpToImageData(imageData, liquifyConfig);
        }
        const fallbackLayerPerspectiveWarp = resolveFallbackLayerPerspectiveWarpToApply(
          project,
          effectiveLayerPerspectiveWarp,
          options.activeLayerId,
        );
        for (const warpConfig of fallbackLayerPerspectiveWarp) {
          applyPerspectiveWarpToImageData(imageData, warpConfig);
        }
        const fallbackLayerPenCutout = resolveFallbackLayerPenCutoutToApply(
          project,
          effectiveLayerPenCutout,
          options.activeLayerId,
        );
        for (const cutoutConfig of fallbackLayerPenCutout) {
          applyPenCutoutToImageData(imageData, cutoutConfig);
        }
        const fallbackLayerGradientPattern = resolveFallbackLayerGradientPatternToApply(
          project,
          effectiveLayerGradientPattern,
          options.activeLayerId,
        );
        for (const gradPatConfig of fallbackLayerGradientPattern) {
          applyGradientPatternToImageData(imageData, gradPatConfig);
        }
        const fallbackLayerStyles = resolveFallbackLayerStylesToApply(
          project,
          effectiveLayerStyles,
          options.activeLayerId,
        );
        for (const styleConfig of fallbackLayerStyles) {
          applyLayerStylesToImageData(imageData, styleConfig);
        }
        const fallbackLayerBlendIf = resolveFallbackLayerBlendIfToApply(
          project,
          effectiveLayerBlendIf,
          options.activeLayerId,
        );
        if (fallbackLayerBlendIf.length > 0) {
          const fallbackUnderlying = createSolidRgbaBuffer(
            imageData.width,
            imageData.height,
            project.canvas.backgroundHex || "#141518",
          );
          for (const blendIfConfig of fallbackLayerBlendIf) {
            applyBlendIfToImageData(imageData, fallbackUnderlying, blendIfConfig);
          }
        }
        let hist = applyToneCurveToImageData(imageData, options.toneCurve);
        if (hasLevelsOrHsl) {
          hist = applyLevelsAndHslToImageData(imageData, options.levels, options.hslMixer);
        }
        if (hasColorMatchGrading && effectiveColorMatchWipe) {
          hist = applyColorMatchToImageData(imageData, effectiveColorMatchWipe);
        }
        if (effectiveActiveLut && effectiveLutIntensity > 0) {
          hist = applyLutToImageData(imageData, effectiveActiveLut, effectiveLutIntensity);
        }
        if (hasSmartFilters && effectiveSmartFilters) {
          hist = applySmartFiltersToImageData(imageData, effectiveSmartFilters);
        }
        if (beforeWipeSnapshot && effectiveColorMatchWipe) {
          hist = applySplitScreenWipeToImageData(
            imageData,
            beforeWipeSnapshot,
            effectiveColorMatchWipe,
          );
        }
        if (hasLensPerspective && effectiveLensPerspective) {
          hist = applyLensPerspectiveToImageData(imageData, effectiveLensPerspective);
        }
        if (hasCropStraighten && effectiveCropStraighten) {
          const cropped = applyCropStraightenToRgbaBuffer(
            imageData.data,
            imageData.width,
            imageData.height,
            effectiveCropStraighten,
          );
          commitCroppedRgbaToCanvas(canvas, ctx, imageData, cropped);
          return computeHistogramFromRgba(cropped.data, cropped.width, cropped.height);
        }
        if (hasOnionSkinToComposite && effectiveOnionSkin) {
          const composed =
            options.includeOnionSkinOverlay === true
              ? renderOnionSkinPreviewFrame(imageData, effectiveOnionSkin, {
                  includeOnionSkin: true,
                  activeStroke: options.activeOnionSkinStroke ?? null,
                })
              : exportOnionSkinFramePixels(
                  imageData,
                  effectiveOnionSkin,
                  options.onionSkinFrameIndex ?? effectiveOnionSkin.currentFrameIndex,
                );
          imageData.data.set(composed.data);
          hist = computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
        }
        ctx.putImageData(imageData, 0, 0);
        return hist;
      } catch {
        // Cross-origin tainted canvas fallback on strict WebKit builds: keep drawn image intact.
        return null;
      }
    }
    return null;
  }

  const visibleLayers = project.layers.filter((layer) => layer.visible);
  const magicWandTargetLayerId: string | null = hasMagicWand
    ? options.activeLayerId && visibleLayers.some((layer) => layer.id === options.activeLayerId)
      ? options.activeLayerId
      : (visibleLayers[visibleLayers.length - 1]?.id ?? null)
    : null;
  const keepTransparentBackground =
    (hasMagicWand && visibleLayers.length <= 1) ||
    effectiveCanvasExtensionFill?.mode === "transparent";

  if (!keepTransparentBackground) {
    if (effectiveCanvasExtensionFill?.mode === "blur_fit") {
      const primaryImage =
        visibleLayers
          .map((layer) => (layer.sourcePath ? (loadedImages.get(layer.sourcePath) ?? null) : null))
          .find((img) => Boolean(img?.complete && img.naturalWidth > 0)) ?? null;
      drawBlurFitCanvasBackdrop(
        ctx,
        w,
        h,
        docW,
        effectiveCanvasExtensionFill.blurRadiusPx,
        primaryImage,
      );
    } else {
      ctx.fillStyle =
        visibleLayers.length === 0 && hasOnionSkinToComposite
          ? "#FFFFFF"
          : project.canvas.backgroundHex || "#141518";
      ctx.fillRect(0, 0, w, h);
    }
  }

  const retouchTargetLayerId: string | null =
    options.activeLayerId && visibleLayers.some((layer) => layer.id === options.activeLayerId)
      ? options.activeLayerId
      : (visibleLayers[visibleLayers.length - 1]?.id ?? null);
  let appliedPerLayerStylesOffscreen = false;
  let appliedPerLayerLiquifyOffscreen = false;
  let appliedPerLayerPerspectiveWarpOffscreen = false;
  let appliedPerLayerPenCutoutOffscreen = false;
  let appliedPerLayerGroundReflectionOffscreen = false;
  let appliedPerLayerBlendIfOffscreen = false;
  let appliedPerLayerGradientPatternOffscreen = false;
  let appliedPerLayerRetouchHealOffscreen = false;
  let appliedPerLayerDodgeBurnOffscreen = false;
  let appliedPerLayerDetailDehazeOffscreen = false;
  let appliedPerLayerSemanticPaintOffscreen = false;
  let appliedMagicWandOffscreen = false;
  for (const layer of project.layers) {
    if (!layer.visible) continue;
    const styleConfig = !options.bypassAdjustment ? effectiveLayerStyles[layer.id] : undefined;
    const layerHasActiveStyles = Boolean(styleConfig && hasActiveLayerStyles(styleConfig));
    const liquifyConfig = !options.bypassAdjustment ? effectiveLayerLiquify[layer.id] : undefined;
    const layerHasActiveLiquify = Boolean(liquifyConfig && hasActiveLiquify(liquifyConfig));
    const perspectiveWarpConfig = !options.bypassAdjustment
      ? effectiveLayerPerspectiveWarp[layer.id]
      : undefined;
    const layerHasActivePerspectiveWarp = Boolean(
      perspectiveWarpConfig && hasActivePerspectiveWarp(perspectiveWarpConfig),
    );
    const penCutoutConfig = !options.bypassAdjustment
      ? effectiveLayerPenCutout[layer.id]
      : undefined;
    const layerHasActivePenCutout = Boolean(penCutoutConfig && hasActivePenCutout(penCutoutConfig));
    const groundReflectionConfig = !options.bypassAdjustment
      ? effectiveLayerGroundReflection[layer.id]
      : undefined;
    const layerHasActiveGroundReflection = Boolean(
      groundReflectionConfig && hasActiveGroundReflection(groundReflectionConfig),
    );
    const blendIfConfig = !options.bypassAdjustment ? effectiveLayerBlendIf[layer.id] : undefined;
    const layerHasActiveBlendIf = Boolean(blendIfConfig && hasActiveBlendIf(blendIfConfig));
    const gradPatConfig = !options.bypassAdjustment
      ? effectiveLayerGradientPattern[layer.id]
      : undefined;
    const textWarpTelopConfig = !options.bypassAdjustment
      ? effectiveLayerTextWarpTelop[layer.id]
      : undefined;
    const layerRetouchStrokes = !options.bypassAdjustment
      ? collectLayerRetouchStrokes(
          effectiveLayerRetouchHeal[layer.id],
          layer.id === retouchTargetLayerId ? options.activeRetouchHealStroke : null,
        )
      : [];
    const layerHasActiveRetouchHeal = layerRetouchStrokes.length > 0;
    const layerDodgeBurnStrokes = !options.bypassAdjustment
      ? collectLayerDodgeBurnStrokes(
          effectiveLayerDodgeBurn[layer.id],
          layer.id === retouchTargetLayerId ? options.activeDodgeBurnStroke : null,
        )
      : [];
    const layerHasActiveDodgeBurn = layerDodgeBurnStrokes.length > 0;
    const detailDehazeSpec = !options.bypassAdjustment
      ? effectiveLayerDetailDehaze[layer.id]
      : undefined;
    const layerHasActiveDetailDehaze = Boolean(
      detailDehazeSpec && hasActivePhotoDetailDehaze(detailDehazeSpec),
    );
    const semanticPaintLayerMap = !options.bypassAdjustment
      ? effectiveSemanticPaint?.layers[layer.id]
      : undefined;
    const layerHasActiveSemanticPaint = Boolean(
      effectiveSemanticPaint &&
        semanticPaintLayerMap &&
        hasActiveSemanticPaintForLayer(semanticPaintLayerMap),
    );
    const layerHasActiveGradientPattern = Boolean(
      gradPatConfig && hasActiveGradientPattern(gradPatConfig),
    );
    const layerHasMagicWand = Boolean(
      hasMagicWand && effectiveMagicWand && layer.id === magicWandTargetLayerId,
    );
    const layerMaskOption =
      options.layerMaskOptions?.[layer.id] ?? DEFAULT_LAYER_MASK_DISPLAY_STATE;
    const layerMaskStrokes = !options.bypassAdjustment
      ? collectLayerMaskStrokes(
          options.strokes,
          options.activeStroke,
          layer.id,
          options.activeLayerId,
        )
      : [];
    const layerSelectionMask = !options.bypassAdjustment
      ? (effectiveLayerSelectionMasks[layer.id] ?? null)
      : null;
    const layerHasActiveSelectionMask = Boolean(layerSelectionMask) && !layerMaskOption.disabled;
    const layerHasActiveLayerMask = layerMaskStrokes.length > 0 && !layerMaskOption.disabled;
    if (
      layerHasActiveStyles ||
      layerHasActiveLiquify ||
      layerHasActivePerspectiveWarp ||
      layerHasActivePenCutout ||
      layerHasActiveGroundReflection ||
      layerHasMagicWand ||
      layerHasActiveBlendIf ||
      layerHasActiveGradientPattern ||
      layerHasActiveRetouchHeal ||
      layerHasActiveDodgeBurn ||
      layerHasActiveDetailDehaze ||
      layerHasActiveSemanticPaint ||
      layerHasActiveLayerMask ||
      layerHasActiveSelectionMask
    ) {
      const offscreen = createOffscreenStyleCanvas(w, h, options.createOffscreenCanvas);
      if (offscreen) {
        renderLayerWithEffects(
          offscreen.ctx,
          { ...layer, opacity: 1, blendMode: "normal" },
          w,
          h,
          docW,
          docH,
          loadedImages,
          textWarpTelopConfig,
          options.createOffscreenCanvas,
        );
        try {
          const layerImageData = offscreen.ctx.getImageData(0, 0, w, h);
          if (layerHasActiveSemanticPaint && effectiveSemanticPaint && semanticPaintLayerMap) {
            applySemanticPaintToImageData(
              layerImageData,
              effectiveSemanticPaint.palette,
              semanticPaintLayerMap,
              {
                preserveLineArt: effectiveSemanticPaint.preserveLineArt,
                lineThreshold: effectiveSemanticPaint.lineThreshold,
              },
            );
          }
          if (layerHasActiveRetouchHeal) {
            applyRetouchStrokesToImageData(layerImageData, layerRetouchStrokes);
          }
          if (layerHasActiveDodgeBurn) {
            applyDodgeBurnStrokesToImageData(layerImageData, layerDodgeBurnStrokes);
          }
          if (layerHasActiveDetailDehaze && detailDehazeSpec) {
            applyPhotoDetailDehazeToImageData(layerImageData, detailDehazeSpec);
          }
          if (layerHasActiveLiquify && liquifyConfig) {
            const warped = applyLiquifyWarpToRgba(layerImageData.data, w, h, liquifyConfig);
            if (warped !== layerImageData.data) {
              layerImageData.data.set(warped);
            }
          }
          if (layerHasActivePerspectiveWarp && perspectiveWarpConfig) {
            applyPerspectiveWarpToImageData(layerImageData, perspectiveWarpConfig);
          }
          if (layerHasMagicWand && effectiveMagicWand) {
            const masked = applyRefinedMaskToRgbaBuffer(
              layerImageData.data,
              w,
              h,
              effectiveMagicWand,
            );
            layerImageData.data.set(masked);
          }
          if (layerHasActivePenCutout && penCutoutConfig) {
            applyPenCutoutToImageData(layerImageData, penCutoutConfig);
          }
          if (layerHasActiveLayerMask) {
            const maskedLayer = applyLayerMaskStrokesToRgbaBuffer(
              layerImageData.data,
              w,
              h,
              docW,
              docH,
              layerMaskStrokes,
              layerMaskOption,
            );
            layerImageData.data.set(maskedLayer);
          }
          if (layerHasActiveSelectionMask && layerSelectionMask) {
            const selectionMasked = applySavedSelectionMaskToRgba(
              layerImageData.data,
              w,
              h,
              layerSelectionMask.alphaMask,
              layerSelectionMask.width,
              layerSelectionMask.height,
            );
            layerImageData.data.set(selectionMasked);
          }
          if (layerHasActiveGradientPattern && gradPatConfig) {
            const overlaid = applyGradientPatternToRgbaBuffer(
              layerImageData.data,
              w,
              h,
              gradPatConfig,
            );
            if (overlaid !== layerImageData.data) {
              layerImageData.data.set(overlaid);
            }
          }
          if (layerHasActiveStyles && styleConfig) {
            const styled = applyLayerStylesToRgbaBuffer(layerImageData.data, w, h, styleConfig);
            layerImageData.data.set(styled);
          }
          if (layerHasActiveGroundReflection && groundReflectionConfig) {
            const grounded = applyGroundShadowAndReflectionToImageData(
              layerImageData,
              groundReflectionConfig,
            );
            if (grounded.data !== layerImageData.data) {
              layerImageData.data.set(grounded.data);
            }
          }
          if (layerHasActiveBlendIf && blendIfConfig) {
            const underlyingData = ctx.getImageData(0, 0, w, h);
            const blended = applyBlendIfToRgba(
              layerImageData.data,
              underlyingData.data,
              w,
              h,
              blendIfConfig,
            );
            if (blended !== layerImageData.data) {
              layerImageData.data.set(blended);
            }
          }
          offscreen.ctx.putImageData(layerImageData, 0, 0);
          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity ?? 1));
          ctx.globalCompositeOperation = mapBlendMode(layer.blendMode);
          ctx.drawImage(offscreen.canvas, 0, 0);
          ctx.restore();
          if (layerHasMagicWand) {
            appliedMagicWandOffscreen = true;
          }
          if (layerHasActiveLiquify) {
            appliedPerLayerLiquifyOffscreen = true;
          }
          if (layerHasActivePerspectiveWarp) {
            appliedPerLayerPerspectiveWarpOffscreen = true;
          }
          if (layerHasActivePenCutout) {
            appliedPerLayerPenCutoutOffscreen = true;
          }
          if (layerHasActiveGroundReflection) {
            appliedPerLayerGroundReflectionOffscreen = true;
          }
          if (layerHasActiveGradientPattern) {
            appliedPerLayerGradientPatternOffscreen = true;
          }
          if (layerHasActiveStyles) {
            appliedPerLayerStylesOffscreen = true;
          }
          if (layerHasActiveBlendIf) {
            appliedPerLayerBlendIfOffscreen = true;
          }
          if (layerHasActiveSemanticPaint && effectiveSemanticPaint && semanticPaintLayerMap) {
            applySemanticPaintToImageData(
              layerImageData,
              effectiveSemanticPaint.palette,
              semanticPaintLayerMap,
              {
                preserveLineArt: effectiveSemanticPaint.preserveLineArt,
                lineThreshold: effectiveSemanticPaint.lineThreshold,
              },
            );
          }
          if (layerHasActiveRetouchHeal) {
            appliedPerLayerRetouchHealOffscreen = true;
          }
          if (layerHasActiveDodgeBurn) {
            appliedPerLayerDodgeBurnOffscreen = true;
          }
          if (layerHasActiveDetailDehaze) {
            appliedPerLayerDetailDehazeOffscreen = true;
          }
          if (layerHasActiveSemanticPaint) {
            appliedPerLayerSemanticPaintOffscreen = true;
          }
          continue;
        } catch {
          // Fallback to direct layer draw if offscreen pixel read is restricted.
        }
      }
    }
    renderLayerWithEffects(
      ctx,
      layer,
      w,
      h,
      docW,
      docH,
      loadedImages,
      textWarpTelopConfig,
      options.createOffscreenCanvas,
    );
  }

  if (hasRetouchOps && !options.bypassAdjustment) {
    const retouchData = ctx.getImageData(0, 0, w, h);
    applySpotHealingToImageData(retouchData, effectiveHealingPatches, docW, docH);
    applyCloneStampToImageData(retouchData, effectiveCloneStrokes, docW, docH);
    ctx.putImageData(retouchData, 0, 0);
  }

  for (const stroke of options.strokes) {
    if (stroke.mode === "brush") {
      drawBrushStroke(ctx, stroke, scaleX, scaleY);
    }
  }
  if (options.activeStroke && options.activeStroke.mode === "brush") {
    drawBrushStroke(ctx, options.activeStroke, scaleX, scaleY);
  }

  const imageData = ctx.getImageData(0, 0, w, h);
  const beforeWipeSnapshot = hasSplitScreenWipe ? new Uint8ClampedArray(imageData.data) : null;
  if (!options.bypassAdjustment && !appliedPerLayerRetouchHealOffscreen) {
    const fallbackRetouchStrokes = resolveFallbackLayerRetouchStrokesToApply(
      project,
      effectiveLayerRetouchHeal,
      options.activeLayerId,
      options.activeRetouchHealStroke,
    );
    if (fallbackRetouchStrokes.length > 0) {
      applyRetouchStrokesToImageData(imageData, fallbackRetouchStrokes);
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerDodgeBurnOffscreen) {
    const fallbackDodgeBurnStrokes = resolveFallbackLayerDodgeBurnStrokesToApply(
      project,
      effectiveLayerDodgeBurn,
      options.activeLayerId,
      options.activeDodgeBurnStroke,
    );
    if (fallbackDodgeBurnStrokes.length > 0) {
      applyDodgeBurnStrokesToImageData(imageData, fallbackDodgeBurnStrokes);
    }
  }
  if (
    !options.bypassAdjustment &&
    !appliedPerLayerSemanticPaintOffscreen &&
    effectiveSemanticPaint
  ) {
    const fallbackSemanticLayers = resolveFallbackLayerSemanticPaintToApply(
      project,
      effectiveSemanticPaint,
    );
    for (const layerMap of fallbackSemanticLayers) {
      applySemanticPaintToImageData(imageData, effectiveSemanticPaint.palette, layerMap, {
        preserveLineArt: effectiveSemanticPaint.preserveLineArt,
        lineThreshold: effectiveSemanticPaint.lineThreshold,
      });
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerDetailDehazeOffscreen) {
    const fallbackLayerDetailDehaze = resolveFallbackLayerDetailDehazeToApply(
      project,
      effectiveLayerDetailDehaze,
    );
    for (const detailSpec of fallbackLayerDetailDehaze) {
      applyPhotoDetailDehazeToImageData(imageData, detailSpec);
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerLiquifyOffscreen) {
    const fallbackLayerLiquify = resolveFallbackLayerLiquifyToApply(
      project,
      effectiveLayerLiquify,
      options.activeLayerId,
    );
    for (const liquifyConfig of fallbackLayerLiquify) {
      applyLiquifyWarpToImageData(imageData, liquifyConfig);
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerPerspectiveWarpOffscreen) {
    const fallbackLayerPerspectiveWarp = resolveFallbackLayerPerspectiveWarpToApply(
      project,
      effectiveLayerPerspectiveWarp,
      options.activeLayerId,
    );
    for (const warpConfig of fallbackLayerPerspectiveWarp) {
      applyPerspectiveWarpToImageData(imageData, warpConfig);
    }
  }
  if (hasMagicWand && effectiveMagicWand && !appliedMagicWandOffscreen) {
    applyMagicWandToImageData(imageData, effectiveMagicWand);
  }
  if (!options.bypassAdjustment && !appliedPerLayerPenCutoutOffscreen) {
    const fallbackLayerPenCutout = resolveFallbackLayerPenCutoutToApply(
      project,
      effectiveLayerPenCutout,
      options.activeLayerId,
    );
    for (const cutoutConfig of fallbackLayerPenCutout) {
      applyPenCutoutToImageData(imageData, cutoutConfig);
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerGradientPatternOffscreen) {
    const fallbackLayerGradientPattern = resolveFallbackLayerGradientPatternToApply(
      project,
      effectiveLayerGradientPattern,
      options.activeLayerId,
    );
    for (const gradPatConfig of fallbackLayerGradientPattern) {
      applyGradientPatternToImageData(imageData, gradPatConfig);
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerStylesOffscreen) {
    const fallbackLayerStyles = resolveFallbackLayerStylesToApply(
      project,
      effectiveLayerStyles,
      options.activeLayerId,
    );
    for (const styleConfig of fallbackLayerStyles) {
      applyLayerStylesToImageData(imageData, styleConfig);
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerGroundReflectionOffscreen) {
    const fallbackLayerGroundReflection = resolveFallbackLayerGroundReflectionToApply(
      project,
      effectiveLayerGroundReflection,
      options.activeLayerId,
    );
    for (const groundReflectionConfig of fallbackLayerGroundReflection) {
      const grounded = applyGroundShadowAndReflectionToImageData(imageData, groundReflectionConfig);
      if (grounded.data !== imageData.data) {
        imageData.data.set(grounded.data);
      }
    }
  }
  if (!options.bypassAdjustment && !appliedPerLayerBlendIfOffscreen) {
    const fallbackLayerBlendIf = resolveFallbackLayerBlendIfToApply(
      project,
      effectiveLayerBlendIf,
      options.activeLayerId,
    );
    if (fallbackLayerBlendIf.length > 0) {
      const fallbackUnderlying = createSolidRgbaBuffer(
        imageData.width,
        imageData.height,
        project.canvas.backgroundHex || "#141518",
      );
      for (const blendIfConfig of fallbackLayerBlendIf) {
        applyBlendIfToImageData(imageData, fallbackUnderlying, blendIfConfig);
      }
    }
  }
  const activeAdj = options.bypassAdjustment
    ? {
        exposure: 0,
        contrast: 0,
        highlights: 0,
        shadows: 0,
        saturation: 0,
        temperature: 0,
        tint: 0,
        sharpness: 0,
        vignette: 0,
      }
    : project.masterAdjustment;

  const baseHist = applyColorGradeToImageData(imageData, activeAdj);
  let finalHist = options.bypassAdjustment
    ? baseHist
    : applyToneCurveToImageData(imageData, options.toneCurve);
  if (!options.bypassAdjustment && hasLevelsOrHsl) {
    finalHist = applyLevelsAndHslToImageData(imageData, options.levels, options.hslMixer);
  }
  if (hasColorMatchGrading && effectiveColorMatchWipe) {
    finalHist = applyColorMatchToImageData(imageData, effectiveColorMatchWipe);
  }
  if (!options.bypassAdjustment && effectiveActiveLut && effectiveLutIntensity > 0) {
    finalHist = applyLutToImageData(imageData, effectiveActiveLut, effectiveLutIntensity);
  }
  if (!options.bypassAdjustment && hasSmartFilters && effectiveSmartFilters) {
    finalHist = applySmartFiltersToImageData(imageData, effectiveSmartFilters);
  }
  if (beforeWipeSnapshot && effectiveColorMatchWipe) {
    finalHist = applySplitScreenWipeToImageData(
      imageData,
      beforeWipeSnapshot,
      effectiveColorMatchWipe,
    );
  }
  if (hasLensPerspective && effectiveLensPerspective) {
    finalHist = applyLensPerspectiveToImageData(imageData, effectiveLensPerspective);
  }
  if (!options.bypassAdjustment && options.layerMaskOptions) {
    for (const layer of project.layers) {
      if (!layer.visible) continue;
      const opt = options.layerMaskOptions[layer.id];
      if (!opt?.overlayRubylith) continue;
      const maskStrokes = collectLayerMaskStrokes(
        options.strokes,
        options.activeStroke,
        layer.id,
        options.activeLayerId,
      );
      if (maskStrokes.length === 0) continue;
      const maskAlpha = computeLayerMaskAlphaBuffer(
        imageData.width,
        imageData.height,
        docW,
        docH,
        maskStrokes,
        opt,
      );
      const overlaid = applyLayerMaskRubylithOverlayToRgbaBuffer(
        imageData.data,
        imageData.width,
        imageData.height,
        maskAlpha,
        opt,
      );
      imageData.data.set(overlaid);
    }
  }
  if (hasCropStraighten && effectiveCropStraighten) {
    const cropped = applyCropStraightenToRgbaBuffer(
      imageData.data,
      imageData.width,
      imageData.height,
      effectiveCropStraighten,
    );
    commitCroppedRgbaToCanvas(canvas, ctx, imageData, cropped);
    return computeHistogramFromRgba(cropped.data, cropped.width, cropped.height);
  }
  if (hasOnionSkinToComposite && effectiveOnionSkin) {
    const composed =
      options.includeOnionSkinOverlay === true
        ? renderOnionSkinPreviewFrame(imageData, effectiveOnionSkin, {
            includeOnionSkin: true,
            activeStroke: options.activeOnionSkinStroke ?? null,
          })
        : exportOnionSkinFramePixels(
            imageData,
            effectiveOnionSkin,
            options.onionSkinFrameIndex ?? effectiveOnionSkin.currentFrameIndex,
          );
    imageData.data.set(composed.data);
    finalHist = computeHistogramFromRgba(imageData.data, imageData.width, imageData.height);
  }

  ctx.putImageData(imageData, 0, 0);
  return finalHist;
}

export interface CaptureMagicWandPreviewOptions {
  activeLayerId?: string | null;
  isTauriMode?: boolean;
  tauriPreviewImage?: HTMLImageElement | null;
  maxDimension?: number;
  createCanvas?: (width: number, height: number) => HTMLCanvasElement | null;
}

/**
 * Renders a compact, aspect-preserving unmasked RGBA sample buffer of the active
 * Photo project layers so MagicWandRefinePanel previews real photo pixels instead
 * of a static fallback graphic.
 */
export function captureMagicWandPreviewSample(
  project: ProjectSnapshotDto_Serialize,
  loadedImages: Map<string, HTMLImageElement>,
  options: CaptureMagicWandPreviewOptions = {},
): MagicWandPreviewSample | null {
  const visibleLayers = project.layers.filter((layer) => layer.visible);
  if (visibleLayers.length === 0) {
    return null;
  }

  const hasLocalBrowserImage = project.layers.some((layer) =>
    Boolean(layer.sourcePath && loadedImages.has(layer.sourcePath)),
  );
  if (options.isTauriMode && !hasLocalBrowserImage) {
    const previewImg = options.tauriPreviewImage;
    if (!previewImg?.complete || previewImg.naturalWidth <= 0) {
      return null;
    }
  }

  const maxDim = Math.max(16, Math.min(256, Math.round(options.maxDimension ?? 128)));
  const docW = Math.max(1, project.canvas.width);
  const docH = Math.max(1, project.canvas.height);
  const aspect = docW / docH;
  const width = Math.max(16, aspect >= 1 ? maxDim : Math.round(maxDim * aspect));
  const height = Math.max(16, aspect >= 1 ? Math.round(maxDim / aspect) : maxDim);

  const canvas = options.createCanvas
    ? options.createCanvas(width, height)
    : typeof document !== "undefined"
      ? Object.assign(document.createElement("canvas"), { width, height })
      : null;
  if (!canvas) {
    return null;
  }
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return null;
  }

  renderPhotoProToCanvas(canvas, project, loadedImages, {
    bypassAdjustment: false,
    toneCurve: createDefaultToneCurve(),
    levels: null,
    hslMixer: null,
    magicWand: null,
    layerStyles: null,
    layerSelectionMasks: null,
    layerLiquify: null,
    layerPerspectiveWarp: null,
    layerPenCutout: null,
    layerGroundReflection: null,
    layerBlendIf: null,
    layerGradientPattern: null,
    layerTextWarpTelop: null,
    layerRetouchHeal: null,
    layerDodgeBurn: null,
    layerDetailDehaze: null,
    colorMatchWipe: null,
    lensPerspective: null,
    cropStraighten: null,
    activeLayerId: options.activeLayerId,
    strokes: [],
    healingPatches: [],
    cloneStrokes: [],
    isTauriMode: options.isTauriMode,
    tauriPreviewImage: options.tauriPreviewImage,
  });

  try {
    const imageData = ctx.getImageData(0, 0, width, height);
    return {
      projectId: project.id,
      layerId: options.activeLayerId ?? visibleLayers[visibleLayers.length - 1]?.id ?? null,
      width,
      height,
      rgba: new Uint8ClampedArray(imageData.data),
    };
  } catch {
    return null;
  }
}
