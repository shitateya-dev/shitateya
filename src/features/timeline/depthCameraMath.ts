/**
 * 多層撮影（2.5D カメラ・多層視差・ピント移動）の純粋ドメイン数式モジュール。
 *
 * Rust 正本（`crates/shitateya-core/src/features/timeline/domain/depth_camera.rs`）と
 * 同一の座標系（右手系 `+X` 右・`+Y` 上・`+Z` 手前）、透視投影、錯乱円 `computeDepthCocPx`、
 * およびキーフレーム補間規則を共有し、確認画面・モーダルプレビュー・Rust 書き出しの整合を保つ。
 */

export type DepthFocusMode = "manual" | "follow_target" | "follow_clip";

export type DepthEasingKind =
  | "linear"
  | "ease_in"
  | "ease_out"
  | "ease_in_out"
  | "hold"
  | {
      cubic_bezier: {
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      };
    };

export interface DepthCameraKeyframe {
  timeMs: number;
  position: [number, number, number];
  target: [number, number, number];
  fovYDeg: number;
  rollDeg: number;
  easing: DepthEasingKind;
}

export interface DepthFocusKeyframe {
  timeMs: number;
  focusDistance: number;
  focusRange: number;
  blurRadius: number;
  focusTargetClipId?: string | null;
  easing: DepthEasingKind;
}

export interface DepthCameraConfig {
  enabled: boolean;
  cameraPosition: [number, number, number];
  cameraTarget: [number, number, number];
  cameraFovYDeg: number;
  cameraRollDeg: number;
  dofEnabled: boolean;
  dofFocusDistance: number;
  dofFocusRange: number;
  dofBlurRadius: number;
  dofFocusMode: DepthFocusMode;
  dofFocusTargetClipId: string | null;
  cameraKeyframes: DepthCameraKeyframe[];
  focusKeyframes: DepthFocusKeyframe[];
}

export interface ClipDepthPlaneConfig {
  enabled: boolean;
  depthZ: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  rotationXDeg: number;
  rotationYDeg: number;
  rotationZDeg: number;
  autoScaleForDepth: boolean;
}

export interface EvaluatedDepthCameraPose {
  position: [number, number, number];
  target: [number, number, number];
  fovYDeg: number;
  rollDeg: number;
}

export interface EvaluatedDepthCamera extends EvaluatedDepthCameraPose {
  dofEnabled: boolean;
  focusDistance: number;
  focusRange: number;
  blurRadius: number;
}

export interface DepthCameraBasis {
  position: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  forward: [number, number, number];
  tanHalfFovY: number;
  aspect: number;
}

export interface ProjectedPlaneScreenRect {
  clipId: string;
  centerX: number;
  centerY: number;
  widthPx: number;
  heightPx: number;
  linearDepth: number;
  cocPx: number;
  blurSigmaPx: number;
  visible: boolean;
}

export const DEFAULT_DEPTH_CAMERA_Z = 5.0;
export const DEFAULT_DEPTH_CAMERA_FOV_Y_DEG = 45.0;
export const DEPTH_CAMERA_NEAR = 0.1;
export const DEPTH_CAMERA_FAR = 500.0;

export const DEPTH_PLANE_ROLE_PRESETS = [
  {
    id: "foreground",
    label: "前景（手前）",
    description: "カメラに近い手前の花や枠など。横移動で最も大きく動き、人物の前で自然にボケます。",
    depthZ: 1.6,
  },
  {
    id: "subject",
    label: "人物・主役（基準）",
    description: "視線の中心となる基準面。ピント追従の主対象として使います。",
    depthZ: 0.0,
  },
  {
    id: "background",
    label: "背景・遠景（奥）",
    description: "遠くの建物や風景。横移動での動きが小さく、ピント移動先として奥行きを生みます。",
    depthZ: -3.0,
  },
] as const;

export type DepthPlaneRolePresetId = (typeof DEPTH_PLANE_ROLE_PRESETS)[number]["id"];

export function createDefaultDepthCameraConfig(): DepthCameraConfig {
  return {
    enabled: false,
    cameraPosition: [0, 0, DEFAULT_DEPTH_CAMERA_Z],
    cameraTarget: [0, 0, 0],
    cameraFovYDeg: DEFAULT_DEPTH_CAMERA_FOV_Y_DEG,
    cameraRollDeg: 0,
    dofEnabled: true,
    dofFocusDistance: DEFAULT_DEPTH_CAMERA_Z,
    dofFocusRange: 0.8,
    dofBlurRadius: 8.0,
    dofFocusMode: "follow_clip",
    dofFocusTargetClipId: null,
    cameraKeyframes: [],
    focusKeyframes: [],
  };
}

export function createDefaultClipDepthPlaneConfig(depthZ = 0): ClipDepthPlaneConfig {
  return {
    enabled: true,
    depthZ: clampNumber(depthZ, -50, 50),
    offsetX: 0,
    offsetY: 0,
    scale: 1,
    rotationXDeg: 0,
    rotationYDeg: 0,
    rotationZDeg: 0,
    autoScaleForDepth: true,
  };
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function vec3Sub(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vec3Add(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vec3Scale(v: [number, number, number], s: number): [number, number, number] {
  return [v[0] * s, v[1] * s, v[2] * s];
}

function vec3Dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vec3Cross(
  a: [number, number, number],
  b: [number, number, number],
): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function vec3Length(v: [number, number, number]): number {
  return Math.sqrt(vec3Dot(v, v));
}

function vec3NormalizeOr(
  v: [number, number, number],
  fallback: [number, number, number],
): [number, number, number] {
  const len = vec3Length(v);
  if (len > 1e-10 && Number.isFinite(len)) {
    return vec3Scale(v, 1 / len);
  }
  return fallback;
}

function lerpVec3(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function applyDepthEasing(easing: DepthEasingKind, u: number): number {
  const t = clampNumber(u, 0, 1);
  if (easing === "hold") return 0;
  if (easing === "linear") return t;
  if (easing === "ease_in") return t * t;
  if (easing === "ease_out") return 1 - (1 - t) * (1 - t);
  if (easing === "ease_in_out") {
    return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  }
  const { x1, y1, x2, y2 } = easing.cubic_bezier;
  const cx1 = clampNumber(x1, 0, 1);
  const cx2 = clampNumber(x2, 0, 1);
  let lo = 0;
  let hi = 1;
  let mid = t;
  for (let i = 0; i < 16; i += 1) {
    mid = 0.5 * (lo + hi);
    const inv = 1 - mid;
    const x = 3 * inv * inv * mid * cx1 + 3 * inv * mid * mid * cx2 + mid * mid * mid;
    if (x < t) lo = mid;
    else hi = mid;
  }
  const inv = 1 - mid;
  return 3 * inv * inv * mid * y1 + 3 * inv * mid * mid * y2 + mid * mid * mid;
}

export function evaluateDepthCameraPoseAtMs(
  spec: DepthCameraConfig,
  timeMs: number,
): EvaluatedDepthCameraPose {
  if (spec.cameraKeyframes.length === 0) {
    return {
      position: [...spec.cameraPosition],
      target: [...spec.cameraTarget],
      fovYDeg: spec.cameraFovYDeg,
      rollDeg: spec.cameraRollDeg,
    };
  }
  const sorted = [...spec.cameraKeyframes].sort((a, b) => a.timeMs - b.timeMs);
  const t = Math.max(0, timeMs);
  if (t <= sorted[0].timeMs) {
    const first = sorted[0];
    return {
      position: [...first.position],
      target: [...first.target],
      fovYDeg: first.fovYDeg,
      rollDeg: first.rollDeg,
    };
  }
  const last = sorted[sorted.length - 1];
  if (t >= last.timeMs) {
    return {
      position: [...last.position],
      target: [...last.target],
      fovYDeg: last.fovYDeg,
      rollDeg: last.rollDeg,
    };
  }
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (t >= a.timeMs && t < b.timeMs) {
      const span = b.timeMs - a.timeMs;
      if (span <= 1e-9) {
        return {
          position: [...b.position],
          target: [...b.target],
          fovYDeg: b.fovYDeg,
          rollDeg: b.rollDeg,
        };
      }
      if (a.easing === "hold") {
        return {
          position: [...a.position],
          target: [...a.target],
          fovYDeg: a.fovYDeg,
          rollDeg: a.rollDeg,
        };
      }
      const u = (t - a.timeMs) / span;
      const easing = b.easing !== "linear" && b.easing !== "hold" ? b.easing : a.easing;
      const eased = applyDepthEasing(easing, u);
      return {
        position: lerpVec3(a.position, b.position, eased),
        target: lerpVec3(a.target, b.target, eased),
        fovYDeg: a.fovYDeg + (b.fovYDeg - a.fovYDeg) * eased,
        rollDeg: a.rollDeg + (b.rollDeg - a.rollDeg) * eased,
      };
    }
  }
  return {
    position: [...last.position],
    target: [...last.target],
    fovYDeg: last.fovYDeg,
    rollDeg: last.rollDeg,
  };
}

export function buildDepthCameraBasis(
  pose: EvaluatedDepthCameraPose,
  width: number,
  height: number,
): DepthCameraBasis {
  const forward = vec3NormalizeOr(vec3Sub(pose.target, pose.position), [0, 0, -1]);
  const worldUp: [number, number, number] = Math.abs(forward[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0];
  const baseRight = vec3NormalizeOr(vec3Cross(forward, worldUp), [1, 0, 0]);
  const baseUp = vec3NormalizeOr(vec3Cross(baseRight, forward), [0, 1, 0]);
  const rollRad = (pose.rollDeg * Math.PI) / 180;
  const sinR = Math.sin(rollRad);
  const cosR = Math.cos(rollRad);
  const right = vec3Add(vec3Scale(baseRight, cosR), vec3Scale(baseUp, sinR));
  const up = vec3Add(vec3Scale(baseRight, -sinR), vec3Scale(baseUp, cosR));
  const fov = clampNumber(pose.fovYDeg, 1, 175);
  const tanHalfFovY = Math.max(1e-5, Math.tan(((fov * Math.PI) / 180) * 0.5));
  const aspect = Math.max(1, width) / Math.max(1, height);
  return {
    position: pose.position,
    right,
    up,
    forward,
    tanHalfFovY,
    aspect,
  };
}

export function computePlaneWorldCenter(
  plane: ClipDepthPlaneConfig,
  width: number,
  height: number,
): [number, number, number] {
  const aspect = Math.max(1, width) / Math.max(1, height);
  const refTan = Math.tan(((DEFAULT_DEPTH_CAMERA_FOV_Y_DEG * Math.PI) / 180) * 0.5);
  const refHalfH = DEFAULT_DEPTH_CAMERA_Z * refTan;
  const worldUnitH = refHalfH * 2;
  return [
    plane.offsetX * worldUnitH * aspect * 0.5,
    plane.offsetY * worldUnitH * 0.5,
    plane.depthZ,
  ];
}

export function computePlaneDepthsAtPose(
  pose: EvaluatedDepthCameraPose,
  planes: Record<string, ClipDepthPlaneConfig>,
  width: number,
  height: number,
): Record<string, number> {
  const basis = buildDepthCameraBasis(pose, width, height);
  const depths: Record<string, number> = {};
  for (const [clipId, spec] of Object.entries(planes)) {
    if (!spec.enabled) continue;
    const center = computePlaneWorldCenter(spec, width, height);
    const d = vec3Dot(vec3Sub(center, basis.position), basis.forward);
    if (Number.isFinite(d) && d > DEPTH_CAMERA_NEAR) {
      depths[clipId] = d;
    }
  }
  return depths;
}

export function evaluateDepthCameraAtMs(
  spec: DepthCameraConfig,
  timeMs: number,
  planes: Record<string, ClipDepthPlaneConfig>,
  width: number,
  height: number,
): EvaluatedDepthCamera {
  const pose = evaluateDepthCameraPoseAtMs(spec, timeMs);
  const planeDepths = computePlaneDepthsAtPose(pose, planes, width, height);
  const targetDist = clampNumber(vec3Length(vec3Sub(pose.target, pose.position)), 0.1, 500);

  const resolveKfFocus = (kf: DepthFocusKeyframe): number => {
    if (kf.focusTargetClipId && Number.isFinite(planeDepths[kf.focusTargetClipId])) {
      return clampNumber(planeDepths[kf.focusTargetClipId], 0.1, 500);
    }
    return clampNumber(kf.focusDistance, 0.1, 500);
  };

  let focusDistance = clampNumber(spec.dofFocusDistance, 0.1, 500);
  let focusRange = clampNumber(spec.dofFocusRange, 0.05, 200);
  let blurRadius = clampNumber(spec.dofBlurRadius, 0, 24);

  if (spec.focusKeyframes.length > 0) {
    const sorted = [...spec.focusKeyframes].sort((a, b) => a.timeMs - b.timeMs);
    const t = Math.max(0, timeMs);
    if (t <= sorted[0].timeMs) {
      focusDistance = resolveKfFocus(sorted[0]);
      focusRange = clampNumber(sorted[0].focusRange, 0.05, 200);
      blurRadius = clampNumber(sorted[0].blurRadius, 0, 24);
    } else if (t >= sorted[sorted.length - 1].timeMs) {
      const last = sorted[sorted.length - 1];
      focusDistance = resolveKfFocus(last);
      focusRange = clampNumber(last.focusRange, 0.05, 200);
      blurRadius = clampNumber(last.blurRadius, 0, 24);
    } else {
      for (let i = 0; i < sorted.length - 1; i += 1) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (t >= a.timeMs && t < b.timeMs) {
          const span = b.timeMs - a.timeMs;
          if (span <= 1e-9) {
            focusDistance = resolveKfFocus(b);
            focusRange = clampNumber(b.focusRange, 0.05, 200);
            blurRadius = clampNumber(b.blurRadius, 0, 24);
          } else if (a.easing === "hold") {
            focusDistance = resolveKfFocus(a);
            focusRange = clampNumber(a.focusRange, 0.05, 200);
            blurRadius = clampNumber(a.blurRadius, 0, 24);
          } else {
            const u = (t - a.timeMs) / span;
            const easing = b.easing !== "linear" && b.easing !== "hold" ? b.easing : a.easing;
            const eased = applyDepthEasing(easing, u);
            const fa = resolveKfFocus(a);
            const fb = resolveKfFocus(b);
            focusDistance = clampNumber(fa + (fb - fa) * eased, 0.1, 500);
            focusRange = clampNumber(
              a.focusRange + (b.focusRange - a.focusRange) * eased,
              0.05,
              200,
            );
            blurRadius = clampNumber(a.blurRadius + (b.blurRadius - a.blurRadius) * eased, 0, 24);
          }
          break;
        }
      }
    }
  } else if (spec.dofFocusMode === "follow_target") {
    focusDistance = targetDist;
  } else if (
    spec.dofFocusMode === "follow_clip" &&
    spec.dofFocusTargetClipId &&
    Number.isFinite(planeDepths[spec.dofFocusTargetClipId])
  ) {
    focusDistance = clampNumber(planeDepths[spec.dofFocusTargetClipId], 0.1, 500);
  }

  return {
    ...pose,
    dofEnabled: spec.dofEnabled,
    focusDistance,
    focusRange,
    blurRadius,
  };
}

/**
 * Rust `compute_depth_coc_px` / `scene3d::domain::dof::compute_coc_px` と同一の数式。
 */
export function computeDepthCocPx(
  linearDepth: number,
  focusDistance: number,
  focusRange: number,
  blurRadius: number,
): number {
  if (!Number.isFinite(linearDepth) || blurRadius <= 0.01) return 0;
  const halfRange = Math.max(0.025, focusRange * 0.5);
  const dist = Math.abs(linearDepth - focusDistance);
  if (dist <= halfRange) return 0;
  const excess = dist - halfRange;
  const scale = Math.max(0.25, focusRange);
  const t = clampNumber(excess / (scale + 0.35 * excess), 0, 1);
  return t * blurRadius;
}

/**
 * 1 枚の 2.5D 奥行き面を画面座標系へ投影し、確認再生キャンバス上の配置矩形とボケ量を返す。
 */
export function projectDepthPlaneToScreen(
  clipId: string,
  plane: ClipDepthPlaneConfig,
  evaluatedCamera: EvaluatedDepthCamera,
  width: number,
  height: number,
  previewScale = 1,
): ProjectedPlaneScreenRect {
  const basis = buildDepthCameraBasis(evaluatedCamera, width, height);
  const center = computePlaneWorldCenter(plane, width, height);
  const rel = vec3Sub(center, basis.position);
  const linearDepth = vec3Dot(rel, basis.forward);

  if (!Number.isFinite(linearDepth) || linearDepth <= DEPTH_CAMERA_NEAR) {
    return {
      clipId,
      centerX: width * 0.5,
      centerY: height * 0.5,
      widthPx: 0,
      heightPx: 0,
      linearDepth,
      cocPx: 0,
      blurSigmaPx: 0,
      visible: false,
    };
  }

  const xCam = vec3Dot(rel, basis.right);
  const yCam = vec3Dot(rel, basis.up);
  const ndcX = xCam / (linearDepth * basis.tanHalfFovY * basis.aspect);
  const ndcY = yCam / (linearDepth * basis.tanHalfFovY);
  const centerX = (ndcX * 0.5 + 0.5) * width;
  const centerY = (0.5 - ndcY * 0.5) * height;

  const refTan = Math.tan(((DEFAULT_DEPTH_CAMERA_FOV_Y_DEG * Math.PI) / 180) * 0.5);
  const refHalfH = DEFAULT_DEPTH_CAMERA_Z * refTan;
  const depthComp = plane.autoScaleForDepth
    ? Math.max(0.25, DEFAULT_DEPTH_CAMERA_Z - plane.depthZ) / DEFAULT_DEPTH_CAMERA_Z
    : 1;
  const halfHWorld = refHalfH * depthComp * clampNumber(plane.scale, 0.05, 20);
  const halfWWorld = halfHWorld * basis.aspect;

  const heightPx = ((halfHWorld * 2) / (linearDepth * basis.tanHalfFovY * 2)) * height;
  const widthPx = ((halfWWorld * 2) / (linearDepth * basis.tanHalfFovY * basis.aspect * 2)) * width;

  const cocPx = evaluatedCamera.dofEnabled
    ? computeDepthCocPx(
        linearDepth,
        evaluatedCamera.focusDistance,
        evaluatedCamera.focusRange,
        evaluatedCamera.blurRadius * Math.max(1e-3, previewScale),
      )
    : 0;

  return {
    clipId,
    centerX,
    centerY,
    widthPx: Math.max(0, widthPx),
    heightPx: Math.max(0, heightPx),
    linearDepth,
    cocPx,
    blurSigmaPx: cocPx * 0.5,
    visible: widthPx > 0.5 && heightPx > 0.5,
  };
}

/**
 * よく使う 2 種の撮影プリセット（横移動視差 / 人物寄り→遠景ピント移動）を生成する。
 */
export function buildLateralParallaxPreset(
  durationMs: number,
  subjectClipId: string | null,
): Pick<
  DepthCameraConfig,
  "cameraKeyframes" | "focusKeyframes" | "dofEnabled" | "dofFocusMode" | "dofFocusTargetClipId"
> {
  const safeDur = Math.max(1000, Math.round(durationMs));
  return {
    dofEnabled: true,
    dofFocusMode: subjectClipId ? "follow_clip" : "manual",
    dofFocusTargetClipId: subjectClipId,
    cameraKeyframes: [
      {
        timeMs: 0,
        position: [-0.75, 0, 5.0],
        target: [-0.75, 0, 0],
        fovYDeg: 45,
        rollDeg: 0,
        easing: "ease_in_out",
      },
      {
        timeMs: safeDur,
        position: [0.75, 0, 5.0],
        target: [0.75, 0, 0],
        fovYDeg: 45,
        rollDeg: 0,
        easing: "ease_in_out",
      },
    ],
    focusKeyframes: [
      {
        timeMs: 0,
        focusDistance: 5.0,
        focusRange: 0.75,
        blurRadius: 8.0,
        focusTargetClipId: subjectClipId,
        easing: "linear",
      },
      {
        timeMs: safeDur,
        focusDistance: 5.0,
        focusRange: 0.75,
        blurRadius: 8.0,
        focusTargetClipId: subjectClipId,
        easing: "linear",
      },
    ],
  };
}

export function buildDollyRackFocusPreset(
  durationMs: number,
  subjectClipId: string | null,
  backgroundClipId: string | null,
): Pick<
  DepthCameraConfig,
  "cameraKeyframes" | "focusKeyframes" | "dofEnabled" | "dofFocusMode" | "dofFocusTargetClipId"
> {
  const safeDur = Math.max(1200, Math.round(durationMs));
  const midMs = Math.round(safeDur * 0.55);
  return {
    dofEnabled: true,
    dofFocusMode: subjectClipId ? "follow_clip" : "manual",
    dofFocusTargetClipId: subjectClipId,
    cameraKeyframes: [
      {
        timeMs: 0,
        position: [0, 0, 5.2],
        target: [0, 0, 0],
        fovYDeg: 45,
        rollDeg: 0,
        easing: "ease_in_out",
      },
      {
        timeMs: midMs,
        position: [0, 0, 3.6],
        target: [0, 0, 0],
        fovYDeg: 45,
        rollDeg: 0,
        easing: "ease_in_out",
      },
      {
        timeMs: safeDur,
        position: [0, 0, 3.6],
        target: [0, 0, 0],
        fovYDeg: 45,
        rollDeg: 0,
        easing: "linear",
      },
    ],
    focusKeyframes: [
      {
        timeMs: 0,
        focusDistance: 5.2,
        focusRange: 0.65,
        blurRadius: 9.0,
        focusTargetClipId: subjectClipId,
        easing: "linear",
      },
      {
        timeMs: midMs,
        focusDistance: 3.6,
        focusRange: 0.65,
        blurRadius: 9.0,
        focusTargetClipId: subjectClipId,
        easing: "ease_in_out",
      },
      {
        timeMs: safeDur,
        focusDistance: 6.6,
        focusRange: 0.65,
        blurRadius: 9.0,
        focusTargetClipId: backgroundClipId,
        easing: "ease_in_out",
      },
    ],
  };
}

export function formatDepthRoleLabel(depthZ: number): string {
  if (depthZ > 0.4) return "前景";
  if (depthZ < -0.4) return "背景";
  return "人物・中景";
}
