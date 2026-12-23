/**
 * 3D マルチキーフレーム・カメラ軌道演出＆AOV レンダーパス分割検品の純粋計算エンジン。
 * UI・DOM・I/O へ依存せず、すべての補間・軌道俯瞰図・AOV 解析バッファ・厳格 JSON 検証・
 * 安全な CSV/Markdown 出力を決定論的に計算する。
 */

import type { LookDevShadingMode } from "./lookDevShading";
import type { Camera3D, LightingRig3D, Vec3 } from "./scene3dMath";

export type CameraChoreoEasing = "linear" | "ease-in" | "ease-out" | "ease-in-out" | "hold";
export type CameraInterpolationMode = "catmull-rom" | "linear";
export type CameraChoreoPresetId =
  "turntable-360" | "crane-rise" | "hero-orbit" | "dolly-in" | "diagonal-flyby" | "topdown-orbit";
export type AovPassId = "beauty" | "normal" | "depth" | "shadow" | "specular" | "wireframe";
export type InspectionLevel = "ok" | "warn" | "danger";

export interface CameraWaypoint {
  readonly id: string;
  readonly label: string;
  readonly timeSec: number;
  readonly target: Vec3;
  readonly distance: number;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly fovDeg: number;
  readonly easing: CameraChoreoEasing;
  readonly memo: string;
}

export interface AovInspectionConfig {
  readonly activePass: AovPassId;
  readonly comparePass: AovPassId;
  readonly splitPercent: number;
  readonly depthNear: number;
  readonly depthFar: number;
  readonly shadowSoftnessThreshold: number;
  readonly showOverlayGrid: boolean;
}

export interface Scene3DCameraAovState {
  readonly version: 1;
  readonly presetLabel: string;
  readonly interpolation: CameraInterpolationMode;
  readonly durationSec: number;
  readonly loopPlayback: boolean;
  readonly currentTimeSec: number;
  readonly waypoints: readonly CameraWaypoint[];
  readonly aov: AovInspectionConfig;
  readonly updatedAt: string;
}

export interface CameraChoreoPresetSpec {
  readonly id: CameraChoreoPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export interface AovPassSpec {
  readonly id: AovPassId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly viewportShadingMode: LookDevShadingMode;
}

export interface EvaluatedCameraPoseResult {
  readonly camera: Camera3D;
  readonly segmentIndex: number;
  readonly segmentProgress: number;
  readonly activeEasing: CameraChoreoEasing;
  readonly activeWaypointId: string | null;
}

export interface CameraTrajectorySample {
  readonly timeSec: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly distance: number;
  readonly fovDeg: number;
}

export interface CameraTrajectorySvgPoint {
  readonly id: string;
  readonly label: string;
  readonly timeSec: number;
  readonly x: number;
  readonly y: number;
  readonly isActive: boolean;
}

export interface CameraTrajectorySvgData {
  readonly width: number;
  readonly height: number;
  readonly pathD: string;
  readonly targetPoint: { readonly x: number; readonly y: number };
  readonly playheadPoint: { readonly x: number; readonly y: number };
  readonly waypoints: readonly CameraTrajectorySvgPoint[];
}

export interface AovSceneObjectProxy {
  readonly position: Vec3;
  readonly scale?: Vec3;
  readonly visible?: boolean;
  readonly colorHex?: string;
}

export interface AovBufferEvaluationResult {
  readonly width: number;
  readonly height: number;
  readonly buffers: Record<AovPassId, Uint8ClampedArray>;
  readonly metrics: AovBufferMetrics;
}

export interface AovBufferMetrics {
  readonly shadowCoveragePct: number;
  readonly shadowSoftness: number;
  readonly specularClippedPct: number;
  readonly depthClippedPct: number;
}

export type AovSplitWipeResult =
  | {
      readonly ok: true;
      readonly width: number;
      readonly height: number;
      readonly splitX: number;
      readonly splitPercent: number;
      readonly buffer: Uint8ClampedArray;
      readonly leftCoveragePct: number;
      readonly rightCoveragePct: number;
    }
  | { readonly ok: false; readonly error: string };

export interface AovInspectionCheckItem {
  readonly id: string;
  readonly label: string;
  readonly level: InspectionLevel;
  readonly detail: string;
}

export interface AovInspectionReport {
  readonly overall: InspectionLevel;
  readonly summary: string;
  readonly checks: readonly AovInspectionCheckItem[];
  readonly metrics: AovBufferMetrics;
}

export interface StrictJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export const CAMERA_AOV_PACK_FORMAT = "shitateya-scene3d-camera-aov-pack";
export const CAMERA_AOV_PACK_VERSION = 1;
export const MAX_WAYPOINTS = 64;
export const MAX_LABEL_LEN = 64;
export const MAX_MEMO_LEN = 240;
export const MIN_DURATION_SEC = 1;
export const MAX_DURATION_SEC = 120;

export const PACK_JSON_LIMITS: StrictJsonLimits = {
  maxBytes: 1_048_576,
  maxNodes: 10_000,
  maxDepth: 16,
};

export const STORAGE_JSON_LIMITS: StrictJsonLimits = {
  maxBytes: 4 * 1_048_576,
  maxNodes: 100_000,
  maxDepth: 16,
};

export const CAMERA_CHOREO_EASINGS: readonly {
  readonly id: CameraChoreoEasing;
  readonly label: string;
}[] = [
  { id: "linear", label: "等速" },
  { id: "ease-in", label: "加速" },
  { id: "ease-out", label: "減速" },
  { id: "ease-in-out", label: "滑らか加減速" },
  { id: "hold", label: "瞬時切替（保持）" },
];

export const CAMERA_CHOREO_PRESETS: readonly CameraChoreoPresetSpec[] = [
  {
    id: "turntable-360",
    label: "360°ターンテーブル",
    shortLabel: "360°周回",
    description: "被写体周囲を 0°→90°→180°→270°→360° で滑らかに一周する商品撮影向け軌道",
  },
  {
    id: "crane-rise",
    label: "クレーン上昇",
    shortLabel: "クレーン",
    description: "低い導入位置から中段を経て高角ワイドへ一気に引き上げる演出軌道",
  },
  {
    id: "hero-orbit",
    label: "ヒーロー回り込み",
    shortLabel: "回り込み",
    description: "引きの導入から低角・寄り逆側・高角着地へ劇的に回り込むカット構成",
  },
  {
    id: "dolly-in",
    label: "ドリーイン",
    shortLabel: "寄りズーム",
    description: "広角の引きから徐々に距離と画角を絞り被写体へ迫るフォーカス軌道",
  },
  {
    id: "diagonal-flyby",
    label: "対角フライバイ",
    shortLabel: "対角飛行",
    description: "左上後方から右下前方へ対角線を描きながら通過する疾走軌道",
  },
  {
    id: "topdown-orbit",
    label: "俯瞰オービット",
    shortLabel: "俯瞰周回",
    description: "高い俯角を保ちながら配置全体と接地影をぐるりと検品できる軌道",
  },
];

export const AOV_PASS_SPECS: readonly AovPassSpec[] = [
  {
    id: "beauty",
    label: "通常仕上がり",
    shortLabel: "通常",
    description: "照明・影・鏡面反射を統合した標準プレビュー",
    viewportShadingMode: "pbr",
  },
  {
    id: "normal",
    label: "法線・凹凸向き",
    shortLabel: "法線",
    description: "表面法線の方向を RGB で確認し、凹凸破綻や裏返りを判別",
    viewportShadingMode: "normals",
  },
  {
    id: "depth",
    label: "奥行き（Z 深度）",
    shortLabel: "深度",
    description: "指定したニア／ファー範囲内の奥行き階調と前後飽和を確認",
    viewportShadingMode: "clay",
  },
  {
    id: "shadow",
    label: "落ち影",
    shortLabel: "影",
    description: "主光源からの落ち影被覆率と輪郭の柔らかさ基準を点検",
    viewportShadingMode: "clay",
  },
  {
    id: "specular",
    label: "鏡面ハイライト",
    shortLabel: "反射",
    description: "ハイライト強度を抽出し白飛び・過度な反射を早期発見",
    viewportShadingMode: "clay",
  },
  {
    id: "wireframe",
    label: "ワイヤー分割",
    shortLabel: "網目",
    description: "形状密度・エッジ配置を落ち着いた下地の上で検品",
    viewportShadingMode: "wireframe",
  },
];

const DEFAULT_TARGET: Vec3 = { x: 0, y: 0.65, z: 0 };
const DEFAULT_CAMERA: Camera3D = {
  target: { ...DEFAULT_TARGET },
  distance: 7.6,
  yawDeg: 22,
  pitchDeg: 16,
  fovDeg: 45,
  near: 0.1,
  far: 200,
};

const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

let localIdSeq = 1;
export function createWaypointId(): string {
  const id = `wp_${Date.now().toString(36)}_${localIdSeq}`;
  localIdSeq += 1;
  return id;
}

export function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  if (v < min) return min;
  if (v > max) return max;
  return v === 0 ? 0 : v;
}

export function roundNum(v: number, digits = 3): number {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return r === 0 ? 0 : r;
}

export function isValidChoreoEasing(value: unknown): value is CameraChoreoEasing {
  return (
    value === "linear" ||
    value === "ease-in" ||
    value === "ease-out" ||
    value === "ease-in-out" ||
    value === "hold"
  );
}

export function isValidInterpolationMode(value: unknown): value is CameraInterpolationMode {
  return value === "catmull-rom" || value === "linear";
}

export function isValidAovPassId(value: unknown): value is AovPassId {
  return (
    value === "beauty" ||
    value === "normal" ||
    value === "depth" ||
    value === "shadow" ||
    value === "specular" ||
    value === "wireframe"
  );
}

export function getAovPassSpec(id: AovPassId): AovPassSpec {
  return AOV_PASS_SPECS.find((s) => s.id === id) ?? AOV_PASS_SPECS[0];
}

export function createDefaultAovConfig(): AovInspectionConfig {
  return {
    activePass: "normal",
    comparePass: "beauty",
    splitPercent: 50,
    depthNear: 1.5,
    depthFar: 20,
    shadowSoftnessThreshold: 0.4,
    showOverlayGrid: false,
  };
}

export function normalizeAovConfig(
  patch: Partial<AovInspectionConfig>,
  base: AovInspectionConfig = createDefaultAovConfig(),
): AovInspectionConfig {
  const activePass = isValidAovPassId(patch.activePass) ? patch.activePass : base.activePass;
  const comparePass = isValidAovPassId(patch.comparePass) ? patch.comparePass : base.comparePass;
  const splitRaw =
    typeof patch.splitPercent === "number" && Number.isFinite(patch.splitPercent)
      ? patch.splitPercent
      : base.splitPercent;
  const nearRaw =
    typeof patch.depthNear === "number" && Number.isFinite(patch.depthNear)
      ? patch.depthNear
      : base.depthNear;
  const depthNear = roundNum(clampNum(nearRaw, 0.1, 90), 2);
  const farRaw =
    typeof patch.depthFar === "number" && Number.isFinite(patch.depthFar)
      ? patch.depthFar
      : base.depthFar;
  const minFar = Math.min(200, depthNear + 0.5);
  const depthFar = roundNum(clampNum(Math.max(farRaw, minFar), minFar, 200), 2);
  const softRaw =
    typeof patch.shadowSoftnessThreshold === "number" &&
    Number.isFinite(patch.shadowSoftnessThreshold)
      ? patch.shadowSoftnessThreshold
      : base.shadowSoftnessThreshold;
  const shadowSoftnessThreshold = roundNum(clampNum(softRaw, 0.05, 1), 2);
  return {
    activePass,
    comparePass,
    splitPercent: roundNum(clampNum(splitRaw, 0, 100), 1),
    depthNear,
    depthFar,
    shadowSoftnessThreshold,
    showOverlayGrid:
      typeof patch.showOverlayGrid === "boolean" ? patch.showOverlayGrid : base.showOverlayGrid,
  };
}

export function createDefaultCameraAovState(
  nowIso = new Date().toISOString(),
): Scene3DCameraAovState {
  return {
    version: 1,
    presetLabel: "未設定",
    interpolation: "catmull-rom",
    durationSec: 6,
    loopPlayback: true,
    currentTimeSec: 0,
    waypoints: [],
    aov: createDefaultAovConfig(),
    updatedAt: nowIso,
  };
}

export function cloneCameraAovState(state: Scene3DCameraAovState): Scene3DCameraAovState {
  return {
    version: 1,
    presetLabel: state.presetLabel,
    interpolation: state.interpolation,
    durationSec: state.durationSec,
    loopPlayback: state.loopPlayback,
    currentTimeSec: state.currentTimeSec,
    waypoints: state.waypoints.map((w) => ({
      ...w,
      target: { x: w.target.x, y: w.target.y, z: w.target.z },
    })),
    aov: { ...state.aov },
    updatedAt: state.updatedAt,
  };
}

export function validateWaypointLabel(label: string): string | null {
  if (typeof label !== "string") return "経由点名は文字列で入力してください。";
  if (hasControlChar(label)) return "経由点名に制御文字は使用できません。";
  const trimmed = label.trim();
  if (trimmed.length === 0) return "経由点名を入力してください。";
  if (trimmed.length > MAX_LABEL_LEN) {
    return `経由点名は ${MAX_LABEL_LEN} 文字以内で入力してください。`;
  }
  return null;
}

export function validateWaypointMemo(memo: string): string | null {
  if (typeof memo !== "string") return "メモは文字列で入力してください。";
  if (hasControlChar(memo)) return "メモに改行や制御文字は使用できません。";
  if (memo.length > MAX_MEMO_LEN) {
    return `メモは ${MAX_MEMO_LEN} 文字以内で入力してください。`;
  }
  return null;
}

export function sortWaypointsByTime(waypoints: readonly CameraWaypoint[]): CameraWaypoint[] {
  return waypoints
    .map((wp, idx) => ({ wp, idx }))
    .sort((a, b) => (a.wp.timeSec !== b.wp.timeSec ? a.wp.timeSec - b.wp.timeSec : a.idx - b.idx))
    .map((item) => ({
      ...item.wp,
      target: { ...item.wp.target },
    }));
}

/**
 * 隣接経由点を上下へ並び替える。
 * 異時刻の隣接点は時刻スロット（timeSec）を保持して姿勢・名称・メモ・イージングを入れ替え、
 * 同一時刻の隣接点は配列上の順序を安定スワップする。
 */
export function reorderWaypoint(
  waypoints: readonly CameraWaypoint[],
  waypointId: string,
  direction: "up" | "down",
): CameraWaypoint[] {
  const list = waypoints.map((w) => ({ ...w, target: { ...w.target } }));
  const index = list.findIndex((w) => w.id === waypointId);
  if (index < 0) return list;
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (swapIndex < 0 || swapIndex >= list.length) return list;

  const current = list[index];
  const neighbor = list[swapIndex];
  if (Math.abs(current.timeSec - neighbor.timeSec) > 1e-9) {
    list[index] = {
      ...neighbor,
      timeSec: current.timeSec,
      target: { ...neighbor.target },
    };
    list[swapIndex] = {
      ...current,
      timeSec: neighbor.timeSec,
      target: { ...current.target },
    };
  } else {
    list[index] = neighbor;
    list[swapIndex] = current;
  }
  return list;
}

export function applyChoreoEasing(t: number, easing: CameraChoreoEasing): number {
  if (!Number.isFinite(t)) return 0;
  const u = clampNum(t, 0, 1);
  switch (easing) {
    case "linear":
      return u;
    case "ease-in":
      return u * u;
    case "ease-out":
      return 1 - (1 - u) * (1 - u);
    case "ease-in-out":
      return 3 * u * u - 2 * u * u * u;
    case "hold":
      return u < 1 ? 0 : 1;
  }
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * 連続角度アンラップ:
 * 先頭 u[0]=yaw[0]。i>=1 の rawDelta = yaw[i]-yaw[i-1] について、
 * |yaw[i]| > 180 または |rawDelta| <= 180 の場合は rawDelta をそのまま加算（周回・巻き数を保持）し、
 * 両端とも [-180, 180] 内で |rawDelta| > 180 の場合のみ最短角 (-180, +180]（±180 は +180）へ折り返す。
 */
export function unwrapYawSequence(yaws: readonly number[]): number[] {
  if (yaws.length === 0) return [];
  const out: number[] = [Number.isFinite(yaws[0]) ? yaws[0] : 0];
  for (let i = 1; i < yaws.length; i += 1) {
    const prev = Number.isFinite(yaws[i - 1]) ? yaws[i - 1] : 0;
    const curr = Number.isFinite(yaws[i]) ? yaws[i] : prev;
    const rawDelta = curr - prev;
    let delta = rawDelta;
    if (Math.abs(prev) <= 180 && Math.abs(curr) <= 180 && Math.abs(rawDelta) > 180) {
      delta = ((((rawDelta + 180) % 360) + 360) % 360) - 180;
      if (delta === -180) delta = 180;
    }
    out.push(out[i - 1] + delta);
  }
  return out;
}

function waypointToCamera(wp: CameraWaypoint): Camera3D {
  return {
    target: {
      x: clampNum(wp.target.x, -50, 50),
      y: clampNum(wp.target.y, -50, 50),
      z: clampNum(wp.target.z, -50, 50),
    },
    distance: clampNum(wp.distance, 0.5, 100),
    yawDeg: clampNum(wp.yawDeg, -720, 720),
    pitchDeg: clampNum(wp.pitchDeg, -85, 85),
    fovDeg: clampNum(wp.fovDeg, 15, 110),
    near: DEFAULT_CAMERA.near,
    far: DEFAULT_CAMERA.far,
  };
}

export function evaluateCameraChoreographyAtTime(
  state: Scene3DCameraAovState,
  rawTimeSec: number,
  fallbackCamera: Camera3D = DEFAULT_CAMERA,
): EvaluatedCameraPoseResult {
  const duration = clampNum(state.durationSec, MIN_DURATION_SEC, MAX_DURATION_SEC);
  const timeSec = Number.isFinite(rawTimeSec) ? clampNum(rawTimeSec, 0, duration) : 0;
  const sorted = sortWaypointsByTime(state.waypoints);

  if (sorted.length === 0) {
    return {
      camera: {
        ...fallbackCamera,
        target: { ...fallbackCamera.target },
      },
      segmentIndex: -1,
      segmentProgress: 0,
      activeEasing: "linear",
      activeWaypointId: null,
    };
  }

  const lastIdx = sorted.length - 1;
  // 先頭・中間・末尾すべての同一時刻群を検出し、先頭が hold なら先頭点・それ以外は群末尾点（後続点）を返す
  let runStart = -1;
  let runEnd = -1;
  for (let i = 0; i <= lastIdx; i += 1) {
    if (Math.abs(sorted[i].timeSec - timeSec) <= 1e-9) {
      if (runStart < 0) runStart = i;
      runEnd = i;
    } else if (runStart >= 0) {
      break;
    }
  }
  if (runStart >= 0 && runEnd > runStart) {
    const startWp = sorted[runStart];
    const chosen = startWp.easing === "hold" ? startWp : sorted[runEnd];
    return {
      camera: waypointToCamera(chosen),
      segmentIndex: chosen === startWp ? runStart : runEnd,
      segmentProgress: chosen === startWp ? 0 : 1,
      activeEasing: startWp.easing,
      activeWaypointId: chosen.id,
    };
  }

  if (sorted.length === 1 || timeSec <= sorted[0].timeSec) {
    return {
      camera: waypointToCamera(sorted[0]),
      segmentIndex: 0,
      segmentProgress: 0,
      activeEasing: sorted[0].easing,
      activeWaypointId: sorted[0].id,
    };
  }

  if (timeSec >= sorted[lastIdx].timeSec) {
    return {
      camera: waypointToCamera(sorted[lastIdx]),
      segmentIndex: lastIdx,
      segmentProgress: 1,
      activeEasing: sorted[lastIdx].easing,
      activeWaypointId: sorted[lastIdx].id,
    };
  }

  let segIdx = 0;
  for (let i = 0; i < lastIdx; i += 1) {
    if (timeSec >= sorted[i].timeSec && timeSec < sorted[i + 1].timeSec) {
      segIdx = i;
      break;
    }
  }

  const p1 = sorted[segIdx];
  const p2 = sorted[segIdx + 1];
  const span = p2.timeSec - p1.timeSec;
  if (span <= 1e-9) {
    const chosen = p1.easing === "hold" && Math.abs(timeSec - p1.timeSec) <= 1e-9 ? p1 : p2;
    return {
      camera: waypointToCamera(chosen),
      segmentIndex: segIdx,
      segmentProgress: chosen === p1 ? 0 : 1,
      activeEasing: p1.easing,
      activeWaypointId: chosen.id,
    };
  }

  const rawT = clampNum((timeSec - p1.timeSec) / span, 0, 1);
  const easedT = applyChoreoEasing(rawT, p1.easing);
  const yaws = unwrapYawSequence(sorted.map((w) => w.yawDeg));
  const useCatmull =
    state.interpolation === "catmull-rom" && sorted.length >= 3 && p1.easing !== "hold";

  const interpolateField = (pick: (idx: number) => number): number => {
    const v1 = pick(segIdx);
    const v2 = pick(segIdx + 1);
    if (!useCatmull) {
      return v1 + (v2 - v1) * easedT;
    }
    const i0 = Math.max(0, segIdx - 1);
    const i3 = Math.min(lastIdx, segIdx + 2);
    return catmullRom(pick(i0), v1, v2, pick(i3), easedT);
  };

  const camera: Camera3D = {
    target: {
      x: roundNum(
        clampNum(
          interpolateField((i) => sorted[i].target.x),
          -50,
          50,
        ),
        4,
      ),
      y: roundNum(
        clampNum(
          interpolateField((i) => sorted[i].target.y),
          -50,
          50,
        ),
        4,
      ),
      z: roundNum(
        clampNum(
          interpolateField((i) => sorted[i].target.z),
          -50,
          50,
        ),
        4,
      ),
    },
    distance: roundNum(
      clampNum(
        interpolateField((i) => sorted[i].distance),
        0.5,
        100,
      ),
      4,
    ),
    yawDeg: roundNum(
      clampNum(
        interpolateField((i) => yaws[i]),
        -720,
        720,
      ),
      4,
    ),
    pitchDeg: roundNum(
      clampNum(
        interpolateField((i) => sorted[i].pitchDeg),
        -85,
        85,
      ),
      4,
    ),
    fovDeg: roundNum(
      clampNum(
        interpolateField((i) => sorted[i].fovDeg),
        15,
        110,
      ),
      4,
    ),
    near: DEFAULT_CAMERA.near,
    far: DEFAULT_CAMERA.far,
  };

  return {
    camera,
    segmentIndex: segIdx,
    segmentProgress: rawT,
    activeEasing: p1.easing,
    activeWaypointId: p1.id,
  };
}

export function computeCameraWorldPosition(cam: Camera3D): Vec3 {
  const yawRad = (cam.yawDeg * Math.PI) / 180;
  const pitchRad = (cam.pitchDeg * Math.PI) / 180;
  const cosPitch = Math.cos(pitchRad);
  return {
    x: cam.target.x + cam.distance * cosPitch * Math.sin(yawRad),
    y: cam.target.y + cam.distance * Math.sin(pitchRad),
    z: cam.target.z + cam.distance * cosPitch * Math.cos(yawRad),
  };
}

export function generateCameraChoreoPreset(
  presetId: CameraChoreoPresetId,
  rawDurationSec = 6,
  baseTarget: Vec3 = DEFAULT_TARGET,
): { readonly label: string; readonly waypoints: CameraWaypoint[] } {
  const durationSec = roundNum(clampNum(rawDurationSec, MIN_DURATION_SEC, MAX_DURATION_SEC), 2);
  const t = (ratio: number) => roundNum(durationSec * ratio, 3);
  const tgt = (dx = 0, dy = 0, dz = 0): Vec3 => ({
    x: roundNum(clampNum(baseTarget.x + dx, -50, 50), 2),
    y: roundNum(clampNum(baseTarget.y + dy, -50, 50), 2),
    z: roundNum(clampNum(baseTarget.z + dz, -50, 50), 2),
  });
  const mk = (
    label: string,
    ratio: number,
    target: Vec3,
    distance: number,
    yawDeg: number,
    pitchDeg: number,
    fovDeg: number,
    easing: CameraChoreoEasing,
    memo: string,
  ): CameraWaypoint => ({
    id: createWaypointId(),
    label,
    timeSec: t(ratio),
    target,
    distance,
    yawDeg,
    pitchDeg,
    fovDeg,
    easing,
    memo,
  });

  switch (presetId) {
    case "turntable-360":
      return {
        label: "360°ターンテーブル",
        waypoints: [
          mk("正面 0°", 0, tgt(), 7.6, 0, 14, 45, "linear", "基準アングル"),
          mk("右側面 90°", 0.25, tgt(), 7.6, 90, 14, 45, "linear", "側面シルエット"),
          mk("背面 180°", 0.5, tgt(), 7.6, 180, 14, 45, "linear", "背面ディテール"),
          mk("左側面 270°", 0.75, tgt(), 7.6, 270, 14, 45, "linear", "リム光確認"),
          mk("帰着 360°", 1, tgt(), 7.6, 360, 14, 45, "linear", "ループ終端"),
        ],
      };
    case "crane-rise":
      return {
        label: "クレーン上昇",
        waypoints: [
          mk("低角ワイド", 0, tgt(0, -0.3), 8.2, -18, 4, 48, "ease-in-out", "床面からの導入"),
          mk("中段アプローチ", 0.34, tgt(0, 0.2), 7.2, -6, 18, 45, "ease-in-out", "立体感の強調"),
          mk("高角リフト", 0.68, tgt(0, 0.65), 8.8, 12, 36, 46, "ease-in-out", "空間の広がり"),
          mk("俯瞰フィニッシュ", 1, tgt(0, 1.0), 10.6, 22, 54, 44, "ease-out", "全体俯瞰で着地"),
        ],
      };
    case "hero-orbit":
      return {
        label: "ヒーロー回り込み",
        waypoints: [
          mk("引き導入", 0, tgt(), 10.2, -38, 12, 50, "ease-in-out", "空間の提示"),
          mk(
            "低角左ヒーロー",
            0.33,
            tgt(-0.15, 0.1),
            5.6,
            -18,
            -4,
            38,
            "ease-in-out",
            "迫力の煽り",
          ),
          mk("寄り右リム", 0.67, tgt(0.15, 0.2), 5.2, 42, 16, 35, "ease-in-out", "光沢と輪郭光"),
          mk("高角着地", 1, tgt(), 8.0, 26, 32, 45, "ease-out", "余韻の締め"),
        ],
      };
    case "dolly-in":
      return {
        label: "ドリーイン",
        waypoints: [
          mk("広角ワイド", 0, tgt(), 11.4, 16, 16, 56, "ease-in-out", "全体把握"),
          mk("標準ミドル", 0.52, tgt(), 7.2, 12, 12, 42, "ease-in-out", "主題への誘導"),
          mk("クローズアップ", 1, tgt(0, 0.1), 4.0, 6, 8, 30, "ease-out", "質感の強調"),
        ],
      };
    case "diagonal-flyby":
      return {
        label: "対角フライバイ",
        waypoints: [
          mk("左上後方", 0, tgt(-1.8, 0.5, -1.2), 9.6, -130, 34, 52, "ease-in", "進入開始"),
          mk("左脇通過", 0.35, tgt(-0.5, 0.2, 0), 5.4, -48, 12, 44, "linear", "最接近の前半"),
          mk("右前方ダイブ", 0.7, tgt(0.6, 0.05, 0.4), 5.8, 42, -2, 42, "ease-out", "低角抜ける"),
          mk("右上離脱", 1, tgt(1.8, 0.7, 1.0), 10.2, 118, 32, 48, "ease-out", "抜けの着地"),
        ],
      };
    case "topdown-orbit":
      return {
        label: "俯瞰オービット",
        waypoints: [
          mk("俯瞰 0°", 0, tgt(), 9.0, 0, 62, 44, "linear", "影と配置の点検"),
          mk("俯瞰 90°", 0.25, tgt(), 9.0, 90, 64, 44, "linear", "側面影バランス"),
          mk("俯瞰 180°", 0.5, tgt(), 9.0, 180, 62, 44, "linear", "背面接地影"),
          mk("俯瞰 270°", 0.75, tgt(), 9.0, 270, 66, 44, "linear", "逆光輪郭"),
          mk("俯瞰 360°", 1, tgt(), 9.0, 360, 62, 44, "linear", "一周完了"),
        ],
      };
  }
}

export function sampleCameraTrajectory(
  state: Scene3DCameraAovState,
  sampleCount = 40,
): CameraTrajectorySample[] {
  const count = Math.max(
    2,
    Math.min(200, Math.round(Number.isFinite(sampleCount) ? sampleCount : 40)),
  );
  const duration = clampNum(state.durationSec, MIN_DURATION_SEC, MAX_DURATION_SEC);
  const out: CameraTrajectorySample[] = [];
  for (let i = 0; i < count; i += 1) {
    const timeSec = (duration * i) / (count - 1);
    const pose = evaluateCameraChoreographyAtTime(state, timeSec).camera;
    const pos = computeCameraWorldPosition(pose);
    out.push({
      timeSec: roundNum(timeSec, 3),
      x: roundNum(pos.x, 3),
      y: roundNum(pos.y, 3),
      z: roundNum(pos.z, 3),
      yawDeg: pose.yawDeg,
      pitchDeg: pose.pitchDeg,
      distance: pose.distance,
      fovDeg: pose.fovDeg,
    });
  }
  return out;
}

export function computeCameraTrajectorySvgPaths(
  state: Scene3DCameraAovState,
  rawWidth = 220,
  rawHeight = 120,
): CameraTrajectorySvgData {
  const width = Math.max(60, Math.round(Number.isFinite(rawWidth) ? rawWidth : 220));
  const height = Math.max(48, Math.round(Number.isFinite(rawHeight) ? rawHeight : 120));
  const pad = 16;
  const sorted = sortWaypointsByTime(state.waypoints);
  const currentPose = evaluateCameraChoreographyAtTime(state, state.currentTimeSec).camera;
  const playheadPos = computeCameraWorldPosition(currentPose);

  if (sorted.length === 0) {
    const cx = roundNum(width / 2, 1);
    const cy = roundNum(height / 2, 1);
    return {
      width,
      height,
      pathD: "",
      targetPoint: { x: cx, y: cy },
      playheadPoint: { x: cx, y: cy },
      waypoints: [],
    };
  }

  const samples = sampleCameraTrajectory(state, 48);
  const wpPositions = sorted.map((w) => ({
    wp: w,
    pos: computeCameraWorldPosition(waypointToCamera(w)),
  }));
  const allPoints: Array<{ x: number; z: number }> = [
    ...samples.map((s) => ({ x: s.x, z: s.z })),
    ...wpPositions.map((p) => ({ x: p.pos.x, z: p.pos.z })),
    { x: currentPose.target.x, z: currentPose.target.z },
    { x: playheadPos.x, z: playheadPos.z },
  ];

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const pt of allPoints) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }

  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const usableW = Math.max(1, width - pad * 2);
  const usableH = Math.max(1, height - pad * 2);
  const uniformSpan = Math.max(spanX, spanZ);
  const midX = (minX + maxX) / 2;
  const midZ = (minZ + maxZ) / 2;

  const project = (x: number, z: number): { x: number; y: number } => {
    if (uniformSpan < 1e-6) {
      return { x: roundNum(width / 2, 1), y: roundNum(height / 2, 1) };
    }
    const scale = Math.min(usableW, usableH) / uniformSpan;
    return {
      x: roundNum(clampNum(width / 2 + (x - midX) * scale, pad, width - pad), 1),
      y: roundNum(clampNum(height / 2 + (z - midZ) * scale, pad, height - pad), 1),
    };
  };

  const pathD = samples
    .map((s, idx) => {
      const p = project(s.x, s.z);
      return `${idx === 0 ? "M" : "L"} ${p.x} ${p.y}`;
    })
    .join(" ");

  const activeId = evaluateCameraChoreographyAtTime(state, state.currentTimeSec).activeWaypointId;
  return {
    width,
    height,
    pathD,
    targetPoint: project(currentPose.target.x, currentPose.target.z),
    playheadPoint: project(playheadPos.x, playheadPos.z),
    waypoints: wpPositions.map(({ wp, pos }) => {
      const p = project(pos.x, pos.z);
      return {
        id: wp.id,
        label: wp.label,
        timeSec: wp.timeSec,
        x: p.x,
        y: p.y,
        isActive: wp.id === activeId,
      };
    }),
  };
}

function norm3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-8) return { x: 0, y: 1, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function hexToRgbTuple(hex: string | undefined): [number, number, number] {
  if (typeof hex !== "string") return [0.76, 0.8, 0.88];
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return [0.76, 0.8, 0.88];
  const n = Number.parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function clampDim(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(1024, Math.round(raw)));
}

/**
 * 実シーン（カメラ姿勢・照明リグ・可視オブジェクト）を解析レイでサンプルし、
 * 6 種 AOV レンダーパスバッファ（RGBA Uint8ClampedArray）と品質指標を決定論的に生成する。
 */
export function evaluateAovPassBuffers(params: {
  readonly width: number;
  readonly height: number;
  readonly camera: Camera3D;
  readonly lighting: LightingRig3D;
  readonly aov: AovInspectionConfig;
  readonly objects?: readonly AovSceneObjectProxy[];
}): AovBufferEvaluationResult {
  const width = clampDim(params.width, 64);
  const height = clampDim(params.height, 36);
  const byteLen = width * height * 4;

  const beauty = new Uint8ClampedArray(byteLen);
  const normal = new Uint8ClampedArray(byteLen);
  const depth = new Uint8ClampedArray(byteLen);
  const shadow = new Uint8ClampedArray(byteLen);
  const specular = new Uint8ClampedArray(byteLen);
  const wireframe = new Uint8ClampedArray(byteLen);

  const cam = params.camera;
  const camPos = computeCameraWorldPosition(cam);
  const forward = norm3(sub3(cam.target, camPos));
  const worldUp: Vec3 = { x: 0, y: 1, z: 0 };
  const rightRaw = cross3(forward, worldUp);
  const right =
    Math.hypot(rightRaw.x, rightRaw.y, rightRaw.z) < 1e-5 ? { x: 1, y: 0, z: 0 } : norm3(rightRaw);
  const up = norm3(cross3(right, forward));
  const tanHalfFov = Math.tan((clampNum(cam.fovDeg, 15, 110) * Math.PI) / 360);
  const aspect = width / height;

  const lightDir = params.lighting.directional.enabled
    ? norm3(params.lighting.directional.direction)
    : norm3({ x: 0.4, y: 0.85, z: 0.55 });
  const lightIntensity = params.lighting.directional.enabled
    ? clampNum(params.lighting.directional.intensity, 0, 5)
    : 0;
  const ambientIntensity = clampNum(params.lighting.ambient.intensity, 0, 3);
  const pointEnabled = params.lighting.point.enabled;
  const pointPos = params.lighting.point.position;
  const pointIntensity = pointEnabled ? clampNum(params.lighting.point.intensity, 0, 5) : 0;

  const visibleObjs = (params.objects ?? []).filter((o) => o.visible !== false);
  const spheres =
    visibleObjs.length > 0
      ? visibleObjs.slice(0, 8).map((o) => {
          const sx = Math.abs(o.scale?.x ?? 1);
          const sy = Math.abs(o.scale?.y ?? 1);
          const sz = Math.abs(o.scale?.z ?? 1);
          const radius = clampNum(Math.cbrt(Math.max(0.08, sx * sy * sz)) * 0.68, 0.25, 2.8);
          return {
            cx: o.position.x,
            cy: o.position.y,
            cz: o.position.z,
            r: radius,
            color: hexToRgbTuple(o.colorHex),
          };
        })
      : [{ cx: 0, cy: 0.85, cz: 0, r: 0.95, color: [0.72, 0.79, 0.9] as [number, number, number] }];

  const near = clampNum(params.aov.depthNear, 0.1, 90);
  const far = Math.max(near + 0.5, clampNum(params.aov.depthFar, 0.6, 200));
  const depthSpan = far - near;
  const floorY = 0;

  let hitPixels = 0;
  let shadowPixels = 0;
  let penumbraPixels = 0;
  let specularClipped = 0;
  let depthClipped = 0;

  for (let py = 0; py < height; py += 1) {
    const ndcY = 1 - ((py + 0.5) / height) * 2;
    for (let px = 0; px < width; px += 1) {
      const ndcX = ((px + 0.5) / width) * 2 - 1;
      const dir = norm3({
        x: forward.x + right.x * ndcX * aspect * tanHalfFov + up.x * ndcY * tanHalfFov,
        y: forward.y + right.y * ndcX * aspect * tanHalfFov + up.y * ndcY * tanHalfFov,
        z: forward.z + right.z * ndcX * aspect * tanHalfFov + up.z * ndcY * tanHalfFov,
      });

      let bestT = Number.POSITIVE_INFINITY;
      let hitType: "none" | "sphere" | "floor" = "none";
      let hitN: Vec3 = { x: 0, y: 1, z: 0 };
      let hitPos: Vec3 = { x: 0, y: 0, z: 0 };
      let hitColor: [number, number, number] = [0.16, 0.18, 0.22];
      let isWireEdge = false;

      for (const s of spheres) {
        const ocx = camPos.x - s.cx;
        const ocy = camPos.y - s.cy;
        const ocz = camPos.z - s.cz;
        const b = ocx * dir.x + ocy * dir.y + ocz * dir.z;
        const c = ocx * ocx + ocy * ocy + ocz * ocz - s.r * s.r;
        const disc = b * b - c;
        if (disc >= 0) {
          const tHit = -b - Math.sqrt(disc);
          if (tHit > 0.05 && tHit < bestT) {
            bestT = tHit;
            hitType = "sphere";
            hitPos = {
              x: camPos.x + dir.x * tHit,
              y: camPos.y + dir.y * tHit,
              z: camPos.z + dir.z * tHit,
            };
            hitN = norm3({ x: hitPos.x - s.cx, y: hitPos.y - s.cy, z: hitPos.z - s.cz });
            hitColor = s.color;
            const lat = Math.abs(Math.asin(clampNum(hitN.y, -1, 1)) * 6);
            const lon = Math.abs(Math.atan2(hitN.z, hitN.x) * 6);
            isWireEdge = lat - Math.floor(lat) < 0.09 || lon - Math.floor(lon) < 0.09;
          }
        }
      }

      if (dir.y < -1e-4) {
        const tFloor = (floorY - camPos.y) / dir.y;
        if (tFloor > 0.05 && tFloor < bestT && tFloor < 60) {
          const fx = camPos.x + dir.x * tFloor;
          const fz = camPos.z + dir.z * tFloor;
          if (Math.abs(fx) < 12 && Math.abs(fz) < 12) {
            bestT = tFloor;
            hitType = "floor";
            hitPos = { x: fx, y: floorY, z: fz };
            hitN = { x: 0, y: 1, z: 0 };
            const checker = (Math.floor(fx) + Math.floor(fz)) & 1;
            hitColor = checker ? [0.16, 0.18, 0.22] : [0.21, 0.23, 0.27];
            const gx = Math.abs(fx - Math.round(fx));
            const gz = Math.abs(fz - Math.round(fz));
            isWireEdge = gx < 0.04 || gz < 0.04;
          }
        }
      }

      const idx = (py * width + px) * 4;
      if (hitType === "none") {
        const bg = Math.round(18 + (1 - py / height) * 20);
        beauty[idx] = bg;
        beauty[idx + 1] = bg + 2;
        beauty[idx + 2] = bg + 8;
        beauty[idx + 3] = 255;
        normal[idx] = 128;
        normal[idx + 1] = 128;
        normal[idx + 2] = 255;
        normal[idx + 3] = 255;
        depth[idx] = 8;
        depth[idx + 1] = 8;
        depth[idx + 2] = 12;
        depth[idx + 3] = 255;
        shadow[idx] = 235;
        shadow[idx + 1] = 235;
        shadow[idx + 2] = 240;
        shadow[idx + 3] = 255;
        specular[idx] = 0;
        specular[idx + 1] = 0;
        specular[idx + 2] = 0;
        specular[idx + 3] = 255;
        wireframe[idx] = 20;
        wireframe[idx + 1] = 22;
        wireframe[idx + 2] = 28;
        wireframe[idx + 3] = 255;
        continue;
      }

      hitPixels += 1;
      const viewDir = norm3(sub3(camPos, hitPos));
      const ndotl = Math.max(0, dot3(hitN, lightDir));
      const halfVec = norm3({
        x: lightDir.x + viewDir.x,
        y: lightDir.y + viewDir.y,
        z: lightDir.z + viewDir.z,
      });
      let specVal = Math.max(0, dot3(hitN, halfVec)) ** 36 * lightIntensity * 0.95;

      if (pointEnabled) {
        const pVec = sub3(pointPos, hitPos);
        const pDist = Math.max(0.5, Math.hypot(pVec.x, pVec.y, pVec.z));
        const pDir = { x: pVec.x / pDist, y: pVec.y / pDist, z: pVec.z / pDist };
        const pHalf = norm3({
          x: pDir.x + viewDir.x,
          y: pDir.y + viewDir.y,
          z: pDir.z + viewDir.z,
        });
        specVal +=
          (Math.max(0, dot3(hitN, pHalf)) ** 28 * pointIntensity * 1.4) / (1 + pDist * 0.12);
      }

      // 影判定（床面・他オブジェクトからのソフトシャドウ距離評価）
      let shadowFactor = 1.0;
      for (const s of spheres) {
        const sx = hitPos.x + hitN.x * 0.02 - s.cx;
        const sy = hitPos.y + hitN.y * 0.02 - s.cy;
        const sz = hitPos.z + hitN.z * 0.02 - s.cz;
        const b = sx * lightDir.x + sy * lightDir.y + sz * lightDir.z;
        if (b < 0) {
          const distPerpSq = sx * sx + sy * sy + sz * sz - b * b;
          const rSoft = s.r * 1.28;
          if (distPerpSq < rSoft * rSoft) {
            const distPerp = Math.sqrt(Math.max(0, distPerpSq));
            if (distPerp <= s.r * 0.94) {
              shadowFactor = Math.min(shadowFactor, 0.22);
            } else {
              const tSoft = (distPerp - s.r * 0.94) / Math.max(1e-4, rSoft - s.r * 0.94);
              shadowFactor = Math.min(shadowFactor, 0.22 + 0.78 * tSoft);
            }
          }
        }
      }
      if (shadowFactor < 0.96) {
        shadowPixels += 1;
        if (shadowFactor > 0.28) penumbraPixels += 1;
      }

      const diff = ambientIntensity * 0.45 + ndotl * lightIntensity * shadowFactor * 0.85;
      const br = Math.round(clampNum((hitColor[0] * diff + specVal) * 255, 0, 255));
      const bgc = Math.round(clampNum((hitColor[1] * diff + specVal) * 255, 0, 255));
      const bb = Math.round(clampNum((hitColor[2] * diff + specVal) * 255, 0, 255));
      beauty[idx] = br;
      beauty[idx + 1] = bgc;
      beauty[idx + 2] = bb;
      beauty[idx + 3] = 255;

      // Normal AOV
      normal[idx] = Math.round(clampNum((hitN.x * 0.5 + 0.5) * 255, 0, 255));
      normal[idx + 1] = Math.round(clampNum((hitN.y * 0.5 + 0.5) * 255, 0, 255));
      normal[idx + 2] = Math.round(clampNum((hitN.z * 0.5 + 0.5) * 255, 0, 255));
      normal[idx + 3] = 255;

      // Depth AOV (near=white, far=dark)
      if (bestT <= near || bestT >= far) depthClipped += 1;
      const dNorm = clampNum(1 - (bestT - near) / depthSpan, 0, 1);
      const dByte = Math.round(dNorm * 255);
      depth[idx] = dByte;
      depth[idx + 1] = dByte;
      depth[idx + 2] = dByte;
      depth[idx + 3] = 255;

      // Shadow AOV
      const shByte = Math.round(clampNum(shadowFactor * (0.4 + 0.6 * ndotl) * 255, 0, 255));
      shadow[idx] = shByte;
      shadow[idx + 1] = shByte;
      shadow[idx + 2] = Math.min(255, shByte + 8);
      shadow[idx + 3] = 255;

      // Specular AOV
      if (specVal >= 0.92) specularClipped += 1;
      const spByte = Math.round(clampNum(specVal * 255, 0, 255));
      specular[idx] = spByte;
      specular[idx + 1] = specVal >= 0.92 ? Math.round(spByte * 0.45) : spByte;
      specular[idx + 2] = specVal >= 0.92 ? Math.round(spByte * 0.35) : spByte;
      specular[idx + 3] = 255;

      // Wireframe AOV
      if (isWireEdge) {
        wireframe[idx] = 104;
        wireframe[idx + 1] = 204;
        wireframe[idx + 2] = 255;
      } else {
        const wBase = Math.round(clampNum(42 + ndotl * 64, 24, 128));
        wireframe[idx] = wBase;
        wireframe[idx + 1] = wBase + 4;
        wireframe[idx + 2] = wBase + 10;
      }
      wireframe[idx + 3] = 255;
    }
  }

  const denom = Math.max(1, hitPixels);
  const shadowCoveragePct = roundNum(clampNum((shadowPixels / denom) * 100, 0, 100), 2);
  const shadowSoftness =
    shadowPixels > 0 ? roundNum(clampNum(penumbraPixels / shadowPixels, 0, 1), 2) : 1;
  const specularClippedPct = roundNum(clampNum((specularClipped / denom) * 100, 0, 100), 2);
  const depthClippedPct = roundNum(clampNum((depthClipped / denom) * 100, 0, 100), 2);

  return {
    width,
    height,
    buffers: { beauty, normal, depth, shadow, specular, wireframe },
    metrics: {
      shadowCoveragePct,
      shadowSoftness,
      specularClippedPct,
      depthClippedPct,
    },
  };
}

export function composeAovSplitWipe(params: {
  readonly leftBuffer: Uint8ClampedArray;
  readonly rightBuffer: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly splitPercent: number;
}): AovSplitWipeResult {
  const width = Math.round(params.width);
  const height = Math.round(params.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ok: false, error: "分割比較画像の寸法が不正です。" };
  }
  const expectedLen = width * height * 4;
  if (params.leftBuffer.length !== expectedLen || params.rightBuffer.length !== expectedLen) {
    return { ok: false, error: "分割比較バッファ長が解像度と一致しません。" };
  }
  const splitPercent = clampNum(
    Number.isFinite(params.splitPercent) ? params.splitPercent : 50,
    0,
    100,
  );
  const splitX = Math.round((width * splitPercent) / 100);
  const out = new Uint8ClampedArray(expectedLen);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const src = x < splitX ? params.leftBuffer : params.rightBuffer;
      out[idx] = src[idx];
      out[idx + 1] = src[idx + 1];
      out[idx + 2] = src[idx + 2];
      out[idx + 3] = src[idx + 3];
    }
  }

  const leftCoveragePct = roundNum((splitX / width) * 100, 2);
  const rightCoveragePct = roundNum(100 - leftCoveragePct, 2);

  return {
    ok: true,
    width,
    height,
    splitX,
    splitPercent: roundNum(splitPercent, 1),
    buffer: out,
    leftCoveragePct,
    rightCoveragePct,
  };
}

function worstLevel(a: InspectionLevel, b: InspectionLevel): InspectionLevel {
  const rank: Record<InspectionLevel, number> = { ok: 0, warn: 1, danger: 2 };
  return rank[a] >= rank[b] ? a : b;
}

export function computeAovInspectionReport(
  state: Scene3DCameraAovState,
  metrics: AovBufferMetrics,
): AovInspectionReport {
  const checks: AovInspectionCheckItem[] = [];
  const wpCount = state.waypoints.length;
  const wpLevel: InspectionLevel = wpCount === 0 ? "danger" : wpCount < 3 ? "warn" : "ok";
  checks.push({
    id: "waypoints",
    label: "カメラ経由点数",
    level: wpLevel,
    detail:
      wpCount === 0
        ? "経由点が未登録です（プリセット適用または追加を推奨）。"
        : wpCount < 3
          ? `経由点 ${wpCount} 点（滑らかな曲線補間には 3 点以上を推奨）。`
          : `経由点 ${wpCount} 点（${state.interpolation === "catmull-rom" ? "曲線補間" : "直線補間"}）。`,
  });

  const specPctNum = Number.isFinite(metrics.specularClippedPct) ? metrics.specularClippedPct : 0;
  const specLevel: InspectionLevel = specPctNum >= 15 ? "danger" : specPctNum >= 5 ? "warn" : "ok";
  checks.push({
    id: "specular",
    label: "鏡面ハイライト飽和",
    level: specLevel,
    detail: `白飛び率 ${fmtSafe(metrics.specularClippedPct, 1)}%（警告 5% / 危険 15% 基準）。`,
  });

  const depthPctNum = Number.isFinite(metrics.depthClippedPct) ? metrics.depthClippedPct : 0;
  const depthLevel: InspectionLevel =
    depthPctNum >= 25 ? "danger" : depthPctNum >= 10 ? "warn" : "ok";
  checks.push({
    id: "depth",
    label: "奥行き飽和（Z 深度）",
    level: depthLevel,
    detail: `範囲外率 ${fmtSafe(metrics.depthClippedPct, 1)}%（ニア ${fmtSafe(state.aov.depthNear, 1)}〜ファー ${fmtSafe(state.aov.depthFar, 1)}）。`,
  });

  const softNum = Number.isFinite(metrics.shadowSoftness) ? metrics.shadowSoftness : 0;
  const threshold = clampNum(state.aov.shadowSoftnessThreshold, 0.05, 1);
  const shadowLevel: InspectionLevel =
    softNum < threshold - 0.15 ? "danger" : softNum < threshold ? "warn" : "ok";
  checks.push({
    id: "shadow",
    label: "落ち影の柔らかさ",
    level: shadowLevel,
    detail: `柔らかさ ${fmtSafe(metrics.shadowSoftness, 2)}（基準 ${fmtSafe(threshold, 2)} / 影被覆 ${fmtSafe(metrics.shadowCoveragePct, 1)}%）。`,
  });

  let overall: InspectionLevel = "ok";
  for (const c of checks) overall = worstLevel(overall, c.level);
  const summary =
    overall === "danger"
      ? "要修正: 品質基準を超過した項目があります。"
      : overall === "warn"
        ? "注意: 一部の検品項目で確認をおすすめします。"
        : "良好: すべての検品項目が基準内です。";

  return { overall, summary, checks, metrics };
}

// ---------------------------------------------------------------------------
// Strict UTF-8 RFC 8259 JSON pre-scanner (single root object, no pollution,
// no duplicate decoded keys, no control chars, no lone surrogates, valid pairs OK)
// ---------------------------------------------------------------------------

export function measureUtf8Bytes(input: string): number {
  let bytes = 0;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export type StrictJsonValidationResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

function isHexDigit(ch: number): boolean {
  return (ch >= 0x30 && ch <= 0x39) || (ch >= 0x41 && ch <= 0x46) || (ch >= 0x61 && ch <= 0x66);
}

export function validateStrictJsonText(
  raw: unknown,
  limits: StrictJsonLimits = PACK_JSON_LIMITS,
): StrictJsonValidationResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON テキストが文字列ではありません。" };
  }
  if (raw.trim().length === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  const utf8Bytes = measureUtf8Bytes(raw);
  if (utf8Bytes > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString("ja-JP")} バイト）を超過しています。`,
    };
  }

  let pos = 0;
  let nodes = 0;
  const len = raw.length;

  const fail = (error: string): never => {
    throw new Error(error);
  };

  const skipWs = () => {
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) pos += 1;
      else break;
    }
  };

  const countNode = () => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      fail(`JSON ノード数が上限（${limits.maxNodes.toLocaleString("ja-JP")}）を超過しています。`);
    }
  };

  const parseString = (isKey: boolean): string => {
    if (raw.charCodeAt(pos) !== 0x22) fail("文字列の開始引用符が不正です。");
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        return out;
      }
      if (ch < 0x20 || ch === 0x7f) {
        fail(
          isKey
            ? "オブジェクトキーに制御文字は使用できません。"
            : "文字列値に制御文字は使用できません。",
        );
      }
      // Raw surrogate pair validation
      if (ch >= 0xd800 && ch <= 0xdbff) {
        if (pos + 1 < len) {
          const next = raw.charCodeAt(pos + 1);
          if (next >= 0xdc00 && next <= 0xdfff) {
            out += raw.slice(pos, pos + 2);
            pos += 2;
            continue;
          }
        }
        fail("孤立サロゲート文字が含まれています。");
      }
      if (ch >= 0xdc00 && ch <= 0xdfff) {
        fail("孤立サロゲート文字が含まれています。");
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) fail("エスケープシーケンスが途中で終了しています。");
        const esc = raw.charCodeAt(pos);
        pos += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62 || esc === 0x66 || esc === 0x6e || esc === 0x72 || esc === 0x74) {
          fail(
            isKey
              ? "オブジェクトキーに制御文字エスケープは使用できません。"
              : "文字列値に制御文字エスケープは使用できません。",
          );
        } else if (esc === 0x75) {
          if (pos + 4 > len) fail("Unicode エスケープが不正です。");
          for (let k = 0; k < 4; k += 1) {
            if (!isHexDigit(raw.charCodeAt(pos + k))) fail("Unicode エスケープが不正です。");
          }
          const code = Number.parseInt(raw.slice(pos, pos + 4), 16);
          pos += 4;
          if (code < 0x20 || code === 0x7f) {
            fail(
              isKey
                ? "オブジェクトキーに制御文字は使用できません。"
                : "文字列値に制御文字は使用できません。",
            );
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            if (
              pos + 6 <= len &&
              raw.charCodeAt(pos) === 0x5c &&
              raw.charCodeAt(pos + 1) === 0x75
            ) {
              let validHex = true;
              for (let k = 0; k < 4; k += 1) {
                if (!isHexDigit(raw.charCodeAt(pos + 2 + k))) validHex = false;
              }
              if (validHex) {
                const low = Number.parseInt(raw.slice(pos + 2, pos + 6), 16);
                if (low >= 0xdc00 && low <= 0xdfff) {
                  out += String.fromCharCode(code, low);
                  pos += 6;
                  continue;
                }
              }
            }
            fail("孤立サロゲート（\\uXXXX）が含まれています。");
          }
          if (code >= 0xdc00 && code <= 0xdfff) {
            fail("孤立サロゲート（\\uXXXX）が含まれています。");
          }
          out += String.fromCharCode(code);
        } else {
          fail("未対応のエスケープシーケンスです。");
        }
      } else {
        out += raw[pos];
        pos += 1;
      }
    }
    return fail("文字列が閉じられていません。");
  };

  const parseNumber = (): number => {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) fail("数値が不正です。");
    const first = raw.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    } else {
      fail("数値形式が不正です。");
    }
    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      const fracStart = pos;
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
      if (pos === fracStart) fail("小数部が不正です。");
    }
    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) pos += 1;
      const expStart = pos;
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
      if (pos === expStart) fail("指数部が不正です。");
    }
    const num = Number(raw.slice(start, pos));
    if (!Number.isFinite(num)) {
      fail("非有限数（NaN / Infinity / オーバーフロー）が含まれています。");
    }
    return num === 0 ? 0 : num;
  };

  const parseValue = (depth: number): unknown => {
    skipWs();
    if (pos >= len) fail("JSON 値が不足しています。");
    const ch = raw.charCodeAt(pos);
    if (ch === 0x7b) {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超過しています。`);
      }
      countNode();
      pos += 1;
      skipWs();
      const obj: Record<string, unknown> = Object.create(null);
      const seenKeys = new Set<string>();
      if (pos < len && raw.charCodeAt(pos) === 0x7d) {
        pos += 1;
        return obj;
      }
      while (pos < len) {
        skipWs();
        const key = parseString(true);
        if (POLLUTION_KEYS.has(key)) {
          fail(`不正なキー「${key}」は許可されていません。`);
        }
        if (seenKeys.has(key)) {
          fail(`重複キー「${key}」が含まれています。`);
        }
        seenKeys.add(key);
        skipWs();
        if (pos >= len || raw.charCodeAt(pos) !== 0x3a)
          fail("オブジェクト区切り「:」が不足しています。");
        pos += 1;
        obj[key] = parseValue(nextDepth);
        skipWs();
        if (pos >= len) fail("オブジェクトが閉じられていません。");
        const sep = raw.charCodeAt(pos);
        if (sep === 0x7d) {
          pos += 1;
          return obj;
        }
        if (sep !== 0x2c) fail("オブジェクト区切り「,」が不正です。");
        pos += 1;
      }
      fail("オブジェクトが閉じられていません。");
    }
    if (ch === 0x5b) {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超過しています。`);
      }
      countNode();
      pos += 1;
      skipWs();
      const arr: unknown[] = [];
      if (pos < len && raw.charCodeAt(pos) === 0x5d) {
        pos += 1;
        return arr;
      }
      while (pos < len) {
        arr.push(parseValue(nextDepth));
        skipWs();
        if (pos >= len) fail("配列が閉じられていません。");
        const sep = raw.charCodeAt(pos);
        if (sep === 0x5d) {
          pos += 1;
          return arr;
        }
        if (sep !== 0x2c) fail("配列区切り「,」が不正です。");
        pos += 1;
      }
      fail("配列が閉じられていません。");
    }
    if (ch === 0x22) {
      countNode();
      return parseString(false);
    }
    if (ch === 0x74 && raw.startsWith("true", pos)) {
      countNode();
      pos += 4;
      return true;
    }
    if (ch === 0x66 && raw.startsWith("false", pos)) {
      countNode();
      pos += 5;
      return false;
    }
    if (ch === 0x6e && raw.startsWith("null", pos)) {
      countNode();
      pos += 4;
      return null;
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      countNode();
      return parseNumber();
    }
    return fail("不正な JSON 構文が含まれています。");
  };

  try {
    skipWs();
    if (pos >= len || raw.charCodeAt(pos) !== 0x7b) {
      return { ok: false, error: "JSON ルートは単一オブジェクトである必要があります。" };
    }
    const value = parseValue(0);
    skipWs();
    if (pos !== len) {
      return { ok: false, error: "JSON の末尾に不正な文字が含まれています。" };
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "JSON ルートは単一オブジェクトである必要があります。" };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 検証に失敗しました。",
    };
  }
}

// ---------------------------------------------------------------------------
// Strict schema parsing (JSON Pack atomic reject)
// ---------------------------------------------------------------------------

function expectFiniteInRange(
  raw: unknown,
  min: number,
  max: number,
  label: string,
): number | string {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return `${label}が有限な数値ではありません。`;
  }
  if (raw < min || raw > max) {
    return `${label}が有効範囲（${min}〜${max}）外です。`;
  }
  return raw === 0 ? 0 : raw;
}

export function validateScene3DCameraAovStateObject(
  raw: Record<string, unknown>,
):
  | { readonly ok: true; readonly state: Scene3DCameraAovState }
  | { readonly ok: false; readonly error: string } {
  if (raw.version !== 1) return { ok: false, error: "状態バージョンが未対応です。" };
  if (typeof raw.presetLabel !== "string" || hasControlChar(raw.presetLabel)) {
    return { ok: false, error: "プリセット名が不正です。" };
  }
  if (raw.presetLabel.length > MAX_LABEL_LEN) {
    return { ok: false, error: "プリセット名が上限文字数を超えています。" };
  }
  if (!isValidInterpolationMode(raw.interpolation)) {
    return { ok: false, error: "補間方式が不正です。" };
  }
  const durationSec = expectFiniteInRange(
    raw.durationSec,
    MIN_DURATION_SEC,
    MAX_DURATION_SEC,
    "再生時間",
  );
  if (typeof durationSec === "string") return { ok: false, error: durationSec };
  if (typeof raw.loopPlayback !== "boolean") {
    return { ok: false, error: "ループ設定が不正です。" };
  }
  const currentTimeSec = expectFiniteInRange(raw.currentTimeSec, 0, durationSec, "現在時刻");
  if (typeof currentTimeSec === "string") return { ok: false, error: currentTimeSec };
  if (!Array.isArray(raw.waypoints)) {
    return { ok: false, error: "経由点リストが配列ではありません。" };
  }
  if (raw.waypoints.length > MAX_WAYPOINTS) {
    return { ok: false, error: `経由点数は最大 ${MAX_WAYPOINTS} 点までです。` };
  }

  const seenIds = new Set<string>();
  const waypoints: CameraWaypoint[] = [];
  for (let i = 0; i < raw.waypoints.length; i += 1) {
    const item = raw.waypoints[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `経由点 #${i + 1} がオブジェクトではありません。` };
    }
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string" || o.id.trim().length === 0 || hasControlChar(o.id)) {
      return { ok: false, error: `経由点 #${i + 1} の識別子が不正です。` };
    }
    if (seenIds.has(o.id)) {
      return { ok: false, error: `経由点識別子「${o.id}」が重複しています。` };
    }
    seenIds.add(o.id);

    const labelErr = validateWaypointLabel(typeof o.label === "string" ? o.label : "");
    if (labelErr || typeof o.label !== "string") {
      return { ok: false, error: `経由点 #${i + 1}: ${labelErr ?? "名称が不正です。"}` };
    }
    const memoErr = validateWaypointMemo(typeof o.memo === "string" ? o.memo : "\u0000");
    if (memoErr || typeof o.memo !== "string") {
      return { ok: false, error: `経由点 #${i + 1}: ${memoErr ?? "メモが不正です。"}` };
    }
    const timeSec = expectFiniteInRange(o.timeSec, 0, durationSec, `経由点 #${i + 1} 時刻`);
    if (typeof timeSec === "string") return { ok: false, error: timeSec };

    if (!o.target || typeof o.target !== "object" || Array.isArray(o.target)) {
      return { ok: false, error: `経由点 #${i + 1} の注視点が不正です。` };
    }
    const tObj = o.target as Record<string, unknown>;
    const tx = expectFiniteInRange(tObj.x, -50, 50, `経由点 #${i + 1} 注視点 X`);
    if (typeof tx === "string") return { ok: false, error: tx };
    const ty = expectFiniteInRange(tObj.y, -50, 50, `経由点 #${i + 1} 注視点 Y`);
    if (typeof ty === "string") return { ok: false, error: ty };
    const tz = expectFiniteInRange(tObj.z, -50, 50, `経由点 #${i + 1} 注視点 Z`);
    if (typeof tz === "string") return { ok: false, error: tz };

    const distance = expectFiniteInRange(o.distance, 0.5, 100, `経由点 #${i + 1} 距離`);
    if (typeof distance === "string") return { ok: false, error: distance };
    const yawDeg = expectFiniteInRange(o.yawDeg, -720, 720, `経由点 #${i + 1} 水平角`);
    if (typeof yawDeg === "string") return { ok: false, error: yawDeg };
    const pitchDeg = expectFiniteInRange(o.pitchDeg, -85, 85, `経由点 #${i + 1} 上下角`);
    if (typeof pitchDeg === "string") return { ok: false, error: pitchDeg };
    const fovDeg = expectFiniteInRange(o.fovDeg, 15, 110, `経由点 #${i + 1} 画角`);
    if (typeof fovDeg === "string") return { ok: false, error: fovDeg };
    if (!isValidChoreoEasing(o.easing)) {
      return { ok: false, error: `経由点 #${i + 1} の加減速方式が不正です。` };
    }

    waypoints.push({
      id: o.id,
      label: o.label.trim(),
      timeSec,
      target: { x: tx, y: ty, z: tz },
      distance,
      yawDeg,
      pitchDeg,
      fovDeg,
      easing: o.easing,
      memo: o.memo,
    });
  }

  if (!raw.aov || typeof raw.aov !== "object" || Array.isArray(raw.aov)) {
    return { ok: false, error: "AOV 検品設定がオブジェクトではありません。" };
  }
  const aovRaw = raw.aov as Record<string, unknown>;
  if (!isValidAovPassId(aovRaw.activePass) || !isValidAovPassId(aovRaw.comparePass)) {
    return { ok: false, error: "AOV パス指定が不正です。" };
  }
  const splitPercent = expectFiniteInRange(aovRaw.splitPercent, 0, 100, "分割比較位置");
  if (typeof splitPercent === "string") return { ok: false, error: splitPercent };
  const depthNear = expectFiniteInRange(aovRaw.depthNear, 0.1, 90, "奥行きニア");
  if (typeof depthNear === "string") return { ok: false, error: depthNear };
  const depthFar = expectFiniteInRange(aovRaw.depthFar, 0.6, 200, "奥行きファー");
  if (typeof depthFar === "string") return { ok: false, error: depthFar };
  if (depthFar < depthNear + 0.5) {
    return { ok: false, error: "奥行きファーはニア + 0.5 以上である必要があります。" };
  }
  const shadowSoftnessThreshold = expectFiniteInRange(
    aovRaw.shadowSoftnessThreshold,
    0.05,
    1,
    "影の柔らかさ基準",
  );
  if (typeof shadowSoftnessThreshold === "string") {
    return { ok: false, error: shadowSoftnessThreshold };
  }
  if (typeof aovRaw.showOverlayGrid !== "boolean") {
    return { ok: false, error: "検品グリッド設定が不正です。" };
  }
  const updatedAt =
    typeof raw.updatedAt === "string" && !hasControlChar(raw.updatedAt)
      ? raw.updatedAt
      : new Date().toISOString();

  return {
    ok: true,
    state: {
      version: 1,
      presetLabel: raw.presetLabel,
      interpolation: raw.interpolation,
      durationSec,
      loopPlayback: raw.loopPlayback,
      currentTimeSec,
      waypoints: sortWaypointsByTime(waypoints),
      aov: {
        activePass: aovRaw.activePass,
        comparePass: aovRaw.comparePass,
        splitPercent,
        depthNear,
        depthFar,
        shadowSoftnessThreshold,
        showOverlayGrid: aovRaw.showOverlayGrid,
      },
      updatedAt,
    },
  };
}

export function buildCameraAovJsonPack(state: Scene3DCameraAovState): string {
  return JSON.stringify(
    {
      format: CAMERA_AOV_PACK_FORMAT,
      version: CAMERA_AOV_PACK_VERSION,
      state: cloneCameraAovState(state),
    },
    null,
    2,
  );
}

export function parseCameraAovJsonPack(
  raw: unknown,
):
  | { readonly ok: true; readonly state: Scene3DCameraAovState }
  | { readonly ok: false; readonly error: string } {
  const checked = validateStrictJsonText(raw, PACK_JSON_LIMITS);
  if (!checked.ok) return checked;
  const root = checked.value;
  if (root.format !== CAMERA_AOV_PACK_FORMAT) {
    return { ok: false, error: "カメラ軌道・AOV パックの形式識別子が一致しません。" };
  }
  if (root.version !== CAMERA_AOV_PACK_VERSION) {
    return { ok: false, error: "未対応のパックバージョンです。" };
  }
  if (!root.state || typeof root.state !== "object" || Array.isArray(root.state)) {
    return { ok: false, error: "パック内の状態オブジェクトが不正です。" };
  }
  return validateScene3DCameraAovStateObject(root.state as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Local path stripping + CSV (single BOM + formula guard) + Markdown escaping
// ---------------------------------------------------------------------------

const LOCAL_PATH_PATTERNS: readonly RegExp[] = [
  /file:\/\/(?:localhost)?\/[^\s"'<>|]+(?:\s+[^\s"'<>|/]+\.[A-Za-z0-9]{1,8}(?=\s|$|["'<>|,;]))?/gi,
  /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+(?:\\[^\s"'<>|]+)*/g,
  /[A-Za-z]:\\(?:[^\s"'<>|]+\\)*[^\s"'<>|]*/g,
  /[A-Za-z]:\/(?:[^\s"'<>|]+\/)*[^\s"'<>|]*/g,
  /\/(?:Users|home|tmp|var|private|opt|etc)\/[^\s"'<>|,;]+/g,
];

export function stripLocalPaths(text: string): string {
  let out = typeof text === "string" ? text : "";
  for (const re of LOCAL_PATH_PATTERNS) {
    out = out.replace(re, "[local-path-removed]");
  }
  return out;
}

function isCsvFormulaLeading(value: string): boolean {
  let i = 0;
  while (i < value.length) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0xfeff || /\s/.test(value[i])) {
      i += 1;
      continue;
    }
    const ch = value[i];
    return (
      ch === "=" ||
      ch === "+" ||
      ch === "-" ||
      ch === "@" ||
      ch === "＝" ||
      ch === "＋" ||
      ch === "－" ||
      ch === "＠"
    );
  }
  return false;
}

export function sanitizeCsvCell(raw: string): string {
  const cleaned = stripLocalPaths(raw);
  const guarded = isCsvFormulaLeading(cleaned) ? `'${cleaned}` : cleaned;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function escapeMarkdownCell(raw: string): string {
  const cleaned = stripLocalPaths(raw).replace(/\r?\n/g, " ");
  return cleaned
    .replace(/\\/g, "\\\\")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "\\|");
}

function fmtSafe(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

export function buildCameraAovCsv(
  state: Scene3DCameraAovState,
  report: AovInspectionReport,
): string {
  const rows: string[][] = [
    ["区分", "名称", "時刻(秒)", "距離", "水平角", "上下角", "画角", "加減速", "メモ"],
  ];

  rows.push([
    "概要",
    state.presetLabel,
    fmtSafe(state.durationSec, 2),
    "—",
    "—",
    "—",
    "—",
    state.interpolation === "catmull-rom" ? "曲線補間" : "直線補間",
    `判定=${report.overall} / ${report.summary}`,
  ]);

  for (const wp of sortWaypointsByTime(state.waypoints)) {
    rows.push([
      "経由点",
      wp.label,
      fmtSafe(wp.timeSec, 3),
      fmtSafe(wp.distance, 2),
      fmtSafe(wp.yawDeg, 1),
      fmtSafe(wp.pitchDeg, 1),
      fmtSafe(wp.fovDeg, 1),
      wp.easing,
      wp.memo,
    ]);
  }

  rows.push([
    "検品",
    `${getAovPassSpec(state.aov.comparePass).label} / ${getAovPassSpec(state.aov.activePass).label}`,
    fmtSafe(state.aov.splitPercent, 1),
    fmtSafe(state.aov.depthNear, 2),
    fmtSafe(state.aov.depthFar, 2),
    fmtSafe(state.aov.shadowSoftnessThreshold, 2),
    fmtSafe(report.metrics.specularClippedPct, 1),
    report.overall,
    `影被覆=${fmtSafe(report.metrics.shadowCoveragePct, 1)}% 深度飽和=${fmtSafe(report.metrics.depthClippedPct, 1)}%`,
  ]);

  const body = rows.map((r) => r.map(sanitizeCsvCell).join(",")).join("\r\n");
  return `\uFEFF${body}`;
}

export function buildCameraAovMarkdown(
  state: Scene3DCameraAovState,
  report: AovInspectionReport,
): string {
  const lines: string[] = [
    "# 3D カメラ軌道演出 & AOV レンダーパス検品シート",
    "",
    "## 概要",
    `- プリセット: ${escapeMarkdownCell(state.presetLabel)}`,
    `- 補間方式: ${state.interpolation === "catmull-rom" ? "Catmull-Rom 曲線補間" : "直線補間"}`,
    `- 尺 / 現在位置: ${fmtSafe(state.durationSec, 2)}s / ${fmtSafe(state.currentTimeSec, 2)}s`,
    `- 経由点数: ${state.waypoints.length} 点`,
    `- 総合検品判定: ${escapeMarkdownCell(report.summary)}`,
    "",
    "## カメラ経由点一覧",
  ];

  const sorted = sortWaypointsByTime(state.waypoints);
  if (sorted.length === 0) {
    lines.push("経由点は登録されていません。");
  } else {
    lines.push("| # | 名称 | 時刻 | 距離 | 水平角 / 上下角 | 画角 | 加減速 | メモ |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    sorted.forEach((wp, idx) => {
      lines.push(
        `| ${idx + 1} | ${escapeMarkdownCell(wp.label)} | ${fmtSafe(wp.timeSec, 2)}s | ${fmtSafe(wp.distance, 2)} | ${fmtSafe(wp.yawDeg, 1)}° / ${fmtSafe(wp.pitchDeg, 1)}° | ${fmtSafe(wp.fovDeg, 1)}° | ${escapeMarkdownCell(wp.easing)} | ${escapeMarkdownCell(wp.memo || "—")} |`,
      );
    });
  }

  lines.push(
    "",
    "## AOV レンダーパス検品設定・結果",
    "| 項目 | 判定 | 詳細 |",
    "| --- | --- | --- |",
    `| 比較パス | — | ${escapeMarkdownCell(getAovPassSpec(state.aov.comparePass).label)} vs ${escapeMarkdownCell(getAovPassSpec(state.aov.activePass).label)} (${fmtSafe(state.aov.splitPercent, 0)}%) |`,
  );
  for (const c of report.checks) {
    lines.push(`| ${escapeMarkdownCell(c.label)} | ${c.level} | ${escapeMarkdownCell(c.detail)} |`);
  }
  return lines.join("\n");
}
