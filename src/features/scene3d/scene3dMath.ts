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
}

export type MeshTriangle = readonly [number, number, number];

export interface Mesh3D {
  name: string;
  vertices: Vec3[];
  triangles: MeshTriangle[];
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
  target: { x: 0, y: 0.4, z: 0 },
  distance: 6.2,
  yawDeg: 32,
  pitchDeg: 20,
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
    if (timeMs >= start.timeMs && timeMs <= end.timeMs) {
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
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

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

function buildFallbackBlockPattern(ch: string): readonly string[] {
  const code = ch.codePointAt(0) ?? 65;
  const variant = code % 3;
  if (variant === 0) {
    return ["11111", "10001", "10101", "11111", "10101", "10001", "11111"];
  }
  if (variant === 1) {
    return ["11111", "00100", "11111", "10101", "11111", "00100", "11111"];
  }
  return ["01110", "11111", "10001", "11111", "00100", "10101", "11111"];
}

/**
 * 文字列から押し出し立体 3D テキストプレート／ブロック文字メッシュを生成する。
 * 同一行の連続セルを結合して三角形数を軽量化しつつ、確かな奥行き（Z 厚み）を持つ 3D 立体形状を構成する。
 */
export function createExtrudedText3DMesh(options: Text3DOptions): Mesh3D {
  const rawText = options.text.trim() || "3D";
  const chars = Array.from(rawText).slice(0, 14);
  const depth = clampNumber(options.depth, 0.05, 2.5);
  const height = clampNumber(options.height, 0.25, 4.0);
  const spacing = clampNumber(options.letterSpacing, 0.05, 1.5);

  const cellSize = height / 7;
  const glyphWidth = cellSize * 5;
  const advance = glyphWidth + cellSize * (1 + spacing * 2);
  const totalWidth = Math.max(glyphWidth, chars.length * advance - cellSize * (1 + spacing * 2));
  const startX = -totalWidth / 2;
  const halfH = height / 2;
  const halfD = depth / 2;

  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];

  chars.forEach((char, charIdx) => {
    const upper = char.toUpperCase();
    const pattern = BITMAP_GLYPHS_5X7[upper] ?? buildFallbackBlockPattern(char);
    const originX = startX + charIdx * advance;

    for (let row = 0; row < pattern.length; row += 1) {
      const line = pattern[row];
      let col = 0;
      while (col < line.length) {
        if (line[col] !== "1") {
          col += 1;
          continue;
        }
        const runStart = col;
        while (col < line.length && line[col] === "1") {
          col += 1;
        }
        const minX = originX + runStart * cellSize;
        const maxX = originX + col * cellSize;
        const maxY = halfH - row * cellSize;
        const minY = maxY - cellSize;
        appendExtrudedBox(vertices, triangles, minX, maxX, minY, maxY, -halfD, halfD);
      }
    }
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

  const lines = source.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const tokens = line.split(/\s+/);
    const keyword = tokens[0];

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
  };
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

interface GltfDocument {
  meshes?: GltfMesh[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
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

  const meshes = doc.meshes ?? [];
  const accessors = doc.accessors ?? [];
  const bufferViews = doc.bufferViews ?? [];
  const binView = new DataView(
    binChunkBytes.buffer,
    binChunkBytes.byteOffset,
    binChunkBytes.byteLength,
  );

  const vertices: Vec3[] = [];
  const triangles: MeshTriangle[] = [];
  let resolvedName = fallbackName;

  for (const mesh of meshes) {
    if (mesh.name && resolvedName === fallbackName) {
      resolvedName = mesh.name;
    }
    for (const primitive of mesh.primitives ?? []) {
      const mode = primitive.mode ?? 4;
      if (mode !== 4) {
        continue;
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

      const vertexOffset = vertices.length;
      const posStride = posView.byteStride ?? 12;
      const posBase = (posView.byteOffset ?? 0) + (posAccessor.byteOffset ?? 0);

      for (let i = 0; i < posAccessor.count; i += 1) {
        const offset = posBase + i * posStride;
        if (offset + 12 > binView.byteLength) {
          break;
        }
        vertices.push({
          x: binView.getFloat32(offset, true),
          y: binView.getFloat32(offset + 4, true),
          z: binView.getFloat32(offset + 8, true),
        });
      }

      const addedVertexCount = vertices.length - vertexOffset;
      if (primitive.indices !== undefined) {
        const idxAccessor = accessors[primitive.indices];
        const idxView =
          idxAccessor && idxAccessor.bufferView !== undefined
            ? bufferViews[idxAccessor.bufferView]
            : undefined;
        if (idxAccessor && idxView) {
          const elemSize = componentByteSize(idxAccessor.componentType);
          const idxStride = idxView.byteStride ?? elemSize;
          const idxBase = (idxView.byteOffset ?? 0) + (idxAccessor.byteOffset ?? 0);
          const indices: number[] = [];

          for (let i = 0; i < idxAccessor.count; i += 1) {
            const value = readGltfScalarIndex(
              binView,
              idxBase + i * idxStride,
              idxAccessor.componentType,
            );
            if (value !== null && value < addedVertexCount) {
              indices.push(vertexOffset + value);
            }
          }
          for (let i = 0; i + 2 < indices.length; i += 3) {
            triangles.push([indices[i], indices[i + 1], indices[i + 2]]);
          }
        }
      } else {
        for (let i = 0; i + 2 < addedVertexCount; i += 3) {
          triangles.push([vertexOffset + i, vertexOffset + i + 1, vertexOffset + i + 2]);
        }
      }
    }
  }

  if (vertices.length === 0 || triangles.length === 0) {
    throw new Error("GLB ファイル内に描画可能な三角形メッシュが見つかりませんでした。");
  }

  return {
    name: resolvedName,
    vertices,
    triangles,
  };
}
