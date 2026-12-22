/**
 * Pure TypeScript arc-length parameterization & frame-exact evaluator for Trim Paths
 * (Issue #485), mirroring `crates/shitateya-core/src/features/timeline/domain/trim_path.rs`.
 */

export type TrimPathLineCap = "round" | "butt" | "square";
export type TrimPathLineJoin = "round" | "miter" | "bevel";
export type TrimPathMarkerKind = "none" | "arrow" | "pin" | "circle" | "image";
export type TrimPathEasingPreset = "linear" | "ease_in" | "ease_out" | "ease_in_out" | "hold";

export interface TrimPathAnchorSpec {
  x: number;
  y: number;
  handleInX?: number | null;
  handleInY?: number | null;
  handleOutX?: number | null;
  handleOutY?: number | null;
}

export interface TrimPathMarkerSpec {
  kind: TrimPathMarkerKind;
  sizePx: number;
  colorHex: string;
  borderColorHex?: string | null;
  imagePath?: string | null;
  /** Optional browser-mode preview data URL when user picks a local image file. */
  imagePreviewUrl?: string | null;
  orientToPath: boolean;
  rotationOffsetDeg: number;
  visibleAtStart: boolean;
}

export interface TrimPathOverlaySpec {
  id: string;
  name: string;
  enabled: boolean;
  startMs: number;
  durationMs: number;
  drawDurationMs?: number | null;
  trimStartPct: number;
  trimEndPct: number;
  easing: TrimPathEasingPreset;
  anchors: TrimPathAnchorSpec[];
  closed: boolean;
  strokeColorHex: string;
  strokeWidthPx: number;
  lineCap: TrimPathLineCap;
  lineJoin: TrimPathLineJoin;
  opacity: number;
  dashed: boolean;
  dashLengthPx: number;
  dashGapPx: number;
  marker: TrimPathMarkerSpec;
}

export interface TrimPathPoint {
  x: number;
  y: number;
}

export interface EvaluatedTrimPathResult {
  rawProgress: number;
  easedProgress: number;
  trimStartFrac: number;
  trimEndFrac: number;
  totalArcLengthPx: number;
  drawnArcLengthPx: number;
  polyline: TrimPathPoint[];
  fullPolyline: TrimPathPoint[];
  tip: TrimPathPoint;
  tipAngleRad: number;
  markerAngleRad: number;
  isComplete: boolean;
  showMarker: boolean;
  completionFrame: number;
}

interface ArcLengthSample {
  x: number;
  y: number;
  distance: number;
  tangentX: number;
  tangentY: number;
}

const BEZIER_SUBDIVISIONS = 128;

export function frameIndexForTimeMs(timeMs: number, fps: number): number {
  const safeFps = Math.max(1, Math.round(fps));
  return Math.floor((Math.max(0, timeMs) * safeFps + 500) / 1000);
}

export function timeMsForFrameIndex(frameIndex: number, fps: number): number {
  const safeFps = Math.max(1, Math.round(fps));
  return Math.floor((Math.max(0, frameIndex) * 1000 + Math.floor(safeFps / 2)) / safeFps);
}

export function effectiveDrawDurationMs(overlay: TrimPathOverlaySpec): number {
  const base = overlay.drawDurationMs ?? overlay.durationMs;
  return Math.max(1, Math.min(overlay.durationMs, base));
}

export function computeTrimPathCompletionFrame(overlay: TrimPathOverlaySpec, fps: number): number {
  const start = frameIndexForTimeMs(overlay.startMs, fps);
  const end = Math.max(start + 1, frameIndexForTimeMs(overlay.startMs + overlay.durationMs, fps));
  const drawEndMs = overlay.startMs + effectiveDrawDurationMs(overlay);
  const rawDrawEnd = frameIndexForTimeMs(drawEndMs, fps);
  if (rawDrawEnd < end) {
    return Math.max(start, rawDrawEnd);
  }
  return Math.max(start, end - 1);
}

export function applyTrimPathEasing(easing: TrimPathEasingPreset, u: number): number {
  const t = Math.max(0, Math.min(1, u));
  switch (easing) {
    case "linear":
      return t;
    case "ease_in":
      return t * t;
    case "ease_out":
      return 1 - (1 - t) * (1 - t);
    case "ease_in_out":
      return t * t * (3 - 2 * t);
    case "hold":
      return t >= 1 ? 1 : 0;
    default:
      return t;
  }
}

export function evaluateTrimPathAtTimeMs(
  overlay: TrimPathOverlaySpec,
  timeMs: number,
  fps: number,
  canvasWidth: number,
  canvasHeight: number,
): EvaluatedTrimPathResult | null {
  const frameIndex = frameIndexForTimeMs(timeMs, fps);
  return evaluateTrimPathAtFrame(overlay, frameIndex, fps, canvasWidth, canvasHeight);
}

export function evaluateTrimPathAtFrame(
  overlay: TrimPathOverlaySpec,
  frameIndex: number,
  fps: number,
  canvasWidth: number,
  canvasHeight: number,
): EvaluatedTrimPathResult | null {
  if (!overlay.enabled || overlay.anchors.length < 2 || overlay.durationMs <= 0) {
    return null;
  }
  if (canvasWidth <= 0 || canvasHeight <= 0) {
    return null;
  }
  const startFrame = frameIndexForTimeMs(overlay.startMs, fps);
  const endFrame = Math.max(
    startFrame + 1,
    frameIndexForTimeMs(overlay.startMs + overlay.durationMs, fps),
  );
  if (frameIndex < startFrame || frameIndex >= endFrame) {
    return null;
  }

  const completionFrame = computeTrimPathCompletionFrame(overlay, fps);
  const rawProgress =
    completionFrame <= startFrame || frameIndex >= completionFrame
      ? 1
      : Math.max(0, Math.min(1, (frameIndex - startFrame) / (completionFrame - startFrame)));
  const easedProgress = Math.max(0, Math.min(1, applyTrimPathEasing(overlay.easing, rawProgress)));
  const trimStartFrac = Math.max(0, Math.min(1, overlay.trimStartPct));
  const targetEndFrac = Math.max(trimStartFrac, Math.min(1, overlay.trimEndPct));
  const trimEndFrac = trimStartFrac + (targetEndFrac - trimStartFrac) * easedProgress;

  const samples = buildArcLengthSamples(overlay.anchors, overlay.closed, canvasWidth, canvasHeight);
  const totalArcLengthPx = samples.length > 0 ? samples[samples.length - 1].distance : 0;
  const startDist = trimStartFrac * totalArcLengthPx;
  const endDist = trimEndFrac * totalArcLengthPx;
  const drawnArcLengthPx = Math.max(0, endDist - startDist);

  const { point: tip, angleRad: tipAngleRad } = samplePointAndAngleAtDistance(samples, endDist);
  const polyline =
    drawnArcLengthPx > 1e-4 ? extractTrimmedPolyline(samples, startDist, endDist) : [];
  const fullPolyline = samples.map((s) => ({ x: s.x, y: s.y }));

  const offsetRad = (overlay.marker.rotationOffsetDeg * Math.PI) / 180;
  const markerAngleRad = overlay.marker.orientToPath ? tipAngleRad + offsetRad : offsetRad;
  const showMarker =
    overlay.marker.kind !== "none" && (drawnArcLengthPx > 1e-4 || overlay.marker.visibleAtStart);

  return {
    rawProgress,
    easedProgress,
    trimStartFrac,
    trimEndFrac,
    totalArcLengthPx,
    drawnArcLengthPx,
    polyline,
    fullPolyline,
    tip,
    tipAngleRad,
    markerAngleRad,
    isComplete: frameIndex >= completionFrame,
    showMarker,
    completionFrame,
  };
}

export function buildFullGuidePolyline(
  anchors: TrimPathAnchorSpec[],
  closed: boolean,
  canvasWidth: number,
  canvasHeight: number,
): TrimPathPoint[] {
  return buildArcLengthSamples(anchors, closed, canvasWidth, canvasHeight).map((s) => ({
    x: s.x,
    y: s.y,
  }));
}

export function polylineToSvgPoints(points: TrimPathPoint[]): string {
  return points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
}

function buildArcLengthSamples(
  anchors: TrimPathAnchorSpec[],
  closed: boolean,
  width: number,
  height: number,
): ArcLengthSample[] {
  const raw: TrimPathPoint[] = [];
  const segCount = closed ? anchors.length : Math.max(0, anchors.length - 1);

  for (let i = 0; i < segCount; i += 1) {
    const a = anchors[i];
    const b = anchors[(i + 1) % anchors.length];
    const p0 = { x: a.x * width, y: a.y * height };
    const p3 = { x: b.x * width, y: b.y * height };
    const hasCurve =
      a.handleOutX != null || a.handleOutY != null || b.handleInX != null || b.handleInY != null;

    if (i === 0) {
      raw.push(p0);
    }
    if (!hasCurve) {
      raw.push(p3);
    } else {
      const p1 = { x: (a.handleOutX ?? a.x) * width, y: (a.handleOutY ?? a.y) * height };
      const p2 = { x: (b.handleInX ?? b.x) * width, y: (b.handleInY ?? b.y) * height };
      for (let step = 1; step <= BEZIER_SUBDIVISIONS; step += 1) {
        const u = step / BEZIER_SUBDIVISIONS;
        raw.push(evalCubicBezier(p0, p1, p2, p3, u));
      }
    }
  }

  if (raw.length === 0) return [];
  const samples: ArcLengthSample[] = [];
  let cumulative = 0;
  for (let i = 0; i < raw.length; i += 1) {
    if (i > 0) {
      cumulative += Math.hypot(raw[i].x - raw[i - 1].x, raw[i].y - raw[i - 1].y);
    }
    samples.push({
      x: raw[i].x,
      y: raw[i].y,
      distance: cumulative,
      tangentX: 1,
      tangentY: 0,
    });
  }

  for (let i = 0; i < samples.length; i += 1) {
    const dir = findForwardTangent(samples, i) ?? findBackwardTangent(samples, i) ?? [1, 0];
    samples[i].tangentX = dir[0];
    samples[i].tangentY = dir[1];
  }
  return samples;
}

function evalCubicBezier(
  p0: TrimPathPoint,
  p1: TrimPathPoint,
  p2: TrimPathPoint,
  p3: TrimPathPoint,
  u: number,
): TrimPathPoint {
  const inv = 1 - u;
  const inv2 = inv * inv;
  const inv3 = inv2 * inv;
  const u2 = u * u;
  const u3 = u2 * u;
  return {
    x: inv3 * p0.x + 3 * inv2 * u * p1.x + 3 * inv * u2 * p2.x + u3 * p3.x,
    y: inv3 * p0.y + 3 * inv2 * u * p1.y + 3 * inv * u2 * p2.y + u3 * p3.y,
  };
}

function findForwardTangent(samples: ArcLengthSample[], idx: number): [number, number] | null {
  const origin = samples[idx];
  for (let i = idx + 1; i < samples.length; i += 1) {
    const dx = samples[i].x - origin.x;
    const dy = samples[i].y - origin.y;
    const mag = Math.hypot(dx, dy);
    if (mag > 1e-6) return [dx / mag, dy / mag];
  }
  return null;
}

function findBackwardTangent(samples: ArcLengthSample[], idx: number): [number, number] | null {
  const origin = samples[idx];
  for (let i = idx - 1; i >= 0; i -= 1) {
    const dx = origin.x - samples[i].x;
    const dy = origin.y - samples[i].y;
    const mag = Math.hypot(dx, dy);
    if (mag > 1e-6) return [dx / mag, dy / mag];
  }
  return null;
}

function samplePointAndAngleAtDistance(
  samples: ArcLengthSample[],
  targetDist: number,
): { point: TrimPathPoint; angleRad: number } {
  if (samples.length === 0) {
    return { point: { x: 0, y: 0 }, angleRad: 0 };
  }
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (targetDist <= 0 || last.distance <= 1e-9) {
    return {
      point: { x: first.x, y: first.y },
      angleRad: Math.atan2(first.tangentY, first.tangentX),
    };
  }
  if (targetDist >= last.distance - 1e-9) {
    const back = findBackwardTangent(samples, samples.length - 1) ?? [last.tangentX, last.tangentY];
    return {
      point: { x: last.x, y: last.y },
      angleRad: Math.atan2(back[1], back[0]),
    };
  }

  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].distance < targetDist) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const i1 = Math.max(1, Math.min(samples.length - 1, lo));
  const s0 = samples[i1 - 1];
  const s1 = samples[i1];
  const segLen = Math.max(1e-9, s1.distance - s0.distance);
  const localT = Math.max(0, Math.min(1, (targetDist - s0.distance) / segLen));
  const x = s0.x + (s1.x - s0.x) * localT;
  const y = s0.y + (s1.y - s0.y) * localT;
  const dx = s1.x - s0.x;
  const dy = s1.y - s0.y;
  const angleRad =
    Math.hypot(dx, dy) > 1e-6 ? Math.atan2(dy, dx) : Math.atan2(s0.tangentY, s0.tangentX);
  return { point: { x, y }, angleRad };
}

function extractTrimmedPolyline(
  samples: ArcLengthSample[],
  startDist: number,
  endDist: number,
): TrimPathPoint[] {
  if (samples.length < 2 || endDist <= startDist + 1e-6) return [];
  const startPt = samplePointAndAngleAtDistance(samples, startDist).point;
  const endPt = samplePointAndAngleAtDistance(samples, endDist).point;
  const out: TrimPathPoint[] = [startPt];
  for (const s of samples) {
    if (s.distance > startDist + 1e-6 && s.distance < endDist - 1e-6) {
      out.push({ x: s.x, y: s.y });
    }
  }
  out.push(endPt);
  return out;
}
