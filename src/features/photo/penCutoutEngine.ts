/**
 * Pure Vector Path / Polygonal Lasso & Smooth Cubic Bézier Cutout Mask Engine.
 *
 * Zero DOM/canvas dependencies: operates on normalized [0..1] anchor points and
 * raw RGBA pixel buffers so BOTH live Photo Studio preview and exported PNG/WebP
 * canvases produce byte-identical cutout masks.
 */

export type PenCutoutCurveMode = "polygon" | "smooth_bezier";

export type PenCutoutPresetId =
  "center_diamond" | "product_arch" | "diagonal_slash" | "organic_oval" | "badge_hexagon";

export interface PenCutoutPoint {
  id: string;
  /** Normalized horizontal coordinate in [0..1]. */
  x: number;
  /** Normalized vertical coordinate in [0..1]. */
  y: number;
}

export interface PenCutoutConfig {
  enabled: boolean;
  bypassed: boolean;
  closed: boolean;
  curveMode: PenCutoutCurveMode;
  points: PenCutoutPoint[];
  /** Edge feather blur radius in pixels (0..40). */
  featherPx: number;
  /** Edge expansion (>0) or contraction (<0) in pixels (-20..20). */
  expandPx: number;
  /** When false: keep inside path (内側を残す). When true: keep outside path (外側を残す). */
  invert: boolean;
  /** Viewport-only interactive path overlay toggle — NEVER baked into exported pixels. */
  showPathOverlay: boolean;
  presetId: PenCutoutPresetId | null;
}

export interface PenCutoutImageDataLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface PenCutoutPresetMeta {
  readonly id: PenCutoutPresetId;
  readonly label: string;
  readonly description: string;
  readonly curveMode: PenCutoutCurveMode;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

export interface PenCutoutCubicSegment {
  p0x: number;
  p0y: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  p3x: number;
  p3y: number;
}

export const PEN_CUTOUT_FEATHER_MIN = 0;
export const PEN_CUTOUT_FEATHER_MAX = 40;
export const PEN_CUTOUT_EXPAND_MIN = -20;
export const PEN_CUTOUT_EXPAND_MAX = 20;
export const PEN_CUTOUT_MIN_CLOSED_POINTS = 3;

export const PEN_CUTOUT_PRESETS: readonly PenCutoutPresetMeta[] = [
  {
    id: "center_diamond",
    label: "中央ひし形切り抜き",
    description: "写真中央をひし形にシャープに切り抜く（直線パス）",
    curveMode: "polygon",
    points: [
      { x: 0.5, y: 0.1 },
      { x: 0.88, y: 0.5 },
      { x: 0.5, y: 0.9 },
      { x: 0.12, y: 0.5 },
    ],
  },
  {
    id: "product_arch",
    label: "商品アーチ（滑らか曲線）",
    description: "商品や人物向けの上部アーチ型シルエット（曲線ベジェ）",
    curveMode: "smooth_bezier",
    points: [
      { x: 0.5, y: 0.08 },
      { x: 0.78, y: 0.22 },
      { x: 0.82, y: 0.6 },
      { x: 0.78, y: 0.9 },
      { x: 0.5, y: 0.92 },
      { x: 0.22, y: 0.9 },
      { x: 0.18, y: 0.6 },
      { x: 0.22, y: 0.22 },
    ],
  },
  {
    id: "diagonal_slash",
    label: "斜めスラッシュ分割",
    description: "ダイナミックな斜めカッティングでサムネイル背景を分離",
    curveMode: "polygon",
    points: [
      { x: 0.22, y: 0.08 },
      { x: 0.92, y: 0.08 },
      { x: 0.78, y: 0.92 },
      { x: 0.08, y: 0.92 },
    ],
  },
  {
    id: "organic_oval",
    label: "やわらか楕円ポートレート",
    description: "人物やアイコン向けの滑らかな楕円切り抜き（曲線ベジェ）",
    curveMode: "smooth_bezier",
    points: [
      { x: 0.5, y: 0.1 },
      { x: 0.76, y: 0.2 },
      { x: 0.86, y: 0.5 },
      { x: 0.76, y: 0.8 },
      { x: 0.5, y: 0.9 },
      { x: 0.24, y: 0.8 },
      { x: 0.14, y: 0.5 },
      { x: 0.24, y: 0.2 },
    ],
  },
  {
    id: "badge_hexagon",
    label: "六角形バッジ切り抜き",
    description: "アイコン・ステッカー風の正六角形マスク（直線パス）",
    curveMode: "polygon",
    points: [
      { x: 0.5, y: 0.08 },
      { x: 0.86, y: 0.29 },
      { x: 0.86, y: 0.71 },
      { x: 0.5, y: 0.92 },
      { x: 0.14, y: 0.71 },
      { x: 0.14, y: 0.29 },
    ],
  },
];

let pointIdCounter = 0;

export function nextPenCutoutPointId(): string {
  pointIdCounter += 1;
  return `pen_pt_${pointIdCounter}`;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundCoord(value: number): number {
  return Math.round(clamp(value, 0, 1) * 10000) / 10000;
}

export function sanitizePenCutoutPoint(
  point: Partial<PenCutoutPoint> | null | undefined,
  fallbackId?: string,
): PenCutoutPoint {
  const id =
    typeof point?.id === "string" && point.id.trim().length > 0
      ? point.id.trim()
      : (fallbackId ?? nextPenCutoutPointId());
  return {
    id,
    x: roundCoord(typeof point?.x === "number" ? point.x : 0.5),
    y: roundCoord(typeof point?.y === "number" ? point.y : 0.5),
  };
}

export function createDefaultPenCutoutConfig(showPathOverlay = true): PenCutoutConfig {
  return {
    enabled: true,
    bypassed: false,
    closed: false,
    curveMode: "polygon",
    points: [],
    featherPx: 0,
    expandPx: 0,
    invert: false,
    showPathOverlay,
    presetId: null,
  };
}

export function clonePenCutoutConfig(config: PenCutoutConfig): PenCutoutConfig {
  return {
    enabled: Boolean(config.enabled),
    bypassed: Boolean(config.bypassed),
    closed: Boolean(config.closed),
    curveMode: config.curveMode === "smooth_bezier" ? "smooth_bezier" : "polygon",
    points: config.points.map((pt) => ({ id: pt.id, x: pt.x, y: pt.y })),
    featherPx: clamp(config.featherPx, PEN_CUTOUT_FEATHER_MIN, PEN_CUTOUT_FEATHER_MAX),
    expandPx: clamp(config.expandPx, PEN_CUTOUT_EXPAND_MIN, PEN_CUTOUT_EXPAND_MAX),
    invert: Boolean(config.invert),
    showPathOverlay: config.showPathOverlay !== false,
    presetId: config.presetId ?? null,
  };
}

function isValidPresetId(value: unknown): value is PenCutoutPresetId {
  return (
    value === "center_diamond" ||
    value === "product_arch" ||
    value === "diagonal_slash" ||
    value === "organic_oval" ||
    value === "badge_hexagon"
  );
}

export function normalizePenCutoutConfig(raw: unknown): PenCutoutConfig {
  const base = createDefaultPenCutoutConfig();
  if (!raw || typeof raw !== "object") {
    return base;
  }
  const obj = raw as Record<string, unknown>;
  const rawPoints = Array.isArray(obj.points) ? obj.points : [];
  const points: PenCutoutPoint[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < rawPoints.length; i += 1) {
    const entry = rawPoints[i];
    if (!entry || typeof entry !== "object") continue;
    const pt = sanitizePenCutoutPoint(entry as Partial<PenCutoutPoint>, `pen_pt_${i + 1}`);
    let uniqueId = pt.id;
    let suffix = 1;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${pt.id}_${suffix}`;
      suffix += 1;
    }
    seenIds.add(uniqueId);
    points.push({ id: uniqueId, x: pt.x, y: pt.y });
  }

  const closed = Boolean(obj.closed) && points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS;
  const curveMode: PenCutoutCurveMode =
    obj.curveMode === "smooth_bezier" ? "smooth_bezier" : "polygon";
  const featherPx =
    typeof obj.featherPx === "number"
      ? clamp(Math.round(obj.featherPx * 10) / 10, PEN_CUTOUT_FEATHER_MIN, PEN_CUTOUT_FEATHER_MAX)
      : 0;
  const expandPx =
    typeof obj.expandPx === "number"
      ? clamp(Math.round(obj.expandPx * 10) / 10, PEN_CUTOUT_EXPAND_MIN, PEN_CUTOUT_EXPAND_MAX)
      : 0;

  return {
    enabled: obj.enabled === undefined ? true : Boolean(obj.enabled),
    bypassed: Boolean(obj.bypassed),
    closed,
    curveMode,
    points,
    featherPx,
    expandPx,
    invert: Boolean(obj.invert),
    showPathOverlay: obj.showPathOverlay === undefined ? true : Boolean(obj.showPathOverlay),
    presetId: isValidPresetId(obj.presetId) ? obj.presetId : null,
  };
}

/**
 * Returns true when the pen cutout will actually modify output pixels.
 * When false, `applyPenCutoutToImageData` returns pixels bit-identically untouched.
 */
export function hasActivePenCutout(config: PenCutoutConfig | null | undefined): boolean {
  if (!config) return false;
  return Boolean(
    config.enabled &&
      !config.bypassed &&
      config.closed &&
      config.points.length >= PEN_CUTOUT_MIN_CLOSED_POINTS,
  );
}

export function isDefaultPenCutoutConfig(config: PenCutoutConfig | null | undefined): boolean {
  if (!config) return true;
  return (
    config.points.length === 0 &&
    !config.closed &&
    config.curveMode === "polygon" &&
    config.featherPx === 0 &&
    config.expandPx === 0 &&
    !config.invert &&
    config.presetId === null
  );
}

export function resetPenCutoutConfig(showPathOverlay = true): PenCutoutConfig {
  return createDefaultPenCutoutConfig(showPathOverlay);
}

export function togglePenCutoutEnabled(config: PenCutoutConfig): PenCutoutConfig {
  return {
    ...clonePenCutoutConfig(config),
    enabled: !config.enabled,
  };
}

export function togglePenCutoutBypass(config: PenCutoutConfig): PenCutoutConfig {
  return {
    ...clonePenCutoutConfig(config),
    bypassed: !config.bypassed,
  };
}

export function addPenCutoutPoint(
  config: PenCutoutConfig,
  point: { x: number; y: number; id?: string },
): PenCutoutConfig {
  const next = clonePenCutoutConfig(config);
  const newPt = sanitizePenCutoutPoint({
    id: point.id ?? nextPenCutoutPointId(),
    x: point.x,
    y: point.y,
  });
  next.points.push(newPt);
  next.presetId = null;
  return next;
}

/**
 * Inserts a new vertex onto the closest edge segment of an existing path
 * (used when clicking the viewport while a closed contour is being refined).
 */
export function insertPenCutoutPointOnNearestEdge(
  config: PenCutoutConfig,
  point: { x: number; y: number; id?: string },
): PenCutoutConfig {
  const next = clonePenCutoutConfig(config);
  const newPt = sanitizePenCutoutPoint({
    id: point.id ?? nextPenCutoutPointId(),
    x: point.x,
    y: point.y,
  });
  const n = next.points.length;
  if (n < 2) {
    next.points.push(newPt);
    next.presetId = null;
    return next;
  }

  const segCount = next.closed ? n : n - 1;
  let bestInsertIdx = n;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let i = 0; i < segCount; i += 1) {
    const a = next.points[i];
    const b = next.points[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-10) {
      t = clamp(((newPt.x - a.x) * dx + (newPt.y - a.y) * dy) / lenSq, 0, 1);
    }
    const projX = a.x + dx * t;
    const projY = a.y + dy * t;
    const distSq = (newPt.x - projX) ** 2 + (newPt.y - projY) ** 2;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestInsertIdx = i + 1;
    }
  }

  next.points.splice(bestInsertIdx, 0, newPt);
  next.presetId = null;
  return next;
}

export function updatePenCutoutPoint(
  config: PenCutoutConfig,
  pointId: string,
  patch: Partial<Pick<PenCutoutPoint, "x" | "y">>,
): PenCutoutConfig {
  const next = clonePenCutoutConfig(config);
  const idx = next.points.findIndex((pt) => pt.id === pointId);
  if (idx === -1) return next;
  const current = next.points[idx];
  next.points[idx] = {
    id: current.id,
    x: patch.x !== undefined ? roundCoord(patch.x) : current.x,
    y: patch.y !== undefined ? roundCoord(patch.y) : current.y,
  };
  next.presetId = null;
  return next;
}

export function removePenCutoutPoint(config: PenCutoutConfig, pointId: string): PenCutoutConfig {
  const next = clonePenCutoutConfig(config);
  next.points = next.points.filter((pt) => pt.id !== pointId);
  if (next.points.length < PEN_CUTOUT_MIN_CLOSED_POINTS) {
    next.closed = false;
  }
  next.presetId = null;
  return next;
}

export function removeLastPenCutoutPoint(config: PenCutoutConfig): PenCutoutConfig {
  const next = clonePenCutoutConfig(config);
  if (next.points.length === 0) return next;
  next.points.pop();
  if (next.points.length < PEN_CUTOUT_MIN_CLOSED_POINTS) {
    next.closed = false;
  }
  next.presetId = null;
  return next;
}

export function closePenCutoutPath(config: PenCutoutConfig): PenCutoutConfig {
  const next = clonePenCutoutConfig(config);
  if (next.points.length < PEN_CUTOUT_MIN_CLOSED_POINTS) {
    return next;
  }
  next.closed = true;
  next.enabled = true;
  next.bypassed = false;
  return next;
}

export function reopenPenCutoutPath(config: PenCutoutConfig): PenCutoutConfig {
  const next = clonePenCutoutConfig(config);
  next.closed = false;
  next.presetId = null;
  return next;
}

export function applyPenCutoutPreset(
  presetId: PenCutoutPresetId,
  current?: PenCutoutConfig | null,
): PenCutoutConfig {
  const preset = PEN_CUTOUT_PRESETS.find((entry) => entry.id === presetId);
  if (!preset) {
    return current ? clonePenCutoutConfig(current) : createDefaultPenCutoutConfig();
  }
  return {
    enabled: true,
    bypassed: false,
    closed: true,
    curveMode: preset.curveMode,
    points: preset.points.map((pt, index) => ({
      id: `${presetId}_pt_${index + 1}`,
      x: roundCoord(pt.x),
      y: roundCoord(pt.y),
    })),
    featherPx: current?.featherPx ?? 0,
    expandPx: current?.expandPx ?? 0,
    invert: current?.invert ?? false,
    showPathOverlay: current?.showPathOverlay ?? true,
    presetId,
  };
}

/**
 * Converts a sequence of anchor points into smooth Catmull-Rom cubic Bézier segments
 * that pass through every anchor point with C1 continuity.
 */
export function buildCatmullRomCubicSegments(
  points: ReadonlyArray<{ x: number; y: number }>,
  closed: boolean,
  scaleX = 1,
  scaleY = 1,
): PenCutoutCubicSegment[] {
  const n = points.length;
  if (n < 2) return [];
  const segCount = closed ? n : n - 1;
  const segments: PenCutoutCubicSegment[] = [];

  for (let i = 0; i < segCount; i += 1) {
    const p0 = closed ? points[(i - 1 + n) % n] : points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = closed ? points[(i + 1) % n] : points[i + 1];
    const p3 = closed ? points[(i + 2) % n] : points[Math.min(n - 1, i + 2)];

    const p0x = p1.x * scaleX;
    const p0y = p1.y * scaleY;
    const p3x = p2.x * scaleX;
    const p3y = p2.y * scaleY;

    const c1x = p0x + ((p2.x - p0.x) * scaleX) / 6;
    const c1y = p0y + ((p2.y - p0.y) * scaleY) / 6;
    const c2x = p3x - ((p3.x - p1.x) * scaleX) / 6;
    const c2y = p3y - ((p3.y - p1.y) * scaleY) / 6;

    segments.push({ p0x, p0y, c1x, c1y, c2x, c2y, p3x, p3y });
  }

  return segments;
}

/**
 * Generates an SVG `d` path string in [0..coordScale] coordinate space so the
 * interactive viewport overlay matches the rasterized cutout boundary 1:1.
 */
export function buildPenCutoutSvgPath(
  points: ReadonlyArray<{ x: number; y: number }>,
  curveMode: PenCutoutCurveMode,
  closed: boolean,
  coordScale = 100,
): string {
  const n = points.length;
  if (n === 0) return "";
  const fmt = (v: number) => (Math.round(v * 100) / 100).toString();

  if (n === 1) {
    return `M ${fmt(points[0].x * coordScale)} ${fmt(points[0].y * coordScale)}`;
  }

  if (curveMode === "smooth_bezier" && n >= 3) {
    const segs = buildCatmullRomCubicSegments(points, closed, coordScale, coordScale);
    if (segs.length === 0) return "";
    const parts: string[] = [`M ${fmt(segs[0].p0x)} ${fmt(segs[0].p0y)}`];
    for (const seg of segs) {
      parts.push(
        `C ${fmt(seg.c1x)} ${fmt(seg.c1y)} ${fmt(seg.c2x)} ${fmt(seg.c2y)} ${fmt(seg.p3x)} ${fmt(seg.p3y)}`,
      );
    }
    if (closed) parts.push("Z");
    return parts.join(" ");
  }

  const parts: string[] = [`M ${fmt(points[0].x * coordScale)} ${fmt(points[0].y * coordScale)}`];
  for (let i = 1; i < n; i += 1) {
    parts.push(`L ${fmt(points[i].x * coordScale)} ${fmt(points[i].y * coordScale)}`);
  }
  if (closed && n >= 3) {
    parts.push("Z");
  }
  return parts.join(" ");
}

/**
 * Flattens a closed polygonal or smooth Catmull-Rom cubic Bézier contour into
 * dense sub-pixel polyline vertices in pixel space.
 */
export function flattenPenCutoutContour(
  points: ReadonlyArray<{ x: number; y: number }>,
  curveMode: PenCutoutCurveMode,
  width: number,
  height: number,
): Float32Array {
  const n = points.length;
  if (n < PEN_CUTOUT_MIN_CLOSED_POINTS || width <= 0 || height <= 0) {
    return new Float32Array(0);
  }

  if (curveMode === "polygon") {
    const coords = new Float32Array(n * 2);
    for (let i = 0; i < n; i += 1) {
      coords[i * 2] = points[i].x * width;
      coords[i * 2 + 1] = points[i].y * height;
    }
    return coords;
  }

  const segs = buildCatmullRomCubicSegments(points, true, width, height);
  const vertices: number[] = [];

  for (const seg of segs) {
    const chord = Math.hypot(seg.p3x - seg.p0x, seg.p3y - seg.p0y);
    const ctrlLen =
      Math.hypot(seg.c1x - seg.p0x, seg.c1y - seg.p0y) +
      Math.hypot(seg.c2x - seg.c1x, seg.c2y - seg.c1y) +
      Math.hypot(seg.p3x - seg.c2x, seg.p3y - seg.c2y);
    const approxLen = Math.max(chord, ctrlLen);
    const steps = Math.max(10, Math.min(48, Math.ceil(approxLen / 2.5)));

    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      const mt = 1 - t;
      const mt2 = mt * mt;
      const t2 = t * t;
      const a = mt2 * mt;
      const b = 3 * mt2 * t;
      const c = 3 * mt * t2;
      const d = t2 * t;
      vertices.push(
        a * seg.p0x + b * seg.c1x + c * seg.c2x + d * seg.p3x,
        a * seg.p0y + b * seg.c1y + c * seg.c2y + d * seg.p3y,
      );
    }
  }

  return Float32Array.from(vertices);
}

/**
 * Separable O(W*H) monotonic-deque 1D morphological dilation (isMax=true) or
 * erosion (isMax=false) on a float mask [0..1].
 */
function applyMorphology1D(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
  isMax: boolean,
): void {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  const tmp = new Float32Array(width * height);
  const maxDim = Math.max(width, height);
  const deque = new Int32Array(maxDim);

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    let head = 0;
    let tail = 0;
    const initEnd = Math.min(width - 1, radius);
    for (let i = 0; i <= initEnd; i += 1) {
      const v = src[rowOff + i];
      while (
        tail > head &&
        (isMax ? src[rowOff + deque[tail - 1]] <= v : src[rowOff + deque[tail - 1]] >= v)
      ) {
        tail -= 1;
      }
      deque[tail] = i;
      tail += 1;
    }
    for (let x = 0; x < width; x += 1) {
      const winStart = x - radius;
      while (head < tail && deque[head] < winStart) {
        head += 1;
      }
      tmp[rowOff + x] = src[rowOff + deque[head]];

      const nextIdx = x + radius + 1;
      if (nextIdx < width) {
        const v = src[rowOff + nextIdx];
        while (
          tail > head &&
          (isMax ? src[rowOff + deque[tail - 1]] <= v : src[rowOff + deque[tail - 1]] >= v)
        ) {
          tail -= 1;
        }
        deque[tail] = nextIdx;
        tail += 1;
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x += 1) {
    let head = 0;
    let tail = 0;
    const initEnd = Math.min(height - 1, radius);
    for (let i = 0; i <= initEnd; i += 1) {
      const v = tmp[i * width + x];
      while (
        tail > head &&
        (isMax ? tmp[deque[tail - 1] * width + x] <= v : tmp[deque[tail - 1] * width + x] >= v)
      ) {
        tail -= 1;
      }
      deque[tail] = i;
      tail += 1;
    }
    for (let y = 0; y < height; y += 1) {
      const winStart = y - radius;
      while (head < tail && deque[head] < winStart) {
        head += 1;
      }
      dst[y * width + x] = tmp[deque[head] * width + x];

      const nextIdx = y + radius + 1;
      if (nextIdx < height) {
        const v = tmp[nextIdx * width + x];
        while (
          tail > head &&
          (isMax ? tmp[deque[tail - 1] * width + x] <= v : tmp[deque[tail - 1] * width + x] >= v)
        ) {
          tail -= 1;
        }
        deque[tail] = nextIdx;
        tail += 1;
      }
    }
  }
}

/**
 * Separable O(W*H) running-sum box blur pass (edge-clamped so shapes touching
 * the canvas boundary keep full opacity along the document border).
 */
function applyBoxBlurPass(
  src: Float32Array,
  dst: Float32Array,
  tmp: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  const kernelSize = radius * 2 + 1;
  const invKernel = 1 / kernelSize;

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    let sum = src[rowOff] * (radius + 1);
    for (let i = 1; i <= radius; i += 1) {
      const idx = Math.min(width - 1, i);
      sum += src[rowOff + idx];
    }
    for (let x = 0; x < width; x += 1) {
      tmp[rowOff + x] = sum * invKernel;
      const addIdx = Math.min(width - 1, x + radius + 1);
      const remIdx = Math.max(0, x - radius);
      sum += src[rowOff + addIdx] - src[rowOff + remIdx];
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x += 1) {
    let sum = tmp[x] * (radius + 1);
    for (let i = 1; i <= radius; i += 1) {
      const idx = Math.min(height - 1, i);
      sum += tmp[idx * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      dst[y * width + x] = sum * invKernel;
      const addIdx = Math.min(height - 1, y + radius + 1);
      const remIdx = Math.max(0, y - radius);
      sum += tmp[addIdx * width + x] - tmp[remIdx * width + x];
    }
  }
}

/**
 * Rasterizes a closed PenCutoutConfig into a per-pixel float alpha coverage mask [0..1]
 * using 4× vertical supersampled analytic horizontal scanline coverage,
 * optional morphological expand/contract, 3-pass separable Gaussian-approx feather,
 * and optional inside/outside inversion.
 */
export function rasterizePenCutoutMask(
  width: number,
  height: number,
  config: PenCutoutConfig,
): Float32Array {
  const pixelCount = Math.max(0, width * height);
  const mask = new Float32Array(pixelCount);
  if (pixelCount === 0 || !hasActivePenCutout(config)) {
    mask.fill(1);
    return mask;
  }

  const contour = flattenPenCutoutContour(config.points, config.curveMode, width, height);
  const vertCount = contour.length >>> 1;
  if (vertCount < PEN_CUTOUT_MIN_CLOSED_POINTS) {
    mask.fill(1);
    return mask;
  }

  // Precompute bounding Y range to skip empty scanlines quickly
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < vertCount; i += 1) {
    const py = contour[i * 2 + 1];
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const startRow = Math.max(0, Math.floor(minY));
  const endRow = Math.min(height - 1, Math.ceil(maxY));
  const subSamples = 4;
  const subWeight = 1 / subSamples;
  const intersections: number[] = [];

  for (let y = startRow; y <= endRow; y += 1) {
    const rowOff = y * width;
    for (let s = 0; s < subSamples; s += 1) {
      const sy = y + (s + 0.5) * subWeight;
      intersections.length = 0;

      for (let i = 0; i < vertCount; i += 1) {
        const j = i + 1 === vertCount ? 0 : i + 1;
        const x0 = contour[i * 2];
        const y0 = contour[i * 2 + 1];
        const x1 = contour[j * 2];
        const y1 = contour[j * 2 + 1];

        if ((y0 <= sy && y1 > sy) || (y1 <= sy && y0 > sy)) {
          const t = (sy - y0) / (y1 - y0);
          intersections.push(x0 + t * (x1 - x0));
        }
      }

      const count = intersections.length;
      if (count < 2) continue;

      // Insertion sort (small array per scanline)
      for (let a = 1; a < count; a += 1) {
        const key = intersections[a];
        let b = a - 1;
        while (b >= 0 && intersections[b] > key) {
          intersections[b + 1] = intersections[b];
          b -= 1;
        }
        intersections[b + 1] = key;
      }

      for (let k = 0; k + 1 < count; k += 2) {
        const xStart = Math.max(0, intersections[k]);
        const xEnd = Math.min(width, intersections[k + 1]);
        if (xEnd <= xStart) continue;

        const firstPix = Math.floor(xStart);
        const lastPix = Math.min(width - 1, Math.floor(xEnd - 1e-7));

        if (firstPix === lastPix) {
          mask[rowOff + firstPix] += (xEnd - xStart) * subWeight;
        } else {
          mask[rowOff + firstPix] += (firstPix + 1 - xStart) * subWeight;
          for (let px = firstPix + 1; px < lastPix; px += 1) {
            mask[rowOff + px] += subWeight;
          }
          mask[rowOff + lastPix] += (xEnd - lastPix) * subWeight;
        }
      }
    }
  }

  // Clamp scanline coverage to [0..1]
  for (let i = 0; i < pixelCount; i += 1) {
    const v = mask[i];
    if (v < 0) mask[i] = 0;
    else if (v > 1) mask[i] = 1;
  }

  // Optional morphological expand (>0) or contract (<0)
  const expandPx = clamp(config.expandPx, PEN_CUTOUT_EXPAND_MIN, PEN_CUTOUT_EXPAND_MAX);
  let activeMask = mask;
  if (Math.abs(expandPx) >= 0.5) {
    const radius = Math.round(Math.abs(expandPx));
    const morphed = new Float32Array(pixelCount);
    applyMorphology1D(activeMask, morphed, width, height, radius, expandPx > 0);
    activeMask = morphed;
  }

  // Optional separable 3-pass Gaussian-approximated feather blur
  const featherPx = clamp(config.featherPx, PEN_CUTOUT_FEATHER_MIN, PEN_CUTOUT_FEATHER_MAX);
  if (featherPx > 0.05) {
    const radius = Math.max(1, Math.round(featherPx * 0.55));
    let srcBuf = activeMask;
    let dstBuf = new Float32Array(pixelCount);
    const tmpBuf = new Float32Array(pixelCount);
    const passes = featherPx < 2 ? 2 : 3;
    for (let p = 0; p < passes; p += 1) {
      applyBoxBlurPass(srcBuf, dstBuf, tmpBuf, width, height, radius);
      const swap = srcBuf;
      srcBuf = dstBuf;
      dstBuf = swap;
    }
    if (featherPx < 1) {
      const blend = featherPx;
      const invBlend = 1 - blend;
      for (let i = 0; i < pixelCount; i += 1) {
        srcBuf[i] = activeMask[i] * invBlend + srcBuf[i] * blend;
      }
    }
    activeMask = srcBuf;
  }

  // Optional inside/outside inversion
  if (config.invert) {
    for (let i = 0; i < pixelCount; i += 1) {
      activeMask[i] = 1 - clamp(activeMask[i], 0, 1);
    }
  } else {
    for (let i = 0; i < pixelCount; i += 1) {
      activeMask[i] = clamp(activeMask[i], 0, 1);
    }
  }

  return activeMask;
}

/**
 * Pure non-mutating RGBA buffer cutout.
 * When `!hasActivePenCutout(config)`, returns `srcData` untouched.
 */
export function applyPenCutoutToRgba(
  srcData: Uint8ClampedArray,
  width: number,
  height: number,
  config: PenCutoutConfig,
): Uint8ClampedArray {
  if (width <= 0 || height <= 0 || srcData.length < width * height * 4) {
    return srcData;
  }
  if (!hasActivePenCutout(config)) {
    return srcData;
  }

  const mask = rasterizePenCutoutMask(width, height, config);
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(srcData.length);

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const srcAlpha = srcData[idx + 3];
    const m = mask[i];
    if (srcAlpha === 0 || m <= 0) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = 0;
    } else if (m >= 1) {
      out[idx] = srcData[idx];
      out[idx + 1] = srcData[idx + 1];
      out[idx + 2] = srcData[idx + 2];
      out[idx + 3] = srcAlpha;
    } else {
      const nextAlpha = Math.max(0, Math.min(255, Math.round(srcAlpha * m)));
      if (nextAlpha === 0) {
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = 0;
      } else {
        out[idx] = srcData[idx];
        out[idx + 1] = srcData[idx + 1];
        out[idx + 2] = srcData[idx + 2];
        out[idx + 3] = nextAlpha;
      }
    }
  }

  return out;
}

/**
 * Applies the Pen Cutout Mask to an ImageData (or ImageData-like buffer) in-place and returns it.
 * When `!enabled || bypassed || !closed || points.length < 3`, pixels remain bit-identically untouched.
 * Used identically in BOTH live Photo Studio preview AND exported PNG/WebP canvases.
 */
export function applyPenCutoutToImageData<T extends PenCutoutImageDataLike>(
  src: T,
  config?: PenCutoutConfig | null,
): T {
  if (!config || !hasActivePenCutout(config)) {
    return src;
  }
  const masked = applyPenCutoutToRgba(src.data, src.width, src.height, config);
  if (masked !== src.data) {
    src.data.set(masked);
  }
  return src;
}
