export type ColorCurveKind = "hue_vs_hue" | "hue_vs_sat" | "hue_vs_lum" | "lum_vs_sat";

export type ColorCurvesPresetId =
  | "teal_orange_cinema"
  | "clean_neutral_blacks"
  | "deep_sky_blue"
  | "warm_skin_glow"
  | "autumn_foliage";

export interface ColorCurvePoint {
  /** Normalized x coordinate: 0..1 (0°..360° hue for hue curves, 0..1 luminance for lum_vs_sat) */
  readonly x: number;
  /** Normalized adjustment in -1..1 (0 = neutral flat midline) */
  readonly y: number;
}

export interface ColorCurvesSpec {
  readonly enabled: boolean;
  readonly presetId: ColorCurvesPresetId | null;
  readonly hue_vs_hue: readonly ColorCurvePoint[];
  readonly hue_vs_sat: readonly ColorCurvePoint[];
  readonly hue_vs_lum: readonly ColorCurvePoint[];
  readonly lum_vs_sat: readonly ColorCurvePoint[];
}

export interface ColorCurveChannelMeta {
  readonly kind: ColorCurveKind;
  readonly label: string;
  readonly shortLabel: string;
  readonly isPeriodicHue: boolean;
  readonly accentColor: string;
  readonly description: string;
}

export interface ColorCurveQuickAnchor {
  readonly id: "red" | "yellow" | "green" | "cyan" | "blue" | "magenta";
  readonly label: string;
  readonly hueDeg: number;
  readonly swatchColor: string;
}

export interface ColorCurvesPreset {
  readonly id: ColorCurvesPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly swatchColors: readonly [string, string, string];
  readonly spec: ColorCurvesSpec;
}

export interface ColorCurvesLut {
  readonly hueVsHue: Float32Array;
  readonly hueVsSat: Float32Array;
  readonly hueVsLum: Float32Array;
  readonly lumVsSat: Float32Array;
  readonly hasHueVsHue: boolean;
  readonly hasHueVsSat: boolean;
  readonly hasHueVsLum: boolean;
  readonly hasLumVsSat: boolean;
}

export interface ImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** Max Hue-vs-Hue shift in degrees for y = ±1 */
export const MAX_HUE_VS_HUE_SHIFT_DEG = 60;
/** Max Hue-vs-Lum lightness shift for y = ±1 */
export const MAX_HUE_VS_LUM_SHIFT = 0.35;
/** Localized DaVinci quick-anchor neighbor guard distance in degrees */
export const QUICK_ANCHOR_GUARD_DEG = 25;
/** Precomputed 1D LUT resolution per curve */
export const COLOR_CURVE_LUT_SIZE = 256;

const FLAT_EPSILON = 1e-4;
const MERGE_EPSILON = 0.004;

export const COLOR_CURVE_CHANNELS: readonly ColorCurveChannelMeta[] = [
  {
    kind: "hue_vs_hue",
    label: "色相→色相",
    shortLabel: "色相→色相",
    isPeriodicHue: true,
    accentColor: "#60a5fa",
    description: "特定の色相だけを ±60° の範囲で別の色味へ滑らかに回転",
  },
  {
    kind: "hue_vs_sat",
    label: "色相→彩度",
    shortLabel: "色相→彩度",
    isPeriodicHue: true,
    accentColor: "#f59e0b",
    description: "特定の色相だけ鮮やかさを 0x〜2.0x に増減",
  },
  {
    kind: "hue_vs_lum",
    label: "色相→輝度",
    shortLabel: "色相→輝度",
    isPeriodicHue: true,
    accentColor: "#34d399",
    description: "特定の色相だけ明るさを ±0.35 の範囲で調整",
  },
  {
    kind: "lum_vs_sat",
    label: "輝度→彩度",
    shortLabel: "輝度→彩度",
    isPeriodicHue: false,
    accentColor: "#c084fc",
    description: "暗部やハイライトなど明るさ帯ごとに彩度を調整",
  },
] as const;

export const COLOR_CURVE_QUICK_ANCHORS: readonly ColorCurveQuickAnchor[] = [
  { id: "red", label: "赤", hueDeg: 0, swatchColor: "#ef4444" },
  { id: "yellow", label: "黄", hueDeg: 60, swatchColor: "#eab308" },
  { id: "green", label: "緑", hueDeg: 120, swatchColor: "#22c55e" },
  { id: "cyan", label: "シアン", hueDeg: 180, swatchColor: "#06b6d4" },
  { id: "blue", label: "青", hueDeg: 240, swatchColor: "#3b82f6" },
  { id: "magenta", label: "マゼンタ", hueDeg: 300, swatchColor: "#d946ef" },
] as const;

const VALID_CURVE_KINDS: readonly ColorCurveKind[] = [
  "hue_vs_hue",
  "hue_vs_sat",
  "hue_vs_lum",
  "lum_vs_sat",
];

const VALID_PRESET_IDS = new Set<ColorCurvesPresetId>([
  "teal_orange_cinema",
  "clean_neutral_blacks",
  "deep_sky_blue",
  "warm_skin_glow",
  "autumn_foliage",
]);

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function wrapHueUnit(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const wrapped = ((x % 1) + 1) % 1;
  return wrapped >= 1 ? 0 : wrapped;
}

export function hueDegToUnit(hueDeg: number): number {
  return wrapHueUnit(hueDeg / 360);
}

export function hueUnitToDeg(x: number): number {
  return wrapHueUnit(x) * 360;
}

export function isPeriodicHueCurve(kind: ColorCurveKind): boolean {
  return kind !== "lum_vs_sat";
}

function freezePoints(points: readonly ColorCurvePoint[]): readonly ColorCurvePoint[] {
  return Object.freeze(points.map((pt) => Object.freeze({ x: pt.x, y: pt.y })));
}

function degPt(deg: number, y: number): ColorCurvePoint {
  return Object.freeze({ x: hueDegToUnit(deg), y: clamp(y, -1, 1) });
}

function lumPt(luma: number, y: number): ColorCurvePoint {
  return Object.freeze({ x: clamp(luma, 0, 1), y: clamp(y, -1, 1) });
}

export function normalizeCurvePoints(
  kind: ColorCurveKind,
  rawPoints: unknown,
): readonly ColorCurvePoint[] {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    return Object.freeze([]);
  }
  const periodic = isPeriodicHueCurve(kind);
  const parsed: { x: number; y: number }[] = [];
  for (const item of rawPoints) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawX = typeof rec.x === "number" ? rec.x : Number.NaN;
    const rawY = typeof rec.y === "number" ? rec.y : Number.NaN;
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;
    const x = periodic ? wrapHueUnit(rawX) : clamp(rawX, 0, 1);
    const y = clamp(rawY, -1, 1);
    parsed.push({ x, y });
  }
  parsed.sort((a, b) => a.x - b.x);

  const deduped: ColorCurvePoint[] = [];
  for (const pt of parsed) {
    if (deduped.length > 0 && Math.abs(pt.x - deduped[deduped.length - 1].x) < MERGE_EPSILON) {
      deduped[deduped.length - 1] = Object.freeze({ x: pt.x, y: pt.y });
    } else {
      deduped.push(Object.freeze({ x: pt.x, y: pt.y }));
    }
  }
  if (
    periodic &&
    deduped.length > 1 &&
    1 - deduped[deduped.length - 1].x + deduped[0].x < MERGE_EPSILON
  ) {
    deduped.pop();
  }
  return Object.freeze(deduped);
}

export const DEFAULT_COLOR_CURVES_SPEC: ColorCurvesSpec = Object.freeze({
  enabled: false,
  presetId: null,
  hue_vs_hue: Object.freeze([]),
  hue_vs_sat: Object.freeze([]),
  hue_vs_lum: Object.freeze([]),
  lum_vs_sat: Object.freeze([]),
});

export function createDefaultColorCurvesSpec(): ColorCurvesSpec {
  return DEFAULT_COLOR_CURVES_SPEC;
}

export const COLOR_CURVES_PRESETS: readonly ColorCurvesPreset[] = [
  {
    id: "teal_orange_cinema",
    label: "ティール＆オレンジ",
    shortLabel: "ティール＆オレンジ",
    description:
      "肌色の暖色を引き立て、シアン〜青を映画的なティールへ寄せ、暗部の彩度を締める定番ルック",
    swatchColors: ["#175b69", "#d97b38", "#f3c78d"],
    spec: Object.freeze({
      enabled: true,
      presetId: "teal_orange_cinema",
      hue_vs_hue: freezePoints(
        normalizeCurvePoints("hue_vs_hue", [
          degPt(0, 0.14),
          degPt(30, 0.04),
          degPt(65, -0.22),
          degPt(145, 0),
          degPt(195, -0.06),
          degPt(235, -0.42),
          degPt(280, 0),
        ]),
      ),
      hue_vs_sat: freezePoints(
        normalizeCurvePoints("hue_vs_sat", [
          degPt(0, 0.05),
          degPt(30, 0.28),
          degPt(70, -0.18),
          degPt(150, -0.12),
          degPt(195, 0.34),
          degPt(245, 0.14),
          degPt(300, -0.22),
        ]),
      ),
      hue_vs_lum: Object.freeze([]),
      lum_vs_sat: freezePoints(
        normalizeCurvePoints("lum_vs_sat", [
          lumPt(0.0, -0.65),
          lumPt(0.12, -0.5),
          lumPt(0.28, 0.0),
          lumPt(1.0, 0.0),
        ]),
      ),
    }),
  },
  {
    id: "clean_neutral_blacks",
    label: "暗部の黒を引き締め",
    shortLabel: "暗部の黒締め",
    description:
      "輝度 0〜15% のシャドウ域のみ彩度を落として色かぶりを除き、締まったニュートラルブラックを作る",
    swatchColors: ["#0e1014", "#272b33", "#64748b"],
    spec: Object.freeze({
      enabled: true,
      presetId: "clean_neutral_blacks",
      hue_vs_hue: Object.freeze([]),
      hue_vs_sat: Object.freeze([]),
      hue_vs_lum: Object.freeze([]),
      lum_vs_sat: freezePoints(
        normalizeCurvePoints("lum_vs_sat", [
          lumPt(0.0, -1.0),
          lumPt(0.15, -1.0),
          lumPt(0.3, 0.0),
          lumPt(1.0, 0.0),
        ]),
      ),
    }),
  },
  {
    id: "deep_sky_blue",
    label: "空の青を深く鮮やかに",
    shortLabel: "空の青を深く",
    description:
      "シアン〜青の色域だけ彩度を上げつつ輝度をわずかに落とし、他の色を変えずに空の奥行きを引き出す",
    swatchColors: ["#0f3460", "#1d6fb8", "#7dd3fc"],
    spec: Object.freeze({
      enabled: true,
      presetId: "deep_sky_blue",
      hue_vs_hue: Object.freeze([]),
      hue_vs_sat: freezePoints(
        normalizeCurvePoints("hue_vs_sat", [degPt(175, 0.0), degPt(215, 0.58), degPt(265, 0.0)]),
      ),
      hue_vs_lum: freezePoints(
        normalizeCurvePoints("hue_vs_lum", [degPt(175, 0.0), degPt(215, -0.34), degPt(265, 0.0)]),
      ),
      lum_vs_sat: Object.freeze([]),
    }),
  },
  {
    id: "warm_skin_glow",
    label: "肌色を明るく整える",
    shortLabel: "肌色グロー",
    description:
      "人物の肌色帯（赤橙〜黄橙）だけを穏やかに明るく持ち上げ、健康的で澄んだ質感に整える",
    swatchColors: ["#8c503a", "#e3a17b", "#fde0c8"],
    spec: Object.freeze({
      enabled: true,
      presetId: "warm_skin_glow",
      hue_vs_hue: freezePoints(
        normalizeCurvePoints("hue_vs_hue", [degPt(0, 0.0), degPt(25, 0.08), degPt(60, 0.0)]),
      ),
      hue_vs_sat: freezePoints(
        normalizeCurvePoints("hue_vs_sat", [degPt(0, 0.0), degPt(25, 0.16), degPt(60, 0.0)]),
      ),
      hue_vs_lum: freezePoints(
        normalizeCurvePoints("hue_vs_lum", [degPt(0, 0.0), degPt(25, 0.28), degPt(60, 0.0)]),
      ),
      lum_vs_sat: Object.freeze([]),
    }),
  },
  {
    id: "autumn_foliage",
    label: "緑を深みのある映画調へ",
    shortLabel: "深緑シネマ",
    description:
      "鮮やかな黄緑〜緑の色相を落ち着いた深緑・オリーブ方向へ寄せ、彩度と輝度を抑えて映画的なトーンにする",
    swatchColors: ["#243b24", "#5c6e31", "#b48a3e"],
    spec: Object.freeze({
      enabled: true,
      presetId: "autumn_foliage",
      hue_vs_hue: freezePoints(
        normalizeCurvePoints("hue_vs_hue", [degPt(75, 0.0), degPt(118, -0.45), degPt(160, 0.0)]),
      ),
      hue_vs_sat: freezePoints(
        normalizeCurvePoints("hue_vs_sat", [degPt(75, 0.0), degPt(118, -0.28), degPt(160, 0.0)]),
      ),
      hue_vs_lum: freezePoints(
        normalizeCurvePoints("hue_vs_lum", [degPt(75, 0.0), degPt(118, -0.24), degPt(160, 0.0)]),
      ),
      lum_vs_sat: Object.freeze([]),
    }),
  },
] as const;

export function getColorCurvesPresetById(
  presetId: ColorCurvesPresetId | null | undefined,
): ColorCurvesPreset | null {
  if (!presetId) return null;
  return COLOR_CURVES_PRESETS.find((preset) => preset.id === presetId) ?? null;
}

export function buildColorCurvesPresetSpec(presetId: ColorCurvesPresetId): ColorCurvesSpec {
  const preset = getColorCurvesPresetById(presetId);
  return preset ? preset.spec : DEFAULT_COLOR_CURVES_SPEC;
}

export function normalizeColorCurvesSpec(raw: unknown): ColorCurvesSpec {
  if (!raw || typeof raw !== "object") {
    return DEFAULT_COLOR_CURVES_SPEC;
  }
  const rec = raw as Record<string, unknown>;
  const enabled = typeof rec.enabled === "boolean" ? rec.enabled : false;
  const presetId =
    typeof rec.presetId === "string" && VALID_PRESET_IDS.has(rec.presetId as ColorCurvesPresetId)
      ? (rec.presetId as ColorCurvesPresetId)
      : null;

  return Object.freeze({
    enabled,
    presetId,
    hue_vs_hue: normalizeCurvePoints("hue_vs_hue", rec.hue_vs_hue),
    hue_vs_sat: normalizeCurvePoints("hue_vs_sat", rec.hue_vs_sat),
    hue_vs_lum: normalizeCurvePoints("hue_vs_lum", rec.hue_vs_lum),
    lum_vs_sat: normalizeCurvePoints("lum_vs_sat", rec.lum_vs_sat),
  });
}

export function isCurveFlat(points: readonly ColorCurvePoint[] | null | undefined): boolean {
  if (!points || points.length === 0) return true;
  for (let i = 0; i < points.length; i += 1) {
    if (Math.abs(points[i].y) > FLAT_EPSILON) {
      return false;
    }
  }
  return true;
}

export function countModifiedCurves(spec: ColorCurvesSpec | null | undefined): number {
  if (!spec) return 0;
  let count = 0;
  for (const kind of VALID_CURVE_KINDS) {
    if (!isCurveFlat(spec[kind])) {
      count += 1;
    }
  }
  return count;
}

export function isColorCurvesDefault(spec: ColorCurvesSpec | null | undefined): boolean {
  if (!spec) return true;
  return (
    !spec.enabled &&
    spec.presetId === null &&
    spec.hue_vs_hue.length === 0 &&
    spec.hue_vs_sat.length === 0 &&
    spec.hue_vs_lum.length === 0 &&
    spec.lum_vs_sat.length === 0
  );
}

export function hasActiveColorCurvesEffect(spec: ColorCurvesSpec | null | undefined): boolean {
  if (!spec?.enabled) return false;
  return countModifiedCurves(spec) > 0;
}

export function getColorCurvesSummaryBadge(
  spec: ColorCurvesSpec | null | undefined,
): string | null {
  if (!spec?.enabled) return null;
  const preset = getColorCurvesPresetById(spec.presetId);
  if (preset) return preset.shortLabel;
  const count = countModifiedCurves(spec);
  if (count === 0) return null;
  return `${count}カーブ`;
}

/**
 * Monotone cubic Hermite interpolation (Fritsch-Carlson / PCHIP) over sorted knots.
 * Guarantees C1 smoothness with ZERO overshoot on flat segments so shifting a localized
 * hue band or shadow band never bleeds into untouched neighboring hues/midtones.
 */
function evaluateMonotoneHermite(
  xs: readonly number[],
  ys: readonly number[],
  queryX: number,
  periodic: boolean,
): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (n === 1) return clamp(ys[0], -1, 1);

  if (!periodic) {
    if (queryX <= xs[0]) return clamp(ys[0], -1, 1);
    if (queryX >= xs[n - 1]) return clamp(ys[n - 1], -1, 1);
  }

  // Build extended arrays for periodic wrap-around or standard clamped domain
  let ex: number[];
  let ey: number[];
  let qx = queryX;

  if (periodic) {
    // Wrap 1 point before start and 2 points after end to cover the closing arc cleanly
    ex = new Array<number>(n + 3);
    ey = new Array<number>(n + 3);
    ex[0] = xs[n - 1] - 1;
    ey[0] = ys[n - 1];
    for (let i = 0; i < n; i += 1) {
      ex[i + 1] = xs[i];
      ey[i + 1] = ys[i];
    }
    ex[n + 1] = xs[0] + 1;
    ey[n + 1] = ys[0];
    ex[n + 2] = xs[1] + 1;
    ey[n + 2] = ys[1];
    if (qx < xs[0]) {
      qx += 1;
    }
  } else {
    ex = xs as number[];
    ey = ys as number[];
  }

  const m = ex.length;
  const h = new Float64Array(m - 1);
  const delta = new Float64Array(m - 1);
  for (let i = 0; i < m - 1; i += 1) {
    const dx = ex[i + 1] - ex[i];
    h[i] = Math.max(dx, 1e-9);
    delta[i] = (ey[i + 1] - ey[i]) / h[i];
  }

  // Fritsch-Carlson monotone tangents
  const tangents = new Float64Array(m);
  if (!periodic) {
    tangents[0] = delta[0];
    tangents[m - 1] = delta[m - 2];
  }
  for (let i = 1; i < m - 1; i += 1) {
    const dPrev = delta[i - 1];
    const dNext = delta[i];
    if (Math.abs(dPrev) < 1e-9 || Math.abs(dNext) < 1e-9 || dPrev * dNext <= 0) {
      tangents[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      tangents[i] = (w1 + w2) / (w1 / dPrev + w2 / dNext);
    }
  }

  // Clamp endpoint tangents for non-periodic curves to prevent overshoot
  if (!periodic && m >= 3) {
    if (Math.abs(delta[0]) < 1e-9) {
      tangents[0] = 0;
    } else if (tangents[0] * delta[0] <= 0) {
      tangents[0] = 0;
    } else if (Math.abs(tangents[0]) > 3 * Math.abs(delta[0])) {
      tangents[0] = 3 * delta[0];
    }

    const lastD = delta[m - 2];
    if (Math.abs(lastD) < 1e-9) {
      tangents[m - 1] = 0;
    } else if (tangents[m - 1] * lastD <= 0) {
      tangents[m - 1] = 0;
    } else if (Math.abs(tangents[m - 1]) > 3 * Math.abs(lastD)) {
      tangents[m - 1] = 3 * lastD;
    }
  }

  // Locate segment containing qx
  let seg = periodic ? 1 : 0;
  const maxSeg = periodic ? n : m - 2;
  while (seg < maxSeg && qx > ex[seg + 1]) {
    seg += 1;
  }

  const dx = h[seg];
  const t = clamp((qx - ex[seg]) / dx, 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;

  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  const val =
    h00 * ey[seg] + h10 * dx * tangents[seg] + h01 * ey[seg + 1] + h11 * dx * tangents[seg + 1];

  return clamp(val, -1, 1);
}

export function evaluateColorCurve(
  kind: ColorCurveKind,
  points: readonly ColorCurvePoint[],
  x: number,
): number {
  if (isCurveFlat(points)) return 0;
  const periodic = isPeriodicHueCurve(kind);
  const qx = periodic ? wrapHueUnit(x) : clamp(x, 0, 1);
  if (points.length === 1) {
    return clamp(points[0].y, -1, 1);
  }
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return evaluateMonotoneHermite(xs, ys, qx, periodic);
}

/**
 * Inserts a DaVinci Resolve style 3-point localized hue anchor:
 * (hue - 25°, existingOrZero), (hue, centerY), (hue + 25°, existingOrZero)
 * so shifting the target hue never bleeds into neighboring hues.
 */
export function buildQuickHueAnchorPoints(
  existingPoints: readonly ColorCurvePoint[],
  hueDeg: number,
  centerY?: number,
  guardDeg: number = QUICK_ANCHOR_GUARD_DEG,
): readonly ColorCurvePoint[] {
  const leftX = hueDegToUnit(hueDeg - guardDeg);
  const centerX = hueDegToUnit(hueDeg);
  const rightX = hueDegToUnit(hueDeg + guardDeg);

  const leftY = evaluateColorCurve("hue_vs_hue", existingPoints, leftX);
  const resolvedCenterY =
    centerY !== undefined
      ? clamp(centerY, -1, 1)
      : evaluateColorCurve("hue_vs_hue", existingPoints, centerX);
  const rightY = evaluateColorCurve("hue_vs_hue", existingPoints, rightX);

  // Remove any existing points that collide closely with the 3 new anchor slots
  const circularDist = (a: number, b: number) => {
    const d = Math.abs(a - b);
    return Math.min(d, 1 - d);
  };
  const filtered = existingPoints.filter(
    (pt) =>
      circularDist(pt.x, leftX) >= MERGE_EPSILON &&
      circularDist(pt.x, centerX) >= MERGE_EPSILON &&
      circularDist(pt.x, rightX) >= MERGE_EPSILON,
  );

  return normalizeCurvePoints("hue_vs_hue", [
    ...filtered,
    { x: leftX, y: leftY },
    { x: centerX, y: resolvedCenterY },
    { x: rightX, y: rightY },
  ]);
}

export function upsertColorCurvePoint(
  kind: ColorCurveKind,
  existingPoints: readonly ColorCurvePoint[],
  point: ColorCurvePoint,
  replaceIndex?: number,
): readonly ColorCurvePoint[] {
  const periodic = isPeriodicHueCurve(kind);
  const cleanPoint: ColorCurvePoint = {
    x: periodic ? wrapHueUnit(point.x) : clamp(point.x, 0, 1),
    y: clamp(point.y, -1, 1),
  };
  const next = existingPoints.slice();
  if (replaceIndex !== undefined && replaceIndex >= 0 && replaceIndex < next.length) {
    next[replaceIndex] = cleanPoint;
  } else {
    next.push(cleanPoint);
  }
  return normalizeCurvePoints(kind, next);
}

export function removeColorCurvePoint(
  kind: ColorCurveKind,
  existingPoints: readonly ColorCurvePoint[],
  index: number,
): readonly ColorCurvePoint[] {
  if (index < 0 || index >= existingPoints.length) return existingPoints;
  const next = existingPoints.filter((_, idx) => idx !== index);
  return normalizeCurvePoints(kind, next);
}

export function buildColorCurvesLut(spec: ColorCurvesSpec): ColorCurvesLut {
  const hueVsHue = new Float32Array(COLOR_CURVE_LUT_SIZE);
  const hueVsSat = new Float32Array(COLOR_CURVE_LUT_SIZE);
  const hueVsLum = new Float32Array(COLOR_CURVE_LUT_SIZE);
  const lumVsSat = new Float32Array(COLOR_CURVE_LUT_SIZE);

  const hasHueVsHue = !isCurveFlat(spec.hue_vs_hue);
  const hasHueVsSat = !isCurveFlat(spec.hue_vs_sat);
  const hasHueVsLum = !isCurveFlat(spec.hue_vs_lum);
  const hasLumVsSat = !isCurveFlat(spec.lum_vs_sat);

  if (hasHueVsHue) {
    for (let i = 0; i < COLOR_CURVE_LUT_SIZE; i += 1) {
      hueVsHue[i] = evaluateColorCurve("hue_vs_hue", spec.hue_vs_hue, i / COLOR_CURVE_LUT_SIZE);
    }
  }
  if (hasHueVsSat) {
    for (let i = 0; i < COLOR_CURVE_LUT_SIZE; i += 1) {
      hueVsSat[i] = evaluateColorCurve("hue_vs_sat", spec.hue_vs_sat, i / COLOR_CURVE_LUT_SIZE);
    }
  }
  if (hasHueVsLum) {
    for (let i = 0; i < COLOR_CURVE_LUT_SIZE; i += 1) {
      hueVsLum[i] = evaluateColorCurve("hue_vs_lum", spec.hue_vs_lum, i / COLOR_CURVE_LUT_SIZE);
    }
  }
  if (hasLumVsSat) {
    const denom = COLOR_CURVE_LUT_SIZE - 1;
    for (let i = 0; i < COLOR_CURVE_LUT_SIZE; i += 1) {
      lumVsSat[i] = evaluateColorCurve("lum_vs_sat", spec.lum_vs_sat, i / denom);
    }
  }

  return {
    hueVsHue,
    hueVsSat,
    hueVsLum,
    lumVsSat,
    hasHueVsHue,
    hasHueVsSat,
    hasHueVsLum,
    hasLumVsSat,
  };
}

function samplePeriodicLut(lut: Float32Array, unitX: number): number {
  const pos = wrapHueUnit(unitX) * COLOR_CURVE_LUT_SIZE;
  const i0 = Math.floor(pos) & (COLOR_CURVE_LUT_SIZE - 1);
  const i1 = (i0 + 1) & (COLOR_CURVE_LUT_SIZE - 1);
  const t = pos - Math.floor(pos);
  return lut[i0] + (lut[i1] - lut[i0]) * t;
}

function sampleClampedLut(lut: Float32Array, unitX: number): number {
  const maxIdx = COLOR_CURVE_LUT_SIZE - 1;
  const pos = clamp(unitX, 0, 1) * maxIdx;
  const i0 = Math.floor(pos);
  const i1 = i0 < maxIdx ? i0 + 1 : maxIdx;
  const t = pos - i0;
  return lut[i0] + (lut[i1] - lut[i0]) * t;
}

function hueToRgbChannel(p: number, q: number, tIn: number): number {
  let t = tIn;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) * 0.5;
  if (delta < 1e-6) {
    return [0, 0, l];
  }
  const denom = 1 - Math.abs(2 * l - 1);
  const s = denom > 1e-6 ? clamp(delta / denom, 0, 1) : 0;
  let h: number;
  if (max === rn) {
    h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) / 6;
  } else if (max === gn) {
    h = ((bn - rn) / delta + 2) / 6;
  } else {
    h = ((rn - gn) / delta + 4) / 6;
  }
  return [wrapHueUnit(h), s, l];
}

/**
 * Applies the 4 DaVinci Selective Color Curves in-place to an RGBA ImageData buffer.
 * Exact bit-identical no-op when `spec.enabled === false` or all 4 curves are flat.
 */
export function applyColorCurvesToImageData(
  imageData: ImageDataLike,
  spec: ColorCurvesSpec | null | undefined,
): void {
  if (!spec?.enabled) return;

  const lut = buildColorCurvesLut(spec);
  if (!lut.hasHueVsHue && !lut.hasHueVsSat && !lut.hasHueVsLum && !lut.hasLumVsSat) {
    return;
  }

  const data = imageData.data;
  const len = data.length;
  const {
    hueVsHue,
    hueVsSat,
    hueVsLum,
    lumVsSat,
    hasHueVsHue,
    hasHueVsSat,
    hasHueVsLum,
    hasLumVsSat,
  } = lut;

  const needHueCurves = hasHueVsHue || hasHueVsSat || hasHueVsLum;

  for (let i = 0; i < len; i += 4) {
    const a = data[i + 3];
    if (a === 0) continue;

    const r8 = data[i];
    const g8 = data[i + 1];
    const b8 = data[i + 2];

    const rn = r8 / 255;
    const gn = g8 / 255;
    const bn = b8 / 255;

    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const delta = max - min;

    const luma = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
    const lumSatAdj = hasLumVsSat ? sampleClampedLut(lumVsSat, luma) : 0;

    let hueAdj = 0;
    let hueSatAdj = 0;
    let hueLumAdj = 0;
    let h = 0;
    let s = 0;
    const l = (max + min) * 0.5;
    let chromaWeight = 0;

    if (delta > 1e-6) {
      const denom = 1 - Math.abs(2 * l - 1);
      s = denom > 1e-6 ? Math.min(1, delta / denom) : 0;
      if (needHueCurves) {
        if (max === rn) {
          h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) / 6;
        } else if (max === gn) {
          h = ((bn - rn) / delta + 2) / 6;
        } else {
          h = ((rn - gn) / delta + 4) / 6;
        }
        h = wrapHueUnit(h);
        chromaWeight = delta >= 0.04 ? 1 : delta / 0.04;
        if (hasHueVsHue) hueAdj = samplePeriodicLut(hueVsHue, h) * chromaWeight;
        if (hasHueVsSat) hueSatAdj = samplePeriodicLut(hueVsSat, h) * chromaWeight;
        if (hasHueVsLum) hueLumAdj = samplePeriodicLut(hueVsLum, h) * chromaWeight;
      }
    }

    // Exact untouched pixel fast-path (zero rounding drift for unaffected hue/luma regions)
    if (
      Math.abs(hueAdj) < 1e-5 &&
      Math.abs(hueSatAdj) < 1e-5 &&
      Math.abs(hueLumAdj) < 1e-5 &&
      Math.abs(lumSatAdj) < 1e-5
    ) {
      continue;
    }

    let rOut = rn;
    let gOut = gn;
    let bOut = bn;

    // 1. Apply Hue curves (Hue vs Hue, Hue vs Sat, Hue vs Lum) + positive Lum vs Sat boost in HSL
    const lumSatBoost = Math.max(lumSatAdj, 0);
    if (
      Math.abs(hueAdj) >= 1e-5 ||
      Math.abs(hueSatAdj) >= 1e-5 ||
      Math.abs(hueLumAdj) >= 1e-5 ||
      lumSatBoost >= 1e-5
    ) {
      if (delta > 1e-6 && !needHueCurves) {
        if (max === rn) {
          h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) / 6;
        } else if (max === gn) {
          h = ((bn - rn) / delta + 2) / 6;
        } else {
          h = ((rn - gn) / delta + 4) / 6;
        }
        h = wrapHueUnit(h);
      }

      const hNext = wrapHueUnit(h + (hueAdj * MAX_HUE_VS_HUE_SHIFT_DEG) / 360);
      const satMult = Math.max(0, (1 + hueSatAdj) * (1 + lumSatBoost));
      const sNext = Math.min(1, s * satMult);
      const lNext = clamp(l + hueLumAdj * MAX_HUE_VS_LUM_SHIFT, 0, 1);

      if (sNext <= 1e-6) {
        rOut = lNext;
        gOut = lNext;
        bOut = lNext;
      } else {
        const q = lNext < 0.5 ? lNext * (1 + sNext) : lNext + sNext - lNext * sNext;
        const p = 2 * lNext - q;
        rOut = hueToRgbChannel(p, q, hNext + 1 / 3);
        gOut = hueToRgbChannel(p, q, hNext);
        bOut = hueToRgbChannel(p, q, hNext - 1 / 3);
      }
    }

    // 2. Apply negative Lum vs Sat desaturation toward Rec.709 neutral luminance
    // so dark shadows become clean neutral blacks without shifting perceived brightness
    if (lumSatAdj < -1e-5) {
      const keepChroma = Math.max(0, 1 + lumSatAdj);
      const yOut = 0.2126 * rOut + 0.7152 * gOut + 0.0722 * bOut;
      rOut = yOut + (rOut - yOut) * keepChroma;
      gOut = yOut + (gOut - yOut) * keepChroma;
      bOut = yOut + (bOut - yOut) * keepChroma;
    }

    data[i] = Math.round(clamp(rOut, 0, 1) * 255);
    data[i + 1] = Math.round(clamp(gOut, 0, 1) * 255);
    data[i + 2] = Math.round(clamp(bOut, 0, 1) * 255);
  }
}
