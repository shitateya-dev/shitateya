export interface Point2D {
  x: number;
  y: number;
}

export type PathFillRule = "evenodd" | "nonzero";

export interface VectorAnchorPoint {
  id: string;
  x: number;
  y: number;
  /** Incoming cubic Bezier control point in canvas coordinates, or null for a corner/straight segment. */
  inHandle: Point2D | null;
  /** Outgoing cubic Bezier control point in canvas coordinates, or null for a corner/straight segment. */
  outHandle: Point2D | null;
}

export interface VectorPenPath {
  id: string;
  anchors: VectorAnchorPoint[];
  closed: boolean;
  fillRule: PathFillRule;
}

export type LassoSelectionMode = "freehand" | "polygonal";

export interface LassoSelectionPath {
  mode: LassoSelectionMode;
  points: Point2D[];
  closed: boolean;
  featherPx: number;
  fillRule: PathFillRule;
}

export interface RasterizeMaskOptions {
  featherPx?: number;
  fillRule?: PathFillRule;
  flatnessTolerance?: number;
}

export type ClippingBlendMode = "normal" | "multiply" | "screen" | "overlay";

export interface ClippingMaskCompositeOptions {
  upperOpacity?: number;
  blendMode?: ClippingBlendMode;
  /**
   * When true (default, Photoshop source-atop behavior), pixels of the base layer
   * remain visible where the clipped upper layer is transparent.
   * When false (source-in behavior), output alpha is strictly upperAlpha * baseAlpha.
   */
  preserveBase?: boolean;
}

let vectorAnchorCounter = 0;

function nextAnchorId(): string {
  vectorAnchorCounter += 1;
  return `anchor_${vectorAnchorCounter}`;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

function formatCoord(value: number, precision: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const fixed = safe.toFixed(precision);
  return fixed.replace(/\.?0+$/, "") || "0";
}

function clonePoint(pt: Point2D | null | undefined): Point2D | null {
  if (!pt) return null;
  return { x: pt.x, y: pt.y };
}

function cloneAnchor(anchor: VectorAnchorPoint): VectorAnchorPoint {
  return {
    id: anchor.id,
    x: anchor.x,
    y: anchor.y,
    inHandle: clonePoint(anchor.inHandle),
    outHandle: clonePoint(anchor.outHandle),
  };
}

export function createVectorAnchor(
  x: number,
  y: number,
  options: {
    id?: string;
    inHandle?: Point2D | null;
    outHandle?: Point2D | null;
  } = {},
): VectorAnchorPoint {
  return {
    id: options.id ?? nextAnchorId(),
    x,
    y,
    inHandle: clonePoint(options.inHandle),
    outHandle: clonePoint(options.outHandle),
  };
}

/**
 * Creates a smooth symmetric anchor whose incoming handle mirrors the outgoing handle
 * across the anchor position.
 */
export function createSmoothAnchor(
  x: number,
  y: number,
  outOffsetX: number,
  outOffsetY: number,
  id?: string,
): VectorAnchorPoint {
  return {
    id: id ?? nextAnchorId(),
    x,
    y,
    inHandle: { x: x - outOffsetX, y: y - outOffsetY },
    outHandle: { x: x + outOffsetX, y: y + outOffsetY },
  };
}

export function createVectorPenPath(
  anchors: readonly VectorAnchorPoint[] = [],
  options: {
    id?: string;
    closed?: boolean;
    fillRule?: PathFillRule;
  } = {},
): VectorPenPath {
  return {
    id: options.id ?? "pen_path_1",
    anchors: anchors.map(cloneAnchor),
    closed: Boolean(options.closed),
    fillRule: options.fillRule ?? "nonzero",
  };
}

export function addAnchorToPath(path: VectorPenPath, anchor: VectorAnchorPoint): VectorPenPath {
  return {
    ...path,
    anchors: [...path.anchors.map(cloneAnchor), cloneAnchor(anchor)],
  };
}

export function moveAnchorInPath(
  path: VectorPenPath,
  anchorId: string,
  dx: number,
  dy: number,
): VectorPenPath {
  return {
    ...path,
    anchors: path.anchors.map((anchor) => {
      if (anchor.id !== anchorId) return cloneAnchor(anchor);
      return {
        id: anchor.id,
        x: anchor.x + dx,
        y: anchor.y + dy,
        inHandle: anchor.inHandle ? { x: anchor.inHandle.x + dx, y: anchor.inHandle.y + dy } : null,
        outHandle: anchor.outHandle
          ? { x: anchor.outHandle.x + dx, y: anchor.outHandle.y + dy }
          : null,
      };
    }),
  };
}

export function updateAnchorHandlesInPath(
  path: VectorPenPath,
  anchorId: string,
  handles: { inHandle?: Point2D | null; outHandle?: Point2D | null },
): VectorPenPath {
  return {
    ...path,
    anchors: path.anchors.map((anchor) => {
      if (anchor.id !== anchorId) return cloneAnchor(anchor);
      return {
        ...cloneAnchor(anchor),
        inHandle:
          handles.inHandle !== undefined
            ? clonePoint(handles.inHandle)
            : clonePoint(anchor.inHandle),
        outHandle:
          handles.outHandle !== undefined
            ? clonePoint(handles.outHandle)
            : clonePoint(anchor.outHandle),
      };
    }),
  };
}

export function removeAnchorFromPath(path: VectorPenPath, anchorId: string): VectorPenPath {
  const nextAnchors = path.anchors.filter((anchor) => anchor.id !== anchorId).map(cloneAnchor);
  return {
    ...path,
    anchors: nextAnchors,
    closed: nextAnchors.length >= 2 ? path.closed : false,
  };
}

export function toggleVectorPathClosed(path: VectorPenPath, closed?: boolean): VectorPenPath {
  const nextClosed = closed !== undefined ? closed : !path.closed;
  return {
    ...path,
    anchors: path.anchors.map(cloneAnchor),
    closed: path.anchors.length >= 2 ? nextClosed : false,
  };
}

export function evaluateCubicBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  t: number,
): Point2D {
  const u = 1 - t;
  const uu = u * u;
  const tt = t * t;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  };
}

function pointToSegmentDistanceSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    const px = p.x - a.x;
    const py = p.y - a.y;
    return px * px + py * py;
  }
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const ex = p.x - projX;
  const ey = p.y - projY;
  return ex * ex + ey * ey;
}

function isCubicSegmentFlat(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  toleranceSq: number,
): boolean {
  const d1Sq = pointToSegmentDistanceSq(p1, p0, p3);
  const d2Sq = pointToSegmentDistanceSq(p2, p0, p3);
  return Math.max(d1Sq, d2Sq) <= toleranceSq;
}

/**
 * Adaptively subdivides a cubic Bezier segment using de Casteljau splitting until
 * control point deviation from the chord is within `flatnessTolerance` pixels.
 * Returns points including `p0` and `p3`.
 */
export function flattenCubicBezierAdaptive(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  flatnessTolerance = 0.5,
  maxDepth = 10,
): Point2D[] {
  const tol = Math.max(0.05, Number.isFinite(flatnessTolerance) ? flatnessTolerance : 0.5);
  const tolSq = tol * tol;
  const result: Point2D[] = [{ x: p0.x, y: p0.y }];

  const subdivide = (a0: Point2D, a1: Point2D, a2: Point2D, a3: Point2D, depth: number): void => {
    if (depth >= maxDepth || isCubicSegmentFlat(a0, a1, a2, a3, tolSq)) {
      result.push({ x: a3.x, y: a3.y });
      return;
    }

    const m01 = { x: (a0.x + a1.x) * 0.5, y: (a0.y + a1.y) * 0.5 };
    const m12 = { x: (a1.x + a2.x) * 0.5, y: (a1.y + a2.y) * 0.5 };
    const m23 = { x: (a2.x + a3.x) * 0.5, y: (a2.y + a3.y) * 0.5 };
    const m012 = { x: (m01.x + m12.x) * 0.5, y: (m01.y + m12.y) * 0.5 };
    const m123 = { x: (m12.x + m23.x) * 0.5, y: (m12.y + m23.y) * 0.5 };
    const mid = { x: (m012.x + m123.x) * 0.5, y: (m012.y + m123.y) * 0.5 };

    subdivide(a0, m01, m012, mid, depth + 1);
    subdivide(mid, m123, m23, a3, depth + 1);
  };

  subdivide(p0, p1, p2, p3, 0);
  return result;
}

/**
 * Expands a VectorPenPath (straight + cubic Bezier segments) into a smooth polyline
 * via adaptive Bezier subdivision.
 */
export function flattenVectorPenPath(path: VectorPenPath, flatnessTolerance = 0.5): Point2D[] {
  const { anchors, closed } = path;
  if (anchors.length === 0) return [];
  if (anchors.length === 1) return [{ x: anchors[0].x, y: anchors[0].y }];

  const polyline: Point2D[] = [{ x: anchors[0].x, y: anchors[0].y }];
  const segmentCount = closed ? anchors.length : anchors.length - 1;

  for (let i = 0; i < segmentCount; i += 1) {
    const start = anchors[i];
    const end = anchors[(i + 1) % anchors.length];
    const isCurved = start.outHandle !== null || end.inHandle !== null;

    if (!isCurved) {
      if (!(closed && i === segmentCount - 1)) {
        polyline.push({ x: end.x, y: end.y });
      }
      continue;
    }

    const p0: Point2D = { x: start.x, y: start.y };
    const p1: Point2D = start.outHandle ?? p0;
    const p3: Point2D = { x: end.x, y: end.y };
    const p2: Point2D = end.inHandle ?? p3;
    const sampled = flattenCubicBezierAdaptive(p0, p1, p2, p3, flatnessTolerance);
    // Skip first point (already pushed) and skip duplicate closing point when closed
    const lastIdx = closed && i === segmentCount - 1 ? sampled.length - 1 : sampled.length;
    for (let j = 1; j < lastIdx; j += 1) {
      polyline.push(sampled[j]);
    }
  }

  return polyline;
}

/**
 * Generates a standard SVG `d` attribute string (`M`, `L`, `C`, `Z`) for a VectorPenPath.
 */
export function vectorPenPathToSvgD(path: VectorPenPath, precision = 2): string {
  const { anchors, closed } = path;
  if (anchors.length === 0) return "";

  const fmt = (n: number) => formatCoord(n, precision);
  const parts: string[] = [`M ${fmt(anchors[0].x)} ${fmt(anchors[0].y)}`];

  const appendSegment = (start: VectorAnchorPoint, end: VectorAnchorPoint) => {
    if (start.outHandle === null && end.inHandle === null) {
      parts.push(`L ${fmt(end.x)} ${fmt(end.y)}`);
      return;
    }
    const c1 = start.outHandle ?? start;
    const c2 = end.inHandle ?? end;
    parts.push(`C ${fmt(c1.x)} ${fmt(c1.y)} ${fmt(c2.x)} ${fmt(c2.y)} ${fmt(end.x)} ${fmt(end.y)}`);
  };

  for (let i = 0; i < anchors.length - 1; i += 1) {
    appendSegment(anchors[i], anchors[i + 1]);
  }

  if (closed && anchors.length >= 2) {
    const last = anchors[anchors.length - 1];
    const first = anchors[0];
    if (last.outHandle !== null || first.inHandle !== null) {
      appendSegment(last, first);
    }
    parts.push("Z");
  }

  return parts.join(" ");
}

/**
 * Generates an SVG `d` attribute string for a polygonal or freehand polyline.
 */
export function polygonToSvgD(points: readonly Point2D[], closed = true, precision = 2): string {
  if (points.length === 0) return "";
  const fmt = (n: number) => formatCoord(n, precision);
  const parts: string[] = [`M ${fmt(points[0].x)} ${fmt(points[0].y)}`];
  for (let i = 1; i < points.length; i += 1) {
    parts.push(`L ${fmt(points[i].x)} ${fmt(points[i].y)}`);
  }
  if (closed && points.length >= 2) {
    parts.push("Z");
  }
  return parts.join(" ");
}

/**
 * Simplifies a freehand polyline using the Ramer-Douglas-Peucker algorithm.
 */
export function simplifyPolylineRdp(points: readonly Point2D[], epsilonPx = 1.5): Point2D[] {
  if (points.length <= 2) {
    return points.map((pt) => ({ x: pt.x, y: pt.y }));
  }
  const safeEpsilon = Math.max(0, Number.isFinite(epsilonPx) ? epsilonPx : 0);
  if (safeEpsilon <= 0) {
    return points.map((pt) => ({ x: pt.x, y: pt.y }));
  }

  const epsilonSq = safeEpsilon * safeEpsilon;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const popped = stack.pop();
    if (!popped) break;
    const [startIdx, endIdx] = popped;
    if (endIdx - startIdx <= 1) continue;

    let maxDistSq = -1;
    let maxIdx = -1;
    const a = points[startIdx];
    const b = points[endIdx];

    for (let i = startIdx + 1; i < endIdx; i += 1) {
      const distSq = pointToSegmentDistanceSq(points[i], a, b);
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        maxIdx = i;
      }
    }

    if (maxDistSq > epsilonSq && maxIdx > startIdx) {
      keep[maxIdx] = 1;
      stack.push([startIdx, maxIdx], [maxIdx, endIdx]);
    }
  }

  const simplified: Point2D[] = [];
  for (let i = 0; i < points.length; i += 1) {
    if (keep[i]) {
      simplified.push({ x: points[i].x, y: points[i].y });
    }
  }
  return simplified;
}

function deduplicateAdjacentPoints(points: readonly Point2D[], minDistSq = 1e-4): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const pt of points) {
    const prev = cleaned[cleaned.length - 1];
    if (prev) {
      const dx = pt.x - prev.x;
      const dy = pt.y - prev.y;
      if (dx * dx + dy * dy <= minDistSq) continue;
    }
    cleaned.push({ x: pt.x, y: pt.y });
  }
  return cleaned;
}

export function createFreehandLassoSelection(
  rawPoints: readonly Point2D[],
  options: {
    simplifyEpsilonPx?: number;
    featherPx?: number;
    fillRule?: PathFillRule;
  } = {},
): LassoSelectionPath {
  const cleaned = deduplicateAdjacentPoints(rawPoints);
  const simplified = simplifyPolylineRdp(cleaned, options.simplifyEpsilonPx ?? 1.5);
  // Drop trailing closing point if essentially equal to the first point
  if (simplified.length >= 3) {
    const first = simplified[0];
    const last = simplified[simplified.length - 1];
    const dx = last.x - first.x;
    const dy = last.y - first.y;
    if (dx * dx + dy * dy <= 1) {
      simplified.pop();
    }
  }
  return {
    mode: "freehand",
    points: simplified,
    closed: simplified.length >= 3,
    featherPx: clamp(options.featherPx ?? 0, 0, 100),
    fillRule: options.fillRule ?? "nonzero",
  };
}

export function createPolygonalLassoSelection(
  vertices: readonly Point2D[],
  options: {
    closed?: boolean;
    featherPx?: number;
    fillRule?: PathFillRule;
  } = {},
): LassoSelectionPath {
  const cleaned = deduplicateAdjacentPoints(vertices);
  const closed = options.closed !== undefined ? options.closed : cleaned.length >= 3;
  return {
    mode: "polygonal",
    points: cleaned,
    closed: cleaned.length >= 3 && closed,
    featherPx: clamp(options.featherPx ?? 0, 0, 100),
    fillRule: options.fillRule ?? "nonzero",
  };
}

/**
 * Even-Odd ray casting point-in-polygon test.
 */
export function isPointInPolygonEvenOdd(
  px: number,
  py: number,
  polygon: readonly Point2D[],
): boolean {
  const n = polygon.length;
  if (n < 3) return false;

  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const crossesY = yi > py !== yj > py;
    if (crossesY) {
      const intersectX = ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (px < intersectX) {
        inside = !inside;
      }
    }
  }
  return inside;
}

function isLeftOfEdge(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  px: number,
  py: number,
): number {
  return (bx - ax) * (py - ay) - (px - ax) * (by - ay);
}

/**
 * Non-Zero Winding number point-in-polygon test (Dan Sunday algorithm).
 */
export function isPointInPolygonWinding(
  px: number,
  py: number,
  polygon: readonly Point2D[],
): boolean {
  const n = polygon.length;
  if (n < 3) return false;

  let winding = 0;
  for (let i = 0; i < n; i += 1) {
    const curr = polygon[i];
    const next = polygon[(i + 1) % n];

    if (curr.y <= py) {
      if (next.y > py && isLeftOfEdge(curr.x, curr.y, next.x, next.y, px, py) > 0) {
        winding += 1;
      }
    } else if (next.y <= py && isLeftOfEdge(curr.x, curr.y, next.x, next.y, px, py) < 0) {
      winding -= 1;
    }
  }
  return winding !== 0;
}

export function isPointInPolygon(
  px: number,
  py: number,
  polygon: readonly Point2D[],
  fillRule: PathFillRule = "nonzero",
): boolean {
  return fillRule === "evenodd"
    ? isPointInPolygonEvenOdd(px, py, polygon)
    : isPointInPolygonWinding(px, py, polygon);
}

function isVectorPenPath(source: unknown): source is VectorPenPath {
  return (
    typeof source === "object" &&
    source !== null &&
    "anchors" in source &&
    Array.isArray((source as VectorPenPath).anchors)
  );
}

function isLassoSelectionPath(source: unknown): source is LassoSelectionPath {
  return (
    typeof source === "object" &&
    source !== null &&
    "points" in source &&
    Array.isArray((source as LassoSelectionPath).points)
  );
}

function buildGaussianKernel1D(featherPx: number): Float32Array {
  const radius = Math.max(1, Math.ceil(featherPx));
  const sigma = Math.max(0.5, featherPx / 2.2);
  const twoSigmaSq = 2 * sigma * sigma;
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / twoSigmaSq);
    kernel[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] /= sum;
  }
  return kernel;
}

function applySeparableBoxPassHorizontal(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const windowSize = radius * 2 + 1;
  const invWindow = 1 / windowSize;
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    let sum = 0;
    for (let dx = -radius; dx <= radius; dx += 1) {
      const clampedX = Math.max(0, Math.min(width - 1, dx));
      sum += src[rowOffset + clampedX];
    }
    dst[rowOffset] = sum * invWindow;
    for (let x = 1; x < width; x += 1) {
      const removeX = Math.max(0, Math.min(width - 1, x - radius - 1));
      const addX = Math.max(0, Math.min(width - 1, x + radius));
      sum += src[rowOffset + addX] - src[rowOffset + removeX];
      dst[rowOffset + x] = sum * invWindow;
    }
  }
}

function applySeparableBoxPassVertical(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const windowSize = radius * 2 + 1;
  const invWindow = 1 / windowSize;
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let dy = -radius; dy <= radius; dy += 1) {
      const clampedY = Math.max(0, Math.min(height - 1, dy));
      sum += src[clampedY * width + x];
    }
    dst[x] = sum * invWindow;
    for (let y = 1; y < height; y += 1) {
      const removeY = Math.max(0, Math.min(height - 1, y - radius - 1));
      const addY = Math.max(0, Math.min(height - 1, y + radius));
      sum += src[addY * width + x] - src[removeY * width + x];
      dst[y * width + x] = sum * invWindow;
    }
  }
}

function applyFeatherToMask(
  binaryMask: Uint8Array,
  width: number,
  height: number,
  featherPx: number,
): Uint8Array {
  const safeFeather = clamp(featherPx, 0, 100);
  if (safeFeather <= 0) return binaryMask;

  const pixelCount = width * height;
  const bufA = new Float32Array(pixelCount);
  const bufB = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    bufA[i] = binaryMask[i];
  }

  if (safeFeather <= 16) {
    const kernel = buildGaussianKernel1D(safeFeather);
    const radius = (kernel.length - 1) >> 1;

    // Horizontal Gaussian pass
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 1) {
        let acc = 0;
        for (let k = -radius; k <= radius; k += 1) {
          const sx = Math.max(0, Math.min(width - 1, x + k));
          acc += bufA[rowOffset + sx] * kernel[k + radius];
        }
        bufB[rowOffset + x] = acc;
      }
    }

    // Vertical Gaussian pass
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 1) {
        let acc = 0;
        for (let k = -radius; k <= radius; k += 1) {
          const sy = Math.max(0, Math.min(height - 1, y + k));
          acc += bufB[sy * width + x] * kernel[k + radius];
        }
        bufA[rowOffset + x] = acc;
      }
    }
  } else {
    // 3-pass separable box blur approximating Gaussian with total reach <= ceil(featherPx)
    const totalRadius = Math.max(3, Math.ceil(safeFeather));
    const r1 = Math.floor(totalRadius / 3);
    const r2 = Math.floor((totalRadius - r1) / 2);
    const r3 = Math.max(1, totalRadius - r1 - r2);
    for (const r of [r1, r2, r3]) {
      if (r <= 0) continue;
      applySeparableBoxPassHorizontal(bufA, bufB, width, height, r);
      applySeparableBoxPassVertical(bufB, bufA, width, height, r);
    }
  }

  const out = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    out[i] = clampByte(bufA[i]);
  }
  return out;
}

/**
 * Rasterizes a VectorPenPath, LassoSelectionPath, or polygon into a 1-channel
 * alpha mask (`Uint8Array` of length `width * height`, 0..255) with optional
 * edge feathering (blur radius in pixels) and Even-Odd or Non-Zero Winding fill rule.
 */
export function rasterizePathSelectionMask(
  source: VectorPenPath | LassoSelectionPath | readonly Point2D[],
  width: number,
  height: number,
  options: RasterizeMaskOptions = {},
): Uint8Array {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  if (safeW === 0 || safeH === 0) return new Uint8Array(0);

  let polygon: readonly Point2D[];
  let defaultFillRule: PathFillRule = "nonzero";
  let defaultFeatherPx = 0;

  if (isVectorPenPath(source)) {
    defaultFillRule = source.fillRule;
    polygon = flattenVectorPenPath(source, options.flatnessTolerance ?? 0.5);
  } else if (isLassoSelectionPath(source)) {
    defaultFillRule = source.fillRule;
    defaultFeatherPx = source.featherPx;
    polygon = source.points;
  } else {
    polygon = source;
  }

  const mask = new Uint8Array(safeW * safeH);
  if (polygon.length < 3) return mask;

  const fillRule = options.fillRule ?? defaultFillRule;
  const featherPx = options.featherPx ?? defaultFeatherPx;

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of polygon) {
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const startY = Math.max(0, Math.floor(minY));
  const endY = Math.min(safeH - 1, Math.ceil(maxY));
  const edgeCount = polygon.length;
  const intersections: { x: number; dir: number }[] = [];

  for (let y = startY; y <= endY; y += 1) {
    const py = y + 0.5;
    intersections.length = 0;

    for (let i = 0; i < edgeCount; i += 1) {
      const a = polygon[i];
      const b = polygon[(i + 1) % edgeCount];
      if (a.y <= py && b.y > py) {
        const ix = a.x + ((py - a.y) * (b.x - a.x)) / (b.y - a.y);
        intersections.push({ x: ix, dir: 1 });
      } else if (b.y <= py && a.y > py) {
        const ix = a.x + ((py - a.y) * (b.x - a.x)) / (b.y - a.y);
        intersections.push({ x: ix, dir: -1 });
      }
    }

    if (intersections.length < 2) continue;
    intersections.sort((u, v) => u.x - v.x);

    const rowOffset = y * safeW;
    if (fillRule === "evenodd") {
      for (let k = 0; k + 1 < intersections.length; k += 2) {
        const xStart = Math.max(0, Math.ceil(intersections[k].x - 0.5));
        const xEnd = Math.min(safeW - 1, Math.floor(intersections[k + 1].x - 0.5));
        for (let x = xStart; x <= xEnd; x += 1) {
          mask[rowOffset + x] = 255;
        }
      }
    } else {
      let winding = 0;
      for (let k = 0; k + 1 < intersections.length; k += 1) {
        winding += intersections[k].dir;
        if (winding !== 0) {
          const xStart = Math.max(0, Math.ceil(intersections[k].x - 0.5));
          const xEnd = Math.min(safeW - 1, Math.floor(intersections[k + 1].x - 0.5));
          for (let x = xStart; x <= xEnd; x += 1) {
            mask[rowOffset + x] = 255;
          }
        }
      }
    }
  }

  return featherPx > 0 ? applyFeatherToMask(mask, safeW, safeH, featherPx) : mask;
}

/**
 * Multiplies an RGBA buffer's alpha channel by a 1-channel selection mask (0..255)
 * to create a non-destructive cutout RGBA buffer.
 */
export function applyAlphaMaskToRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  mask: Uint8Array,
  width: number,
  height: number,
): Uint8ClampedArray {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const pixelCount = safeW * safeH;
  const out = new Uint8ClampedArray(pixelCount * 4);
  if (pixelCount === 0) return out;

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const maskAlpha = mask[i] ?? 0;
    const srcAlpha = rgba[idx + 3] ?? 0;
    const nextAlpha = Math.round((srcAlpha * maskAlpha) / 255);
    if (nextAlpha <= 0) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = 0;
    } else {
      out[idx] = rgba[idx] ?? 0;
      out[idx + 1] = rgba[idx + 1] ?? 0;
      out[idx + 2] = rgba[idx + 2] ?? 0;
      out[idx + 3] = nextAlpha;
    }
  }
  return out;
}

function blendChannel(base: number, upper: number, mode: ClippingBlendMode): number {
  const b = base / 255;
  const u = upper / 255;
  let result: number;
  switch (mode) {
    case "multiply":
      result = b * u;
      break;
    case "screen":
      result = 1 - (1 - b) * (1 - u);
      break;
    case "overlay":
      result = b < 0.5 ? 2 * b * u : 1 - 2 * (1 - b) * (1 - u);
      break;
    default:
      result = u;
      break;
  }
  return clampByte(result * 255);
}

/**
 * Pure clipping mask compositor: knocks out `upperRgba` using the alpha channel of
 * `baseRgba`. Pixels outside the base layer (where `baseA === 0`) are completely
 * clipped to transparent `(0, 0, 0, 0)`.
 */
export function applyClippingMaskComposite(
  baseRgba: Uint8ClampedArray | Uint8Array,
  upperRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: ClippingMaskCompositeOptions = {},
): Uint8ClampedArray {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const pixelCount = safeW * safeH;
  const out = new Uint8ClampedArray(pixelCount * 4);
  if (pixelCount === 0) return out;

  const upperOpacity = clamp(options.upperOpacity ?? 1, 0, 1);
  const blendMode = options.blendMode ?? "normal";
  const preserveBase = options.preserveBase ?? true;

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const baseA = baseRgba[idx + 3] ?? 0;
    if (baseA <= 0) {
      // Strictly clipped out outside the base shape
      continue;
    }

    const baseR = baseRgba[idx] ?? 0;
    const baseG = baseRgba[idx + 1] ?? 0;
    const baseB = baseRgba[idx + 2] ?? 0;

    const upperR = upperRgba[idx] ?? 0;
    const upperG = upperRgba[idx + 1] ?? 0;
    const upperB = upperRgba[idx + 2] ?? 0;
    const upperA = upperRgba[idx + 3] ?? 0;

    const ua = (upperA / 255) * upperOpacity;
    const blendedR = blendChannel(baseR, upperR, blendMode);
    const blendedG = blendChannel(baseG, upperG, blendMode);
    const blendedB = blendChannel(baseB, upperB, blendMode);

    if (preserveBase) {
      // Photoshop clipping mask (Porter-Duff source-atop): output alpha equals baseA
      const invUa = 1 - ua;
      out[idx] = clampByte(blendedR * ua + baseR * invUa);
      out[idx + 1] = clampByte(blendedG * ua + baseG * invUa);
      out[idx + 2] = clampByte(blendedB * ua + baseB * invUa);
      out[idx + 3] = baseA;
    } else {
      // Pure cutout (Porter-Duff source-in): output alpha equals baseA * ua
      const outA = clampByte(baseA * ua);
      if (outA <= 0) continue;
      out[idx] = blendedR;
      out[idx + 1] = blendedG;
      out[idx + 2] = blendedB;
      out[idx + 3] = outA;
    }
  }

  return out;
}
