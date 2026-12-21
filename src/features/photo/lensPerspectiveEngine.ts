export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface NormalizedPoint2D {
  readonly x: number;
  readonly y: number;
}

export type CornerPinKey = "tl" | "tr" | "br" | "bl";

export interface PerspectiveCornerQuad {
  readonly tl: NormalizedPoint2D;
  readonly tr: NormalizedPoint2D;
  readonly br: NormalizedPoint2D;
  readonly bl: NormalizedPoint2D;
}

export type QuadPoints = readonly [Point2D, Point2D, Point2D, Point2D];

export type HomographyMatrix3x3 = readonly [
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

export interface LensPerspectiveConfig {
  readonly enabled: boolean;
  /** Barrel / pincushion lens distortion correction (-100..+100). Positive corrects barrel distortion. */
  readonly barrelDistortion: number;
  /** Red/Cyan lateral chromatic aberration radial scale correction (-100..+100). */
  readonly chromaticRedCyan: number;
  /** Blue/Yellow lateral chromatic aberration radial scale correction (-100..+100). */
  readonly chromaticBlueYellow: number;
  /** Vertical keystone perspective tilt correction (-60..+60). Negative corrects upward camera tilt. */
  readonly verticalKeystone: number;
  /** Horizontal keystone perspective tilt correction (-60..+60). */
  readonly horizontalKeystone: number;
  /** Automatically zooms in to eliminate empty corner borders created by distortion or keystone. */
  readonly autoScaleToFill: boolean;
  /** Enables arbitrary 4-corner homography perspective pin warp. */
  readonly cornerPinEnabled: boolean;
  /** Normalized (0..1) destination coordinates for the 4 image corners. */
  readonly corners: PerspectiveCornerQuad;
}

export type LensPerspectivePresetId =
  "wide-angle-barrel" | "architecture-vertical" | "angled-mockup-pin" | "reset";

export interface LensPerspectivePresetMeta {
  readonly id: LensPerspectivePresetId;
  readonly label: string;
  readonly description: string;
  readonly config: LensPerspectiveConfig;
}

export const BARREL_DISTORTION_MIN = -100;
export const BARREL_DISTORTION_MAX = 100;
export const CHROMATIC_ABERRATION_MIN = -100;
export const CHROMATIC_ABERRATION_MAX = 100;
export const KEYSTONE_MIN = -60;
export const KEYSTONE_MAX = 60;

/**
 * Maximum Brown-Conrady radial distortion coefficient |k1|.
 * Strictly below 1/3 so r * (1 + k1 * r^2) stays strictly monotonic on r in [0, 1].
 */
export const BROWN_CONRADY_MAX_K1 = 0.3;

/**
 * Maximum lateral chromatic aberration radial scale delta for R and B channels (±4% at ±100).
 */
export const CHROMATIC_MAX_RADIAL_SCALE = 0.04;

/**
 * Maximum normalized edge inset per side for keystone trapezoid at ±60.
 */
export const KEYSTONE_MAX_INSET = 0.28;

export const IDENTITY_HOMOGRAPHY: HomographyMatrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const EPSILON = 1e-6;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clampBarrelDistortion(value: number): number {
  return Math.round(clamp(value, BARREL_DISTORTION_MIN, BARREL_DISTORTION_MAX) * 10) / 10;
}

export function clampChromaticAberration(value: number): number {
  return Math.round(clamp(value, CHROMATIC_ABERRATION_MIN, CHROMATIC_ABERRATION_MAX) * 10) / 10;
}

export function clampKeystone(value: number): number {
  return Math.round(clamp(value, KEYSTONE_MIN, KEYSTONE_MAX) * 10) / 10;
}

export function clampNormalizedCoord(value: number): number {
  return Math.round(clamp(value, 0, 1) * 1000) / 1000;
}

export function createDefaultCorners(): PerspectiveCornerQuad {
  return {
    tl: { x: 0, y: 0 },
    tr: { x: 1, y: 0 },
    br: { x: 1, y: 1 },
    bl: { x: 0, y: 1 },
  };
}

export function createDefaultLensPerspectiveConfig(): LensPerspectiveConfig {
  return {
    enabled: true,
    barrelDistortion: 0,
    chromaticRedCyan: 0,
    chromaticBlueYellow: 0,
    verticalKeystone: 0,
    horizontalKeystone: 0,
    autoScaleToFill: true,
    cornerPinEnabled: false,
    corners: createDefaultCorners(),
  };
}

export function cloneLensPerspectiveConfig(config: LensPerspectiveConfig): LensPerspectiveConfig {
  return {
    enabled: config.enabled,
    barrelDistortion: config.barrelDistortion,
    chromaticRedCyan: config.chromaticRedCyan,
    chromaticBlueYellow: config.chromaticBlueYellow,
    verticalKeystone: config.verticalKeystone,
    horizontalKeystone: config.horizontalKeystone,
    autoScaleToFill: config.autoScaleToFill,
    cornerPinEnabled: config.cornerPinEnabled,
    corners: {
      tl: { x: config.corners.tl.x, y: config.corners.tl.y },
      tr: { x: config.corners.tr.x, y: config.corners.tr.y },
      br: { x: config.corners.br.x, y: config.corners.br.y },
      bl: { x: config.corners.bl.x, y: config.corners.bl.y },
    },
  };
}

export function normalizeLensPerspectiveConfig(raw: unknown): LensPerspectiveConfig {
  const defaults = createDefaultLensPerspectiveConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawCorners = (obj.corners && typeof obj.corners === "object" ? obj.corners : {}) as Record<
    string,
    unknown
  >;

  const parseCorner = (key: CornerPinKey): NormalizedPoint2D => {
    const fallback = defaults.corners[key];
    const entry = rawCorners[key];
    if (!entry || typeof entry !== "object") {
      return { ...fallback };
    }
    const pt = entry as Record<string, unknown>;
    return {
      x: clampNormalizedCoord(asFiniteNumber(pt.x, fallback.x)),
      y: clampNormalizedCoord(asFiniteNumber(pt.y, fallback.y)),
    };
  };

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    barrelDistortion: clampBarrelDistortion(
      asFiniteNumber(obj.barrelDistortion, defaults.barrelDistortion),
    ),
    chromaticRedCyan: clampChromaticAberration(
      asFiniteNumber(obj.chromaticRedCyan, defaults.chromaticRedCyan),
    ),
    chromaticBlueYellow: clampChromaticAberration(
      asFiniteNumber(obj.chromaticBlueYellow, defaults.chromaticBlueYellow),
    ),
    verticalKeystone: clampKeystone(
      asFiniteNumber(obj.verticalKeystone, defaults.verticalKeystone),
    ),
    horizontalKeystone: clampKeystone(
      asFiniteNumber(obj.horizontalKeystone, defaults.horizontalKeystone),
    ),
    autoScaleToFill:
      typeof obj.autoScaleToFill === "boolean" ? obj.autoScaleToFill : defaults.autoScaleToFill,
    cornerPinEnabled:
      typeof obj.cornerPinEnabled === "boolean" ? obj.cornerPinEnabled : defaults.cornerPinEnabled,
    corners: {
      tl: parseCorner("tl"),
      tr: parseCorner("tr"),
      br: parseCorner("br"),
      bl: parseCorner("bl"),
    },
  };
}

export function resetLensPerspectiveConfig(): LensPerspectiveConfig {
  return createDefaultLensPerspectiveConfig();
}

export function isIdentityCornerQuad(corners: PerspectiveCornerQuad): boolean {
  return (
    Math.abs(corners.tl.x - 0) < EPSILON &&
    Math.abs(corners.tl.y - 0) < EPSILON &&
    Math.abs(corners.tr.x - 1) < EPSILON &&
    Math.abs(corners.tr.y - 0) < EPSILON &&
    Math.abs(corners.br.x - 1) < EPSILON &&
    Math.abs(corners.br.y - 1) < EPSILON &&
    Math.abs(corners.bl.x - 0) < EPSILON &&
    Math.abs(corners.bl.y - 1) < EPSILON
  );
}

export function isIdentityLensPerspectiveConfig(config: LensPerspectiveConfig): boolean {
  const hasOptical =
    Math.abs(config.barrelDistortion) >= EPSILON ||
    Math.abs(config.chromaticRedCyan) >= EPSILON ||
    Math.abs(config.chromaticBlueYellow) >= EPSILON;
  const hasKeystone =
    Math.abs(config.verticalKeystone) >= EPSILON || Math.abs(config.horizontalKeystone) >= EPSILON;
  const hasCornerPin = config.cornerPinEnabled && !isIdentityCornerQuad(config.corners);
  return !hasOptical && !hasKeystone && !hasCornerPin;
}

export function hasActiveLensPerspective(config: LensPerspectiveConfig): boolean {
  return config.enabled && !isIdentityLensPerspectiveConfig(config);
}

export function toggleLensPerspectiveEnabled(config: LensPerspectiveConfig): LensPerspectiveConfig {
  return {
    ...cloneLensPerspectiveConfig(config),
    enabled: !config.enabled,
  };
}

export function updateLensPerspectiveCorner(
  config: LensPerspectiveConfig,
  corner: CornerPinKey,
  point: Partial<NormalizedPoint2D>,
): LensPerspectiveConfig {
  const next = cloneLensPerspectiveConfig(config);
  const current = next.corners[corner];
  return {
    ...next,
    corners: {
      ...next.corners,
      [corner]: {
        x: point.x !== undefined ? clampNormalizedCoord(point.x) : current.x,
        y: point.y !== undefined ? clampNormalizedCoord(point.y) : current.y,
      },
    },
  };
}

export const LENS_PERSPECTIVE_PRESETS: readonly LensPerspectivePresetMeta[] = [
  {
    id: "wide-angle-barrel",
    label: "広角樽型補正",
    description: "スマホ・広角レンズの樽型歪みと周囲の色収差を自然に補正",
    config: {
      enabled: true,
      barrelDistortion: 36,
      chromaticRedCyan: 12,
      chromaticBlueYellow: -8,
      verticalKeystone: 0,
      horizontalKeystone: 0,
      autoScaleToFill: true,
      cornerPinEnabled: false,
      corners: createDefaultCorners(),
    },
  },
  {
    id: "architecture-vertical",
    label: "建物あおり補正（垂直）",
    description: "見上げて撮影した建物や柱の垂直パースのすぼまりを真っすぐ補正",
    config: {
      enabled: true,
      barrelDistortion: 10,
      chromaticRedCyan: 0,
      chromaticBlueYellow: 0,
      verticalKeystone: -28,
      horizontalKeystone: 0,
      autoScaleToFill: true,
      cornerPinEnabled: false,
      corners: createDefaultCorners(),
    },
  },
  {
    id: "angled-mockup-pin",
    label: "斜めモックアップはめ込み",
    description: "四隅コーナーピンで斜めの画面・看板・ディスプレイへはめ込む遠近変形",
    config: {
      enabled: true,
      barrelDistortion: 0,
      chromaticRedCyan: 0,
      chromaticBlueYellow: 0,
      verticalKeystone: 0,
      horizontalKeystone: 0,
      autoScaleToFill: false,
      cornerPinEnabled: true,
      corners: {
        tl: { x: 0.14, y: 0.1 },
        tr: { x: 0.9, y: 0.18 },
        br: { x: 0.84, y: 0.92 },
        bl: { x: 0.08, y: 0.84 },
      },
    },
  },
  {
    id: "reset",
    label: "リセット",
    description: "すべてのレンズ歪み・色収差・パース・四隅変形を初期値へ戻す",
    config: createDefaultLensPerspectiveConfig(),
  },
];

export function applyLensPerspectivePreset(
  presetId: LensPerspectivePresetId,
): LensPerspectiveConfig {
  const found = LENS_PERSPECTIVE_PRESETS.find((item) => item.id === presetId);
  if (!found) {
    return createDefaultLensPerspectiveConfig();
  }
  return cloneLensPerspectiveConfig(found.config);
}

export function detectActiveLensPerspectivePreset(
  config: LensPerspectiveConfig,
): LensPerspectivePresetId | null {
  for (const preset of LENS_PERSPECTIVE_PRESETS) {
    const p = preset.config;
    const sameParams =
      Math.abs(config.barrelDistortion - p.barrelDistortion) < 0.05 &&
      Math.abs(config.chromaticRedCyan - p.chromaticRedCyan) < 0.05 &&
      Math.abs(config.chromaticBlueYellow - p.chromaticBlueYellow) < 0.05 &&
      Math.abs(config.verticalKeystone - p.verticalKeystone) < 0.05 &&
      Math.abs(config.horizontalKeystone - p.horizontalKeystone) < 0.05 &&
      config.cornerPinEnabled === p.cornerPinEnabled &&
      Math.abs(config.corners.tl.x - p.corners.tl.x) < 0.005 &&
      Math.abs(config.corners.tl.y - p.corners.tl.y) < 0.005 &&
      Math.abs(config.corners.tr.x - p.corners.tr.x) < 0.005 &&
      Math.abs(config.corners.tr.y - p.corners.tr.y) < 0.005 &&
      Math.abs(config.corners.br.x - p.corners.br.x) < 0.005 &&
      Math.abs(config.corners.br.y - p.corners.br.y) < 0.005 &&
      Math.abs(config.corners.bl.x - p.corners.bl.x) < 0.005 &&
      Math.abs(config.corners.bl.y - p.corners.bl.y) < 0.005;
    if (sameParams) {
      return preset.id;
    }
  }
  return null;
}

/**
 * Computes Brown-Conrady k1 radial distortion coefficient from slider (-100..+100).
 * Positive barrelDistortion yields negative backward k1, pulling barrel-compressed corners outward.
 */
export function computeBrownConradyK1(barrelDistortion: number): number {
  const clamped = clampBarrelDistortion(barrelDistortion);
  return -(clamped / 100) * BROWN_CONRADY_MAX_K1;
}

/**
 * Computes per-channel radial scaling factors relative to Green (1.0) for lateral CA correction.
 */
export function computeChromaticChannelScales(
  config: Pick<LensPerspectiveConfig, "chromaticRedCyan" | "chromaticBlueYellow">,
): { readonly scaleR: number; readonly scaleG: number; readonly scaleB: number } {
  const rc = clampChromaticAberration(config.chromaticRedCyan);
  const by = clampChromaticAberration(config.chromaticBlueYellow);
  return {
    scaleR: 1 + (rc / 100) * CHROMATIC_MAX_RADIAL_SCALE,
    scaleG: 1,
    scaleB: 1 + (by / 100) * CHROMATIC_MAX_RADIAL_SCALE,
  };
}

/**
 * Solves exact 3x3 projective homography H mapping srcQuad[i] -> dstQuad[i]
 * using Gaussian elimination with partial pivoting on the 8x8 linear system (h8 = 1).
 * Returns null if the point configuration is degenerate (collinear/singular).
 */
export function solveHomographyMatrix(
  srcQuad: QuadPoints,
  dstQuad: QuadPoints,
): HomographyMatrix3x3 | null {
  // Augmented 8x9 matrix [A | b]
  const m: number[][] = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, y } = srcQuad[i];
    const { x: u, y: v } = dstQuad[i];
    m.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    m.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }

  const n = 8;
  for (let col = 0; col < n; col += 1) {
    // Partial pivoting for numerical stability
    let pivotRow = col;
    let pivotAbs = Math.abs(m[col][col]);
    for (let row = col + 1; row < n; row += 1) {
      const candidate = Math.abs(m[row][col]);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = row;
      }
    }
    if (pivotAbs < 1e-12 || !Number.isFinite(pivotAbs)) {
      return null;
    }
    if (pivotRow !== col) {
      const tmp = m[col];
      m[col] = m[pivotRow];
      m[pivotRow] = tmp;
    }

    const pivotVal = m[col][col];
    for (let j = col; j <= n; j += 1) {
      m[col][j] /= pivotVal;
    }

    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = m[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j += 1) {
        m[row][j] -= factor * m[col][j];
      }
    }
  }

  const h: HomographyMatrix3x3 = [
    m[0][n],
    m[1][n],
    m[2][n],
    m[3][n],
    m[4][n],
    m[5][n],
    m[6][n],
    m[7][n],
    1,
  ];
  for (const val of h) {
    if (!Number.isFinite(val)) return null;
  }
  return h;
}

export function applyHomographyPoint(h: HomographyMatrix3x3, x: number, y: number): Point2D | null {
  const denom = h[6] * x + h[7] * y + h[8];
  if (!Number.isFinite(denom) || Math.abs(denom) < 1e-9) {
    return null;
  }
  return {
    x: (h[0] * x + h[1] * y + h[2]) / denom,
    y: (h[3] * x + h[4] * y + h[5]) / denom,
  };
}

export function multiplyHomographyMatrices(
  a: HomographyMatrix3x3,
  b: HomographyMatrix3x3,
): HomographyMatrix3x3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r * 3 + c] =
        a[r * 3 + 0] * b[0 * 3 + c] + a[r * 3 + 1] * b[1 * 3 + c] + a[r * 3 + 2] * b[2 * 3 + c];
    }
  }
  const norm = Math.abs(out[8]) > 1e-12 ? out[8] : 1;
  return [
    out[0] / norm,
    out[1] / norm,
    out[2] / norm,
    out[3] / norm,
    out[4] / norm,
    out[5] / norm,
    out[6] / norm,
    out[7] / norm,
    out[8] / norm,
  ];
}

export function invertHomographyMatrix(h: HomographyMatrix3x3): HomographyMatrix3x3 | null {
  const [a, b, c, d, e, f, g, i, j] = h;
  const c00 = e * j - f * i;
  const c01 = -(d * j - f * g);
  const c02 = d * i - e * g;
  const c10 = -(b * j - c * i);
  const c11 = a * j - c * g;
  const c12 = -(a * i - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;
  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return null;
  }
  const inv = [
    c00 / det,
    c10 / det,
    c20 / det,
    c01 / det,
    c11 / det,
    c21 / det,
    c02 / det,
    c12 / det,
    c22 / det,
  ];
  const norm = Math.abs(inv[8]) > 1e-12 ? inv[8] : 1;
  return [
    inv[0] / norm,
    inv[1] / norm,
    inv[2] / norm,
    inv[3] / norm,
    inv[4] / norm,
    inv[5] / norm,
    inv[6] / norm,
    inv[7] / norm,
    inv[8] / norm,
  ];
}

/**
 * Converts vertical/horizontal keystone slider values (-60..+60) into a convex normalized destination quad.
 * - verticalKeystone < 0: narrows bottom relative to top (corrects upward camera tilt on tall buildings).
 * - verticalKeystone > 0: narrows top relative to bottom (corrects downward camera tilt).
 * - horizontalKeystone < 0: narrows right edge relative to left.
 * - horizontalKeystone > 0: narrows left edge relative to right.
 */
export function buildKeystoneNormalizedQuad(
  verticalKeystone: number,
  horizontalKeystone: number,
): PerspectiveCornerQuad {
  const kv = (clampKeystone(verticalKeystone) / KEYSTONE_MAX) * KEYSTONE_MAX_INSET;
  const kh = (clampKeystone(horizontalKeystone) / KEYSTONE_MAX) * KEYSTONE_MAX_INSET;

  const topInset = Math.max(0, kv);
  const bottomInset = Math.max(0, -kv);
  const leftInset = Math.max(0, kh);
  const rightInset = Math.max(0, -kh);

  return {
    tl: { x: topInset, y: leftInset },
    tr: { x: 1 - topInset, y: rightInset },
    br: { x: 1 - bottomInset, y: 1 - rightInset },
    bl: { x: bottomInset, y: 1 - leftInset },
  };
}

function normalizedQuadToPixelQuad(
  quad: PerspectiveCornerQuad,
  width: number,
  height: number,
): QuadPoints {
  const wSpan = Math.max(1, width - 1);
  const hSpan = Math.max(1, height - 1);
  return [
    { x: quad.tl.x * wSpan, y: quad.tl.y * hSpan },
    { x: quad.tr.x * wSpan, y: quad.tr.y * hSpan },
    { x: quad.br.x * wSpan, y: quad.br.y * hSpan },
    { x: quad.bl.x * wSpan, y: quad.bl.y * hSpan },
  ];
}

/**
 * Builds the combined inverse perspective homography (destination pixel -> source pre-lens pixel)
 * for Keystone and optional 4-Corner Perspective Pin.
 */
export function computeEffectivePerspectiveInverseHomography(
  width: number,
  height: number,
  config: LensPerspectiveConfig,
): HomographyMatrix3x3 {
  const srcQuad = normalizedQuadToPixelQuad(createDefaultCorners(), width, height);
  let invH: HomographyMatrix3x3 = IDENTITY_HOMOGRAPHY;

  const hasKeystone =
    Math.abs(config.verticalKeystone) >= EPSILON || Math.abs(config.horizontalKeystone) >= EPSILON;
  if (hasKeystone) {
    const keystoneQuad = normalizedQuadToPixelQuad(
      buildKeystoneNormalizedQuad(config.verticalKeystone, config.horizontalKeystone),
      width,
      height,
    );
    const keystoneInv = solveHomographyMatrix(keystoneQuad, srcQuad);
    if (keystoneInv) {
      invH = keystoneInv;
    }
  }

  if (config.cornerPinEnabled && !isIdentityCornerQuad(config.corners)) {
    const pinQuad = normalizedQuadToPixelQuad(config.corners, width, height);
    const pinInv = solveHomographyMatrix(pinQuad, srcQuad);
    if (pinInv) {
      invH = hasKeystone ? multiplyHomographyMatrices(invH, pinInv) : pinInv;
    }
  }

  return invH;
}

function mapDestToGreenSource(
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  invMaxR2: number,
  k1: number,
  invH: HomographyMatrix3x3,
  fillScale: number,
): Point2D | null {
  const px = fillScale === 1 ? dx : cx + (dx - cx) / fillScale;
  const py = fillScale === 1 ? dy : cy + (dy - cy) / fillScale;

  const denom = invH[6] * px + invH[7] * py + invH[8];
  if (Math.abs(denom) < 1e-9) return null;
  const gx = (invH[0] * px + invH[1] * py + invH[2]) / denom;
  const gy = (invH[3] * px + invH[4] * py + invH[5]) / denom;

  if (Math.abs(k1) < 1e-9) {
    return { x: gx, y: gy };
  }
  const ox = gx - cx;
  const oy = gy - cy;
  const r2 = (ox * ox + oy * oy) * invMaxR2;
  const distortFactor = 1 + k1 * r2;
  return {
    x: cx + ox * distortFactor,
    y: cy + oy * distortFactor,
  };
}

/**
 * Computes the minimal centered uniform zoom scale (>= 1) so the entire output canvas
 * samples inside [0, width-1] x [0, height-1] without empty corners when distortion or keystone is active.
 * Automatically returns 1 when cornerPinEnabled is active so user-placed quad edges are preserved.
 */
export function computeAutoScaleToFillFactor(
  width: number,
  height: number,
  config: LensPerspectiveConfig,
  invHOverride?: HomographyMatrix3x3,
): number {
  if (!config.autoScaleToFill || config.cornerPinEnabled || width <= 1 || height <= 1) {
    return 1;
  }
  const k1 = computeBrownConradyK1(config.barrelDistortion);
  const invH = invHOverride ?? computeEffectivePerspectiveInverseHomography(width, height, config);
  const maxX = width - 1;
  const maxY = height - 1;
  const cx = maxX / 2;
  const cy = maxY / 2;
  const invMaxR2 = 1 / Math.max(1e-6, cx * cx + cy * cy);

  // Sample perimeter points densely enough to catch curved barrel/pincushion edge extrema
  const perimeter: Point2D[] = [];
  const steps = 12;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    perimeter.push({ x: t * maxX, y: 0 });
    perimeter.push({ x: t * maxX, y: maxY });
    perimeter.push({ x: 0, y: t * maxY });
    perimeter.push({ x: maxX, y: t * maxY });
  }

  const fitsInside = (scale: number): boolean => {
    for (const pt of perimeter) {
      const mapped = mapDestToGreenSource(pt.x, pt.y, cx, cy, invMaxR2, k1, invH, scale);
      if (!mapped || mapped.x < 0 || mapped.x > maxX || mapped.y < 0 || mapped.y > maxY) {
        return false;
      }
    }
    return true;
  };

  if (fitsInside(1)) {
    return 1;
  }

  let lo = 1;
  let hi = 4;
  for (let iter = 0; iter < 20; iter += 1) {
    const mid = (lo + hi) * 0.5;
    if (fitsInside(mid)) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return Math.min(4, hi * 1.002);
}

function sampleBilinearChannel(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number,
  channelOffset: 0 | 1 | 2 | 3,
): number {
  const clampedX = Math.max(0, Math.min(width - 1, sx));
  const clampedY = Math.max(0, Math.min(height - 1, sy));
  const x0 = Math.floor(clampedX);
  const y0 = Math.floor(clampedY);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = clampedX - x0;
  const fy = clampedY - y0;

  const i00 = (y0 * width + x0) * 4 + channelOffset;
  const i10 = (y0 * width + x1) * 4 + channelOffset;
  const i01 = (y1 * width + x0) * 4 + channelOffset;
  const i11 = (y1 * width + x1) * 4 + channelOffset;

  const top = src[i00] + (src[i10] - src[i00]) * fx;
  const bottom = src[i01] + (src[i11] - src[i01]) * fx;
  return top + (bottom - top) * fy;
}

/**
 * Applies non-destructive Lens Distortion (Brown-Conrady radial), Chromatic Aberration (R/B radial scale),
 * Vertical/Horizontal Keystone, and 4-Corner Homography Perspective Pin to an RGBA buffer in a single
 * smooth bilinear resampling pass.
 *
 * Returns an exact byte-for-byte copy when disabled or at neutral defaults.
 */
export function applyLensPerspectiveToRgbaBuffer(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: LensPerspectiveConfig,
): Uint8ClampedArray {
  if (width <= 0 || height <= 0 || srcRgba.length < width * height * 4) {
    return new Uint8ClampedArray(srcRgba);
  }
  if (!hasActiveLensPerspective(config)) {
    return new Uint8ClampedArray(srcRgba);
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const maxX = width - 1;
  const maxY = height - 1;
  const cx = maxX * 0.5;
  const cy = maxY * 0.5;
  const invMaxR2 = 1 / Math.max(1e-6, cx * cx + cy * cy);

  const k1 = computeBrownConradyK1(config.barrelDistortion);
  const hasBarrel = Math.abs(k1) >= 1e-9;
  const { scaleR, scaleB } = computeChromaticChannelScales(config);
  const hasShiftR = Math.abs(scaleR - 1) >= 1e-9;
  const hasShiftB = Math.abs(scaleB - 1) >= 1e-9;

  const invH = computeEffectivePerspectiveInverseHomography(width, height, config);
  const h0 = invH[0];
  const h1 = invH[1];
  const h2 = invH[2];
  const h3 = invH[3];
  const h4 = invH[4];
  const h5 = invH[5];
  const h6 = invH[6];
  const h7 = invH[7];
  const h8 = invH[8];

  const fillScale = computeAutoScaleToFillFactor(width, height, config, invH);
  const invFillScale = 1 / fillScale;

  for (let y = 0; y < height; y += 1) {
    const py = fillScale === 1 ? y : cy + (y - cy) * invFillScale;
    const rowOffset = y * width;

    for (let x = 0; x < width; x += 1) {
      const px = fillScale === 1 ? x : cx + (x - cx) * invFillScale;
      const denom = h6 * px + h7 * py + h8;
      if (Math.abs(denom) < 1e-9) {
        continue;
      }

      const gx = (h0 * px + h1 * py + h2) / denom;
      const gy = (h3 * px + h4 * py + h5) / denom;

      const ox = gx - cx;
      const oy = gy - cy;
      let distortFactor = 1;
      if (hasBarrel) {
        const r2 = (ox * ox + oy * oy) * invMaxR2;
        distortFactor = 1 + k1 * r2;
      }

      const sxG = cx + ox * distortFactor;
      const syG = cy + oy * distortFactor;

      if (sxG < 0 || sxG > maxX || syG < 0 || syG > maxY) {
        continue;
      }

      // Fast path bilinear weights for Green (and shared R/B/A when CA is inactive)
      const x0 = Math.floor(sxG);
      const y0 = Math.floor(syG);
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = sxG - x0;
      const fy = syG - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;

      const gVal =
        srcRgba[i00 + 1] * w00 +
        srcRgba[i10 + 1] * w10 +
        srcRgba[i01 + 1] * w01 +
        srcRgba[i11 + 1] * w11;
      const aVal =
        srcRgba[i00 + 3] * w00 +
        srcRgba[i10 + 3] * w10 +
        srcRgba[i01 + 3] * w01 +
        srcRgba[i11 + 3] * w11;

      const rVal = hasShiftR
        ? sampleBilinearChannel(
            srcRgba,
            width,
            height,
            cx + ox * distortFactor * scaleR,
            cy + oy * distortFactor * scaleR,
            0,
          )
        : srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11;

      const bVal = hasShiftB
        ? sampleBilinearChannel(
            srcRgba,
            width,
            height,
            cx + ox * distortFactor * scaleB,
            cy + oy * distortFactor * scaleB,
            2,
          )
        : srcRgba[i00 + 2] * w00 +
          srcRgba[i10 + 2] * w10 +
          srcRgba[i01 + 2] * w01 +
          srcRgba[i11 + 2] * w11;

      const dstIdx = (rowOffset + x) * 4;
      out[dstIdx] = Math.round(rVal);
      out[dstIdx + 1] = Math.round(gVal);
      out[dstIdx + 2] = Math.round(bVal);
      out[dstIdx + 3] = Math.round(aVal);
    }
  }

  return out;
}
