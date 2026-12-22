import { DEFAULT_CLIP_TRANSFORM } from "../../app/studioTypes";
import type {
  ClipTransformDto,
  SubtitleCueDto,
  SubtitlePositionDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import { evaluateKeyframeSeries, normalizeKeyframesForProperty } from "./keyframeCurveMath";
import { computeSubtitleOverlayLayout } from "./subtitleLayoutParity";

export const MIN_CLIP_ZOOM = 0.1;
export const MAX_CLIP_ZOOM = 5.0;
export const MIN_CLIP_PAN = -2.0;
export const MAX_CLIP_PAN = 2.0;
export const DEFAULT_CENTER_SNAP_THRESHOLD = 0.025;
export const ROTATION_SNAP_INCREMENT_DEG = 15;
export const MIN_SUBTITLE_OFFSET_Y = -0.88;
export const MAX_SUBTITLE_OFFSET_Y = 0.88;
export const DEFAULT_SUBTITLE_SNAP_THRESHOLD = 0.025;
export const DEFAULT_HANDLE_MARGIN_PX = 8;
export const DEFAULT_ROTATE_STEM_PX = 24;

export type ClipCornerHandleId = "nw" | "ne" | "sw" | "se";
export type MonitorTransformDragMode = "move" | ClipCornerHandleId | "rotate" | "subtitle";

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface MonitorCanvasRect {
  readonly width: number;
  readonly height: number;
  readonly left?: number;
  readonly top?: number;
}

export interface EvaluatedClipTransform {
  readonly panX: number;
  readonly panY: number;
  readonly zoom: number;
  readonly rotationDeg: number;
  readonly opacity: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly cropWidth: number;
  readonly cropHeight: number;
  readonly isKeyframed: {
    readonly panX: boolean;
    readonly panY: boolean;
    readonly zoom: boolean;
    readonly rotationDeg: boolean;
  };
}

export interface ClipScreenBoundingBox {
  readonly centerX: number;
  readonly centerY: number;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
  readonly rotationDeg: number;
  readonly corners: Readonly<Record<ClipCornerHandleId, Point2D>>;
  readonly visualCorners: Readonly<Record<ClipCornerHandleId, Point2D>>;
  readonly topCenter: Point2D;
  readonly rotateStemAnchor: Point2D;
  readonly rotateHandle: Point2D;
  readonly rotateHandleInside: boolean;
}

export interface MoveDragResult {
  readonly panX: number;
  readonly panY: number;
  readonly snapX: boolean;
  readonly snapY: boolean;
  readonly offsetXPx: number;
  readonly offsetYPx: number;
}

export interface ScaleDragResult {
  readonly zoom: number;
  readonly scalePercent: number;
}

export interface RotateDragResult {
  readonly rotationDeg: number;
  readonly snapped: boolean;
}

export interface SubtitleScreenBox {
  readonly cueId: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly normalizedY: number;
}

export interface SubtitleVerticalDragResult {
  readonly offsetY: number;
  readonly position: SubtitlePositionDto;
  readonly normalizedY: number;
  readonly verticalPercent: number;
  readonly snapCenterY: boolean;
}

export type MonitorTransformHudPayload =
  | {
      readonly kind: "move";
      readonly offsetXPx: number;
      readonly offsetYPx: number;
      readonly snapX: boolean;
      readonly snapY: boolean;
    }
  | {
      readonly kind: "scale";
      readonly scalePercent: number;
    }
  | {
      readonly kind: "rotate";
      readonly rotationDeg: number;
      readonly snapped: boolean;
    }
  | {
      readonly kind: "subtitle";
      readonly verticalPercent: number;
      readonly snapCenterY: boolean;
    }
  | {
      readonly kind: "reset";
    };

export interface ActiveClipDragSession {
  readonly kind: "clip";
  readonly mode: "move" | ClipCornerHandleId | "rotate";
  readonly clipId: string;
  readonly startPointer: Point2D;
  readonly boxCenter: Point2D;
  readonly startTransform: ClipTransformDto;
  readonly currentTransform: ClipTransformDto;
  readonly snapX: boolean;
  readonly snapY: boolean;
  readonly snappedRotation: boolean;
  readonly hudText: string;
  readonly hasMoved: boolean;
}

export interface ActiveSubtitleDragSession {
  readonly kind: "subtitle";
  readonly mode: "subtitle";
  readonly cueId: string;
  readonly startPointer: Point2D;
  readonly startOffsetY: number;
  readonly baseCue: SubtitleCueDto;
  readonly currentCue: SubtitleCueDto;
  readonly snapCenterY: boolean;
  readonly verticalPercent: number;
  readonly hudText: string;
  readonly hasMoved: boolean;
}

export type ActiveMonitorDragSession = ActiveClipDragSession | ActiveSubtitleDragSession;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Computes the exact letterboxed/pillarboxed video canvas rectangle inside
 * `ProgramMonitor`'s stage element when `object-contain` preserves `frameWidth / frameHeight`.
 */
export function computeLetterboxedCanvasRect(
  stageWidth: number,
  stageHeight: number,
  frameWidth: number,
  frameHeight: number,
): MonitorCanvasRect {
  const safeStageW = Math.max(16, Number.isFinite(stageWidth) ? stageWidth : 16);
  const safeStageH = Math.max(16, Number.isFinite(stageHeight) ? stageHeight : 16);
  const safeFrameW = Math.max(1, Number.isFinite(frameWidth) ? frameWidth : 16);
  const safeFrameH = Math.max(1, Number.isFinite(frameHeight) ? frameHeight : 9);

  const stageAspect = safeStageW / safeStageH;
  const frameAspect = safeFrameW / safeFrameH;
  if (stageAspect > frameAspect) {
    const height = roundTo(safeStageH, 2);
    const width = roundTo(height * frameAspect, 2);
    const left = roundTo((safeStageW - width) * 0.5, 2);
    return { left, top: 0, width, height };
  }
  const width = roundTo(safeStageW, 2);
  const height = roundTo(width / frameAspect, 2);
  const top = roundTo((safeStageH - height) * 0.5, 2);
  return { left: 0, top, width, height };
}

export function clampClipZoom(
  zoom: number,
  minZoom = MIN_CLIP_ZOOM,
  maxZoom = MAX_CLIP_ZOOM,
): number {
  if (!Number.isFinite(zoom)) return 1;
  return roundTo(clamp(zoom, minZoom, maxZoom), 3);
}

export function clampClipPan(pan: number, minPan = MIN_CLIP_PAN, maxPan = MAX_CLIP_PAN): number {
  if (!Number.isFinite(pan)) return 0;
  return roundTo(clamp(pan, minPan, maxPan), 4);
}

export function normalizeRotationDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let normalized = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (normalized <= -180) {
    normalized = 180;
  }
  const rounded = roundTo(normalized, 1);
  return Object.is(rounded, -0) ? 0 : rounded;
}

function wrapDeltaAngleDeg(deltaDeg: number): number {
  let wrapped = ((((deltaDeg + 180) % 360) + 360) % 360) - 180;
  if (wrapped <= -180) wrapped += 360;
  return wrapped;
}

export function normalizeBaseClipTransform(transform?: ClipTransformDto | null): ClipTransformDto {
  return {
    cropX: transform?.cropX ?? DEFAULT_CLIP_TRANSFORM.cropX ?? 0,
    cropY: transform?.cropY ?? DEFAULT_CLIP_TRANSFORM.cropY ?? 0,
    cropWidth: transform?.cropWidth ?? DEFAULT_CLIP_TRANSFORM.cropWidth ?? 1,
    cropHeight: transform?.cropHeight ?? DEFAULT_CLIP_TRANSFORM.cropHeight ?? 1,
    zoom: transform?.zoom ?? DEFAULT_CLIP_TRANSFORM.zoom ?? 1,
    panX: transform?.panX ?? DEFAULT_CLIP_TRANSFORM.panX ?? 0,
    panY: transform?.panY ?? DEFAULT_CLIP_TRANSFORM.panY ?? 0,
    rotationDeg: transform?.rotationDeg ?? DEFAULT_CLIP_TRANSFORM.rotationDeg ?? 0,
    opacity: transform?.opacity ?? DEFAULT_CLIP_TRANSFORM.opacity ?? 1,
  };
}

/**
 * Evaluates a clip's effective transform at the given timeline playhead,
 * respecting active transform keyframes (`pan_x`, `pan_y`, `zoom`, `rotation`, etc.)
 * and falling back to the clip's base `transform`.
 */
export function evaluateClipTransformAtPlayhead(
  clip: Pick<TimelineClipDto_Serialize, "startMs" | "transform" | "keyframes">,
  playheadMs: number,
): EvaluatedClipTransform {
  const base = normalizeBaseClipTransform(clip.transform);
  const keyframes = clip.keyframes ?? [];
  const localTimeMs = Math.max(0, playheadMs - clip.startMs);

  const evalProp = (
    property:
      | "pan_x"
      | "pan_y"
      | "zoom"
      | "rotation"
      | "opacity"
      | "crop_x"
      | "crop_y"
      | "crop_width"
      | "crop_height",
    fallback: number,
  ): { value: number; keyframed: boolean } => {
    const nodes = normalizeKeyframesForProperty(keyframes, property);
    if (nodes.length === 0) {
      return { value: fallback, keyframed: false };
    }
    return {
      value: evaluateKeyframeSeries(nodes, localTimeMs, fallback).value,
      keyframed: true,
    };
  };

  const panX = evalProp("pan_x", base.panX ?? 0);
  const panY = evalProp("pan_y", base.panY ?? 0);
  const zoom = evalProp("zoom", base.zoom ?? 1);
  const rotation = evalProp("rotation", base.rotationDeg ?? 0);
  const opacity = evalProp("opacity", base.opacity ?? 1);
  const cropX = evalProp("crop_x", base.cropX ?? 0);
  const cropY = evalProp("crop_y", base.cropY ?? 0);
  const cropWidth = evalProp("crop_width", base.cropWidth ?? 1);
  const cropHeight = evalProp("crop_height", base.cropHeight ?? 1);

  return {
    panX: clampClipPan(panX.value),
    panY: clampClipPan(panY.value),
    zoom: clampClipZoom(zoom.value),
    rotationDeg: normalizeRotationDeg(rotation.value),
    opacity: clamp(opacity.value, 0, 1),
    cropX: clamp(cropX.value, 0, 1),
    cropY: clamp(cropY.value, 0, 1),
    cropWidth: clamp(cropWidth.value, 0.01, 1),
    cropHeight: clamp(cropHeight.value, 0.01, 1),
    isKeyframed: {
      panX: panX.keyframed,
      panY: panY.keyframed,
      zoom: zoom.keyframed,
      rotationDeg: rotation.keyframed,
    },
  };
}

function rotatePointAround(point: Point2D, center: Point2D, rad: number): Point2D {
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: roundTo(center.x + dx * cos - dy * sin, 2),
    y: roundTo(center.y + dx * sin + dy * cos, 2),
  };
}

function clipSegmentToRect(
  a: Point2D,
  b: Point2D,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): readonly [Point2D, Point2D] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;

  const checks: readonly [number, number][] = [
    [-dx, a.x - minX],
    [dx, maxX - a.x],
    [-dy, a.y - minY],
    [dy, maxY - a.y],
  ];

  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return null;
      continue;
    }
    const ratio = q / p;
    if (p < 0) {
      if (ratio > t1) return null;
      if (ratio > t0) t0 = ratio;
    } else {
      if (ratio < t0) return null;
      if (ratio < t1) t1 = ratio;
    }
  }

  return [
    { x: roundTo(a.x + t0 * dx, 2), y: roundTo(a.y + t0 * dy, 2) },
    { x: roundTo(a.x + t1 * dx, 2), y: roundTo(a.y + t1 * dy, 2) },
  ];
}

/**
 * Computes the screen-space bounding box and handle coordinates of the selected
 * visual clip inside `ProgramMonitor`'s rendered canvas rectangle.
 *
 * The 4 rotated corner vertices (`corners` and `visualCorners`) are kept strictly rigid
 * (exact 90° inner angles at every pan, scale, and rotation) so the bounding polygon never
 * warps into a trapezoid or kite near the monitor boundary; overflow is clipped naturally
 * by the SVG viewport.
 */
export function computeClipScreenBoundingBox(
  canvasRect: MonitorCanvasRect,
  transform: Pick<EvaluatedClipTransform, "panX" | "panY" | "zoom" | "rotationDeg">,
  options?: {
    readonly handleMarginPx?: number;
    readonly rotateStemPx?: number;
  },
): ClipScreenBoundingBox {
  const rectLeft = canvasRect.left ?? 0;
  const rectTop = canvasRect.top ?? 0;
  const rectW = Math.max(16, canvasRect.width);
  const rectH = Math.max(16, canvasRect.height);
  const stageRight = rectLeft * 2 + rectW;
  const stageBottom = rectTop * 2 + rectH;
  const zoom = clampClipZoom(transform.zoom);
  const rotationDeg = normalizeRotationDeg(transform.rotationDeg);
  const rad = (rotationDeg * Math.PI) / 180;

  const width = roundTo(rectW * zoom, 2);
  const height = roundTo(rectH * zoom, 2);
  const centerX = roundTo(rectLeft + rectW * 0.5 + transform.panX * rectW, 2);
  const centerY = roundTo(rectTop + rectH * 0.5 + transform.panY * rectH, 2);
  const left = roundTo(centerX - width * 0.5, 2);
  const top = roundTo(centerY - height * 0.5, 2);
  const center: Point2D = { x: centerX, y: centerY };

  const halfW = width * 0.5;
  const halfH = height * 0.5;
  const corners: Record<ClipCornerHandleId, Point2D> = {
    nw: rotatePointAround({ x: centerX - halfW, y: centerY - halfH }, center, rad),
    ne: rotatePointAround({ x: centerX + halfW, y: centerY - halfH }, center, rad),
    sw: rotatePointAround({ x: centerX - halfW, y: centerY + halfH }, center, rad),
    se: rotatePointAround({ x: centerX + halfW, y: centerY + halfH }, center, rad),
  };

  // Never clamp individual corners independently; keep the bounding rectangle strictly rigid.
  const visualCorners: Record<ClipCornerHandleId, Point2D> = {
    nw: corners.nw,
    ne: corners.ne,
    sw: corners.sw,
    se: corners.se,
  };

  const topCenter = rotatePointAround({ x: centerX, y: centerY - halfH }, center, rad);

  const stemPx = Math.max(14, options?.rotateStemPx ?? DEFAULT_ROTATE_STEM_PX);
  // Outward normal from top edge in rotated screen coordinates: (sin(rad), -cos(rad))
  const outNormalX = Math.sin(rad);
  const outNormalY = -Math.cos(rad);
  const outwardHandle: Point2D = {
    x: roundTo(topCenter.x + outNormalX * stemPx, 2),
    y: roundTo(topCenter.y + outNormalY * stemPx, 2),
  };

  const safePad = Math.max(12, options?.handleMarginPx ?? DEFAULT_HANDLE_MARGIN_PX + 6);
  const clampToStage = (pt: Point2D): Point2D => ({
    x: roundTo(clamp(pt.x, safePad, Math.max(safePad, stageRight - safePad)), 2),
    y: roundTo(clamp(pt.y, safePad, Math.max(safePad, stageBottom - safePad)), 2),
  });

  const topCenterInsideStage =
    topCenter.x >= 0 && topCenter.x <= stageRight && topCenter.y >= 0 && topCenter.y <= stageBottom;
  const outwardFitsInsideStage =
    topCenterInsideStage &&
    outwardHandle.x >= safePad &&
    outwardHandle.x <= stageRight - safePad &&
    outwardHandle.y >= safePad &&
    outwardHandle.y <= stageBottom - safePad;

  const rotateHandleInside = !outwardFitsInsideStage;
  let rotateStemAnchor: Point2D;
  let rotateHandle: Point2D;

  if (outwardFitsInsideStage) {
    rotateStemAnchor = topCenter;
    rotateHandle = outwardHandle;
  } else if (topCenterInsideStage) {
    rotateStemAnchor = topCenter;
    rotateHandle = clampToStage({
      x: topCenter.x - outNormalX * stemPx,
      y: topCenter.y - outNormalY * stemPx,
    });
  } else {
    const visibleTopEdge = clipSegmentToRect(corners.nw, corners.ne, 0, 0, stageRight, stageBottom);
    if (visibleTopEdge) {
      rotateStemAnchor = {
        x: roundTo((visibleTopEdge[0].x + visibleTopEdge[1].x) * 0.5, 2),
        y: roundTo((visibleTopEdge[0].y + visibleTopEdge[1].y) * 0.5, 2),
      };
      rotateHandle = clampToStage({
        x: rotateStemAnchor.x - outNormalX * stemPx,
        y: rotateStemAnchor.y - outNormalY * stemPx,
      });
    } else {
      rotateStemAnchor = clampToStage(center);
      rotateHandle = clampToStage({
        x: rotateStemAnchor.x + outNormalX * stemPx,
        y: rotateStemAnchor.y + outNormalY * stemPx,
      });
    }
  }

  return {
    centerX,
    centerY,
    width,
    height,
    left,
    top,
    rotationDeg,
    corners,
    visualCorners,
    topCenter,
    rotateStemAnchor,
    rotateHandle,
    rotateHandleInside,
  };
}

/**
 * Converts pointer drag delta `(deltaXPx, deltaYPx)` on the clip body into updated
 * normalized `(panX, panY)` with magnetic center snapping and guide flags.
 */
export function computeBodyMoveDrag(params: {
  readonly startPanX: number;
  readonly startPanY: number;
  readonly deltaXPx: number;
  readonly deltaYPx: number;
  readonly canvasRect: MonitorCanvasRect;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
  readonly snapThreshold?: number;
  readonly disableSnap?: boolean;
}): MoveDragResult {
  const safeW = Math.max(16, params.canvasRect.width);
  const safeH = Math.max(16, params.canvasRect.height);
  const frameW = Math.max(1, params.frameWidth ?? 1920);
  const frameH = Math.max(1, params.frameHeight ?? 1080);
  const threshold = Math.max(0, params.snapThreshold ?? DEFAULT_CENTER_SNAP_THRESHOLD);

  const rawPanX = clampClipPan(params.startPanX + params.deltaXPx / safeW);
  const rawPanY = clampClipPan(params.startPanY + params.deltaYPx / safeH);

  const snapX = !params.disableSnap && Math.abs(rawPanX) < threshold;
  const snapY = !params.disableSnap && Math.abs(rawPanY) < threshold;

  const panX = snapX ? 0 : rawPanX;
  const panY = snapY ? 0 : rawPanY;

  return {
    panX,
    panY,
    snapX,
    snapY,
    offsetXPx: Math.round(panX * frameW),
    offsetYPx: Math.round(panY * frameH),
  };
}

/**
 * Converts dragging any of the 4 corner handles (`nw`, `ne`, `sw`, `se`) into
 * proportional radial scale relative to the clip center without drifting center.
 */
export function computeCornerScaleDrag(params: {
  readonly startZoom: number;
  readonly boxCenter: Point2D;
  readonly startPointer: Point2D;
  readonly currentPointer: Point2D;
  readonly minZoom?: number;
  readonly maxZoom?: number;
}): ScaleDragResult {
  const startDist = Math.max(
    8,
    Math.hypot(
      params.startPointer.x - params.boxCenter.x,
      params.startPointer.y - params.boxCenter.y,
    ),
  );
  const currentDist = Math.max(
    2,
    Math.hypot(
      params.currentPointer.x - params.boxCenter.x,
      params.currentPointer.y - params.boxCenter.y,
    ),
  );

  const ratio = currentDist / startDist;
  const zoom = clampClipZoom(
    params.startZoom * ratio,
    params.minZoom ?? MIN_CLIP_ZOOM,
    params.maxZoom ?? MAX_CLIP_ZOOM,
  );

  return {
    zoom,
    scalePercent: Math.round(zoom * 100),
  };
}

/**
 * Converts dragging the rotation handle into a smooth rotation angle in degrees,
 * snapping to exact `15°` increments while `shiftKey` is held.
 */
export function computeRotationHandleDrag(params: {
  readonly startRotationDeg: number;
  readonly boxCenter: Point2D;
  readonly startPointer: Point2D;
  readonly currentPointer: Point2D;
  readonly shiftKey?: boolean;
  readonly snapIncrementDeg?: number;
}): RotateDragResult {
  const startAngle = Math.atan2(
    params.startPointer.y - params.boxCenter.y,
    params.startPointer.x - params.boxCenter.x,
  );
  const currentAngle = Math.atan2(
    params.currentPointer.y - params.boxCenter.y,
    params.currentPointer.x - params.boxCenter.x,
  );

  const deltaDeg = wrapDeltaAngleDeg(((currentAngle - startAngle) * 180) / Math.PI);
  const rawDeg = normalizeRotationDeg(params.startRotationDeg + deltaDeg);

  if (params.shiftKey) {
    const step = Math.max(1, params.snapIncrementDeg ?? ROTATION_SNAP_INCREMENT_DEG);
    const snapped = normalizeRotationDeg(Math.round(rawDeg / step) * step);
    return {
      rotationDeg: snapped,
      snapped: true,
    };
  }

  return {
    rotationDeg: rawDeg,
    snapped: false,
  };
}

export function getSubtitleBaseAnchorY(position: SubtitlePositionDto): number {
  if (position === "top") return 0.08;
  if (position === "center") return 0.5;
  return 0.92;
}

/**
 * Computes the screen-space interactive hit box of an active subtitle cue inside
 * `ProgramMonitor`'s canvas rectangle, matching both `SubtitleOverlay` and Rust `subtitles.rs`.
 */
export function computeSubtitleScreenBox(
  cue: SubtitleCueDto,
  canvasRect: MonitorCanvasRect,
  playheadMs: number,
): SubtitleScreenBox {
  const rectLeft = canvasRect.left ?? 0;
  const rectTop = canvasRect.top ?? 0;
  const safeW = Math.max(16, canvasRect.width);
  const safeH = Math.max(16, canvasRect.height);
  const layout = computeSubtitleOverlayLayout(cue, safeW, safeH, playheadMs);

  const longestChars = layout.lines.reduce(
    (maxLen, line) => Math.max(maxLen, Array.from(line).length),
    1,
  );
  const estTextW = Math.min(
    layout.maxTextWidthPx,
    Math.max(layout.fontSizePx * 2.4, longestChars * layout.fontSizePx * 0.96),
  );
  const width = roundTo(Math.min(safeW * 0.96, Math.max(88, estTextW + layout.padXPx * 2 + 16)), 2);
  const lineH = layout.fontSizePx * 1.32;
  const height = roundTo(
    Math.min(
      safeH * 0.85,
      Math.max(26, lineH * Math.max(1, layout.lines.length) + layout.padYPx * 2 + 6),
    ),
    2,
  );

  const rawCenterX = rectLeft + safeW * (0.5 + (cue.style.offsetX ?? 0));
  const centerX = roundTo(
    clamp(rawCenterX, rectLeft + width * 0.5, rectLeft + safeW - width * 0.5),
    2,
  );
  const left = roundTo(centerX - width * 0.5, 2);

  let rawTop: number;
  if (cue.style.position === "top") {
    rawTop = rectTop + safeH * 0.08 + layout.offsetYPx;
  } else if (cue.style.position === "center") {
    rawTop = rectTop + safeH * 0.5 - height * 0.5 + layout.offsetYPx;
  } else {
    rawTop = rectTop + safeH * 0.92 - height + layout.offsetYPx;
  }

  const top = roundTo(
    clamp(rawTop, rectTop + 4, Math.max(rectTop + 4, rectTop + safeH - height - 4)),
    2,
  );
  const centerY = roundTo(top + height * 0.5, 2);
  const normalizedY = roundTo(clamp((centerY - rectTop) / safeH, 0, 1), 4);

  return {
    cueId: cue.id,
    left,
    top,
    width,
    height,
    centerX,
    centerY,
    normalizedY,
  };
}

/**
 * Converts a direct vertical drag on an active subtitle overlay into an updated
 * normalized `offsetY` (preserving the cue's anchor position & staying safely
 * inside Rust's `[-1.0, 1.0]` validation bounds).
 */
export function computeSubtitleVerticalDrag(params: {
  readonly cue: SubtitleCueDto;
  readonly startOffsetY: number;
  readonly deltaYPx: number;
  readonly canvasRect: MonitorCanvasRect;
  readonly snapThreshold?: number;
  readonly disableSnap?: boolean;
}): SubtitleVerticalDragResult {
  const safeH = Math.max(16, params.canvasRect.height);
  const position = params.cue.style.position;
  const anchorY = getSubtitleBaseAnchorY(position);
  const threshold = Math.max(0, params.snapThreshold ?? DEFAULT_SUBTITLE_SNAP_THRESHOLD);

  const rawOffsetY = params.startOffsetY + params.deltaYPx / safeH;
  const rawEffectiveY = anchorY + rawOffsetY;

  const snapCenterY = !params.disableSnap && Math.abs(rawEffectiveY - 0.5) < threshold;
  const unclampedEffectiveY = snapCenterY ? 0.5 : rawEffectiveY;
  const effectiveY = clamp(unclampedEffectiveY, 0.06, 0.94);

  const offsetY = roundTo(
    clamp(effectiveY - anchorY, MIN_SUBTITLE_OFFSET_Y, MAX_SUBTITLE_OFFSET_Y),
    4,
  );
  const normalizedY = roundTo(clamp(anchorY + offsetY, 0, 1), 4);

  return {
    offsetY,
    position,
    normalizedY,
    verticalPercent: Math.round(normalizedY * 100),
    snapCenterY,
  };
}

export function buildResetClipTransform(current?: ClipTransformDto | null): ClipTransformDto {
  const base = normalizeBaseClipTransform(current);
  return {
    ...base,
    panX: 0,
    panY: 0,
    zoom: 1,
    rotationDeg: 0,
  };
}

function formatSignedInt(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${rounded}`;
  return String(rounded);
}

function formatSignedDeg(deg: number): string {
  const clean = Math.abs(deg) < 0.05 ? 0 : roundTo(deg, 1);
  const text = Number.isInteger(clean) ? String(clean) : clean.toFixed(1);
  return clean > 0 ? `+${text}°` : `${text}°`;
}

export function formatMonitorTransformHud(payload: MonitorTransformHudPayload): string {
  switch (payload.kind) {
    case "move": {
      const snapSuffix =
        payload.snapX && payload.snapY
          ? " · 中央スナップ"
          : payload.snapX
            ? " · 横中央"
            : payload.snapY
              ? " · 縦中央"
              : "";
      return `位置 X: ${formatSignedInt(payload.offsetXPx)}px, Y: ${formatSignedInt(payload.offsetYPx)}px${snapSuffix}`;
    }
    case "scale":
      return `拡大: ${payload.scalePercent}%`;
    case "rotate":
      return `回転: ${formatSignedDeg(payload.rotationDeg)}${payload.snapped ? " (15°)" : ""}`;
    case "subtitle":
      return `字幕位置: Y ${payload.verticalPercent}%${payload.snapCenterY ? " (中央)" : ""}`;
    case "reset":
      return "変形をリセット: 位置 0, 拡大 100%, 回転 0°";
  }
}

export function beginClipTransformDragSession(params: {
  readonly mode: "move" | ClipCornerHandleId | "rotate";
  readonly clip: Pick<TimelineClipDto_Serialize, "id" | "startMs" | "transform" | "keyframes">;
  readonly playheadMs: number;
  readonly canvasRect: MonitorCanvasRect;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly pointer: Point2D;
}): ActiveClipDragSession {
  const evaluated = evaluateClipTransformAtPlayhead(params.clip, params.playheadMs);
  const startTransform: ClipTransformDto = {
    cropX: evaluated.cropX,
    cropY: evaluated.cropY,
    cropWidth: evaluated.cropWidth,
    cropHeight: evaluated.cropHeight,
    zoom: evaluated.zoom,
    panX: evaluated.panX,
    panY: evaluated.panY,
    rotationDeg: evaluated.rotationDeg,
    opacity: evaluated.opacity,
  };
  const box = computeClipScreenBoundingBox(params.canvasRect, evaluated);
  const initialHud =
    params.mode === "move"
      ? formatMonitorTransformHud({
          kind: "move",
          offsetXPx: Math.round(evaluated.panX * params.frameWidth),
          offsetYPx: Math.round(evaluated.panY * params.frameHeight),
          snapX: Math.abs(evaluated.panX) < 1e-4,
          snapY: Math.abs(evaluated.panY) < 1e-4,
        })
      : params.mode === "rotate"
        ? formatMonitorTransformHud({
            kind: "rotate",
            rotationDeg: evaluated.rotationDeg,
            snapped: false,
          })
        : formatMonitorTransformHud({
            kind: "scale",
            scalePercent: Math.round(evaluated.zoom * 100),
          });

  return {
    kind: "clip",
    mode: params.mode,
    clipId: params.clip.id,
    startPointer: params.pointer,
    boxCenter: { x: box.centerX, y: box.centerY },
    startTransform,
    currentTransform: startTransform,
    snapX: false,
    snapY: false,
    snappedRotation: false,
    hudText: initialHud,
    hasMoved: false,
  };
}

export function stepClipTransformDragSession(
  session: ActiveClipDragSession,
  params: {
    readonly pointer: Point2D;
    readonly canvasRect: MonitorCanvasRect;
    readonly frameWidth: number;
    readonly frameHeight: number;
    readonly shiftKey?: boolean;
    readonly altKey?: boolean;
  },
): ActiveClipDragSession {
  const deltaXPx = params.pointer.x - session.startPointer.x;
  const deltaYPx = params.pointer.y - session.startPointer.y;
  const moved = session.hasMoved || Math.hypot(deltaXPx, deltaYPx) >= 0.5;

  if (session.mode === "move") {
    const moveRes = computeBodyMoveDrag({
      startPanX: session.startTransform.panX ?? 0,
      startPanY: session.startTransform.panY ?? 0,
      deltaXPx,
      deltaYPx,
      canvasRect: params.canvasRect,
      frameWidth: params.frameWidth,
      frameHeight: params.frameHeight,
      disableSnap: params.altKey,
    });
    return {
      ...session,
      currentTransform: {
        ...session.startTransform,
        panX: moveRes.panX,
        panY: moveRes.panY,
      },
      snapX: moveRes.snapX,
      snapY: moveRes.snapY,
      snappedRotation: false,
      hudText: formatMonitorTransformHud({
        kind: "move",
        offsetXPx: moveRes.offsetXPx,
        offsetYPx: moveRes.offsetYPx,
        snapX: moveRes.snapX,
        snapY: moveRes.snapY,
      }),
      hasMoved: moved,
    };
  }

  if (session.mode === "rotate") {
    const rotRes = computeRotationHandleDrag({
      startRotationDeg: session.startTransform.rotationDeg ?? 0,
      boxCenter: session.boxCenter,
      startPointer: session.startPointer,
      currentPointer: params.pointer,
      shiftKey: params.shiftKey,
    });
    return {
      ...session,
      currentTransform: {
        ...session.startTransform,
        rotationDeg: rotRes.rotationDeg,
      },
      snapX: false,
      snapY: false,
      snappedRotation: rotRes.snapped,
      hudText: formatMonitorTransformHud({
        kind: "rotate",
        rotationDeg: rotRes.rotationDeg,
        snapped: rotRes.snapped,
      }),
      hasMoved: moved,
    };
  }

  const scaleRes = computeCornerScaleDrag({
    startZoom: session.startTransform.zoom ?? 1,
    boxCenter: session.boxCenter,
    startPointer: session.startPointer,
    currentPointer: params.pointer,
  });
  return {
    ...session,
    currentTransform: {
      ...session.startTransform,
      zoom: scaleRes.zoom,
    },
    snapX: false,
    snapY: false,
    snappedRotation: false,
    hudText: formatMonitorTransformHud({
      kind: "scale",
      scalePercent: scaleRes.scalePercent,
    }),
    hasMoved: moved,
  };
}

export function beginSubtitleVerticalDragSession(params: {
  readonly cue: SubtitleCueDto;
  readonly canvasRect: MonitorCanvasRect;
  readonly playheadMs: number;
  readonly pointer: Point2D;
}): ActiveSubtitleDragSession {
  const box = computeSubtitleScreenBox(params.cue, params.canvasRect, params.playheadMs);
  const verticalPercent = Math.round(box.normalizedY * 100);
  return {
    kind: "subtitle",
    mode: "subtitle",
    cueId: params.cue.id,
    startPointer: params.pointer,
    startOffsetY: params.cue.style.offsetY ?? 0,
    baseCue: params.cue,
    currentCue: params.cue,
    snapCenterY: Math.abs(box.normalizedY - 0.5) < DEFAULT_SUBTITLE_SNAP_THRESHOLD,
    verticalPercent,
    hudText: formatMonitorTransformHud({
      kind: "subtitle",
      verticalPercent,
      snapCenterY: Math.abs(box.normalizedY - 0.5) < DEFAULT_SUBTITLE_SNAP_THRESHOLD,
    }),
    hasMoved: false,
  };
}

export function stepSubtitleVerticalDragSession(
  session: ActiveSubtitleDragSession,
  params: {
    readonly pointer: Point2D;
    readonly canvasRect: MonitorCanvasRect;
    readonly altKey?: boolean;
  },
): ActiveSubtitleDragSession {
  const deltaYPx = params.pointer.y - session.startPointer.y;
  const moved = session.hasMoved || Math.abs(deltaYPx) >= 0.5;
  const dragRes = computeSubtitleVerticalDrag({
    cue: session.baseCue,
    startOffsetY: session.startOffsetY,
    deltaYPx,
    canvasRect: params.canvasRect,
    disableSnap: params.altKey,
  });
  const nextCue: SubtitleCueDto = {
    ...session.baseCue,
    style: {
      ...session.baseCue.style,
      offsetY: dragRes.offsetY,
    },
  };
  return {
    ...session,
    currentCue: nextCue,
    snapCenterY: dragRes.snapCenterY,
    verticalPercent: dragRes.verticalPercent,
    hudText: formatMonitorTransformHud({
      kind: "subtitle",
      verticalPercent: dragRes.verticalPercent,
      snapCenterY: dragRes.snapCenterY,
    }),
    hasMoved: moved,
  };
}
