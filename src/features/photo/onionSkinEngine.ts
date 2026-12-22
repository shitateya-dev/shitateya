/**
 * オニオンスキン・止め区間スキップ・前後の絵めくり・筆圧対応ストローク＆手ブレ補正・
 * 書き出し時のオニオンスキン完全除外を担う純粋ドメインエンジン（Issue #494）。
 *
 * 外部 I/O・DOM・React・Tauri へ一切依存しない純粋計算層として設計する。
 */

export type OnionSkinDirection = "before" | "after";

export type PressurePenTool = "pen" | "eraser";

export interface OnionSkinRgbaBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface OnionSkinConfig {
  readonly enabled: boolean;
  /** 前の異なる絵の表示枚数（0〜3） */
  readonly beforeCount: number;
  /** 次の異なる絵の表示枚数（0〜3） */
  readonly afterCount: number;
  /** 前の絵の色（既定: 寒色ブルー） */
  readonly beforeColor: string;
  /** 次の絵の色（既定: 緑） */
  readonly afterColor: string;
  /** 隣接 1 枚目の不透明度（0.05〜0.9） */
  readonly startOpacity: number;
  /** 距離が 1 枚増えるごとの不透明度減衰幅（0.05〜0.5） */
  readonly stepOpacity: number;
  /** 同じ絵が連続する止め区間を飛ばして前後の異なる絵を探すか */
  readonly skipHoldFrames: boolean;
  /** 白背景（紙色）を透過扱いにするか */
  readonly ignoreWhitePaper: boolean;
}

export interface OnionSkinFrameSlot {
  readonly frameId: string;
  readonly drawingId: string;
  readonly label?: string;
}

export interface OnionSkinNeighbor {
  readonly direction: OnionSkinDirection;
  readonly distance: number;
  readonly frameIndex: number;
  readonly drawingId: string;
  readonly tintHex: string;
  readonly opacity: number;
}

export interface PressureStrokePoint {
  /** 正規化 X 座標（0〜1） */
  readonly x: number;
  /** 正規化 Y 座標（0〜1） */
  readonly y: number;
  /** 筆圧（0.05〜1.0） */
  readonly pressure: number;
  readonly timestamp?: number;
}

export interface PressureStroke {
  readonly id: string;
  readonly tool: PressurePenTool;
  readonly colorHex: string;
  readonly baseWidthPx: number;
  readonly opacity: number;
  /** 手ブレ補正強度（0〜100%） */
  readonly stabilization: number;
  readonly pressureSensitivity: boolean;
  /** 最小筆圧時の線幅比（0.05〜1.0） */
  readonly minWidthRatio: number;
  readonly rawPoints: readonly PressureStrokePoint[];
  readonly smoothedPoints: readonly PressureStrokePoint[];
}

export interface OnionSkinDrawing {
  readonly drawingId: string;
  readonly label: string;
  /** 修正前の元絵ストローク（元絵／修正後の切替比較の基準） */
  readonly baseStrokes: readonly PressureStroke[];
  /** 作画・修正で描き加えた筆圧・線補正ストローク */
  readonly strokes: readonly PressureStroke[];
}

export interface OnionSkinPenSettings {
  readonly tool: PressurePenTool;
  readonly colorHex: string;
  readonly baseWidthPx: number;
  readonly opacity: number;
  readonly stabilization: number;
  readonly pressureSensitivity: boolean;
  readonly minWidthRatio: number;
}

export interface OnionSkinProjectState {
  readonly config: OnionSkinConfig;
  readonly frames: readonly OnionSkinFrameSlot[];
  readonly currentFrameIndex: number;
  readonly drawings: Readonly<Record<string, OnionSkinDrawing>>;
  readonly pen: OnionSkinPenSettings;
  /** 元の絵（修正前）と修正後を切り替えて比較するフラグ */
  readonly showOriginalComparison: boolean;
}

export interface StrokeJitterMetrics {
  /** 中間点の隣接弦からの平均垂直偏差（正規化座標） */
  readonly meanDeviation: number;
  /** 連続セグメント間の平均折れ角（ラジアン） */
  readonly meanTurningAngle: number;
  /** 総折れ角（ラジアン） */
  readonly totalTurningAngle: number;
}

export interface OnionSkinRenderNeighborInput {
  readonly neighbor: OnionSkinNeighbor;
  readonly buffer: OnionSkinRgbaBuffer;
}

export const ONION_SKIN_COUNT_MIN = 0;
export const ONION_SKIN_COUNT_MAX = 3;
export const ONION_SKIN_OPACITY_MIN = 0.05;
export const ONION_SKIN_OPACITY_MAX = 0.9;
export const ONION_SKIN_STEP_OPACITY_MIN = 0.05;
export const ONION_SKIN_STEP_OPACITY_MAX = 0.5;
export const ONION_SKIN_DEFAULT_BEFORE_COLOR = "#3B82F6";
export const ONION_SKIN_DEFAULT_AFTER_COLOR = "#22C55E";
export const ONION_SKIN_PEN_WIDTH_MIN = 1;
export const ONION_SKIN_PEN_WIDTH_MAX = 32;
export const ONION_SKIN_STABILIZATION_MIN = 0;
export const ONION_SKIN_STABILIZATION_MAX = 100;
export const ONION_SKIN_MIN_PRESSURE = 0.05;
export const ONION_SKIN_MAX_PRESSURE = 1;
export const ONION_SKIN_DEFAULT_MIN_WIDTH_RATIO = 0.2;

export function clampOnionSkinNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function normalizeOnionSkinHex(hex: string, fallback = "#111827"): string {
  const trimmed = (hex || "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback.toUpperCase();
}

export function parseOnionSkinHexRgb(hex: string): [number, number, number] {
  const normalized = normalizeOnionSkinHex(hex, "#111827");
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

export function createDefaultOnionSkinConfig(): OnionSkinConfig {
  return {
    enabled: false,
    beforeCount: 2,
    afterCount: 2,
    beforeColor: ONION_SKIN_DEFAULT_BEFORE_COLOR,
    afterColor: ONION_SKIN_DEFAULT_AFTER_COLOR,
    startOpacity: 0.45,
    stepOpacity: 0.15,
    skipHoldFrames: true,
    ignoreWhitePaper: true,
  };
}

export function createDefaultOnionSkinPenSettings(): OnionSkinPenSettings {
  return {
    tool: "pen",
    colorHex: "#111827",
    baseWidthPx: 5,
    opacity: 1,
    stabilization: 45,
    pressureSensitivity: true,
    minWidthRatio: ONION_SKIN_DEFAULT_MIN_WIDTH_RATIO,
  };
}

export function createDefaultOnionSkinProjectState(): OnionSkinProjectState {
  return {
    config: createDefaultOnionSkinConfig(),
    frames: [
      { frameId: "frame_1", drawingId: "drawing_a", label: "1" },
      { frameId: "frame_2", drawingId: "drawing_a", label: "2" },
      { frameId: "frame_3", drawingId: "drawing_a", label: "3" },
      { frameId: "frame_4", drawingId: "drawing_b", label: "4" },
      { frameId: "frame_5", drawingId: "drawing_b", label: "5" },
      { frameId: "frame_6", drawingId: "drawing_c", label: "6" },
    ],
    currentFrameIndex: 3,
    drawings: {
      drawing_a: { drawingId: "drawing_a", label: "絵 A", baseStrokes: [], strokes: [] },
      drawing_b: { drawingId: "drawing_b", label: "絵 B", baseStrokes: [], strokes: [] },
      drawing_c: { drawingId: "drawing_c", label: "絵 C", baseStrokes: [], strokes: [] },
    },
    pen: createDefaultOnionSkinPenSettings(),
    showOriginalComparison: false,
  };
}

/**
 * 振り返る人物の 3 姿勢（絵 A・絵 B・絵 C）＋止め区間（A, A, A, B, B, C）の
 * すぐ試せる作画サンプルを生成する。
 */
export function createTurnaroundSampleOnionSkinState(): OnionSkinProjectState {
  const buildBaseStroke = (
    id: string,
    rawPoints: readonly PressureStrokePoint[],
    baseWidthPx = 4.5,
  ): PressureStroke => {
    const smoothed = smoothPressureStroke(rawPoints, 40);
    return {
      id,
      tool: "pen",
      colorHex: "#1F2937",
      baseWidthPx,
      opacity: 1,
      stabilization: 40,
      pressureSensitivity: true,
      minWidthRatio: ONION_SKIN_DEFAULT_MIN_WIDTH_RATIO,
      rawPoints,
      smoothedPoints: smoothed,
    };
  };

  // 振り返る人物の自然な頭・顔向きガイド・肩ラインを生成する（cx: 中心X, turn: -1左 / 0正面 / +1右）
  const buildTurningFigure = (prefix: string, cx: number, turn: number): PressureStroke[] => {
    const headRx = 0.068;
    const headRy = 0.115;
    const headCy = 0.34;
    const headPts: PressureStrokePoint[] = [];
    for (let i = 0; i <= 16; i += 1) {
      const a = (i / 16) * Math.PI * 2;
      headPts.push({
        x: cx + Math.cos(a) * headRx,
        y: headCy + Math.sin(a) * headRy,
        pressure: 0.55 + 0.3 * Math.abs(Math.sin(a)),
      });
    }
    // 顔の向きを示す目線ラインと中心線
    const faceOffset = turn * 0.032;
    const eyeLine: PressureStrokePoint[] = [
      { x: cx - headRx * 0.85 + faceOffset * 0.3, y: headCy + 0.01, pressure: 0.45 },
      { x: cx + faceOffset, y: headCy + 0.02, pressure: 0.7 },
      { x: cx + headRx * 0.85 + faceOffset * 0.3, y: headCy + 0.01, pressure: 0.45 },
    ];
    const centerLine: PressureStrokePoint[] = [
      { x: cx + faceOffset * 0.6, y: headCy - headRy * 0.85, pressure: 0.45 },
      { x: cx + faceOffset, y: headCy + 0.01, pressure: 0.7 },
      { x: cx + faceOffset * 0.7, y: headCy + headRy * 0.92, pressure: 0.55 },
    ];
    // 首と両肩・上半身の輪郭
    const shoulderShift = turn * 0.018;
    const shoulders: PressureStrokePoint[] = [
      { x: cx - 0.11 + shoulderShift, y: 0.76, pressure: 0.8 },
      { x: cx - 0.105 + shoulderShift, y: 0.56, pressure: 0.85 },
      { x: cx - 0.035, y: 0.505, pressure: 0.75 },
      { x: cx - 0.025, y: 0.455, pressure: 0.65 },
    ];
    const shouldersRight: PressureStrokePoint[] = [
      { x: cx + 0.025, y: 0.455, pressure: 0.65 },
      { x: cx + 0.035, y: 0.505, pressure: 0.75 },
      { x: cx + 0.105 + shoulderShift, y: 0.56, pressure: 0.85 },
      { x: cx + 0.11 + shoulderShift, y: 0.76, pressure: 0.8 },
    ];
    return [
      buildBaseStroke(`${prefix}_head`, headPts, 4.2),
      buildBaseStroke(`${prefix}_eyes`, eyeLine, 2.8),
      buildBaseStroke(`${prefix}_center`, centerLine, 2.8),
      buildBaseStroke(`${prefix}_shoulder_l`, shoulders, 4.4),
      buildBaseStroke(`${prefix}_shoulder_r`, shouldersRight, 4.4),
    ];
  };

  // 絵 A: 左向き姿勢、絵 B: 振り返り途中の姿勢、絵 C: 右へ振り返り終えた姿勢
  const drawingABase = buildTurningFigure("sample_a", 0.38, -1);
  const drawingBBase = buildTurningFigure("sample_b", 0.5, 0);
  const drawingCBase = buildTurningFigure("sample_c", 0.62, 1);

  return {
    config: {
      ...createDefaultOnionSkinConfig(),
      enabled: true,
      skipHoldFrames: true,
    },
    frames: [
      { frameId: "frame_1", drawingId: "drawing_a", label: "1" },
      { frameId: "frame_2", drawingId: "drawing_a", label: "2" },
      { frameId: "frame_3", drawingId: "drawing_a", label: "3" },
      { frameId: "frame_4", drawingId: "drawing_b", label: "4" },
      { frameId: "frame_5", drawingId: "drawing_b", label: "5" },
      { frameId: "frame_6", drawingId: "drawing_c", label: "6" },
    ],
    currentFrameIndex: 3,
    drawings: {
      drawing_a: {
        drawingId: "drawing_a",
        label: "絵 A",
        baseStrokes: drawingABase,
        strokes: [],
      },
      drawing_b: {
        drawingId: "drawing_b",
        label: "絵 B",
        baseStrokes: drawingBBase,
        strokes: [],
      },
      drawing_c: {
        drawingId: "drawing_c",
        label: "絵 C",
        baseStrokes: drawingCBase,
        strokes: [],
      },
    },
    pen: createDefaultOnionSkinPenSettings(),
    showOriginalComparison: false,
  };
}

export function resolveCurrentFrameSlot(state: OnionSkinProjectState): OnionSkinFrameSlot | null {
  if (state.frames.length === 0) return null;
  const idx = Math.max(0, Math.min(state.frames.length - 1, Math.floor(state.currentFrameIndex)));
  return state.frames[idx] ?? null;
}

export function resolveCurrentDrawing(state: OnionSkinProjectState): OnionSkinDrawing | null {
  const slot = resolveCurrentFrameSlot(state);
  if (!slot) return null;
  return state.drawings[slot.drawingId] ?? null;
}

export function isHoldFrameAtIndex(frames: readonly OnionSkinFrameSlot[], index: number): boolean {
  if (index <= 0 || index >= frames.length) return false;
  return frames[index]?.drawingId === frames[index - 1]?.drawingId;
}

function computeDistanceOpacity(
  distance: number,
  startOpacity: number,
  stepOpacity: number,
  prevOpacity: number | null,
): number {
  const clampedStart = clampOnionSkinNumber(
    startOpacity,
    ONION_SKIN_OPACITY_MIN,
    ONION_SKIN_OPACITY_MAX,
  );
  const clampedStep = clampOnionSkinNumber(
    stepOpacity,
    ONION_SKIN_STEP_OPACITY_MIN,
    ONION_SKIN_STEP_OPACITY_MAX,
  );
  if (distance <= 1) {
    return clampedStart;
  }
  const linear = clampedStart - (distance - 1) * clampedStep;
  const maxAllowed = prevOpacity !== null ? prevOpacity * 0.82 : clampedStart;
  return clampOnionSkinNumber(Math.min(linear, maxAllowed), 0.05, clampedStart);
}

/**
 * 現在フレームを基準に、オニオンスキンで重ね表示すべき前後の参照フレーム群を解決する。
 * `skipHoldFrames: true` のときは同じ絵が続く止め区間を飛ばし、前後の異なる絵だけを抽出する。
 */
export function resolveOnionSkinNeighbors(
  frames: readonly OnionSkinFrameSlot[],
  currentIndex: number,
  config: OnionSkinConfig,
): OnionSkinNeighbor[] {
  if (!config.enabled || frames.length <= 1) {
    return [];
  }
  const safeIndex = Math.max(0, Math.min(frames.length - 1, Math.floor(currentIndex)));
  const currentSlot = frames[safeIndex];
  if (!currentSlot) {
    return [];
  }

  const beforeLimit = Math.round(
    clampOnionSkinNumber(config.beforeCount, ONION_SKIN_COUNT_MIN, ONION_SKIN_COUNT_MAX),
  );
  const afterLimit = Math.round(
    clampOnionSkinNumber(config.afterCount, ONION_SKIN_COUNT_MIN, ONION_SKIN_COUNT_MAX),
  );
  const beforeHex = normalizeOnionSkinHex(config.beforeColor, ONION_SKIN_DEFAULT_BEFORE_COLOR);
  const afterHex = normalizeOnionSkinHex(config.afterColor, ONION_SKIN_DEFAULT_AFTER_COLOR);

  const neighbors: OnionSkinNeighbor[] = [];

  // 前のフレーム方向を探索
  let lastBeforeDrawingId = currentSlot.drawingId;
  let beforeFound = 0;
  let lastBeforeOpacity: number | null = null;
  for (let i = safeIndex - 1; i >= 0 && beforeFound < beforeLimit; i -= 1) {
    const slot = frames[i];
    if (!slot) continue;
    if (config.skipHoldFrames) {
      if (slot.drawingId === lastBeforeDrawingId) {
        continue;
      }
      lastBeforeDrawingId = slot.drawingId;
    }
    beforeFound += 1;
    const opacity = computeDistanceOpacity(
      beforeFound,
      config.startOpacity,
      config.stepOpacity,
      lastBeforeOpacity,
    );
    lastBeforeOpacity = opacity;
    neighbors.push({
      direction: "before",
      distance: beforeFound,
      frameIndex: i,
      drawingId: slot.drawingId,
      tintHex: beforeHex,
      opacity,
    });
  }

  // 次のフレーム方向を探索
  let lastAfterDrawingId = currentSlot.drawingId;
  let afterFound = 0;
  let lastAfterOpacity: number | null = null;
  for (let i = safeIndex + 1; i < frames.length && afterFound < afterLimit; i += 1) {
    const slot = frames[i];
    if (!slot) continue;
    if (config.skipHoldFrames) {
      if (slot.drawingId === lastAfterDrawingId) {
        continue;
      }
      lastAfterDrawingId = slot.drawingId;
    }
    afterFound += 1;
    const opacity = computeDistanceOpacity(
      afterFound,
      config.startOpacity,
      config.stepOpacity,
      lastAfterOpacity,
    );
    lastAfterOpacity = opacity;
    neighbors.push({
      direction: "after",
      distance: afterFound,
      frameIndex: i,
      drawingId: slot.drawingId,
      tintHex: afterHex,
      opacity,
    });
  }

  return neighbors;
}

/**
 * 素早い絵めくり（前の異なる絵 / 次の異なる絵）の遷移先フレームインデックスを返す。
 * `skipHoldFrames: true` の場合、同じ絵の止め区間を飛ばして対象絵の先頭コマへ移動する。
 */
export function findAdjacentDrawingFrameIndex(
  frames: readonly OnionSkinFrameSlot[],
  currentIndex: number,
  direction: OnionSkinDirection,
  skipHoldFrames: boolean,
): number {
  if (frames.length === 0) return 0;
  const safeIndex = Math.max(0, Math.min(frames.length - 1, Math.floor(currentIndex)));
  if (!skipHoldFrames) {
    return direction === "before"
      ? Math.max(0, safeIndex - 1)
      : Math.min(frames.length - 1, safeIndex + 1);
  }

  const currentDrawingId = frames[safeIndex]?.drawingId;
  if (direction === "before") {
    let cursor = safeIndex - 1;
    while (cursor >= 0 && frames[cursor]?.drawingId === currentDrawingId) {
      cursor -= 1;
    }
    if (cursor < 0) {
      return safeIndex;
    }
    const targetDrawingId = frames[cursor]?.drawingId;
    // 同じ絵の止め区間の先頭コマに揃えることで、前後の往復めくりを対称にする
    while (cursor > 0 && frames[cursor - 1]?.drawingId === targetDrawingId) {
      cursor -= 1;
    }
    return cursor;
  }

  let cursor = safeIndex + 1;
  while (cursor < frames.length && frames[cursor]?.drawingId === currentDrawingId) {
    cursor += 1;
  }
  if (cursor >= frames.length) {
    return safeIndex;
  }
  return cursor;
}

export function sanitizePressurePoint(point: PressureStrokePoint): PressureStrokePoint {
  return {
    x: clampOnionSkinNumber(point.x, 0, 1),
    y: clampOnionSkinNumber(point.y, 0, 1),
    pressure: clampOnionSkinNumber(
      point.pressure,
      ONION_SKIN_MIN_PRESSURE,
      ONION_SKIN_MAX_PRESSURE,
    ),
    ...(typeof point.timestamp === "number" && Number.isFinite(point.timestamp)
      ? { timestamp: point.timestamp }
      : {}),
  };
}

/**
 * 筆圧に応じた実描画線幅（px）を算出する単一計算源。
 */
export function computePressureStrokeWidthPx(
  baseWidthPx: number,
  pressure: number,
  pressureSensitivity: boolean,
  minWidthRatio = ONION_SKIN_DEFAULT_MIN_WIDTH_RATIO,
): number {
  const clampedBase = clampOnionSkinNumber(
    baseWidthPx,
    ONION_SKIN_PEN_WIDTH_MIN,
    ONION_SKIN_PEN_WIDTH_MAX,
  );
  if (!pressureSensitivity) {
    return clampedBase;
  }
  const p = clampOnionSkinNumber(pressure, ONION_SKIN_MIN_PRESSURE, ONION_SKIN_MAX_PRESSURE);
  const ratio = clampOnionSkinNumber(minWidthRatio, 0.05, 1);
  const factor = ratio + (1 - ratio) * p ** 1.15;
  return Math.max(0.75, clampedBase * factor);
}

/**
 * 筆圧付き入力点列へ手ブレ補正（ガウス重み移動平均＋必要時の Catmull-Rom 補間）を適用する。
 * 始点・終点を固定して狙った位置からずらさず、筆圧レンジも自然に維持する。
 */
export function smoothPressureStroke(
  points: readonly PressureStrokePoint[],
  stabilization: number,
): PressureStrokePoint[] {
  const sanitized = points.map(sanitizePressurePoint);
  const clampedStab = clampOnionSkinNumber(
    stabilization,
    ONION_SKIN_STABILIZATION_MIN,
    ONION_SKIN_STABILIZATION_MAX,
  );
  if (sanitized.length <= 2 || clampedStab <= 0) {
    return sanitized;
  }

  const strength = clampedStab / 100;
  const radius = Math.max(1, Math.round(1 + strength * 4));
  const passes = Math.max(1, Math.round(1 + strength * 4));
  const sigma = Math.max(0.75, radius * 0.65);
  const posBlend = 0.45 + 0.5 * strength;
  const pressureBlend = 0.25 * strength;

  let current = sanitized.slice();

  for (let pass = 0; pass < passes; pass += 1) {
    const next: PressureStrokePoint[] = new Array(current.length);
    next[0] = current[0];
    next[current.length - 1] = current[current.length - 1];

    for (let i = 1; i < current.length - 1; i += 1) {
      let sumX = 0;
      let sumY = 0;
      let sumP = 0;
      let weightSum = 0;
      const start = Math.max(0, i - radius);
      const end = Math.min(current.length - 1, i + radius);

      for (let j = start; j <= end; j += 1) {
        const dist = j - i;
        const w = Math.exp(-(dist * dist) / (2 * sigma * sigma));
        const pt = current[j];
        sumX += pt.x * w;
        sumY += pt.y * w;
        sumP += pt.pressure * w;
        weightSum += w;
      }

      const avgX = sumX / weightSum;
      const avgY = sumY / weightSum;
      const avgP = sumP / weightSum;
      const orig = current[i];
      next[i] = {
        x: clampOnionSkinNumber(orig.x + (avgX - orig.x) * posBlend, 0, 1),
        y: clampOnionSkinNumber(orig.y + (avgY - orig.y) * posBlend, 0, 1),
        pressure: clampOnionSkinNumber(
          orig.pressure + (avgP - orig.pressure) * pressureBlend,
          ONION_SKIN_MIN_PRESSURE,
          ONION_SKIN_MAX_PRESSURE,
        ),
        ...(orig.timestamp !== undefined ? { timestamp: orig.timestamp } : {}),
      };
    }
    current = next;
  }

  // 補正強度 25% 以上かつ十分な点数がある場合、長い区間に Catmull-Rom 中間点を補間して滑らかにする
  if (clampedStab < 25 || current.length < 4 || current.length >= 256) {
    return current;
  }

  const resampled: PressureStrokePoint[] = [current[0]];
  for (let i = 0; i < current.length - 1; i += 1) {
    const p0 = current[Math.max(0, i - 1)];
    const p1 = current[i];
    const p2 = current[i + 1];
    const p3 = current[Math.min(current.length - 1, i + 2)];
    const segLen = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (segLen > 0.012 && resampled.length < 480) {
      const midX = 0.5 * (p1.x + p2.x) + 0.0625 * (p1.x - p0.x + (p2.x - p3.x));
      const midY = 0.5 * (p1.y + p2.y) + 0.0625 * (p1.y - p0.y + (p2.y - p3.y));
      resampled.push({
        x: clampOnionSkinNumber(midX, 0, 1),
        y: clampOnionSkinNumber(midY, 0, 1),
        pressure: clampOnionSkinNumber(
          0.5 * (p1.pressure + p2.pressure),
          ONION_SKIN_MIN_PRESSURE,
          ONION_SKIN_MAX_PRESSURE,
        ),
      });
    }
    resampled.push(p2);
  }
  return resampled;
}

/**
 * ストロークの揺れ量（隣接弦からの平均偏差・折れ角）を定量計測する。
 */
export function measureStrokeJitter(points: readonly PressureStrokePoint[]): StrokeJitterMetrics {
  if (points.length < 3) {
    return { meanDeviation: 0, meanTurningAngle: 0, totalTurningAngle: 0 };
  }
  let deviationSum = 0;
  let angleSum = 0;
  let count = 0;

  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const chordDx = next.x - prev.x;
    const chordDy = next.y - prev.y;
    const chordLen = Math.hypot(chordDx, chordDy);
    if (chordLen > 1e-6) {
      const area2 = Math.abs((curr.x - prev.x) * chordDy - (curr.y - prev.y) * chordDx);
      deviationSum += area2 / chordLen;
    }

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > 1e-6 && l2 > 1e-6) {
      const cos = clampOnionSkinNumber((v1x * v2x + v1y * v2y) / (l1 * l2), -1, 1);
      angleSum += Math.acos(cos);
    }
    count += 1;
  }

  return {
    meanDeviation: count > 0 ? deviationSum / count : 0,
    meanTurningAngle: count > 0 ? angleSum / count : 0,
    totalTurningAngle: angleSum,
  };
}

/**
 * 筆圧・線補正済みストロークを構築する。
 */
export function createPressureStroke(params: {
  readonly id?: string;
  readonly tool?: PressurePenTool;
  readonly colorHex?: string;
  readonly baseWidthPx?: number;
  readonly opacity?: number;
  readonly stabilization?: number;
  readonly pressureSensitivity?: boolean;
  readonly minWidthRatio?: number;
  readonly rawPoints: readonly PressureStrokePoint[];
}): PressureStroke {
  const stabilization = clampOnionSkinNumber(
    params.stabilization ?? 45,
    ONION_SKIN_STABILIZATION_MIN,
    ONION_SKIN_STABILIZATION_MAX,
  );
  const rawPoints = params.rawPoints.map(sanitizePressurePoint);
  const smoothedPoints = smoothPressureStroke(rawPoints, stabilization);
  return {
    id:
      params.id && params.id.trim().length > 0
        ? params.id.trim()
        : `os_stroke_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    tool: params.tool === "eraser" ? "eraser" : "pen",
    colorHex: normalizeOnionSkinHex(params.colorHex ?? "#111827", "#111827"),
    baseWidthPx: clampOnionSkinNumber(
      params.baseWidthPx ?? 5,
      ONION_SKIN_PEN_WIDTH_MIN,
      ONION_SKIN_PEN_WIDTH_MAX,
    ),
    opacity: clampOnionSkinNumber(params.opacity ?? 1, 0.05, 1),
    stabilization,
    pressureSensitivity: params.pressureSensitivity !== false,
    minWidthRatio: clampOnionSkinNumber(
      params.minWidthRatio ?? ONION_SKIN_DEFAULT_MIN_WIDTH_RATIO,
      0.05,
      1,
    ),
    rawPoints,
    smoothedPoints,
  };
}

/**
 * 筆圧に応じた可変線幅のアンチエイリアスストロークを RGBA バッファへ直接ラスタライズする。
 * ストローク単位の局所バウンディングボックス最大カバレッジ方式により、
 * 半透明ストロークの重ねムラを防ぎながら高速に描画する。
 */
export function rasterizePressureStrokeToImageData(
  imageData: OnionSkinRgbaBuffer,
  stroke: PressureStroke,
  restoreBaseData?: Uint8ClampedArray | null,
): void {
  const pts = stroke.smoothedPoints.length > 0 ? stroke.smoothedPoints : stroke.rawPoints;
  if (pts.length === 0 || imageData.width <= 0 || imageData.height <= 0) {
    return;
  }

  const w = imageData.width;
  const h = imageData.height;
  const maxRadius = Math.max(
    1,
    computePressureStrokeWidthPx(
      stroke.baseWidthPx,
      1,
      stroke.pressureSensitivity,
      stroke.minWidthRatio,
    ) * 0.5,
  );
  const pad = Math.ceil(maxRadius) + 2;

  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  for (const pt of pts) {
    const px = pt.x * (w - 1);
    const py = pt.y * (h - 1);
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }

  const boxMinX = Math.max(0, Math.floor(minX) - pad);
  const boxMinY = Math.max(0, Math.floor(minY) - pad);
  const boxMaxX = Math.min(w - 1, Math.ceil(maxX) + pad);
  const boxMaxY = Math.min(h - 1, Math.ceil(maxY) + pad);
  const boxW = boxMaxX - boxMinX + 1;
  const boxH = boxMaxY - boxMinY + 1;
  if (boxW <= 0 || boxH <= 0) return;

  const coverage = new Float32Array(boxW * boxH);

  const stampDisc = (cx: number, cy: number, radius: number) => {
    const outerR = radius + 0.8;
    const x0 = Math.max(boxMinX, Math.floor(cx - outerR));
    const x1 = Math.min(boxMaxX, Math.ceil(cx + outerR));
    const y0 = Math.max(boxMinY, Math.floor(cy - outerR));
    const y1 = Math.min(boxMaxY, Math.ceil(cy + outerR));
    const feather = 0.85;

    for (let y = y0; y <= y1; y += 1) {
      const dy = y - cy;
      const rowOffset = (y - boxMinY) * boxW;
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        const dist = Math.hypot(dx, dy);
        if (dist >= radius + feather) continue;
        const alpha =
          dist <= radius - feather * 0.35
            ? 1
            : clampOnionSkinNumber((radius + feather - dist) / (feather * 1.35), 0, 1);
        const maskIdx = rowOffset + (x - boxMinX);
        if (alpha > coverage[maskIdx]) {
          coverage[maskIdx] = alpha;
        }
      }
    }
  };

  if (pts.length === 1) {
    const p = pts[0];
    const r =
      computePressureStrokeWidthPx(
        stroke.baseWidthPx,
        p.pressure,
        stroke.pressureSensitivity,
        stroke.minWidthRatio,
      ) * 0.5;
    stampDisc(p.x * (w - 1), p.y * (h - 1), r);
  } else {
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const x0 = p0.x * (w - 1);
      const y0 = p0.y * (h - 1);
      const x1 = p1.x * (w - 1);
      const y1 = p1.y * (h - 1);
      const r0 =
        computePressureStrokeWidthPx(
          stroke.baseWidthPx,
          p0.pressure,
          stroke.pressureSensitivity,
          stroke.minWidthRatio,
        ) * 0.5;
      const r1 =
        computePressureStrokeWidthPx(
          stroke.baseWidthPx,
          p1.pressure,
          stroke.pressureSensitivity,
          stroke.minWidthRatio,
        ) * 0.5;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const stepSize = Math.max(0.35, Math.min(r0, r1) * 0.35);
      const steps = Math.max(1, Math.ceil(dist / stepSize));
      for (let s = 0; s <= steps; s += 1) {
        const t = s / steps;
        stampDisc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r0 + (r1 - r0) * t);
      }
    }
  }

  const [sr, sg, sb] = parseOnionSkinHexRgb(stroke.colorHex);
  const strokeOpacity = clampOnionSkinNumber(stroke.opacity, 0.05, 1);
  const data = imageData.data;

  for (let by = 0; by < boxH; by += 1) {
    const py = boxMinY + by;
    for (let bx = 0; bx < boxW; bx += 1) {
      const cov = coverage[by * boxW + bx];
      if (cov <= 0.001) continue;
      const alpha = cov * strokeOpacity;
      const px = boxMinX + bx;
      const idx = (py * w + px) * 4;

      if (stroke.tool === "eraser") {
        if (restoreBaseData && restoreBaseData.length === data.length) {
          const inv = 1 - alpha;
          data[idx] = Math.round(restoreBaseData[idx] * alpha + data[idx] * inv);
          data[idx + 1] = Math.round(restoreBaseData[idx + 1] * alpha + data[idx + 1] * inv);
          data[idx + 2] = Math.round(restoreBaseData[idx + 2] * alpha + data[idx + 2] * inv);
          data[idx + 3] = Math.round(restoreBaseData[idx + 3] * alpha + data[idx + 3] * inv);
        } else {
          data[idx + 3] = Math.round(data[idx + 3] * (1 - alpha));
        }
        continue;
      }

      const dstA = data[idx + 3] / 255;
      const outA = alpha + dstA * (1 - alpha);
      if (outA <= 1e-5) continue;
      data[idx] = Math.round((sr * alpha + data[idx] * dstA * (1 - alpha)) / outA);
      data[idx + 1] = Math.round((sg * alpha + data[idx + 1] * dstA * (1 - alpha)) / outA);
      data[idx + 2] = Math.round((sb * alpha + data[idx + 2] * dstA * (1 - alpha)) / outA);
      data[idx + 3] = Math.round(outA * 255);
    }
  }
}

export function applyDrawingStrokesToImageData(
  imageData: OnionSkinRgbaBuffer,
  drawing: OnionSkinDrawing | null | undefined,
  options?: {
    readonly showOriginalComparison?: boolean;
    readonly activeStroke?: PressureStroke | null;
    readonly restoreBaseData?: Uint8ClampedArray | null;
  },
): void {
  if (!drawing) return;
  const restoreBase = options?.restoreBaseData ?? new Uint8ClampedArray(imageData.data);
  for (const stroke of drawing.baseStrokes) {
    rasterizePressureStrokeToImageData(imageData, stroke, restoreBase);
  }
  if (options?.showOriginalComparison) {
    return;
  }
  for (const stroke of drawing.strokes) {
    rasterizePressureStrokeToImageData(imageData, stroke, restoreBase);
  }
  if (options?.activeStroke) {
    rasterizePressureStrokeToImageData(imageData, options.activeStroke, restoreBase);
  }
}

export function hasActiveOnionSkinContent(
  state: OnionSkinProjectState | null | undefined,
  activeStroke?: PressureStroke | null,
): boolean {
  if (!state) return false;
  if (
    activeStroke &&
    (activeStroke.smoothedPoints.length > 0 || activeStroke.rawPoints.length > 0)
  ) {
    return true;
  }
  const currentDrawing = resolveCurrentDrawing(state);
  if (
    currentDrawing &&
    (currentDrawing.baseStrokes.length > 0 || currentDrawing.strokes.length > 0)
  ) {
    return true;
  }
  if (!state.config.enabled) return false;
  return Object.values(state.drawings).some(
    (d) => d.baseStrokes.length > 0 || d.strokes.length > 0,
  );
}

/**
 * 参照フレーム群（前後の異なる絵）を色分け・距離減衰不透明度でプレビューバッファへ合成する。
 * プレビュー専用関数であり、書き出し経路からは一切呼び出さない。
 */
export function applyOnionSkinOverlayToImageData(
  target: OnionSkinRgbaBuffer,
  neighborInputs: readonly OnionSkinRenderNeighborInput[],
  config: OnionSkinConfig,
): void {
  if (!config.enabled || neighborInputs.length === 0) {
    return;
  }
  // 距離が遠いフレームから先に塗り、近いフレームをより鮮明に手前へ重ねる
  const sorted = [...neighborInputs].sort((a, b) => b.neighbor.distance - a.neighbor.distance);
  const w = target.width;
  const h = target.height;
  const dst = target.data;

  for (const item of sorted) {
    const src = item.buffer.data;
    if (item.buffer.width !== w || item.buffer.height !== h || src.length !== dst.length) {
      continue;
    }
    const [tintR, tintG, tintB] = parseOnionSkinHexRgb(item.neighbor.tintHex);
    const layerOpacity = clampOnionSkinNumber(item.neighbor.opacity, 0.02, 0.95);

    for (let i = 0; i < dst.length; i += 4) {
      const sa = src[i + 3] / 255;
      if (sa <= 0.005) continue;

      let presence = sa;
      if (config.ignoreWhitePaper) {
        const luma = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
        const inkStrength = clampOnionSkinNumber((250 - luma) / 210, 0, 1);
        presence = sa * inkStrength;
      }
      if (presence <= 0.005) continue;

      const effAlpha = clampOnionSkinNumber(presence * layerOpacity, 0, 0.95);
      const dstA = dst[i + 3] / 255;
      const outA = effAlpha + dstA * (1 - effAlpha);
      if (outA <= 1e-5) continue;

      dst[i] = Math.round((tintR * effAlpha + dst[i] * dstA * (1 - effAlpha)) / outA);
      dst[i + 1] = Math.round((tintG * effAlpha + dst[i + 1] * dstA * (1 - effAlpha)) / outA);
      dst[i + 2] = Math.round((tintB * effAlpha + dst[i + 2] * dstA * (1 - effAlpha)) / outA);
      dst[i + 3] = Math.round(outA * 255);
    }
  }
}

/**
 * 1 枚の絵（ベース画素 + 筆圧ストローク群）を独立バッファへ描画する。
 * オニオンスキン合成用の参照絵生成および書き出し出力の共通描画源。
 */
export function renderSingleDrawingBuffer(
  width: number,
  height: number,
  drawing: OnionSkinDrawing | null | undefined,
  options?: {
    readonly baseRgba?: Uint8ClampedArray | null;
    readonly showOriginalComparison?: boolean;
    readonly activeStroke?: PressureStroke | null;
  },
): OnionSkinRgbaBuffer {
  const data =
    options?.baseRgba && options.baseRgba.length === width * height * 4
      ? new Uint8ClampedArray(options.baseRgba)
      : new Uint8ClampedArray(width * height * 4);
  const buffer: OnionSkinRgbaBuffer = { width, height, data };
  applyDrawingStrokesToImageData(buffer, drawing, {
    showOriginalComparison: options?.showOriginalComparison,
    activeStroke: options?.activeStroke,
    restoreBaseData: options?.baseRgba ?? null,
  });
  return buffer;
}

/**
 * プレビュー画面用に「ベース画素 + オニオンスキン透過重ね + 現在の絵」を合成する。
 */
export function renderOnionSkinPreviewFrame(
  baseBuffer: OnionSkinRgbaBuffer,
  state: OnionSkinProjectState,
  options?: {
    readonly includeOnionSkin?: boolean;
    readonly activeStroke?: PressureStroke | null;
    readonly drawingBaseBuffers?: Readonly<Record<string, Uint8ClampedArray>>;
  },
): OnionSkinRgbaBuffer {
  const width = baseBuffer.width;
  const height = baseBuffer.height;
  const output: OnionSkinRgbaBuffer = {
    width,
    height,
    data: new Uint8ClampedArray(baseBuffer.data),
  };

  const shouldOverlay =
    options?.includeOnionSkin !== false && state.config.enabled && !state.showOriginalComparison;

  if (shouldOverlay) {
    const neighbors = resolveOnionSkinNeighbors(
      state.frames,
      state.currentFrameIndex,
      state.config,
    );
    const neighborInputs: OnionSkinRenderNeighborInput[] = [];
    for (const neighbor of neighbors) {
      const refDrawing = state.drawings[neighbor.drawingId];
      const refBase = options?.drawingBaseBuffers?.[neighbor.drawingId] ?? null;
      if (!refDrawing && !refBase) continue;
      const refBuf = renderSingleDrawingBuffer(width, height, refDrawing, {
        baseRgba: refBase,
        showOriginalComparison: false,
      });
      neighborInputs.push({ neighbor, buffer: refBuf });
    }
    applyOnionSkinOverlayToImageData(output, neighborInputs, state.config);
  }

  const currentSlot = resolveCurrentFrameSlot(state);
  const currentDrawing = currentSlot ? state.drawings[currentSlot.drawingId] : null;
  const currentDrawingBase =
    currentSlot && options?.drawingBaseBuffers?.[currentSlot.drawingId]
      ? options.drawingBaseBuffers[currentSlot.drawingId]
      : null;

  if (currentDrawingBase && currentDrawingBase.length === output.data.length) {
    // 絵ごとのベース画素がある場合は現在の絵のインクのみを手前に合成
    const currentWithBase = renderSingleDrawingBuffer(width, height, currentDrawing, {
      baseRgba: currentDrawingBase,
      showOriginalComparison: state.showOriginalComparison,
      activeStroke: options?.activeStroke ?? null,
    });
    for (let i = 0; i < output.data.length; i += 4) {
      const sa = currentWithBase.data[i + 3] / 255;
      if (sa <= 0.005) continue;
      if (state.config.ignoreWhitePaper) {
        const luma =
          0.299 * currentWithBase.data[i] +
          0.587 * currentWithBase.data[i + 1] +
          0.114 * currentWithBase.data[i + 2];
        if (luma > 250 && sa > 0.98) continue;
      }
      const inv = 1 - sa;
      output.data[i] = Math.round(currentWithBase.data[i] * sa + output.data[i] * inv);
      output.data[i + 1] = Math.round(currentWithBase.data[i + 1] * sa + output.data[i + 1] * inv);
      output.data[i + 2] = Math.round(currentWithBase.data[i + 2] * sa + output.data[i + 2] * inv);
      output.data[i + 3] = Math.min(
        255,
        Math.round(currentWithBase.data[i + 3] + output.data[i + 3] * inv),
      );
    }
  } else {
    applyDrawingStrokesToImageData(output, currentDrawing, {
      showOriginalComparison: state.showOriginalComparison,
      activeStroke: options?.activeStroke ?? null,
      restoreBaseData: baseBuffer.data,
    });
  }

  return output;
}

/**
 * 書き出し専用の実画素出力関数（クローズ条件 3 の構造的保証）。
 * オニオンスキン表示が ON のまま呼び出されても、参照絵やオニオンスキン色を
 * 構造上 1 ピクセルも合成せず、指定コマに採用された絵だけを出力する。
 */
export function exportOnionSkinFramePixels(
  baseBuffer: OnionSkinRgbaBuffer,
  state: OnionSkinProjectState,
  frameIndex = state.currentFrameIndex,
  options?: {
    readonly drawingBaseBuffers?: Readonly<Record<string, Uint8ClampedArray>>;
    readonly useOriginalComparison?: boolean;
  },
): OnionSkinRgbaBuffer {
  const width = baseBuffer.width;
  const height = baseBuffer.height;
  const safeIndex = Math.max(0, Math.min(state.frames.length - 1, Math.floor(frameIndex)));
  const slot = state.frames[safeIndex];
  const drawing = slot ? state.drawings[slot.drawingId] : null;
  const drawingBase =
    slot && options?.drawingBaseBuffers?.[slot.drawingId]
      ? options.drawingBaseBuffers[slot.drawingId]
      : baseBuffer.data;

  // 構造保証: applyOnionSkinOverlayToImageData / resolveOnionSkinNeighbors は一切呼ばない
  return renderSingleDrawingBuffer(width, height, drawing, {
    baseRgba: drawingBase,
    showOriginalComparison: options?.useOriginalComparison ?? false,
    activeStroke: null,
  });
}

/**
 * ストロークを指定した現在の絵にだけ非破壊で追記する（他絵の不変条件を強制）。
 */
export function appendStrokeToCurrentDrawingOnly(
  state: OnionSkinProjectState,
  stroke: PressureStroke,
): OnionSkinProjectState {
  const slot = resolveCurrentFrameSlot(state);
  if (!slot) return state;
  const existing = state.drawings[slot.drawingId] ?? {
    drawingId: slot.drawingId,
    label: slot.drawingId,
    baseStrokes: [],
    strokes: [],
  };
  return {
    ...state,
    drawings: {
      ...state.drawings,
      [slot.drawingId]: {
        ...existing,
        strokes: [...existing.strokes, stroke],
      },
    },
  };
}
