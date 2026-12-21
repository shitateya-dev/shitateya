export type ToneCurveChannel = "rgb" | "r" | "g" | "b";

export interface CurveControlPoint {
  x: number;
  y: number;
}

export interface ToneCurveState {
  rgb: CurveControlPoint[];
  r: CurveControlPoint[];
  g: CurveControlPoint[];
  b: CurveControlPoint[];
}

export type ToneCurvePresetId = "linear" | "s_contrast" | "fade_lift" | "high_key";

export interface ToneCurvePresetMeta {
  id: ToneCurvePresetId;
  label: string;
  description: string;
  points: readonly CurveControlPoint[];
}

export const TONE_CURVE_CHANNELS: readonly {
  id: ToneCurveChannel;
  label: string;
  strokeHex: string;
}[] = [
  { id: "rgb", label: "RGB", strokeHex: "#e6e8ec" },
  { id: "r", label: "R", strokeHex: "#d95b5b" },
  { id: "g", label: "G", strokeHex: "#4eb873" },
  { id: "b", label: "B", strokeHex: "#4b8df8" },
];

export const TONE_CURVE_PRESETS: readonly ToneCurvePresetMeta[] = [
  {
    id: "s_contrast",
    label: "S字コントラスト",
    description: "暗部を引き締め、明部を持ち上げる定番の S 字カーブ",
    points: [
      { x: 0, y: 0 },
      { x: 64, y: 48 },
      { x: 192, y: 208 },
      { x: 255, y: 255 },
    ],
  },
  {
    id: "fade_lift",
    label: "フェード黒持ち上げ",
    description: "黒レベルを上げてフィルム調のマットな階調に仕上げる",
    points: [
      { x: 0, y: 26 },
      { x: 64, y: 66 },
      { x: 192, y: 198 },
      { x: 255, y: 248 },
    ],
  },
  {
    id: "linear",
    label: "リセット",
    description: "対象チャンネルをリニア（無補正）へ戻す",
    points: [
      { x: 0, y: 0 },
      { x: 255, y: 255 },
    ],
  },
];

const MIN_POINT_SEPARATION = 4;

function clampChannelByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(255, Math.round(v)));
}

export function createLinearCurvePoints(): CurveControlPoint[] {
  return [
    { x: 0, y: 0 },
    { x: 255, y: 255 },
  ];
}

export function createDefaultToneCurve(): ToneCurveState {
  return {
    rgb: createLinearCurvePoints(),
    r: createLinearCurvePoints(),
    g: createLinearCurvePoints(),
    b: createLinearCurvePoints(),
  };
}

export function normalizeCurvePoints(points: readonly CurveControlPoint[]): CurveControlPoint[] {
  if (points.length === 0) return createLinearCurvePoints();
  const sorted = points
    .map((pt) => ({ x: clampChannelByte(pt.x), y: clampChannelByte(pt.y) }))
    .sort((a, b) => a.x - b.x);

  const deduped: CurveControlPoint[] = [];
  for (const pt of sorted) {
    const last = deduped[deduped.length - 1];
    if (last && pt.x === last.x) {
      last.y = pt.y;
    } else {
      deduped.push({ ...pt });
    }
  }

  if (deduped[0].x > 0) {
    deduped.unshift({ x: 0, y: deduped[0].y });
  }
  if (deduped[deduped.length - 1].x < 255) {
    deduped.push({ x: 255, y: deduped[deduped.length - 1].y });
  }
  return deduped;
}

export function upsertToneCurvePoint(
  points: readonly CurveControlPoint[],
  target: CurveControlPoint,
): { points: CurveControlPoint[]; index: number } {
  const normalized = normalizeCurvePoints(points);
  const tx = clampChannelByte(target.x);
  const ty = clampChannelByte(target.y);

  // If clicking close to an existing point, snap and update that point
  const nearbyIdx = normalized.findIndex((pt) => Math.abs(pt.x - tx) <= MIN_POINT_SEPARATION);
  if (nearbyIdx >= 0) {
    const updated = normalized.map((pt, idx) =>
      idx === nearbyIdx ? { x: pt.x, y: ty } : { ...pt },
    );
    return { points: updated, index: nearbyIdx };
  }

  const next = [...normalized, { x: tx, y: ty }].sort((a, b) => a.x - b.x);
  const index = next.findIndex((pt) => pt.x === tx && pt.y === ty);
  return { points: next, index };
}

export function moveToneCurvePoint(
  points: readonly CurveControlPoint[],
  index: number,
  target: CurveControlPoint,
): CurveControlPoint[] {
  const normalized = normalizeCurvePoints(points);
  if (index < 0 || index >= normalized.length) return normalized;

  const ty = clampChannelByte(target.y);
  let tx = clampChannelByte(target.x);

  if (index === 0) {
    tx = 0;
  } else if (index === normalized.length - 1) {
    tx = 255;
  } else {
    const minX = normalized[index - 1].x + MIN_POINT_SEPARATION;
    const maxX = normalized[index + 1].x - MIN_POINT_SEPARATION;
    tx = Math.max(minX, Math.min(maxX, tx));
  }

  return normalized.map((pt, idx) => (idx === index ? { x: tx, y: ty } : { ...pt }));
}

export function removeToneCurvePoint(
  points: readonly CurveControlPoint[],
  index: number,
): CurveControlPoint[] {
  const normalized = normalizeCurvePoints(points);
  if (index <= 0 || index >= normalized.length - 1) {
    return normalized;
  }
  return normalized.filter((_, idx) => idx !== index);
}

export function applyToneCurvePreset(
  state: ToneCurveState,
  channel: ToneCurveChannel,
  presetId: ToneCurvePresetId,
): ToneCurveState {
  const preset = TONE_CURVE_PRESETS.find((item) => item.id === presetId);
  const nextPoints = preset ? preset.points.map((pt) => ({ ...pt })) : createLinearCurvePoints();
  return {
    ...state,
    [channel]: nextPoints,
  };
}

export function isLinearCurvePoints(points: readonly CurveControlPoint[]): boolean {
  const normalized = normalizeCurvePoints(points);
  return (
    normalized.length === 2 &&
    normalized[0].x === 0 &&
    normalized[0].y === 0 &&
    normalized[1].x === 255 &&
    normalized[1].y === 255
  );
}

/**
 * Evaluates a 256-entry LUT using Fritsch-Carlson monotone cubic Hermite interpolation
 * so curves remain smooth without ringing or overshoot beyond control points.
 */
export function evaluateToneCurveLut(points: readonly CurveControlPoint[]): Uint8Array {
  const pts = normalizeCurvePoints(points);
  const n = pts.length;
  const lut = new Uint8Array(256);

  if (n < 2) {
    for (let i = 0; i < 256; i += 1) lut[i] = i;
    return lut;
  }

  if (n === 2) {
    const p0 = pts[0];
    const p1 = pts[1];
    const span = Math.max(1, p1.x - p0.x);
    for (let x = 0; x < 256; x += 1) {
      const t = (x - p0.x) / span;
      lut[x] = clampChannelByte(p0.y + (p1.y - p0.y) * t);
    }
    return lut;
  }

  const dx = new Float64Array(n - 1);
  const dy = new Float64Array(n - 1);
  const secant = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = Math.max(1e-6, pts[i + 1].x - pts[i].x);
    dy[i] = pts[i + 1].y - pts[i].y;
    secant[i] = dy[i] / dx[i];
  }

  const tangents = new Float64Array(n);
  tangents[0] = secant[0];
  tangents[n - 1] = secant[n - 2];
  for (let i = 1; i < n - 1; i += 1) {
    if (secant[i - 1] * secant[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (secant[i - 1] + secant[i]) * 0.5;
    }
  }

  // Fritsch-Carlson monotonicity constraint
  for (let i = 0; i < n - 1; i += 1) {
    if (Math.abs(secant[i]) < 1e-6) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const alpha = tangents[i] / secant[i];
      const beta = tangents[i + 1] / secant[i];
      const magSq = alpha * alpha + beta * beta;
      if (magSq > 9) {
        const tau = 3 / Math.sqrt(magSq);
        tangents[i] = tau * alpha * secant[i];
        tangents[i + 1] = tau * beta * secant[i];
      }
    }
  }

  let seg = 0;
  for (let x = 0; x < 256; x += 1) {
    while (seg < n - 2 && x > pts[seg + 1].x) {
      seg += 1;
    }
    const h = dx[seg];
    const t = Math.max(0, Math.min(1, (x - pts[seg].x) / h));
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const y =
      h00 * pts[seg].y +
      h10 * h * tangents[seg] +
      h01 * pts[seg + 1].y +
      h11 * h * tangents[seg + 1];
    lut[x] = clampChannelByte(y);
  }

  return lut;
}

export interface CompositeToneCurveLuts {
  r: Uint8Array;
  g: Uint8Array;
  b: Uint8Array;
  isIdentity: boolean;
}

export function buildCompositeToneCurveLuts(curve: ToneCurveState): CompositeToneCurveLuts {
  const isIdentity =
    isLinearCurvePoints(curve.rgb) &&
    isLinearCurvePoints(curve.r) &&
    isLinearCurvePoints(curve.g) &&
    isLinearCurvePoints(curve.b);

  const rgbLut = evaluateToneCurveLut(curve.rgb);
  const rChan = evaluateToneCurveLut(curve.r);
  const gChan = evaluateToneCurveLut(curve.g);
  const bChan = evaluateToneCurveLut(curve.b);

  const r = new Uint8Array(256);
  const g = new Uint8Array(256);
  const b = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    r[i] = rgbLut[rChan[i]];
    g[i] = rgbLut[gChan[i]];
    b[i] = rgbLut[bChan[i]];
  }
  return { r, g, b, isIdentity };
}

export function buildToneCurveSvgPath(
  points: readonly CurveControlPoint[],
  width = 256,
  height = 256,
): string {
  const lut = evaluateToneCurveLut(points);
  const commands: string[] = [];
  for (let x = 0; x < 256; x += 2) {
    const sx = ((x / 255) * width).toFixed(1);
    const sy = (((255 - lut[x]) / 255) * height).toFixed(1);
    commands.push(x === 0 ? `M ${sx} ${sy}` : `L ${sx} ${sy}`);
  }
  const endY = (((255 - lut[255]) / 255) * height).toFixed(1);
  commands.push(`L ${width.toFixed(1)} ${endY}`);
  return commands.join(" ");
}
