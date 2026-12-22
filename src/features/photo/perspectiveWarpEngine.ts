export interface PerspectivePoint2D {
  readonly x: number;
  readonly y: number;
}

export type PerspectiveCornerKey = "topLeft" | "topRight" | "bottomRight" | "bottomLeft";

export type PerspectiveCornerIndex = 0 | 1 | 2 | 3;

export type PerspectiveQuadCorners = readonly [
  PerspectivePoint2D,
  PerspectivePoint2D,
  PerspectivePoint2D,
  PerspectivePoint2D,
];

export type PerspectiveInterpolationMode = "bilinear" | "bicubic";

export type PerspectiveWarpPresetId =
  | "vertical_keystone_fix"
  | "horizontal_keystone_fix"
  | "mockup_right_angle"
  | "mockup_left_angle"
  | "floor_tilt"
  | "reset";

export interface PerspectiveWarpConfig {
  readonly enabled: boolean;
  readonly bypassed: boolean;
  /**
   * Normalized 4-corner destination quad `[topLeft, topRight, bottomRight, bottomLeft]`
   * in canvas/layer coordinates (safe range `-0.5..1.5`).
   */
  readonly corners: PerspectiveQuadCorners;
  /** Convenience vertical keystone slider (`-50..+50`). */
  readonly verticalKeystone: number;
  /** Convenience horizontal keystone slider (`-50..+50`). */
  readonly horizontalKeystone: number;
  /** Pixel resampling filter (`"bicubic"` Catmull-Rom default for crisp edges). */
  readonly interpolation: PerspectiveInterpolationMode;
  /** Shows 3×3 perspective wireframe guides in interactive viewport only (never baked into pixels). */
  readonly showGridOverlay: boolean;
  readonly presetId: PerspectiveWarpPresetId | null;
}

export interface PerspectiveWarpPresetMeta {
  readonly id: Exclude<PerspectiveWarpPresetId, "reset">;
  readonly label: string;
  readonly description: string;
  readonly verticalKeystone: number;
  readonly horizontalKeystone: number;
  readonly corners: PerspectiveQuadCorners;
}

export interface PerspectiveCornerMeta {
  readonly index: PerspectiveCornerIndex;
  readonly key: PerspectiveCornerKey;
  readonly label: string;
  readonly title: string;
}

export type Homography3x3 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface PerspectiveGridLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface PerspectiveImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export const PERSPECTIVE_CORNER_MIN = -0.5;
export const PERSPECTIVE_CORNER_MAX = 1.5;
export const PERSPECTIVE_KEYSTONE_MIN = -50;
export const PERSPECTIVE_KEYSTONE_MAX = 50;

const KEYSTONE_MAX_INSET = 0.24;
const IDENTITY_EPSILON = 1e-4;
const MIN_QUAD_CROSS = 1e-4;
const MIN_QUAD_AREA = 1e-3;
const MIN_HOMOGRAPHY_DET = 1e-8;

export const PERSPECTIVE_CORNER_META: readonly PerspectiveCornerMeta[] = [
  { index: 0, key: "topLeft", label: "左上", title: "左上の四隅ハンドル" },
  { index: 1, key: "topRight", label: "右上", title: "右上の四隅ハンドル" },
  { index: 2, key: "bottomRight", label: "右下", title: "右下の四隅ハンドル" },
  { index: 3, key: "bottomLeft", label: "左下", title: "左下の四隅ハンドル" },
];

export const UNIT_SQUARE_CORNERS: PerspectiveQuadCorners = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

export const IDENTITY_HOMOGRAPHY_3X3: Homography3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundCoord(value: number): number {
  return Math.round(clamp(value, PERSPECTIVE_CORNER_MIN, PERSPECTIVE_CORNER_MAX) * 1000) / 1000;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clampPerspectiveCornerCoord(value: number): number {
  return roundCoord(value);
}

export function clampPerspectiveKeystone(value: number): number {
  return Math.round(clamp(value, PERSPECTIVE_KEYSTONE_MIN, PERSPECTIVE_KEYSTONE_MAX) * 10) / 10;
}

export function createDefaultPerspectiveCorners(): PerspectiveQuadCorners {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

export function clonePerspectiveCorners(corners: PerspectiveQuadCorners): PerspectiveQuadCorners {
  return [
    { x: corners[0].x, y: corners[0].y },
    { x: corners[1].x, y: corners[1].y },
    { x: corners[2].x, y: corners[2].y },
    { x: corners[3].x, y: corners[3].y },
  ];
}

export function createDefaultPerspectiveWarpConfig(): PerspectiveWarpConfig {
  return {
    enabled: true,
    bypassed: false,
    corners: createDefaultPerspectiveCorners(),
    verticalKeystone: 0,
    horizontalKeystone: 0,
    interpolation: "bicubic",
    showGridOverlay: true,
    presetId: null,
  };
}

export function clonePerspectiveWarpConfig(config: PerspectiveWarpConfig): PerspectiveWarpConfig {
  return {
    enabled: config.enabled,
    bypassed: config.bypassed,
    corners: clonePerspectiveCorners(config.corners),
    verticalKeystone: config.verticalKeystone,
    horizontalKeystone: config.horizontalKeystone,
    interpolation: config.interpolation,
    showGridOverlay: config.showGridOverlay,
    presetId: config.presetId,
  };
}

export function resetPerspectiveWarpConfig(showGridOverlay = true): PerspectiveWarpConfig {
  return {
    ...createDefaultPerspectiveWarpConfig(),
    showGridOverlay,
  };
}

/**
 * Symmetrically computes a 4-corner quad from vertical & horizontal keystone sliders (`-50..+50`).
 * - Negative vertical keystone narrows the bottom edge (corrects upward camera tilt on buildings).
 * - Positive vertical keystone narrows the top edge (corrects downward camera tilt).
 * - Positive horizontal keystone narrows the right edge; negative narrows the left edge.
 */
export function buildCornersFromKeystone(
  verticalKeystone: number,
  horizontalKeystone: number,
): PerspectiveQuadCorners {
  const kv = clampPerspectiveKeystone(verticalKeystone) / PERSPECTIVE_KEYSTONE_MAX;
  const kh = clampPerspectiveKeystone(horizontalKeystone) / PERSPECTIVE_KEYSTONE_MAX;

  const topInsetX = kv > 0 ? kv * KEYSTONE_MAX_INSET : 0;
  const bottomInsetX = kv < 0 ? -kv * KEYSTONE_MAX_INSET : 0;
  const rightInsetY = kh > 0 ? kh * KEYSTONE_MAX_INSET : 0;
  const leftInsetY = kh < 0 ? -kh * KEYSTONE_MAX_INSET : 0;

  return [
    { x: roundCoord(topInsetX), y: roundCoord(leftInsetY) },
    { x: roundCoord(1 - topInsetX), y: roundCoord(rightInsetY) },
    { x: roundCoord(1 - bottomInsetX), y: roundCoord(1 - rightInsetY) },
    { x: roundCoord(bottomInsetX), y: roundCoord(1 - leftInsetY) },
  ];
}

export const PERSPECTIVE_WARP_PRESETS: readonly PerspectiveWarpPresetMeta[] = [
  {
    id: "vertical_keystone_fix",
    label: "建築あおり補正（縦）",
    description: "見上げて撮影した建物や柱の垂直方向のすぼまりを真っすぐ補正",
    verticalKeystone: -28,
    horizontalKeystone: 0,
    corners: buildCornersFromKeystone(-28, 0),
  },
  {
    id: "horizontal_keystone_fix",
    label: "横方向の台形補正",
    description: "斜め横から撮った看板・壁面・額縁の水平パースを補正",
    verticalKeystone: 0,
    horizontalKeystone: 26,
    corners: buildCornersFromKeystone(0, 26),
  },
  {
    id: "mockup_right_angle",
    label: "斜めモックアップ（右傾き）",
    description: "右奥へ向かうスマホ・看板・ディスプレイ枠へ自然に遠近はめ込み",
    verticalKeystone: 0,
    horizontalKeystone: 0,
    corners: [
      { x: 0.08, y: 0.06 },
      { x: 0.92, y: 0.17 },
      { x: 0.88, y: 0.86 },
      { x: 0.12, y: 0.94 },
    ],
  },
  {
    id: "mockup_left_angle",
    label: "斜めモックアップ（左傾き）",
    description: "左奥へ向かうスマホ・看板・ポスター枠へ自然に遠近はめ込み",
    verticalKeystone: 0,
    horizontalKeystone: 0,
    corners: [
      { x: 0.08, y: 0.17 },
      { x: 0.92, y: 0.06 },
      { x: 0.88, y: 0.94 },
      { x: 0.12, y: 0.86 },
    ],
  },
  {
    id: "floor_tilt",
    label: "奥行きフロア配置",
    description: "床面やテーブルへ寝かせた奥行きのあるパース変形を適用",
    verticalKeystone: 0,
    horizontalKeystone: 0,
    corners: [
      { x: 0.22, y: 0.34 },
      { x: 0.78, y: 0.34 },
      { x: 0.96, y: 0.94 },
      { x: 0.04, y: 0.94 },
    ],
  },
];

export function isIdentityPerspectiveCorners(corners: PerspectiveQuadCorners): boolean {
  for (let i = 0; i < 4; i += 1) {
    if (
      Math.abs(corners[i].x - UNIT_SQUARE_CORNERS[i].x) >= IDENTITY_EPSILON ||
      Math.abs(corners[i].y - UNIT_SQUARE_CORNERS[i].y) >= IDENTITY_EPSILON
    ) {
      return false;
    }
  }
  return true;
}

export function isIdentityPerspectiveWarpConfig(config: PerspectiveWarpConfig): boolean {
  return (
    isIdentityPerspectiveCorners(config.corners) &&
    Math.abs(config.verticalKeystone) < IDENTITY_EPSILON &&
    Math.abs(config.horizontalKeystone) < IDENTITY_EPSILON
  );
}

export function hasActivePerspectiveWarp(config: PerspectiveWarpConfig): boolean {
  return config.enabled && !config.bypassed && !isIdentityPerspectiveCorners(config.corners);
}

/**
 * Computes signed shoelace area of a 4-point quad in screen coordinates (+x right, +y down).
 * Positive area corresponds to clockwise winding (`topLeft -> topRight -> bottomRight -> bottomLeft`).
 */
export function computeQuadSignedArea(corners: PerspectiveQuadCorners): number {
  let sum = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/**
 * Checks whether a 4-corner quad is strictly convex, non-degenerate, finite, and maintains
 * clockwise orientation in screen coordinates (`topLeft -> topRight -> bottomRight -> bottomLeft`).
 */
export function isValidConvexPerspectiveQuad(corners: PerspectiveQuadCorners): boolean {
  for (let i = 0; i < 4; i += 1) {
    const pt = corners[i];
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return false;
    }
    if (
      pt.x < PERSPECTIVE_CORNER_MIN - 1e-6 ||
      pt.x > PERSPECTIVE_CORNER_MAX + 1e-6 ||
      pt.y < PERSPECTIVE_CORNER_MIN - 1e-6 ||
      pt.y > PERSPECTIVE_CORNER_MAX + 1e-6
    ) {
      return false;
    }
  }

  if (computeQuadSignedArea(corners) < MIN_QUAD_AREA) {
    return false;
  }

  for (let i = 0; i < 4; i += 1) {
    const p0 = corners[i];
    const p1 = corners[(i + 1) % 4];
    const p2 = corners[(i + 2) % 4];
    const e1x = p1.x - p0.x;
    const e1y = p1.y - p0.y;
    const e2x = p2.x - p1.x;
    const e2y = p2.y - p1.y;
    const cross = e1x * e2y - e1y * e2x;
    if (cross <= MIN_QUAD_CROSS) {
      return false;
    }
  }

  return true;
}

/**
 * Safely clamps a proposed single-corner move so the quad never collapses, flips, or self-intersects.
 * If the proposed point breaks convexity, binary-searches along the segment from the previous valid
 * corner toward the proposed point to preserve smooth drag clamping right up to the safe boundary.
 */
export function clampCornerUpdateToValidQuad(
  currentCorners: PerspectiveQuadCorners,
  cornerIndex: PerspectiveCornerIndex,
  proposed: Partial<PerspectivePoint2D>,
): PerspectiveQuadCorners {
  const safeBase = isValidConvexPerspectiveQuad(currentCorners)
    ? clonePerspectiveCorners(currentCorners)
    : createDefaultPerspectiveCorners();

  const origin = safeBase[cornerIndex];
  const target: PerspectivePoint2D = {
    x: proposed.x !== undefined ? clampPerspectiveCornerCoord(proposed.x) : origin.x,
    y: proposed.y !== undefined ? clampPerspectiveCornerCoord(proposed.y) : origin.y,
  };

  const withPoint = (pt: PerspectivePoint2D): PerspectiveQuadCorners => {
    const next: [PerspectivePoint2D, PerspectivePoint2D, PerspectivePoint2D, PerspectivePoint2D] = [
      { ...safeBase[0] },
      { ...safeBase[1] },
      { ...safeBase[2] },
      { ...safeBase[3] },
    ];
    next[cornerIndex] = pt;
    return next;
  };

  const direct = withPoint(target);
  if (isValidConvexPerspectiveQuad(direct)) {
    return direct;
  }

  // Binary search along [0, 1] from origin toward target for the furthest strictly convex position
  let lo = 0;
  let hi = 1;
  let best = safeBase;
  for (let iter = 0; iter < 14; iter += 1) {
    const mid = (lo + hi) * 0.5;
    const candidate = withPoint({
      x: roundCoord(origin.x + (target.x - origin.x) * mid),
      y: roundCoord(origin.y + (target.y - origin.y) * mid),
    });
    if (isValidConvexPerspectiveQuad(candidate)) {
      best = candidate;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return best;
}

export function sanitizePerspectiveCorners(
  corners: PerspectiveQuadCorners,
  fallback: PerspectiveQuadCorners = UNIT_SQUARE_CORNERS,
): PerspectiveQuadCorners {
  const clamped: PerspectiveQuadCorners = [
    { x: clampPerspectiveCornerCoord(corners[0].x), y: clampPerspectiveCornerCoord(corners[0].y) },
    { x: clampPerspectiveCornerCoord(corners[1].x), y: clampPerspectiveCornerCoord(corners[1].y) },
    { x: clampPerspectiveCornerCoord(corners[2].x), y: clampPerspectiveCornerCoord(corners[2].y) },
    { x: clampPerspectiveCornerCoord(corners[3].x), y: clampPerspectiveCornerCoord(corners[3].y) },
  ];
  if (isValidConvexPerspectiveQuad(clamped)) {
    return clamped;
  }
  return isValidConvexPerspectiveQuad(fallback)
    ? clonePerspectiveCorners(fallback)
    : createDefaultPerspectiveCorners();
}

export function normalizePerspectiveWarpConfig(raw: unknown): PerspectiveWarpConfig {
  const defaults = createDefaultPerspectiveWarpConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawCorners = Array.isArray(obj.corners) ? obj.corners : null;

  const parseCorner = (index: PerspectiveCornerIndex): PerspectivePoint2D => {
    const fallback = defaults.corners[index];
    const entry = rawCorners?.[index];
    if (!entry || typeof entry !== "object") {
      return { ...fallback };
    }
    const pt = entry as Record<string, unknown>;
    return {
      x: clampPerspectiveCornerCoord(asFiniteNumber(pt.x, fallback.x)),
      y: clampPerspectiveCornerCoord(asFiniteNumber(pt.y, fallback.y)),
    };
  };

  const parsedCorners: PerspectiveQuadCorners = [
    parseCorner(0),
    parseCorner(1),
    parseCorner(2),
    parseCorner(3),
  ];

  const interpolation: PerspectiveInterpolationMode =
    obj.interpolation === "bilinear" || obj.interpolation === "bicubic"
      ? obj.interpolation
      : defaults.interpolation;

  const validPresetIds = new Set<PerspectiveWarpPresetId>([
    "vertical_keystone_fix",
    "horizontal_keystone_fix",
    "mockup_right_angle",
    "mockup_left_angle",
    "floor_tilt",
    "reset",
  ]);
  const presetId: PerspectiveWarpPresetId | null =
    typeof obj.presetId === "string" && validPresetIds.has(obj.presetId as PerspectiveWarpPresetId)
      ? (obj.presetId as PerspectiveWarpPresetId)
      : null;

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    bypassed: typeof obj.bypassed === "boolean" ? obj.bypassed : defaults.bypassed,
    corners: sanitizePerspectiveCorners(parsedCorners, defaults.corners),
    verticalKeystone: clampPerspectiveKeystone(
      asFiniteNumber(obj.verticalKeystone, defaults.verticalKeystone),
    ),
    horizontalKeystone: clampPerspectiveKeystone(
      asFiniteNumber(obj.horizontalKeystone, defaults.horizontalKeystone),
    ),
    interpolation,
    showGridOverlay:
      typeof obj.showGridOverlay === "boolean" ? obj.showGridOverlay : defaults.showGridOverlay,
    presetId,
  };
}

export function applyPerspectiveWarpPreset(
  presetId: PerspectiveWarpPresetId,
  current?: PerspectiveWarpConfig,
): PerspectiveWarpConfig {
  const base = current ? clonePerspectiveWarpConfig(current) : createDefaultPerspectiveWarpConfig();
  if (presetId === "reset") {
    return resetPerspectiveWarpConfig(base.showGridOverlay);
  }
  const preset = PERSPECTIVE_WARP_PRESETS.find((item) => item.id === presetId);
  if (!preset) {
    return base;
  }
  return {
    ...base,
    enabled: true,
    bypassed: false,
    corners: clonePerspectiveCorners(preset.corners),
    verticalKeystone: preset.verticalKeystone,
    horizontalKeystone: preset.horizontalKeystone,
    presetId: preset.id,
  };
}

export function updatePerspectiveWarpCorner(
  config: PerspectiveWarpConfig,
  cornerIndex: PerspectiveCornerIndex,
  point: Partial<PerspectivePoint2D>,
): PerspectiveWarpConfig {
  const nextCorners = clampCornerUpdateToValidQuad(config.corners, cornerIndex, point);
  return {
    ...clonePerspectiveWarpConfig(config),
    enabled: true,
    bypassed: false,
    corners: nextCorners,
    presetId: null,
  };
}

export function updatePerspectiveWarpKeystone(
  config: PerspectiveWarpConfig,
  patch: { verticalKeystone?: number; horizontalKeystone?: number },
): PerspectiveWarpConfig {
  const verticalKeystone =
    patch.verticalKeystone !== undefined
      ? clampPerspectiveKeystone(patch.verticalKeystone)
      : config.verticalKeystone;
  const horizontalKeystone =
    patch.horizontalKeystone !== undefined
      ? clampPerspectiveKeystone(patch.horizontalKeystone)
      : config.horizontalKeystone;
  const corners = buildCornersFromKeystone(verticalKeystone, horizontalKeystone);
  return {
    ...clonePerspectiveWarpConfig(config),
    enabled: true,
    bypassed: false,
    verticalKeystone,
    horizontalKeystone,
    corners,
    presetId: null,
  };
}

export function togglePerspectiveWarpBypass(config: PerspectiveWarpConfig): PerspectiveWarpConfig {
  return {
    ...clonePerspectiveWarpConfig(config),
    bypassed: !config.bypassed,
  };
}

export function togglePerspectiveWarpEnabled(config: PerspectiveWarpConfig): PerspectiveWarpConfig {
  return {
    ...clonePerspectiveWarpConfig(config),
    enabled: !config.enabled,
  };
}

export function computeHomographyDeterminant(h: Homography3x3): number {
  const [a, b, c, d, e, f, g, i, j] = h;
  return a * (e * j - f * i) - b * (d * j - f * g) + c * (d * i - e * g);
}

/**
 * Solves exact 3×3 projective homography `H` (`from[k] -> to[k]` for `k = 0..3`)
 * via 8×8 DLT linear system + Gaussian elimination with partial pivoting.
 * Returns `null` when the point configuration is degenerate or nearly singular.
 */
export function solveProjectiveHomography(
  from: PerspectiveQuadCorners,
  to: PerspectiveQuadCorners,
): Homography3x3 | null {
  // Build augmented 8x9 matrix for A * h = b
  const m: number[][] = [];
  for (let k = 0; k < 4; k += 1) {
    const x = from[k].x;
    const y = from[k].y;
    const u = to[k].x;
    const v = to[k].y;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(u) || !Number.isFinite(v)) {
      return null;
    }
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    m.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }

  // Gaussian elimination with partial pivoting
  for (let col = 0; col < 8; col += 1) {
    let pivotRow = col;
    let maxAbs = Math.abs(m[col][col]);
    for (let row = col + 1; row < 8; row += 1) {
      const absVal = Math.abs(m[row][col]);
      if (absVal > maxAbs) {
        maxAbs = absVal;
        pivotRow = row;
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs < 1e-12) {
      return null;
    }
    if (pivotRow !== col) {
      const tmp = m[col];
      m[col] = m[pivotRow];
      m[pivotRow] = tmp;
    }

    const pivot = m[col][col];
    for (let row = col + 1; row < 8; row += 1) {
      const factor = m[row][col] / pivot;
      if (factor === 0) continue;
      m[row][col] = 0;
      for (let c = col + 1; c < 9; c += 1) {
        m[row][c] -= factor * m[col][c];
      }
    }
  }

  const h = new Array<number>(9).fill(0);
  h[8] = 1;
  for (let row = 7; row >= 0; row -= 1) {
    let sum = m[row][8];
    for (let c = row + 1; c < 8; c += 1) {
      sum -= m[row][c] * h[c];
    }
    const val = sum / m[row][row];
    if (!Number.isFinite(val)) {
      return null;
    }
    h[row] = val;
  }

  const result: Homography3x3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  const det = computeHomographyDeterminant(result);
  if (!Number.isFinite(det) || Math.abs(det) < MIN_HOMOGRAPHY_DET) {
    return null;
  }
  return result;
}

export function projectPointWithHomography(
  h: Homography3x3,
  x: number,
  y: number,
): PerspectivePoint2D | null {
  const denom = h[6] * x + h[7] * y + h[8];
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-10) {
    return null;
  }
  const px = (h[0] * x + h[1] * y + h[2]) / denom;
  const py = (h[3] * x + h[4] * y + h[5]) / denom;
  if (!Number.isFinite(px) || !Number.isFinite(py)) {
    return null;
  }
  return { x: px, y: py };
}

/**
 * Computes exact projectively foreshortened interior grid lines (e.g. `divisions = 3` -> 3×3 grid)
 * by projecting source `[0..1]×[0..1]` grid endpoints through the forward homography `S -> D`.
 */
export function computePerspectiveGridLines(
  corners: PerspectiveQuadCorners,
  divisions = 3,
): readonly PerspectiveGridLine[] {
  const safeDiv = Math.max(2, Math.min(12, Math.round(divisions)));
  const safeCorners = sanitizePerspectiveCorners(corners);
  const forwardH = solveProjectiveHomography(UNIT_SQUARE_CORNERS, safeCorners);
  if (!forwardH) {
    return [];
  }

  const lines: PerspectiveGridLine[] = [];
  for (let i = 1; i < safeDiv; i += 1) {
    const t = i / safeDiv;
    const vStart = projectPointWithHomography(forwardH, t, 0);
    const vEnd = projectPointWithHomography(forwardH, t, 1);
    if (vStart && vEnd) {
      lines.push({ x1: vStart.x, y1: vStart.y, x2: vEnd.x, y2: vEnd.y });
    }
    const hStart = projectPointWithHomography(forwardH, 0, t);
    const hEnd = projectPointWithHomography(forwardH, 1, t);
    if (hStart && hEnd) {
      lines.push({ x1: hStart.x, y1: hStart.y, x2: hEnd.x, y2: hEnd.y });
    }
  }
  return lines;
}

function catmullRomWeight(distance: number): number {
  const t = Math.abs(distance);
  if (t < 1) {
    return (1.5 * t - 2.5) * t * t + 1;
  }
  if (t < 2) {
    return ((-0.5 * t + 2.5) * t - 4) * t + 2;
  }
  return 0;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function sampleBilinearRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number,
  out: Uint8ClampedArray,
  outIdx: number,
  edgeAlpha: number,
): void {
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const fx = sx - x0;
  const fy = sy - y0;

  const cx0 = Math.max(0, Math.min(width - 1, x0));
  const cx1 = Math.max(0, Math.min(width - 1, x0 + 1));
  const cy0 = Math.max(0, Math.min(height - 1, y0));
  const cy1 = Math.max(0, Math.min(height - 1, y0 + 1));

  const i00 = (cy0 * width + cx0) * 4;
  const i10 = (cy0 * width + cx1) * 4;
  const i01 = (cy1 * width + cx0) * 4;
  const i11 = (cy1 * width + cx1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const a00 = src[i00 + 3];
  const a10 = src[i10 + 3];
  const a01 = src[i01 + 3];
  const a11 = src[i11 + 3];

  const a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11;
  if (a <= 1e-3) {
    out[outIdx] = 0;
    out[outIdx + 1] = 0;
    out[outIdx + 2] = 0;
    out[outIdx + 3] = 0;
    return;
  }

  // Premultiplied alpha blending avoids dark halos along transparent edges
  const invA = 1 / a;
  const r =
    (w00 * a00 * src[i00] + w10 * a10 * src[i10] + w01 * a01 * src[i01] + w11 * a11 * src[i11]) *
    invA;
  const g =
    (w00 * a00 * src[i00 + 1] +
      w10 * a10 * src[i10 + 1] +
      w01 * a01 * src[i01 + 1] +
      w11 * a11 * src[i11 + 1]) *
    invA;
  const b =
    (w00 * a00 * src[i00 + 2] +
      w10 * a10 * src[i10 + 2] +
      w01 * a01 * src[i01 + 2] +
      w11 * a11 * src[i11 + 2]) *
    invA;

  out[outIdx] = clampByte(r);
  out[outIdx + 1] = clampByte(g);
  out[outIdx + 2] = clampByte(b);
  out[outIdx + 3] = clampByte(a * edgeAlpha);
}

function sampleBicubicCatmullRomRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number,
  out: Uint8ClampedArray,
  outIdx: number,
  edgeAlpha: number,
): void {
  const ix = Math.floor(sx);
  const iy = Math.floor(sy);
  const fx = sx - ix;
  const fy = sy - iy;

  const wx0 = catmullRomWeight(fx + 1);
  const wx1 = catmullRomWeight(fx);
  const wx2 = catmullRomWeight(fx - 1);
  const wx3 = catmullRomWeight(fx - 2);

  const wy0 = catmullRomWeight(fy + 1);
  const wy1 = catmullRomWeight(fy);
  const wy2 = catmullRomWeight(fy - 1);
  const wy3 = catmullRomWeight(fy - 2);

  const xs0 = Math.max(0, Math.min(width - 1, ix - 1));
  const xs1 = Math.max(0, Math.min(width - 1, ix));
  const xs2 = Math.max(0, Math.min(width - 1, ix + 1));
  const xs3 = Math.max(0, Math.min(width - 1, ix + 2));

  const ys = [
    Math.max(0, Math.min(height - 1, iy - 1)),
    Math.max(0, Math.min(height - 1, iy)),
    Math.max(0, Math.min(height - 1, iy + 1)),
    Math.max(0, Math.min(height - 1, iy + 2)),
  ];
  const wys = [wy0, wy1, wy2, wy3];

  let pr = 0;
  let pg = 0;
  let pb = 0;
  let pa = 0;

  for (let row = 0; row < 4; row += 1) {
    const wy = wys[row];
    const rowOff = ys[row] * width;

    const i0 = (rowOff + xs0) * 4;
    const i1 = (rowOff + xs1) * 4;
    const i2 = (rowOff + xs2) * 4;
    const i3 = (rowOff + xs3) * 4;

    const w0 = wy * wx0;
    const w1 = wy * wx1;
    const w2 = wy * wx2;
    const w3 = wy * wx3;

    const a0 = src[i0 + 3];
    const a1 = src[i1 + 3];
    const a2 = src[i2 + 3];
    const a3 = src[i3 + 3];

    pa += w0 * a0 + w1 * a1 + w2 * a2 + w3 * a3;
    pr += w0 * a0 * src[i0] + w1 * a1 * src[i1] + w2 * a2 * src[i2] + w3 * a3 * src[i3];
    pg +=
      w0 * a0 * src[i0 + 1] + w1 * a1 * src[i1 + 1] + w2 * a2 * src[i2 + 1] + w3 * a3 * src[i3 + 1];
    pb +=
      w0 * a0 * src[i0 + 2] + w1 * a1 * src[i1 + 2] + w2 * a2 * src[i2 + 2] + w3 * a3 * src[i3 + 2];
  }

  if (pa <= 1e-3) {
    out[outIdx] = 0;
    out[outIdx + 1] = 0;
    out[outIdx + 2] = 0;
    out[outIdx + 3] = 0;
    return;
  }

  const invA = 1 / pa;
  out[outIdx] = clampByte(pr * invA);
  out[outIdx + 1] = clampByte(pg * invA);
  out[outIdx + 2] = clampByte(pb * invA);
  out[outIdx + 3] = clampByte(pa * edgeAlpha);
}

/**
 * Pure real-pixel 4-corner perspective homography warp on an RGBA buffer.
 * Inverse-maps every destination pixel `(dx, dy)` through `H_inv: destQuad -> unitSquare`
 * with bilinear or Catmull-Rom bicubic interpolation and transparent outside `[0,1]×[0,1]`.
 * Never bakes grid guides into pixel output.
 */
export function applyPerspectiveWarpToRgba(
  srcData: Uint8ClampedArray,
  width: number,
  height: number,
  config: PerspectiveWarpConfig,
): Uint8ClampedArray {
  if (width <= 0 || height <= 0 || srcData.length < width * height * 4) {
    return srcData;
  }
  if (!hasActivePerspectiveWarp(config)) {
    return srcData;
  }

  const safeCorners = sanitizePerspectiveCorners(config.corners);
  if (isIdentityPerspectiveCorners(safeCorners)) {
    return srcData;
  }

  const hInv = solveProjectiveHomography(safeCorners, UNIT_SQUARE_CORNERS);
  if (!hInv) {
    return srcData;
  }

  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = hInv;
  const out = new Uint8ClampedArray(width * height * 4);
  const useBicubic = config.interpolation !== "bilinear";
  const invW = 1 / width;
  const invH = 1 / height;

  for (let dy = 0; dy < height; dy += 1) {
    const v = (dy + 0.5) * invH;
    const rowBaseU = h1 * v + h2;
    const rowBaseV = h4 * v + h5;
    const rowBaseW = h7 * v + h8;
    const rowPixelOffset = dy * width * 4;

    for (let dx = 0; dx < width; dx += 1) {
      const u = (dx + 0.5) * invW;
      const denom = h6 * u + rowBaseW;
      if (Math.abs(denom) < 1e-10) {
        continue;
      }
      const invDenom = 1 / denom;
      const su = (h0 * u + rowBaseU) * invDenom;
      const sv = (h3 * u + rowBaseV) * invDenom;

      if (su < 0 || su > 1 || sv < 0 || sv > 1) {
        // Transparent outside source [0,1]x[0,1]
        continue;
      }

      // Smooth 0.5px anti-aliased edge fade right on quad borders, 1.0 for all interior pixels
      const edgeX = Math.min(1, Math.min(su * width + 0.5, (1 - su) * width + 0.5));
      const edgeY = Math.min(1, Math.min(sv * height + 0.5, (1 - sv) * height + 0.5));
      const edgeAlpha = Math.min(edgeX, edgeY);
      if (edgeAlpha <= 0) {
        continue;
      }

      const sx = su * width - 0.5;
      const sy = sv * height - 0.5;
      const outIdx = rowPixelOffset + dx * 4;

      if (useBicubic) {
        sampleBicubicCatmullRomRgba(srcData, width, height, sx, sy, out, outIdx, edgeAlpha);
      } else {
        sampleBilinearRgba(srcData, width, height, sx, sy, out, outIdx, edgeAlpha);
      }
    }
  }

  return out;
}

/**
 * Applies the 4-corner perspective homography warp in-place on an ImageData-like buffer.
 * Used identically in both live Photo preview and exported PNG/JPEG/WebP canvas rendering.
 */
export function applyPerspectiveWarpToImageData(
  imageData: PerspectiveImageDataLike,
  config?: PerspectiveWarpConfig | null,
): boolean {
  if (!config || !hasActivePerspectiveWarp(config)) {
    return false;
  }
  const warped = applyPerspectiveWarpToRgba(
    imageData.data,
    imageData.width,
    imageData.height,
    config,
  );
  if (warped === imageData.data) {
    return false;
  }
  imageData.data.set(warped);
  return true;
}
