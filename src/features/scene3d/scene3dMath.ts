/**
 * 3D 空間合成・カメラ投影・キーフレーム補間・メッシュ読み込み・ライティング計算の純粋モジュール。
 * UI や I/O へ依存せず、決定論的に 3D シーン計算を行う。
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Vec4 {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** 列優先（column-major）の 4x4 同次変換行列 */
export type Mat4 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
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

export interface Transform3D {
  position: Vec3;
  rotationDeg: Vec3;
  scale: Vec3;
}

export interface Camera3D {
  target: Vec3;
  distance: number;
  yawDeg: number;
  pitchDeg: number;
  fovDeg: number;
  near: number;
  far: number;
}

export type EasingKind = "linear" | "ease_in_out" | "ease_in" | "ease_out";

export interface ObjectKeyframe3D {
  timeMs: number;
  transform: Transform3D;
  easing: EasingKind;
}

export interface CameraKeyframe3D {
  timeMs: number;
  target: Vec3;
  distance: number;
  yawDeg: number;
  pitchDeg: number;
  fovDeg: number;
  easing: EasingKind;
  /** true の場合、次のキーフレーム到達時刻の直前までこのカメラ姿勢を保持し瞬時カット切替を行う */
  hold?: boolean;
}

export type MeshTriangle = readonly [number, number, number];

export interface Mesh3D {
  name: string;
  vertices: Vec3[];
  triangles: MeshTriangle[];
  hasNormals?: boolean;
  hasUvs?: boolean;
}

export type PrimitiveKind = "cube" | "sphere" | "plane" | "cylinder" | "text3d";

export interface Text3DOptions {
  text: string;
  depth: number;
  height: number;
  letterSpacing: number;
}

export interface Material3D {
  baseColorHex: string;
  metallic: number;
  roughness: number;
  opacity: number;
  emissiveHex: string;
  emissiveIntensity: number;
  wireframe: boolean;
  doubleSided: boolean;
}

export interface AmbientLight3D {
  colorHex: string;
  intensity: number;
}

export interface DirectionalLight3D {
  enabled: boolean;
  direction: Vec3;
  colorHex: string;
  intensity: number;
}

export interface PointLight3D {
  enabled: boolean;
  position: Vec3;
  colorHex: string;
  intensity: number;
  range: number;
}

export interface LightingRig3D {
  ambient: AmbientLight3D;
  directional: DirectionalLight3D;
  point: PointLight3D;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface ShadedColorResult {
  r: number;
  g: number;
  b: number;
  luminance: number;
}

export interface ProjectedPoint {
  ndcX: number;
  ndcY: number;
  ndcZ: number;
  clipW: number;
  visible: boolean;
}

const DEG_TO_RAD = Math.PI / 180;
const EPSILON = 1e-6;

export const DEFAULT_TRANSFORM_3D: Transform3D = {
  position: { x: 0, y: 0, z: 0 },
  rotationDeg: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
};

export const DEFAULT_CAMERA_3D: Camera3D = {
  target: { x: 0, y: 0.65, z: 0 },
  distance: 7.6,
  yawDeg: 22,
  pitchDeg: 16,
  fovDeg: 45,
  near: 0.1,
  far: 200,
};

export const DEFAULT_MATERIAL_3D: Material3D = {
  baseColorHex: "#5d93f5",
  metallic: 0.25,
  roughness: 0.38,
  opacity: 1,
  emissiveHex: "#000000",
  emissiveIntensity: 0,
  wireframe: false,
  doubleSided: false,
};

export const DEFAULT_LIGHTING_RIG_3D: LightingRig3D = {
  ambient: {
    colorHex: "#b8c6e0",
    intensity: 0.34,
  },
  directional: {
    enabled: true,
    direction: { x: 0.65, y: 1.0, z: 0.72 },
    colorHex: "#fff7ea",
    intensity: 1.15,
  },
  point: {
    enabled: true,
    position: { x: -3.2, y: 2.6, z: 2.8 },
    colorHex: "#7bb2ff",
    intensity: 0.75,
    range: 14,
  },
};

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function lerpNumber(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function vec3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

export function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

export function cloneTransform3D(t: Transform3D): Transform3D {
  return {
    position: cloneVec3(t.position),
    rotationDeg: cloneVec3(t.rotationDeg),
    scale: cloneVec3(t.scale),
  };
}

export function addVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subVec3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scaleVec3(v: Vec3, scalar: number): Vec3 {
  return { x: v.x * scalar, y: v.y * scalar, z: v.z * scalar };
}

export function dotVec3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function lengthVec3(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function distanceVec3(a: Vec3, b: Vec3): number {
  return lengthVec3(subVec3(a, b));
}

export function normalizeVec3(v: Vec3): Vec3 {
  const len = lengthVec3(v);
  if (len <= EPSILON) {
    return { x: 0, y: 1, z: 0 };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: lerpNumber(a.x, b.x, t),
    y: lerpNumber(a.y, b.y, t),
    z: lerpNumber(a.z, b.z, t),
  };
}

export function mat4Identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col += 1) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out as unknown as Mat4;
}

export function mat4Translate(v: Vec3): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v.x, v.y, v.z, 1];
}

export function mat4Scale(v: Vec3): Mat4 {
  return [v.x, 0, 0, 0, 0, v.y, 0, 0, 0, 0, v.z, 0, 0, 0, 0, 1];
}

export function mat4RotateX(deg: number): Mat4 {
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}

export function mat4RotateY(deg: number): Mat4 {
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
}

export function mat4RotateZ(deg: number): Mat4 {
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

export function mat4FromTransform(transform: Transform3D): Mat4 {
  const t = mat4Translate(transform.position);
  const rz = mat4RotateZ(transform.rotationDeg.z);
  const ry = mat4RotateY(transform.rotationDeg.y);
  const rx = mat4RotateX(transform.rotationDeg.x);
  const s = mat4Scale(transform.scale);
  return mat4Multiply(t, mat4Multiply(rz, mat4Multiply(ry, mat4Multiply(rx, s))));
}

export function mat4LookAt(eye: Vec3, target: Vec3, up: Vec3): Mat4 {
  const zAxis = normalizeVec3(subVec3(eye, target));
  const rawX = crossVec3(up, zAxis);
  const xAxis = lengthVec3(rawX) <= EPSILON ? { x: 1, y: 0, z: 0 } : normalizeVec3(rawX);
  const yAxis = crossVec3(zAxis, xAxis);

  return [
    xAxis.x,
    yAxis.x,
    zAxis.x,
    0,
    xAxis.y,
    yAxis.y,
    zAxis.y,
    0,
    xAxis.z,
    yAxis.z,
    zAxis.z,
    0,
    -dotVec3(xAxis, eye),
    -dotVec3(yAxis, eye),
    -dotVec3(zAxis, eye),
    1,
  ];
}

export function mat4Perspective(fovDeg: number, aspect: number, near: number, far: number): Mat4 {
  const safeFov = clampNumber(fovDeg, 10, 140);
  const safeAspect = Math.max(0.05, Number.isFinite(aspect) ? aspect : 16 / 9);
  const safeNear = Math.max(0.01, near);
  const safeFar = Math.max(safeNear + 1, far);
  const f = 1 / Math.tan((safeFov * DEG_TO_RAD) / 2);
  const nf = 1 / (safeNear - safeFar);

  return [
    f / safeAspect,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    (safeFar + safeNear) * nf,
    -1,
    0,
    0,
    2 * safeFar * safeNear * nf,
    0,
  ];
}

export function mat4TransformPoint(m: Mat4, v: Vec3): Vec3 {
  const x = m[0] * v.x + m[4] * v.y + m[8] * v.z + m[12];
  const y = m[1] * v.x + m[5] * v.y + m[9] * v.z + m[13];
  const z = m[2] * v.x + m[6] * v.y + m[10] * v.z + m[14];
  const w = m[3] * v.x + m[7] * v.y + m[11] * v.z + m[15];
  if (Math.abs(w) > EPSILON && Math.abs(w - 1) > EPSILON) {
    return { x: x / w, y: y / w, z: z / w };
  }
  return { x, y, z };
}

export function mat4ProjectPoint(m: Mat4, v: Vec3): ProjectedPoint {
  const x = m[0] * v.x + m[4] * v.y + m[8] * v.z + m[12];
  const y = m[1] * v.x + m[5] * v.y + m[9] * v.z + m[13];
  const z = m[2] * v.x + m[6] * v.y + m[10] * v.z + m[14];
  const w = m[3] * v.x + m[7] * v.y + m[11] * v.z + m[15];

  if (w <= 0.02) {
    return { ndcX: 0, ndcY: 0, ndcZ: 2, clipW: w, visible: false };
  }
  const ndcX = x / w;
  const ndcY = y / w;
  const ndcZ = z / w;
  return {
    ndcX,
    ndcY,
    ndcZ,
    clipW: w,
    visible: ndcZ >= -1.2 && ndcZ <= 1.2,
  };
}

export function computeCameraEye(camera: Camera3D): Vec3 {
  const yawRad = camera.yawDeg * DEG_TO_RAD;
  const pitchRad = clampNumber(camera.pitchDeg, -85, 85) * DEG_TO_RAD;
  const dist = clampNumber(camera.distance, 0.5, 100);
  const cosPitch = Math.cos(pitchRad);

  return {
    x: camera.target.x + dist * cosPitch * Math.sin(yawRad),
    y: camera.target.y + dist * Math.sin(pitchRad),
    z: camera.target.z + dist * cosPitch * Math.cos(yawRad),
  };
}

export function computeCameraBasis(camera: Camera3D): {
  eye: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
} {
  const eye = computeCameraEye(camera);
  const forward = normalizeVec3(subVec3(camera.target, eye));
  const worldUp = { x: 0, y: 1, z: 0 };
  const rawRight = crossVec3(forward, worldUp);
  const right = lengthVec3(rawRight) <= EPSILON ? { x: 1, y: 0, z: 0 } : normalizeVec3(rawRight);
  const up = normalizeVec3(crossVec3(right, forward));
  return { eye, forward, right, up };
}

export function orbitCamera(
  camera: Camera3D,
  deltaYawDeg: number,
  deltaPitchDeg: number,
): Camera3D {
  const nextYaw = ((camera.yawDeg + deltaYawDeg + 540) % 360) - 180;
  const nextPitch = clampNumber(camera.pitchDeg + deltaPitchDeg, -85, 85);
  return {
    ...camera,
    target: cloneVec3(camera.target),
    yawDeg: Number(nextYaw.toFixed(3)),
    pitchDeg: Number(nextPitch.toFixed(3)),
  };
}

export function panCamera(camera: Camera3D, deltaRight: number, deltaUp: number): Camera3D {
  const { right, up } = computeCameraBasis(camera);
  const scale = Math.max(0.25, camera.distance * 0.0022);
  const shift = addVec3(scaleVec3(right, deltaRight * scale), scaleVec3(up, deltaUp * scale));
  return {
    ...camera,
    target: addVec3(camera.target, shift),
  };
}

export function zoomCamera(camera: Camera3D, deltaFactor: number): Camera3D {
  const clampedFactor = clampNumber(deltaFactor, -0.8, 2.0);
  const nextDistance = clampNumber(camera.distance * (1 + clampedFactor), 0.5, 100);
  return {
    ...camera,
    target: cloneVec3(camera.target),
    distance: Number(nextDistance.toFixed(3)),
  };
}

export function buildViewMatrix(camera: Camera3D): Mat4 {
  const eye = computeCameraEye(camera);
  return mat4LookAt(eye, camera.target, { x: 0, y: 1, z: 0 });
}

export function buildProjectionMatrix(camera: Camera3D, aspect: number): Mat4 {
  return mat4Perspective(camera.fovDeg, aspect, camera.near, camera.far);
}

export function applyEasing(t: number, easing: EasingKind): number {
  const u = clampNumber(t, 0, 1);
  if (easing === "ease_in") {
    return u * u;
  }
  if (easing === "ease_out") {
    return 1 - (1 - u) * (1 - u);
  }
  if (easing === "ease_in_out") {
    return u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
  }
  return u;
}

export function upsertObjectKeyframe(
  keyframes: readonly ObjectKeyframe3D[],
  entry: ObjectKeyframe3D,
): ObjectKeyframe3D[] {
  const normalizedTime = Math.max(0, Math.round(entry.timeMs));
  const filtered = keyframes.filter((item) => Math.abs(item.timeMs - normalizedTime) > 15);
  return [
    ...filtered,
    {
      timeMs: normalizedTime,
      transform: cloneTransform3D(entry.transform),
      easing: entry.easing,
    },
  ].sort((a, b) => a.timeMs - b.timeMs);
}

export function removeObjectKeyframe(
  keyframes: readonly ObjectKeyframe3D[],
  timeMs: number,
): ObjectKeyframe3D[] {
  return keyframes.filter((item) => Math.abs(item.timeMs - timeMs) > 15);
}

export function upsertCameraKeyframe(
  keyframes: readonly CameraKeyframe3D[],
  entry: CameraKeyframe3D,
): CameraKeyframe3D[] {
  const normalizedTime = Math.max(0, Math.round(entry.timeMs));
  const filtered = keyframes.filter((item) => Math.abs(item.timeMs - normalizedTime) > 15);
  return [
    ...filtered,
    {
      timeMs: normalizedTime,
      target: cloneVec3(entry.target),
      distance: clampNumber(entry.distance, 0.5, 100),
      yawDeg: entry.yawDeg,
      pitchDeg: clampNumber(entry.pitchDeg, -85, 85),
      fovDeg: clampNumber(entry.fovDeg, 15, 110),
      easing: entry.easing,
      hold: Boolean(entry.hold),
    },
  ].sort((a, b) => a.timeMs - b.timeMs);
}

export function removeCameraKeyframe(
  keyframes: readonly CameraKeyframe3D[],
  timeMs: number,
): CameraKeyframe3D[] {
  return keyframes.filter((item) => Math.abs(item.timeMs - timeMs) > 15);
}

export function evaluateObjectTransformAtTime(
  baseTransform: Transform3D,
  keyframes: readonly ObjectKeyframe3D[],
  timeMs: number,
): Transform3D {
  if (keyframes.length === 0) {
    return cloneTransform3D(baseTransform);
  }
  const sorted = [...keyframes].sort((a, b) => a.timeMs - b.timeMs);
  if (timeMs <= sorted[0].timeMs) {
    return cloneTransform3D(sorted[0].transform);
  }
  const last = sorted[sorted.length - 1];
  if (timeMs >= last.timeMs) {
    return cloneTransform3D(last.transform);
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (timeMs >= start.timeMs && timeMs <= end.timeMs) {
      const span = Math.max(1, end.timeMs - start.timeMs);
      const t = applyEasing((timeMs - start.timeMs) / span, start.easing);
      return {
        position: lerpVec3(start.transform.position, end.transform.position, t),
        rotationDeg: lerpVec3(start.transform.rotationDeg, end.transform.rotationDeg, t),
        scale: lerpVec3(start.transform.scale, end.transform.scale, t),
      };
    }
  }
  return cloneTransform3D(baseTransform);
}

export function evaluateCameraAtTime(
  baseCamera: Camera3D,
  keyframes: readonly CameraKeyframe3D[],
  timeMs: number,
): Camera3D {
  if (keyframes.length === 0) {
    return { ...baseCamera, target: cloneVec3(baseCamera.target) };
  }
  const sorted = [...keyframes].sort((a, b) => a.timeMs - b.timeMs);
  if (timeMs <= sorted[0].timeMs) {
    const first = sorted[0];
    return {
      ...baseCamera,
      target: cloneVec3(first.target),
      distance: first.distance,
      yawDeg: first.yawDeg,
      pitchDeg: first.pitchDeg,
      fovDeg: first.fovDeg,
    };
  }
  const last = sorted[sorted.length - 1];
  if (timeMs >= last.timeMs) {
    return {
      ...baseCamera,
      target: cloneVec3(last.target),
      distance: last.distance,
      yawDeg: last.yawDeg,
      pitchDeg: last.pitchDeg,
      fovDeg: last.fovDeg,
    };
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (timeMs >= start.timeMs && timeMs < end.timeMs) {
      if (start.hold) {
        return {
          ...baseCamera,
          target: cloneVec3(start.target),
          distance: start.distance,
          yawDeg: start.yawDeg,
          pitchDeg: start.pitchDeg,
          fovDeg: start.fovDeg,
        };
      }
      const span = Math.max(1, end.timeMs - start.timeMs);
      const t = applyEasing((timeMs - start.timeMs) / span, start.easing);
      return {
        ...baseCamera,
        target: lerpVec3(start.target, end.target, t),
        distance: lerpNumber(start.distance, end.distance, t),
        yawDeg: lerpNumber(start.yawDeg, end.yawDeg, t),
        pitchDeg: lerpNumber(start.pitchDeg, end.pitchDeg, t),
        fovDeg: lerpNumber(start.fovDeg, end.fovDeg, t),
      };
    }
  }
  return { ...baseCamera, target: cloneVec3(baseCamera.target) };
}

export function hexToRgb(hex: string): RgbColor {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = Number.parseInt(cleaned[0] + cleaned[0], 16);
    const g = Number.parseInt(cleaned[1] + cleaned[1], 16);
    const b = Number.parseInt(cleaned[2] + cleaned[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r, g, b };
    }
  }
  if (cleaned.length >= 6) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return { r, g, b };
    }
  }
  return { r: 160, g: 170, b: 190 };
}

export function rgbToCss(color: RgbColor, alpha = 1): string {
  const r = Math.round(clampNumber(color.r, 0, 255));
  const g = Math.round(clampNumber(color.g, 0, 255));
  const b = Math.round(clampNumber(color.b, 0, 255));
  const a = clampNumber(alpha, 0, 1);
  if (a >= 0.999) {
    return `rgb(${r}, ${g}, ${b})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

export function computeFaceNormal(v0: Vec3, v1: Vec3, v2: Vec3): Vec3 {
  return normalizeVec3(crossVec3(subVec3(v1, v0), subVec3(v2, v0)));
}

/**
 * Blinn-Phong + PBR 簡易（金属度・粗さ対応）シェーディング計算。
 */
export function shadeSurfacePoint(params: {
  normal: Vec3;
  worldPos: Vec3;
  cameraPos: Vec3;
  material: Material3D;
  lighting: LightingRig3D;
}): ShadedColorResult {
  const { normal, worldPos, cameraPos, material, lighting } = params;
  const n = normalizeVec3(normal);
  const viewDir = normalizeVec3(subVec3(cameraPos, worldPos));

  const base = hexToRgb(material.baseColorHex);
  const baseR = base.r / 255;
  const baseG = base.g / 255;
  const baseB = base.b / 255;

  const metallic = clampNumber(material.metallic, 0, 1);
  const roughness = clampNumber(material.roughness, 0.04, 1);
  const diffuseFactor = 1 - metallic * 0.65;
  const shininess = lerpNumber(112, 6, roughness);
  const specStrength = lerpNumber(0.95, 0.08, roughness) * lerpNumber(0.45, 1.15, metallic);
  const specTintR = lerpNumber(1, baseR, metallic);
  const specTintG = lerpNumber(1, baseG, metallic);
  const specTintB = lerpNumber(1, baseB, metallic);

  // Ambient lighting
  const ambRgb = hexToRgb(lighting.ambient.colorHex);
  const ambIntensity = clampNumber(lighting.ambient.intensity, 0, 4);
  let outR = baseR * (ambRgb.r / 255) * ambIntensity;
  let outG = baseG * (ambRgb.g / 255) * ambIntensity;
  let outB = baseB * (ambRgb.b / 255) * ambIntensity;

  // Directional light
  if (lighting.directional.enabled && lighting.directional.intensity > 0) {
    const dirRgb = hexToRgb(lighting.directional.colorHex);
    const lightDir = normalizeVec3(lighting.directional.direction);
    const ndotl = Math.max(0, dotVec3(n, lightDir));
    const intensity = clampNumber(lighting.directional.intensity, 0, 8);
    const lR = (dirRgb.r / 255) * intensity;
    const lG = (dirRgb.g / 255) * intensity;
    const lB = (dirRgb.b / 255) * intensity;

    outR += baseR * diffuseFactor * ndotl * lR;
    outG += baseG * diffuseFactor * ndotl * lG;
    outB += baseB * diffuseFactor * ndotl * lB;

    if (ndotl > 0) {
      const halfVec = normalizeVec3(addVec3(lightDir, viewDir));
      const spec = Math.max(0, dotVec3(n, halfVec)) ** shininess * specStrength;
      outR += specTintR * spec * lR;
      outG += specTintG * spec * lG;
      outB += specTintB * spec * lB;
    }
  }

  // Point light
  if (lighting.point.enabled && lighting.point.intensity > 0) {
    const toLight = subVec3(lighting.point.position, worldPos);
    const dist = lengthVec3(toLight);
    const range = Math.max(0.5, lighting.point.range);
    if (dist < range) {
      const lightDir = normalizeVec3(toLight);
      const ndotl = Math.max(0, dotVec3(n, lightDir));
      const falloff = (1 - dist / range) ** 2;
      const intensity = clampNumber(lighting.point.intensity, 0, 12) * falloff;
      const pRgb = hexToRgb(lighting.point.colorHex);
      const lR = (pRgb.r / 255) * intensity;
      const lG = (pRgb.g / 255) * intensity;
      const lB = (pRgb.b / 255) * intensity;

      outR += baseR * diffuseFactor * ndotl * lR;
      outG += baseG * diffuseFactor * ndotl * lG;
      outB += baseB * diffuseFactor * ndotl * lB;

      if (ndotl > 0) {
        const halfVec = normalizeVec3(addVec3(lightDir, viewDir));
        const spec = Math.max(0, dotVec3(n, halfVec)) ** shininess * specStrength;
        outR += specTintR * spec * lR;
        outG += specTintG * spec * lG;
        outB += specTintB * spec * lB;
      }
    }
  }

  // Emissive term
  if (material.emissiveIntensity > 0) {
    const em = hexToRgb(material.emissiveHex);
    const emI = clampNumber(material.emissiveIntensity, 0, 5);
    outR += (em.r / 255) * emI;
    outG += (em.g / 255) * emI;
    outB += (em.b / 255) * emI;
  }

  const r = Math.round(clampNumber(outR, 0, 1) * 255);
  const g = Math.round(clampNumber(outG, 0, 1) * 255);
  const b = Math.round(clampNumber(outB, 0, 1) * 255);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

  return { r, g, b, luminance };
}

export function createCubeMesh(size = 1.4): Mesh3D {
  const h = size / 2;
  const vertices: Vec3[] = [
    // Front (+Z)
    { x: -h, y: -h, z: h },
    { x: h, y: -h, z: h },
    { x: h, y: h, z: h },
    { x: -h, y: h, z: h },
    // Back (-Z)
    { x: -h, y: -h, z: -h },
    { x: h, y: -h, z: -h },
    { x: h, y: h, z: -h },
    { x: -h, y: h, z: -h },
  ];
  const triangles: MeshTriangle[] = [
    // Front (+Z)
    [0, 1, 2],
    [0, 2, 3],
    // Back (-Z)
    [5, 4, 7],
    [5, 7, 6],
    // Right (+X)
    [1, 5, 6],
    [1, 6, 2],
    // Left (-X)
    [4, 0, 3],
    [4, 3, 7],
    // Top (+Y)
    [3, 2, 6],
    [3, 6, 7],
    // Bottom (-Y)
    [4, 5, 1],
    [4, 1, 0],
  ];
  return { name: "立方体", vertices, triangles };
}

export function createPlaneMesh(width = 2.6, depth = 2.6, subdivisions = 2): Mesh3D {
  const segs = Math.max(1, Math.min(16, Math.round(subdivisions)));
  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];
  const halfW = width / 2;
  const halfD = depth / 2;

  for (let iz = 0; iz <= segs; iz += 1) {
    const vz = -halfD + (iz / segs) * depth;
    for (let ix = 0; ix <= segs; ix += 1) {
      const vx = -halfW + (ix / segs) * width;
      vertices.push({ x: vx, y: 0, z: vz });
    }
  }

  const rowStride = segs + 1;
  for (let iz = 0; iz < segs; iz += 1) {
    for (let ix = 0; ix < segs; ix += 1) {
      const a = iz * rowStride + ix;
      const b = a + 1;
      const c = (iz + 1) * rowStride + ix;
      const d = c + 1;
      // Upward (+Y) normal CCW winding
      triangles.push([a, c, d], [a, d, b]);
    }
  }

  return { name: "平面", vertices, triangles };
}

export function createSphereMesh(radius = 0.85, widthSegments = 14, heightSegments = 10): Mesh3D {
  const wSeg = Math.max(6, Math.min(32, Math.round(widthSegments)));
  const hSeg = Math.max(4, Math.min(24, Math.round(heightSegments)));
  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];

  for (let iy = 0; iy <= hSeg; iy += 1) {
    const phi = (iy / hSeg) * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let ix = 0; ix <= wSeg; ix += 1) {
      const theta = (ix / wSeg) * Math.PI * 2;
      vertices.push({
        x: radius * sinPhi * Math.cos(theta),
        y: radius * cosPhi,
        z: radius * sinPhi * Math.sin(theta),
      });
    }
  }

  const stride = wSeg + 1;
  for (let iy = 0; iy < hSeg; iy += 1) {
    for (let ix = 0; ix < wSeg; ix += 1) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      if (iy !== 0) {
        triangles.push([a, b, c]);
      }
      if (iy !== hSeg - 1) {
        triangles.push([b, d, c]);
      }
    }
  }

  return { name: "球体", vertices, triangles };
}

export function createCylinderMesh(radius = 0.7, height = 1.6, radialSegments = 16): Mesh3D {
  const segs = Math.max(6, Math.min(32, Math.round(radialSegments)));
  const halfH = height / 2;
  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];

  const topCenterIdx = 0;
  const bottomCenterIdx = 1;
  vertices.push({ x: 0, y: halfH, z: 0 }, { x: 0, y: -halfH, z: 0 });

  const topRingStart = vertices.length;
  for (let i = 0; i < segs; i += 1) {
    const angle = (i / segs) * Math.PI * 2;
    vertices.push({ x: radius * Math.cos(angle), y: halfH, z: radius * Math.sin(angle) });
  }

  const bottomRingStart = vertices.length;
  for (let i = 0; i < segs; i += 1) {
    const angle = (i / segs) * Math.PI * 2;
    vertices.push({ x: radius * Math.cos(angle), y: -halfH, z: radius * Math.sin(angle) });
  }

  for (let i = 0; i < segs; i += 1) {
    const next = (i + 1) % segs;
    const t0 = topRingStart + i;
    const t1 = topRingStart + next;
    const b0 = bottomRingStart + i;
    const b1 = bottomRingStart + next;

    // Top cap (+Y)
    triangles.push([topCenterIdx, t1, t0]);
    // Bottom cap (-Y)
    triangles.push([bottomCenterIdx, b0, b1]);
    // Side quad
    triangles.push([t0, t1, b1], [t0, b1, b0]);
  }

  return { name: "円柱", vertices, triangles };
}

// 5x7 ビットマップグリフ定義（立体文字の押し出しメッシュ生成用）
const BITMAP_GLYPHS_5X7: Record<string, readonly string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10111", "10001", "10001", "01110"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
  J: ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "?": ["01110", "10001", "00010", "00100", "00100", "00000", "00100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  _: ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

// 代表的な日本語グリフ定義（11x11 ビットマップ：Node/SSR や Canvas 非対応環境でも可読な立体文字を生成）
const JAPANESE_BITMAP_GLYPHS_11X11: Record<string, readonly string[]> = {
  仕: [
    "...1...1...",
    "..1....1...",
    "..1....1...",
    ".1..1111111",
    "11.....1...",
    ".1.....1...",
    ".1.....1...",
    ".1.....1...",
    ".1.....1...",
    ".1...11111.",
    ".1.........",
  ],
  立: [
    ".....1.....",
    ".....1.....",
    ".111111111.",
    "...........",
    "..1.....1..",
    "..1.....1..",
    "...1...1...",
    "...1...1...",
    "....1.1....",
    "11111111111",
    "...........",
  ],
  て: [
    "...........",
    ".111111111.",
    "......11...",
    ".....1.....",
    "....1......",
    "...1.......",
    "...1.......",
    "...1.......",
    "....1......",
    ".....1111..",
    "...........",
  ],
  屋: [
    ".111111111.",
    ".1.......1.",
    ".111111111.",
    ".1.........",
    ".1.1111111.",
    ".1....1....",
    ".1..111111.",
    ".1....1....",
    ".1..111111.",
    "1.....1....",
    "1..11111111",
  ],
  東: [
    ".....1.....",
    ".111111111.",
    ".....1.....",
    "..1111111..",
    "..1..1..1..",
    "..1111111..",
    "..1..1..1..",
    "..1111111..",
    "...1.1.1...",
    "..1..1..1..",
    ".1...1...1.",
  ],
  京: [
    ".....1.....",
    "11111111111",
    "...........",
    "..1111111..",
    "..1.....1..",
    "..1111111..",
    ".....1.....",
    "..1..1..1..",
    ".1...1...1.",
    "....11.....",
    "...........",
  ],
  新: [
    "..1...1111.",
    "11111.1....",
    ".1.1..1....",
    "11111.11111",
    "..1...1..1.",
    "11111.1..1.",
    "..1...1..1.",
    ".111..1..1.",
    "1.1.1.1..1.",
    "..1..1...1.",
    "..1.1....1.",
  ],
  作: [
    "..1..1.....",
    "..1..1.....",
    ".1..1111111",
    "11..1.1....",
    ".1....1....",
    ".1....11111",
    ".1....1....",
    ".1....11111",
    ".1....1....",
    ".1....1....",
    ".1....1....",
  ],
  公: [
    "...1...1...",
    "..1.....1..",
    ".1.......1.",
    "1.........1",
    ".....1.....",
    "....1......",
    "...1....1..",
    "..1......1.",
    ".111111111.",
    ".........1.",
    "...........",
  ],
  開: [
    "1111...1111",
    "1..1...1..1",
    "1111...1111",
    "1.........1",
    "1..11111..1",
    "1....1....1",
    "1.1111111.1",
    "1...1.1...1",
    "1..1..1...1",
    "1.1...1..11",
    "1.........1",
  ],
  映: [
    "111...1....",
    "1.1...1....",
    "1.1.111111.",
    "111.1.1..1.",
    "1.1.1.1..1.",
    "1.111111111",
    "111...1....",
    ".....1.1...",
    "....1...1..",
    "...1.....1.",
    "..1.......1",
  ],
  像: [
    "..1..111...",
    ".1..1..1...",
    "11.1111111.",
    ".1.1..1..1.",
    ".1.1111111.",
    ".1....1....",
    ".1..11.11..",
    ".1.1..1..1.",
    ".1..111..1.",
    ".1.1..1...1",
    ".1...1.....",
  ],
  写: [
    ".111111111.",
    "1.........1",
    "....1......",
    "..1111111..",
    "..1........",
    "..11111111.",
    ".........1.",
    ".1111111111",
    ".........1.",
    ".......11..",
    "...........",
  ],
  真: [
    ".....1.....",
    ".111111111.",
    ".....1.....",
    "..1111111..",
    "..1.....1..",
    "..1111111..",
    "..1111111..",
    "11111111111",
    "...1...1...",
    "..1.....1..",
    ".1.......1.",
  ],
  日: [
    "..1111111..",
    "..1.....1..",
    "..1.....1..",
    "..1.....1..",
    "..1111111..",
    "..1.....1..",
    "..1.....1..",
    "..1.....1..",
    "..1.....1..",
    "..1111111..",
    "...........",
  ],
  本: [
    ".....1.....",
    ".....1.....",
    ".111111111.",
    ".....1.....",
    "....111....",
    "...1.1.1...",
    "..1..1..1..",
    ".1.11111.1.",
    "1....1....1",
    ".....1.....",
    ".....1.....",
  ],
  シ: [
    "...........",
    "..11.......",
    "....1......",
    "...........",
    ".11.......1",
    "...1.....1.",
    "........1..",
    ".......1...",
    ".....11....",
    "..111......",
    "...........",
  ],
  タ: [
    "....1......",
    "...111111..",
    "..1.....1..",
    ".1..1...1..",
    ".....1.1...",
    "......1....",
    ".....1.....",
    "....1......",
    "...1.......",
    "..1........",
    "...........",
  ],
  テ: [
    "...........",
    "..1111111..",
    "...........",
    ".111111111.",
    ".....1.....",
    ".....1.....",
    ".....1.....",
    "....1......",
    "...1.......",
    "..1........",
    "...........",
  ],
  ヤ: [
    "...1.......",
    "...1.......",
    ".111111111.",
    "...1....1..",
    "....1..1...",
    "....1......",
    ".....1.....",
    ".....1.....",
    "......1....",
    "......1....",
    "...........",
  ],
  ー: [
    "...........",
    "...........",
    "...........",
    "...........",
    ".111111111.",
    ".111111111.",
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
  ],
  の: [
    "...........",
    "....1111...",
    "..11..1.1..",
    ".1....1..1.",
    ".1...1...1.",
    ".1...1...1.",
    ".1..1....1.",
    "..11....1..",
    ".......1...",
    ".....11....",
    "...........",
  ],
  "・": [
    "...........",
    "...........",
    "...........",
    "...........",
    "....111....",
    "....111....",
    "....111....",
    "...........",
    "...........",
    "...........",
    "...........",
  ],
  "！": [
    "....111....",
    "....111....",
    "....111....",
    "....111....",
    ".....1.....",
    ".....1.....",
    ".....1.....",
    "...........",
    "....111....",
    "....111....",
    "...........",
  ],
  "？": [
    "..1111111..",
    ".1.......1.",
    ".........1.",
    ".......11..",
    ".....11....",
    ".....1.....",
    ".....1.....",
    "...........",
    ".....1.....",
    ".....1.....",
    "...........",
  ],
  "　": [
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
    "...........",
  ],
};

interface GlyphBitmap {
  rows: readonly string[];
  cols: number;
  rowCount: number;
  /** 文字高さに対する水平幅比率 */
  widthRatio: number;
}

interface MergedGlyphRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const RASTERIZED_GLYPH_CACHE = new Map<string, GlyphBitmap | null>();
const MAX_RASTERIZED_GLYPH_CACHE = 256;

function normalizeFullwidthAscii(ch: string): string {
  const code = ch.codePointAt(0);
  if (code !== undefined && code >= 0xff01 && code <= 0xff5e) {
    return String.fromCodePoint(code - 0xfee0);
  }
  return ch;
}

function createSplitMix32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let t = state ^ (state >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t = t ^ (t >>> 15);
    t = Math.imul(t, 0x735a2d97);
    return ((t ^ (t >>> 15)) >>> 0) / 4294967296;
  };
}

function drawGridLine(grid: boolean[][], x0: number, y0: number, x1: number, y1: number): void {
  const size = grid.length;
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const gx = Math.round(x0 + (x1 - x0) * t);
    const gy = Math.round(y0 + (y1 - y0) * t);
    if (gy >= 0 && gy < size && gx >= 0 && gx < size) {
      grid[gy][gx] = true;
    }
  }
}

/**
 * Node/SSR などオフスクリーン Canvas 2D が使えない環境向けの決定論的マルチ解像度グリフ生成。
 * 文字コード固有のシードから筆画（横画・縦画・払い・枠）を合成し、文字ごとに固有で識別可能な形状を生成する。
 */
function buildDeterministicUnicodeGlyph(ch: string, gridSize = 11): GlyphBitmap {
  const code = ch.codePointAt(0) ?? 0x3042;
  const rng = createSplitMix32((code * 2654435761) ^ 0x517cc1b7);
  const grid: boolean[][] = Array.from({ length: gridSize }, () =>
    Array.from({ length: gridSize }, () => false),
  );
  const maxIdx = gridSize - 1;
  const isKana = code >= 0x3040 && code <= 0x30ff;

  if (isKana) {
    // 仮名系：伸びやかな曲線・払いを 3〜4 画で構成
    const topY = 1 + Math.floor(rng() * 2);
    const startX = 1 + Math.floor(rng() * 2);
    const endX = maxIdx - 1 - Math.floor(rng() * 2);
    drawGridLine(grid, startX, topY, endX, topY + (rng() > 0.5 ? 1 : 0));

    const spineX = 2 + Math.floor(rng() * (gridSize - 4));
    drawGridLine(grid, spineX, topY, spineX + (rng() > 0.5 ? -1 : 1), maxIdx - 2);

    const loopY = 4 + Math.floor(rng() * 3);
    drawGridLine(grid, 2, loopY, maxIdx - 2, loopY + (rng() > 0.5 ? 2 : -1));
    drawGridLine(grid, maxIdx - 2, loopY, 3 + Math.floor(rng() * 4), maxIdx - 1);
  } else {
    // 漢字・その他記号系：偏と旁または上下構造の筆画をコード固有パターンで合成
    const splitHorizontal = (code & 1) === 0;
    const strokeCount = 4 + (code % 3);

    if (splitHorizontal) {
      const splitX = 3 + (code % 3);
      // 左偏
      const leftBarY = 2 + Math.floor(rng() * 2);
      drawGridLine(grid, 1, leftBarY, splitX - 1, leftBarY);
      drawGridLine(
        grid,
        Math.max(1, Math.floor(splitX / 2)),
        1,
        Math.max(1, Math.floor(splitX / 2)),
        maxIdx - 1,
      );
      drawGridLine(grid, 1, maxIdx - 2, splitX - 1, maxIdx - 3);
      // 右旁
      const rightStart = splitX + 1;
      for (let s = 0; s < strokeCount; s += 1) {
        const horiz = rng() > 0.42;
        if (horiz) {
          const y = 1 + Math.floor(rng() * (gridSize - 2));
          const xA = rightStart + Math.floor(rng() * 2);
          const xB = maxIdx - Math.floor(rng() * 2);
          drawGridLine(grid, Math.min(xA, maxIdx), y, Math.max(xA, xB), y);
        } else {
          const x = rightStart + Math.floor(rng() * Math.max(1, maxIdx - rightStart));
          const yA = 1 + Math.floor(rng() * 3);
          const yB = maxIdx - 1 - Math.floor(rng() * 2);
          drawGridLine(grid, x, yA, x + (rng() > 0.7 ? -1 : 0), Math.max(yA + 2, yB));
        }
      }
    } else {
      const splitY = 3 + (code % 3);
      // 冠（上部）
      drawGridLine(grid, 1, splitY - 1, maxIdx - 1, splitY - 1);
      const crownX = 3 + Math.floor(rng() * (gridSize - 6));
      drawGridLine(grid, crownX, 1, crownX, splitY - 1);
      // 下部本体
      for (let s = 0; s < strokeCount; s += 1) {
        const horiz = rng() > 0.45;
        if (horiz) {
          const y = splitY + 1 + Math.floor(rng() * Math.max(1, maxIdx - splitY - 1));
          const xA = 1 + Math.floor(rng() * 3);
          const xB = maxIdx - 1 - Math.floor(rng() * 2);
          drawGridLine(grid, xA, y, Math.max(xA + 2, xB), y);
        } else {
          const x = 2 + Math.floor(rng() * (gridSize - 4));
          const yA = splitY + 1;
          const yB = maxIdx - 1;
          drawGridLine(grid, x, yA, x + (rng() > 0.65 ? (rng() > 0.5 ? 1 : -1) : 0), yB);
        }
      }
    }
  }

  // 文字コード下位ビットのアクセントドットで衝突ゼロを保証
  const accentX = 1 + (code % (gridSize - 2));
  const accentY = 1 + ((code >>> 4) % (gridSize - 2));
  grid[accentY][accentX] = true;

  const rows = grid.map((line) => line.map((cell) => (cell ? "1" : "0")).join(""));
  return {
    rows,
    cols: gridSize,
    rowCount: gridSize,
    widthRatio: isKana ? 0.92 : 1.0,
  };
}

/**
 * ブラウザ環境でオフスクリーン CanvasRenderingContext2D を使い、
 * システムフォントから高解像度グリフをラスタライズして押し出し用ビットマップへ変換する。
 */
function rasterizeGlyphViaCanvas(ch: string, gridSize: number): GlyphBitmap | null {
  const cacheKey = `${ch}::${gridSize}`;
  if (RASTERIZED_GLYPH_CACHE.has(cacheKey)) {
    return RASTERIZED_GLYPH_CACHE.get(cacheKey) ?? null;
  }

  let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  const rasterSize = 64;

  try {
    if (typeof document !== "undefined" && typeof document.createElement === "function") {
      const canvas = document.createElement("canvas");
      canvas.width = rasterSize;
      canvas.height = rasterSize;
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    } else if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(rasterSize, rasterSize);
      ctx = canvas.getContext("2d", { willReadFrequently: true });
    }
  } catch {
    ctx = null;
  }

  if (
    !ctx ||
    typeof ctx.clearRect !== "function" ||
    typeof ctx.fillText !== "function" ||
    typeof ctx.getImageData !== "function"
  ) {
    return null;
  }

  let imageData: ImageData;
  try {
    ctx.clearRect(0, 0, rasterSize, rasterSize);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font =
      '700 46px "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Noto Sans JP", "Meiryo", sans-serif';
    ctx.fillText(ch, rasterSize / 2, rasterSize / 2 + 1);
    imageData = ctx.getImageData(0, 0, rasterSize, rasterSize);
  } catch {
    return null;
  }

  const data = imageData.data;
  const rows: string[] = [];
  let filledCells = 0;
  let minFilledCol = gridSize;
  let maxFilledCol = -1;

  for (let gy = 0; gy < gridSize; gy += 1) {
    const py0 = Math.floor((gy * rasterSize) / gridSize);
    const py1 = Math.max(py0 + 1, Math.floor(((gy + 1) * rasterSize) / gridSize));
    let rowStr = "";

    for (let gx = 0; gx < gridSize; gx += 1) {
      const px0 = Math.floor((gx * rasterSize) / gridSize);
      const px1 = Math.max(px0 + 1, Math.floor(((gx + 1) * rasterSize) / gridSize));
      let alphaSum = 0;
      let maxAlpha = 0;
      let sampleCount = 0;

      for (let py = py0; py < py1; py += 1) {
        const rowOffset = py * rasterSize * 4;
        for (let px = px0; px < px1; px += 1) {
          const alpha = data[rowOffset + px * 4 + 3] ?? 0;
          alphaSum += alpha;
          if (alpha > maxAlpha) maxAlpha = alpha;
          sampleCount += 1;
        }
      }

      const avgAlpha = sampleCount > 0 ? alphaSum / sampleCount : 0;
      const isFilled = avgAlpha >= 74 || (maxAlpha >= 195 && avgAlpha >= 44);
      if (isFilled) {
        rowStr += "1";
        filledCells += 1;
        if (gx < minFilledCol) minFilledCol = gx;
        if (gx > maxFilledCol) maxFilledCol = gx;
      } else {
        rowStr += "0";
      }
    }
    rows.push(rowStr);
  }

  const totalCells = gridSize * gridSize;
  if (filledCells === 0 || filledCells >= totalCells * 0.96) {
    return null;
  }

  const occupiedSpan =
    maxFilledCol >= minFilledCol ? (maxFilledCol - minFilledCol + 1) / gridSize : 1;
  const result: GlyphBitmap = {
    rows,
    cols: gridSize,
    rowCount: gridSize,
    widthRatio: clampNumber(occupiedSpan + 0.14, 0.58, 1.0),
  };

  if (RASTERIZED_GLYPH_CACHE.size >= MAX_RASTERIZED_GLYPH_CACHE) {
    RASTERIZED_GLYPH_CACHE.clear();
  }
  RASTERIZED_GLYPH_CACHE.set(cacheKey, result);
  return result;
}

function resolveText3DGlyph(ch: string, cjkGridSize: number): GlyphBitmap {
  if (ch === " ") {
    return { rows: [], cols: 5, rowCount: 7, widthRatio: 0.46 };
  }
  if (ch === "　") {
    return { rows: [], cols: 11, rowCount: 11, widthRatio: 0.85 };
  }

  const normalizedAscii = normalizeFullwidthAscii(ch);
  const asciiUpper = normalizedAscii.toUpperCase();
  const asciiPattern = BITMAP_GLYPHS_5X7[asciiUpper];
  if (asciiPattern) {
    return {
      rows: asciiPattern,
      cols: 5,
      rowCount: asciiPattern.length,
      widthRatio: 5 / 7,
    };
  }

  // ブラウザ環境では実システムフォントをオフスクリーン Canvas 2D で高解像度ラスタライズ
  const rasterized = rasterizeGlyphViaCanvas(ch, cjkGridSize);
  if (rasterized) {
    return rasterized;
  }

  // Node/SSR 環境向け：代表日本語 11x11 ビットマップ → 決定論的筆画フォールバック
  const jpPattern = JAPANESE_BITMAP_GLYPHS_11X11[ch];
  if (jpPattern) {
    return {
      rows: jpPattern,
      cols: jpPattern[0]?.length ?? 11,
      rowCount: jpPattern.length,
      widthRatio: ch === "ー" || ch === "・" || ch === "！" ? 0.68 : 0.96,
    };
  }

  return buildDeterministicUnicodeGlyph(ch, 11);
}

function appendExtrudedBox(
  vertices: Vec3[],
  triangles: MeshTriangle[],
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
): void {
  const base = vertices.length;
  vertices.push(
    // Front (+Z)
    { x: minX, y: minY, z: maxZ },
    { x: maxX, y: minY, z: maxZ },
    { x: maxX, y: maxY, z: maxZ },
    { x: minX, y: maxY, z: maxZ },
    // Back (-Z)
    { x: minX, y: minY, z: minZ },
    { x: maxX, y: minY, z: minZ },
    { x: maxX, y: maxY, z: minZ },
    { x: minX, y: maxY, z: minZ },
  );
  triangles.push(
    [base + 0, base + 1, base + 2],
    [base + 0, base + 2, base + 3],
    [base + 5, base + 4, base + 7],
    [base + 5, base + 7, base + 6],
    [base + 1, base + 5, base + 6],
    [base + 1, base + 6, base + 2],
    [base + 4, base + 0, base + 3],
    [base + 4, base + 3, base + 7],
    [base + 3, base + 2, base + 6],
    [base + 3, base + 6, base + 7],
    [base + 4, base + 5, base + 1],
    [base + 4, base + 1, base + 0],
  );
}

/**
 * 2D ビットマップの連続領域を貪欲に矩形結合し、押し出しボックス数と三角形数を最小化する。
 */
function extractGreedyRectangles(rows: readonly string[], cols: number): MergedGlyphRect[] {
  const rowCount = rows.length;
  const visited: boolean[][] = Array.from({ length: rowCount }, () =>
    Array.from({ length: cols }, () => false),
  );
  const rects: MergedGlyphRect[] = [];

  for (let y = 0; y < rowCount; y += 1) {
    const line = rows[y] ?? "";
    for (let x = 0; x < cols; x += 1) {
      if (visited[y][x] || line[x] !== "1") {
        continue;
      }
      let endX = x + 1;
      while (endX < cols && !visited[y][endX] && line[endX] === "1") {
        endX += 1;
      }

      let endY = y + 1;
      while (endY < rowCount) {
        const nextLine = rows[endY] ?? "";
        let rowMatches = true;
        for (let cx = x; cx < endX; cx += 1) {
          if (visited[endY][cx] || nextLine[cx] !== "1") {
            rowMatches = false;
            break;
          }
        }
        if (!rowMatches) {
          break;
        }
        endY += 1;
      }

      for (let ry = y; ry < endY; ry += 1) {
        for (let rx = x; rx < endX; rx += 1) {
          visited[ry][rx] = true;
        }
      }

      rects.push({ x0: x, y0: y, x1: endX, y1: endY });
    }
  }

  return rects;
}

/**
 * 文字列から押し出し立体 3D テキストメッシュを生成する。
 * ASCII は軽量ビットマップ、日本語等の非 ASCII はブラウザ環境では Canvas 2D 実グリフラスタライズ、
 * Node/SSR 環境では日本語 11x11 グリフ辞書＋決定論的筆画生成により文字化けを解消する。
 * また文字列長に応じて横幅・高さをアスペクト比維持で自動スケーリングし、右端見切れを防ぐ。
 */
export function createExtrudedText3DMesh(options: Text3DOptions): Mesh3D {
  const rawText = options.text.trim() || "3D";
  const chars = Array.from(rawText).slice(0, 14);
  const depth = clampNumber(options.depth, 0.05, 2.5);
  const height = clampNumber(options.height, 0.25, 4.0);
  const spacing = clampNumber(options.letterSpacing, 0.05, 1.5);

  const cjkGridSize = chars.length <= 6 ? 16 : chars.length <= 10 ? 14 : 12;
  const glyphs = chars.map((ch) => resolveText3DGlyph(ch, cjkGridSize));

  const rawGap = height * (0.12 + spacing * 0.28);
  const rawGlyphWidths = glyphs.map((g) => height * g.widthRatio);
  const rawTotalWidth =
    rawGlyphWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, glyphs.length - 1) * rawGap;

  // 長いタイトル（例: SHITATEYA や長文日本語）はアスペクト比を維持したまま自動スケーリングして見切れを防ぐ
  const maxAutoWidth = Math.max(4.2, height * 4.4);
  const fitScale = rawTotalWidth > maxAutoWidth ? maxAutoWidth / rawTotalWidth : 1;
  const effectiveHeight = height * fitScale;
  const effectiveGap = rawGap * fitScale;
  const effectiveTotalWidth = rawTotalWidth * fitScale;

  const startX = -effectiveTotalWidth / 2;
  const halfH = effectiveHeight / 2;
  const halfD = depth / 2;

  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];
  let cursorX = startX;

  glyphs.forEach((glyph, idx) => {
    const glyphW = rawGlyphWidths[idx] * fitScale;
    if (glyph.rows.length > 0 && glyph.cols > 0 && glyph.rowCount > 0) {
      const cellW = glyphW / glyph.cols;
      const cellH = effectiveHeight / glyph.rowCount;
      const rects = extractGreedyRectangles(glyph.rows, glyph.cols);

      for (const rect of rects) {
        const minX = cursorX + rect.x0 * cellW;
        const maxX = cursorX + rect.x1 * cellW;
        const maxY = halfH - rect.y0 * cellH;
        const minY = halfH - rect.y1 * cellH;
        appendExtrudedBox(vertices, triangles, minX, maxX, minY, maxY, -halfD, halfD);
      }
    }
    cursorX += glyphW + effectiveGap;
  });

  // 空白文字のみだった場合のフォールバックプレート
  if (triangles.length === 0) {
    appendExtrudedBox(vertices, triangles, -0.6, 0.6, -0.35, 0.35, -halfD, halfD);
  }

  return {
    name: `3D文字: ${rawText}`,
    vertices,
    triangles,
  };
}

export interface FitCameraTargetObject {
  mesh: Mesh3D;
  transform: Transform3D;
  visible?: boolean;
}

/**
 * 指定された 3D オブジェクト群の全頂点がカメラビューポート内に余裕を持って収まるよう、
 * 注視点（target）とカメラ距離（distance）を自動計算する。
 */
export function computeFitCameraForObjects(
  objects: readonly FitCameraTargetObject[],
  camera: Camera3D,
  aspect = 16 / 9,
  padding = 1.28,
): Camera3D {
  const worldPoints: Vec3[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const obj of objects) {
    if (obj.visible === false || obj.mesh.vertices.length === 0) {
      continue;
    }
    const modelMatrix = mat4FromTransform(obj.transform);
    for (const v of obj.mesh.vertices) {
      const wp = mat4TransformPoint(modelMatrix, v);
      worldPoints.push(wp);
      if (wp.x < minX) minX = wp.x;
      if (wp.y < minY) minY = wp.y;
      if (wp.z < minZ) minZ = wp.z;
      if (wp.x > maxX) maxX = wp.x;
      if (wp.y > maxY) maxY = wp.y;
      if (wp.z > maxZ) maxZ = wp.z;
    }
  }

  if (worldPoints.length === 0) {
    return {
      ...camera,
      target: cloneVec3(DEFAULT_CAMERA_3D.target),
      distance: DEFAULT_CAMERA_3D.distance,
    };
  }

  const center: Vec3 = {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
  };

  const safeAspect = Math.max(0.25, Number.isFinite(aspect) ? aspect : 16 / 9);
  const safeFov = clampNumber(camera.fovDeg, 15, 110);
  const safePadding = clampNumber(padding, 1.05, 2.5);
  const tanHalfY = Math.tan((safeFov * DEG_TO_RAD) / 2);
  const tanHalfX = tanHalfY * safeAspect;

  const { forward, right, up } = computeCameraBasis({
    ...camera,
    target: center,
    distance: Math.max(2, camera.distance),
  });

  let requiredDistance = 1.6;
  for (const wp of worldPoints) {
    const rel = subVec3(wp, center);
    const rx = Math.abs(dotVec3(rel, right));
    const ry = Math.abs(dotVec3(rel, up));
    const rz = dotVec3(rel, forward);

    const distY = (ry * safePadding) / Math.max(EPSILON, tanHalfY) - rz;
    const distX = (rx * safePadding) / Math.max(EPSILON, tanHalfX) - rz;
    const distNear = Math.max(camera.near * 2.5, 0.6) - rz;
    const needed = Math.max(distY, distX, distNear);
    if (needed > requiredDistance) {
      requiredDistance = needed;
    }
  }

  return {
    ...camera,
    target: {
      x: Number(center.x.toFixed(3)),
      y: Number(center.y.toFixed(3)),
      z: Number(center.z.toFixed(3)),
    },
    distance: Number(clampNumber(requiredDistance, 1.2, 60).toFixed(2)),
  };
}

export function computeMeshBounds(mesh: Mesh3D): {
  min: Vec3;
  max: Vec3;
  center: Vec3;
  size: Vec3;
} {
  if (mesh.vertices.length === 0) {
    const zero = { x: 0, y: 0, z: 0 };
    return { min: zero, max: zero, center: zero, size: zero };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (const v of mesh.vertices) {
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
    if (v.z > maxZ) maxZ = v.z;
  }

  const size = { x: maxX - minX, y: maxY - minY, z: maxZ - minZ };
  const center = {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    z: (minZ + maxZ) / 2,
  };
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center,
    size,
  };
}

/**
 * 読み込んだ外部メッシュを原点中心・指定最大幅へ正規化し、3D ビューポートで見やすい大きさに整える。
 */
export function normalizeMeshToBounds(mesh: Mesh3D, targetMaxExtent = 2.0): Mesh3D {
  const { center, size } = computeMeshBounds(mesh);
  const maxDim = Math.max(size.x, size.y, size.z);
  const scale = maxDim > EPSILON ? targetMaxExtent / maxDim : 1;
  return {
    name: mesh.name,
    vertices: mesh.vertices.map((v) => ({
      x: (v.x - center.x) * scale,
      y: (v.y - center.y) * scale,
      z: (v.z - center.z) * scale,
    })),
    triangles: mesh.triangles.map((tri) => [tri[0], tri[1], tri[2]] as const),
    ...(mesh.hasNormals !== undefined ? { hasNormals: mesh.hasNormals } : {}),
    ...(mesh.hasUvs !== undefined ? { hasUvs: mesh.hasUvs } : {}),
  };
}

/**
 * Wavefront `.obj` テキストから頂点・三角形メッシュを抽出する。
 * `v`, `f`（`v`, `v/vt`, `v//vn`, `v/vt/vn`、負の相対インデックス、多角形の扇状分割）に対応。
 */
export function parseObjMesh(source: string, fallbackName = "OBJ モデル"): Mesh3D {
  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];
  let objectName = fallbackName;
  let hasNormals = false;
  let hasUvs = false;

  const lines = source.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const tokens = line.split(/\s+/);
    const keyword = tokens[0];

    if (keyword === "vn" && tokens.length >= 4) {
      hasNormals = true;
      continue;
    }
    if (keyword === "vt" && tokens.length >= 3) {
      hasUvs = true;
      continue;
    }

    if ((keyword === "o" || keyword === "g") && tokens.length >= 2 && objectName === fallbackName) {
      objectName = tokens.slice(1).join(" ");
      continue;
    }

    if (keyword === "v" && tokens.length >= 4) {
      const x = Number.parseFloat(tokens[1]);
      const y = Number.parseFloat(tokens[2]);
      const z = Number.parseFloat(tokens[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        vertices.push({ x, y, z });
      }
      continue;
    }

    if (keyword === "f" && tokens.length >= 4) {
      const faceIndices: number[] = [];
      for (let i = 1; i < tokens.length; i += 1) {
        const indexPart = tokens[i].split("/")[0];
        const parsed = Number.parseInt(indexPart, 10);
        if (!Number.isFinite(parsed) || parsed === 0) {
          continue;
        }
        const resolved = parsed > 0 ? parsed - 1 : vertices.length + parsed;
        if (resolved >= 0 && resolved < vertices.length) {
          faceIndices.push(resolved);
        }
      }
      for (let k = 1; k + 1 < faceIndices.length; k += 1) {
        triangles.push([faceIndices[0], faceIndices[k], faceIndices[k + 1]]);
      }
    }
  }

  if (vertices.length === 0 || triangles.length === 0) {
    throw new Error("有効な頂点または面（f）を含む OBJ データを読み取れませんでした。");
  }

  return {
    name: objectName,
    vertices,
    triangles,
    hasNormals,
    hasUvs,
  };
}

interface GltfBuffer {
  uri?: string;
  byteLength: number;
}

interface GltfBufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
}

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfPrimitive {
  attributes?: Record<string, number>;
  indices?: number;
  mode?: number;
}

interface GltfMesh {
  name?: string;
  primitives?: GltfPrimitive[];
}

interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface GltfScene {
  nodes?: number[];
}

interface GltfDocument {
  asset?: {
    version?: string;
  };
  scene?: number;
  scenes?: GltfScene[];
  nodes?: GltfNode[];
  meshes?: GltfMesh[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: GltfBuffer[];
}

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"
const GLTF_COMPONENT_UNSIGNED_BYTE = 5121;
const GLTF_COMPONENT_UNSIGNED_SHORT = 5123;
const GLTF_COMPONENT_UNSIGNED_INT = 5125;
const GLTF_COMPONENT_FLOAT = 5126;

function readGltfScalarIndex(
  binView: DataView,
  offset: number,
  componentType: number,
): number | null {
  if (componentType === GLTF_COMPONENT_UNSIGNED_BYTE) {
    if (offset + 1 > binView.byteLength) return null;
    return binView.getUint8(offset);
  }
  if (componentType === GLTF_COMPONENT_UNSIGNED_SHORT) {
    if (offset + 2 > binView.byteLength) return null;
    return binView.getUint16(offset, true);
  }
  if (componentType === GLTF_COMPONENT_UNSIGNED_INT) {
    if (offset + 4 > binView.byteLength) return null;
    return binView.getUint32(offset, true);
  }
  return null;
}

function componentByteSize(componentType: number): number {
  if (componentType === GLTF_COMPONENT_UNSIGNED_BYTE) return 1;
  if (componentType === GLTF_COMPONENT_UNSIGNED_SHORT) return 2;
  if (componentType === GLTF_COMPONENT_UNSIGNED_INT || componentType === GLTF_COMPONENT_FLOAT) {
    return 4;
  }
  return 0;
}

function mat4FromQuaternion(qx: number, qy: number, qz: number, qw: number): Mat4 {
  const len = Math.hypot(qx, qy, qz, qw);
  const inv = len > EPSILON ? 1 / len : 1;
  const x = qx * inv;
  const y = qy * inv;
  const z = qz * inv;
  const w = len > EPSILON ? qw * inv : 1;

  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;

  return [
    1 - 2 * (yy + zz),
    2 * (xy + wz),
    2 * (xz - wy),
    0,
    2 * (xy - wz),
    1 - 2 * (xx + zz),
    2 * (yz + wx),
    0,
    2 * (xz + wy),
    2 * (yz - wx),
    1 - 2 * (xx + yy),
    0,
    0,
    0,
    0,
    1,
  ];
}

function computeGltfNodeLocalMatrix(node: GltfNode): Mat4 {
  if (
    Array.isArray(node.matrix) &&
    node.matrix.length === 16 &&
    node.matrix.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    return node.matrix as unknown as Mat4;
  }
  const tx = node.translation?.[0] ?? 0;
  const ty = node.translation?.[1] ?? 0;
  const tz = node.translation?.[2] ?? 0;
  const qx = node.rotation?.[0] ?? 0;
  const qy = node.rotation?.[1] ?? 0;
  const qz = node.rotation?.[2] ?? 0;
  const qw = node.rotation?.[3] ?? 1;
  const sx = node.scale?.[0] ?? 1;
  const sy = node.scale?.[1] ?? 1;
  const sz = node.scale?.[2] ?? 1;

  const t = mat4Translate({ x: tx, y: ty, z: tz });
  const r = mat4FromQuaternion(qx, qy, qz, qw);
  const s = mat4Scale({ x: sx, y: sy, z: sz });
  return mat4Multiply(t, mat4Multiply(r, s));
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, "");
  if (typeof atob === "function") {
    const binary = atob(cleaned);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === "=") break;
    const val = alphabet.indexOf(ch);
    if (val < 0) continue;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function decodeGltfDataUri(uri: string): Uint8Array {
  const commaIdx = uri.indexOf(",");
  if (commaIdx < 0) {
    throw new Error("glTF 内の data: URI バッファ形式が不正です。");
  }
  const meta = uri.slice(5, commaIdx);
  const payload = uri.slice(commaIdx + 1);
  if (/;base64$/i.test(meta) || /;base64;/i.test(meta)) {
    try {
      return decodeBase64ToBytes(payload);
    } catch {
      throw new Error("glTF 内の base64 埋め込みバッファのデコードに失敗しました。");
    }
  }
  const decoded = decodeURIComponent(payload);
  const out = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i += 1) {
    out[i] = decoded.charCodeAt(i) & 0xff;
  }
  return out;
}

function extractGltfDocumentMesh(
  doc: GltfDocument,
  buffers: readonly (Uint8Array | null)[],
  fallbackName: string,
  formatLabel: "GLB" | "glTF",
): Mesh3D {
  const meshes = doc.meshes ?? [];
  const accessors = doc.accessors ?? [];
  const bufferViews = doc.bufferViews ?? [];
  const bufferDataViews = buffers.map((buf) =>
    buf ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : null,
  );

  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];
  let resolvedName = fallbackName;
  let hasNormals = false;
  let hasUvs = false;

  const appendMeshWithMatrix = (meshIndex: number, worldMatrix: Mat4, nodeName?: string): void => {
    const mesh = meshes[meshIndex];
    if (!mesh) return;
    if (resolvedName === fallbackName) {
      if (mesh.name) {
        resolvedName = mesh.name;
      } else if (nodeName) {
        resolvedName = nodeName;
      }
    }
    for (const primitive of mesh.primitives ?? []) {
      const mode = primitive.mode ?? 4;
      if (mode !== 4 && mode !== 5 && mode !== 6) {
        continue;
      }
      if (primitive.attributes?.NORMAL !== undefined) {
        hasNormals = true;
      }
      if (primitive.attributes?.TEXCOORD_0 !== undefined) {
        hasUvs = true;
      }
      const posAccessorIndex = primitive.attributes?.POSITION;
      if (posAccessorIndex === undefined) {
        continue;
      }
      const posAccessor = accessors[posAccessorIndex];
      if (
        !posAccessor ||
        posAccessor.bufferView === undefined ||
        posAccessor.componentType !== GLTF_COMPONENT_FLOAT ||
        posAccessor.type !== "VEC3"
      ) {
        continue;
      }
      const posView = bufferViews[posAccessor.bufferView];
      if (!posView) {
        continue;
      }
      const posBin = bufferDataViews[posView.buffer ?? 0];
      if (!posBin) {
        continue;
      }

      const vertexOffset = vertices.length;
      const posStride = posView.byteStride ?? 12;
      const posBase = (posView.byteOffset ?? 0) + (posAccessor.byteOffset ?? 0);

      for (let i = 0; i < posAccessor.count; i += 1) {
        const offset = posBase + i * posStride;
        if (offset + 12 > posBin.byteLength) {
          break;
        }
        const localPt: Vec3 = {
          x: posBin.getFloat32(offset, true),
          y: posBin.getFloat32(offset + 4, true),
          z: posBin.getFloat32(offset + 8, true),
        };
        vertices.push(mat4TransformPoint(worldMatrix, localPt));
      }

      const addedVertexCount = vertices.length - vertexOffset;
      const rawIndices: number[] = [];
      if (primitive.indices !== undefined) {
        const idxAccessor = accessors[primitive.indices];
        const idxView =
          idxAccessor && idxAccessor.bufferView !== undefined
            ? bufferViews[idxAccessor.bufferView]
            : undefined;
        const idxBin = idxView ? bufferDataViews[idxView.buffer ?? 0] : null;
        if (idxAccessor && idxView && idxBin) {
          const elemSize = componentByteSize(idxAccessor.componentType);
          const idxStride = idxView.byteStride ?? elemSize;
          const idxBase = (idxView.byteOffset ?? 0) + (idxAccessor.byteOffset ?? 0);

          for (let i = 0; i < idxAccessor.count; i += 1) {
            const value = readGltfScalarIndex(
              idxBin,
              idxBase + i * idxStride,
              idxAccessor.componentType,
            );
            if (value !== null && value < addedVertexCount) {
              rawIndices.push(vertexOffset + value);
            }
          }
        }
      } else {
        for (let i = 0; i < addedVertexCount; i += 1) {
          rawIndices.push(vertexOffset + i);
        }
      }

      if (mode === 4) {
        for (let i = 0; i + 2 < rawIndices.length; i += 3) {
          triangles.push([rawIndices[i], rawIndices[i + 1], rawIndices[i + 2]]);
        }
      } else if (mode === 5) {
        for (let i = 0; i + 2 < rawIndices.length; i += 1) {
          if (i % 2 === 0) {
            triangles.push([rawIndices[i], rawIndices[i + 1], rawIndices[i + 2]]);
          } else {
            triangles.push([rawIndices[i + 1], rawIndices[i], rawIndices[i + 2]]);
          }
        }
      } else if (mode === 6) {
        for (let i = 1; i + 1 < rawIndices.length; i += 1) {
          triangles.push([rawIndices[0], rawIndices[i], rawIndices[i + 1]]);
        }
      }
    }
  };

  const nodes = doc.nodes ?? [];
  const sceneIndex = doc.scene ?? 0;
  const activeSceneNodes = doc.scenes?.[sceneIndex]?.nodes;
  let traversedAnyNodeMesh = false;

  if (nodes.length > 0) {
    const visited = new Set<number>();
    const visitNode = (nodeIdx: number, parentMatrix: Mat4): void => {
      if (visited.has(nodeIdx) || nodeIdx < 0 || nodeIdx >= nodes.length) {
        return;
      }
      visited.add(nodeIdx);
      const node = nodes[nodeIdx];
      const worldMatrix = mat4Multiply(parentMatrix, computeGltfNodeLocalMatrix(node));
      if (node.mesh !== undefined && node.mesh >= 0 && node.mesh < meshes.length) {
        traversedAnyNodeMesh = true;
        appendMeshWithMatrix(node.mesh, worldMatrix, node.name);
      }
      for (const childIdx of node.children ?? []) {
        visitNode(childIdx, worldMatrix);
      }
    };

    const rootIndices =
      Array.isArray(activeSceneNodes) && activeSceneNodes.length > 0
        ? activeSceneNodes
        : (() => {
            const childSet = new Set<number>();
            for (const n of nodes) {
              for (const c of n.children ?? []) {
                childSet.add(c);
              }
            }
            const roots: number[] = [];
            for (let i = 0; i < nodes.length; i += 1) {
              if (!childSet.has(i)) roots.push(i);
            }
            return roots.length > 0 ? roots : nodes.map((_, idx) => idx);
          })();

    for (const rootIdx of rootIndices) {
      visitNode(rootIdx, mat4Identity());
    }
  }

  if (!traversedAnyNodeMesh) {
    for (let m = 0; m < meshes.length; m += 1) {
      appendMeshWithMatrix(m, mat4Identity());
    }
  }

  if (vertices.length === 0 || triangles.length === 0) {
    throw new Error(`${formatLabel} ファイル内に描画可能な三角形メッシュが見つかりませんでした。`);
  }

  return {
    name: resolvedName,
    vertices,
    triangles,
    hasNormals,
    hasUvs,
  };
}

/**
 * glTF 2.0 バイナリ（`.glb`）から JSON + BIN チャンクを読み取り、全メッシュの頂点・三角形を抽出する。
 */
export function parseGlbMesh(input: ArrayBuffer | Uint8Array, fallbackName = "GLB モデル"): Mesh3D {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 20) {
    throw new Error("GLB ファイルのヘッダ長が不足しています。");
  }

  const headerView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = headerView.getUint32(0, true);
  const version = headerView.getUint32(4, true);
  const totalLength = headerView.getUint32(8, true);

  if (magic !== GLB_MAGIC) {
    throw new Error("GLB バイナリのマジックナンバー（glTF）が一致しません。");
  }
  if (version !== 2) {
    throw new Error(`未対応の GLB バージョン（v${version}）です。glTF 2.0 を指定してください。`);
  }
  if (totalLength > bytes.byteLength) {
    throw new Error("GLB ファイルが途中で途切れています。");
  }

  let jsonChunkBytes: Uint8Array | null = null;
  let binChunkBytes: Uint8Array | null = null;
  let cursor = 12;

  while (cursor + 8 <= totalLength) {
    const chunkLength = headerView.getUint32(cursor, true);
    const chunkType = headerView.getUint32(cursor + 4, true);
    const chunkStart = cursor + 8;
    const chunkEnd = chunkStart + chunkLength;
    if (chunkEnd > totalLength) {
      throw new Error("GLB チャンク長がファイルサイズを超えています。");
    }

    if (chunkType === GLB_CHUNK_JSON && jsonChunkBytes === null) {
      jsonChunkBytes = bytes.subarray(chunkStart, chunkEnd);
    } else if (chunkType === GLB_CHUNK_BIN && binChunkBytes === null) {
      binChunkBytes = bytes.subarray(chunkStart, chunkEnd);
    }
    cursor = chunkEnd;
  }

  if (!jsonChunkBytes || !binChunkBytes) {
    throw new Error("GLB 内に JSON または BIN チャンクが見つかりません。");
  }

  let doc: GltfDocument;
  try {
    const jsonText = new TextDecoder("utf-8").decode(jsonChunkBytes).trim();
    doc = JSON.parse(jsonText) as GltfDocument;
  } catch {
    throw new Error("GLB 内の glTF JSON チャンクの解析に失敗しました。");
  }

  return extractGltfDocumentMesh(doc, [binChunkBytes], fallbackName, "GLB");
}

/**
 * glTF 2.0 JSON（`.gltf`、埋め込み `data:` URI バッファ＆ノード変換対応）から頂点・三角形メッシュを抽出する。
 * ブラウザ単体読み込みで参照できない外部 `.bin` URI が含まれる場合は案内メッセージを返す。
 */
export function parseGltfMesh(source: string, fallbackName = "glTF モデル"): Mesh3D {
  let doc: GltfDocument;
  try {
    const parsed: unknown = JSON.parse(source.trim());
    if (!parsed || typeof parsed !== "object") {
      throw new Error("invalid");
    }
    doc = parsed as GltfDocument;
  } catch {
    throw new Error(
      "glTF JSON の解析に失敗しました。有効な glTF 2.0（.gltf）ファイルを指定してください。",
    );
  }

  const version = doc.asset?.version;
  if (version && !version.startsWith("2.")) {
    throw new Error(`未対応の glTF バージョン（v${version}）です。glTF 2.0 を指定してください。`);
  }

  const rawBuffers = doc.buffers ?? [];
  const decodedBuffers: (Uint8Array | null)[] = [];
  const externalBufferUris: string[] = [];

  for (const buf of rawBuffers) {
    const uri = buf.uri?.trim();
    if (!uri) {
      decodedBuffers.push(null);
      continue;
    }
    if (/^data:/i.test(uri)) {
      decodedBuffers.push(decodeGltfDataUri(uri));
    } else {
      externalBufferUris.push(uri);
      decodedBuffers.push(null);
    }
  }

  if (externalBufferUris.length > 0 && decodedBuffers.every((b) => b === null)) {
    const previewUris = externalBufferUris.slice(0, 2).join(", ");
    throw new Error(
      `外部バイナリ（${previewUris}）を参照する .gltf はブラウザ単体選択では同時読み込みできません。バッファ埋め込み形式（Embedded .gltf）または単一ファイルの .glb / .obj / .stl をご利用ください。`,
    );
  }

  return extractGltfDocumentMesh(doc, decodedBuffers, fallbackName, "glTF");
}

function appendStlTriangle(
  vertices: Vec3[],
  triangles: MeshTriangle[],
  vertexMap: Map<string, number>,
  v0: Vec3,
  v1: Vec3,
  v2: Vec3,
  facetNormal?: Vec3,
): void {
  if (
    !Number.isFinite(v0.x) ||
    !Number.isFinite(v0.y) ||
    !Number.isFinite(v0.z) ||
    !Number.isFinite(v1.x) ||
    !Number.isFinite(v1.y) ||
    !Number.isFinite(v1.z) ||
    !Number.isFinite(v2.x) ||
    !Number.isFinite(v2.y) ||
    !Number.isFinite(v2.z)
  ) {
    return;
  }

  const intern = (v: Vec3): number => {
    const key = `${Math.round(v.x * 1e5)},${Math.round(v.y * 1e5)},${Math.round(v.z * 1e5)}`;
    const existing = vertexMap.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const idx = vertices.length;
    vertices.push(v);
    vertexMap.set(key, idx);
    return idx;
  };

  let p1 = v1;
  let p2 = v2;
  if (
    facetNormal &&
    Number.isFinite(facetNormal.x) &&
    Number.isFinite(facetNormal.y) &&
    Number.isFinite(facetNormal.z) &&
    lengthVec3(facetNormal) > EPSILON
  ) {
    const computed = crossVec3(subVec3(v1, v0), subVec3(v2, v0));
    if (lengthVec3(computed) > EPSILON && dotVec3(computed, facetNormal) < 0) {
      p1 = v2;
      p2 = v1;
    }
  }

  const i0 = intern(v0);
  const i1 = intern(p1);
  const i2 = intern(p2);
  if (i0 !== i1 && i1 !== i2 && i2 !== i0) {
    triangles.push([i0, i1, i2]);
  }
}

function parseAsciiStlMesh(source: string, fallbackName: string): Mesh3D {
  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];
  const vertexMap = new Map<string, number>();
  let objectName = fallbackName;
  let currentNormal: Vec3 | undefined;
  let facetVerts: Vec3[] = [];

  const lines = source.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const tokens = line.split(/\s+/);
    const keyword = tokens[0]?.toLowerCase();

    if (keyword === "solid" && tokens.length >= 2 && objectName === fallbackName) {
      const candidate = tokens.slice(1).join(" ").trim();
      if (candidate) {
        objectName = candidate;
      }
      continue;
    }

    if (keyword === "facet") {
      facetVerts = [];
      currentNormal = undefined;
      if (tokens[1]?.toLowerCase() === "normal" && tokens.length >= 5) {
        const nx = Number.parseFloat(tokens[2]);
        const ny = Number.parseFloat(tokens[3]);
        const nz = Number.parseFloat(tokens[4]);
        if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
          currentNormal = { x: nx, y: ny, z: nz };
        }
      }
      continue;
    }

    if (keyword === "vertex" && tokens.length >= 4) {
      const x = Number.parseFloat(tokens[1]);
      const y = Number.parseFloat(tokens[2]);
      const z = Number.parseFloat(tokens[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        facetVerts.push({ x, y, z });
      }
      continue;
    }

    if (keyword === "endfacet" && facetVerts.length >= 3) {
      for (let k = 1; k + 1 < facetVerts.length; k += 1) {
        appendStlTriangle(
          vertices,
          triangles,
          vertexMap,
          facetVerts[0],
          facetVerts[k],
          facetVerts[k + 1],
          currentNormal,
        );
      }
      facetVerts = [];
      currentNormal = undefined;
    }
  }

  if (vertices.length === 0 || triangles.length === 0) {
    throw new Error("有効な三角形メッシュを含む STL データを読み取れませんでした。");
  }

  return {
    name: objectName,
    vertices,
    triangles,
    hasNormals: true,
    hasUvs: false,
  };
}

function parseBinaryStlMesh(bytes: Uint8Array, fallbackName: string): Mesh3D {
  if (bytes.byteLength < 84) {
    throw new Error("バイナリ STL ファイルのヘッダ長が不足しています。");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triCount = view.getUint32(80, true);
  if (triCount === 0 || 84 + triCount * 50 > bytes.byteLength) {
    throw new Error("バイナリ STL の三角形データ長が一致しません。");
  }

  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];
  const vertexMap = new Map<string, number>();

  for (let i = 0; i < triCount; i += 1) {
    const offset = 84 + i * 50;
    const normal: Vec3 = {
      x: view.getFloat32(offset, true),
      y: view.getFloat32(offset + 4, true),
      z: view.getFloat32(offset + 8, true),
    };
    const v0: Vec3 = {
      x: view.getFloat32(offset + 12, true),
      y: view.getFloat32(offset + 16, true),
      z: view.getFloat32(offset + 20, true),
    };
    const v1: Vec3 = {
      x: view.getFloat32(offset + 24, true),
      y: view.getFloat32(offset + 28, true),
      z: view.getFloat32(offset + 32, true),
    };
    const v2: Vec3 = {
      x: view.getFloat32(offset + 36, true),
      y: view.getFloat32(offset + 40, true),
      z: view.getFloat32(offset + 44, true),
    };
    appendStlTriangle(vertices, triangles, vertexMap, v0, v1, v2, normal);
  }

  if (vertices.length === 0 || triangles.length === 0) {
    throw new Error("有効な三角形メッシュを含む STL データを読み取れませんでした。");
  }

  return {
    name: fallbackName,
    vertices,
    triangles,
    hasNormals: true,
    hasUvs: false,
  };
}

function looksLikeAsciiStlBytes(bytes: Uint8Array): boolean {
  const scanLen = Math.min(bytes.byteLength, 512);
  for (let i = 0; i < scanLen; i += 1) {
    if (bytes[i] === 0) {
      return false;
    }
  }
  const headText = new TextDecoder("utf-8").decode(bytes.subarray(0, scanLen));
  return (
    /^\s*solid\b/i.test(headText) && /\bfacet\b/i.test(headText) && /\bvertex\b/i.test(headText)
  );
}

/**
 * Binary STL（80B ヘッダ先頭が `"solid"` のケースを含む）および ASCII STL から
 * 頂点結合済みの三角形メッシュを抽出する。
 */
export function parseStlMesh(
  input: ArrayBuffer | Uint8Array | string,
  fallbackName = "STL モデル",
): Mesh3D {
  if (typeof input === "string") {
    return parseAsciiStlMesh(input, fallbackName);
  }

  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength === 0) {
    throw new Error("STL ファイルが空です。");
  }

  if (bytes.byteLength >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triCount = view.getUint32(80, true);
    const matchesExactBinarySize = triCount > 0 && 84 + triCount * 50 === bytes.byteLength;
    if (matchesExactBinarySize && !looksLikeAsciiStlBytes(bytes)) {
      return parseBinaryStlMesh(bytes, fallbackName);
    }
  }

  const text = new TextDecoder("utf-8").decode(bytes);
  try {
    return parseAsciiStlMesh(text, fallbackName);
  } catch (asciiErr) {
    if (bytes.byteLength >= 84) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const triCount = view.getUint32(80, true);
      if (triCount > 0 && 84 + triCount * 50 <= bytes.byteLength) {
        return parseBinaryStlMesh(bytes, fallbackName);
      }
    }
    throw asciiErr;
  }
}
