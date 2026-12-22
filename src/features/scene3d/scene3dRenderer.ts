import {
  type LookDevShadingMode,
  shadeClaySurface,
  shadeNormalDirectionSurface,
  shadeWireframeBaseSurface,
} from "./lookDevShading";
import {
  computeScene3DDofBlurPx,
  resolveScene3DDofFocusDistance,
  type Scene3DDepthOfFieldConfig,
} from "./scene3dDof";
import {
  getScene3DBackdropPreset,
  normalizeScene3DEnvironment,
  normalizeText3DExtrusionStyle,
  render3DTextExtrusion,
  renderScene3DBackdropAndFloor,
  type Scene3DEnvironmentConfig,
  type Scene3DRenderTarget,
  type Text3DExtrusionTriangleInput,
} from "./scene3dEnvironment";
import {
  buildProjectionMatrix,
  buildViewMatrix,
  type Camera3D,
  clampNumber,
  computeCameraEye,
  computeFaceNormal,
  dotVec3,
  type LightingRig3D,
  type Material3D,
  type Mesh3D,
  mat4FromTransform,
  mat4Multiply,
  mat4ProjectPoint,
  mat4TransformPoint,
  rgbToCss,
  shadeSurfacePoint,
  subVec3,
  type Transform3D,
  type Vec3,
} from "./scene3dMath";
import {
  getMaterialPreset3D,
  getStudioLightingRig,
  type MaterialPreset3DId,
  type StudioLightingRigId,
  shadeSurfaceWithStudioRig,
} from "./scene3dMotionLighting";

export interface Scene3DRenderObject {
  id: string;
  name: string;
  kind?:
    | "primitive"
    | "text3d"
    | "imported_obj"
    | "imported_glb"
    | "imported_gltf"
    | "imported_stl";
  visible: boolean;
  selected: boolean;
  mesh: Mesh3D;
  transform: Transform3D;
  material: Material3D;
  materialPreset?: MaterialPreset3DId;
  extrudeDepth?: number;
  sideShade?: number;
  rimGlow?: number;
}

export interface Scene3DBackgroundSpec {
  mode: "studio" | "transparent" | "checker" | "image";
  imageSource?: CanvasImageSource | null;
}

export type Scene3DGizmoMode = "translate" | "rotate" | "scale";
export type Scene3DGizmoAxis = "x" | "y" | "z";

export interface TransformGizmoHandle2D {
  axis: Scene3DGizmoAxis;
  label: "X" | "Y" | "Z";
  endX: number;
  endY: number;
  screenDirX: number;
  screenDirY: number;
  color: string;
}

export interface TransformGizmo2D {
  objectId: string;
  mode: Scene3DGizmoMode;
  originX: number;
  originY: number;
  handles: TransformGizmoHandle2D[];
}

export interface Scene3DRenderOptions {
  width: number;
  height: number;
  camera: Camera3D;
  lighting: LightingRig3D;
  lightingRigId?: StudioLightingRigId;
  objects: readonly Scene3DRenderObject[];
  background?: Scene3DBackgroundSpec;
  environment?: Scene3DEnvironmentConfig;
  dof?: Scene3DDepthOfFieldConfig;
  renderTarget?: Scene3DRenderTarget;
  showGrid?: boolean;
  showGizmo?: boolean;
  gizmoMode?: Scene3DGizmoMode;
  activeGizmoAxis?: Scene3DGizmoAxis | null;
  showWireframeOverlay?: boolean;
  shadingMode?: LookDevShadingMode;
}

export interface ProjectedTriangle2D {
  objectId: string;
  selected: boolean;
  points: readonly [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ];
  depth: number;
  sortDepth?: number;
  fillStyle: string;
  strokeStyle: string | null;
  opacity: number;
  wireframe: boolean;
  wireframeOverlay?: boolean;
  isBackface?: boolean;
  luminance: number;
  shadedRgb?: { r: number; g: number; b: number };
  dofBlurPx?: number;
}

export interface ProjectedLineSegment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeStyle: string;
  lineWidth: number;
}

export interface GizmoAxis2D {
  label: "X" | "Y" | "Z";
  endX: number;
  endY: number;
  depth: number;
  color: string;
}

export interface Scene3DRenderStats {
  totalTriangles: number;
  drawnTriangles: number;
  culledTriangles: number;
  visibleObjects: number;
  averageLuminance: number;
  averageRgb?: { r: number; g: number; b: number };
  contactShadowCount?: number;
  reflectionTriangleCount?: number;
  extrusionLayerPasses?: number;
  transparentExport?: boolean;
  dofActive?: boolean;
  dofBlurredTriangleCount?: number;
  dofResolvedFocusDistance?: number;
}

export interface Scene3DTextExtrusionPlanItem {
  objectId: string;
  extrudeDepth: number;
  sideShade: number;
  rimGlow: number;
  stepScreenX: number;
  stepScreenY: number;
  rimColorHex: string;
  averageDepth: number;
  triangles: Text3DExtrusionTriangleInput[];
}

export interface Scene3DRenderPlan {
  gridSegments: ProjectedLineSegment2D[];
  triangles: ProjectedTriangle2D[];
  textExtrusions: Scene3DTextExtrusionPlanItem[];
  gizmoCenter: readonly [number, number];
  gizmoAxes: GizmoAxis2D[];
  transformGizmo?: TransformGizmo2D | null;
  stats: Scene3DRenderStats;
}

function pointInTriangle2D(
  px: number,
  py: number,
  p0: readonly [number, number],
  p1: readonly [number, number],
  p2: readonly [number, number],
): boolean {
  const d1 = (px - p1[0]) * (p0[1] - p1[1]) - (p0[0] - p1[0]) * (py - p1[1]);
  const d2 = (px - p2[0]) * (p1[1] - p2[1]) - (p1[0] - p2[0]) * (py - p2[1]);
  const d3 = (px - p0[0]) * (p2[1] - p0[1]) - (p2[0] - p0[0]) * (py - p0[1]);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function distanceToSegment2D(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * 投影済み三角形群から手前優先で画面上の立体物をピック選択する。
 * 非表示オブジェクトは描画計画に含まれないため自然に除外される。
 */
export function pickScene3DObjectAtPoint(
  plan: Scene3DRenderPlan | null | undefined,
  x: number,
  y: number,
): string | null {
  if (!plan || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  // plan.triangles は奥 → 手前順にソート済みのため、末尾から走査すれば最前面が当たる
  for (let i = plan.triangles.length - 1; i >= 0; i -= 1) {
    const tri = plan.triangles[i];
    if (pointInTriangle2D(x, y, tri.points[0], tri.points[1], tri.points[2])) {
      return tri.objectId;
    }
  }
  return null;
}

/**
 * 選択中オブジェクトの原点に表示された X/Y/Z 操作ギズモハンドルをヒットテストする。
 */
export function hitTestScene3DGizmo(
  plan: Scene3DRenderPlan | null | undefined,
  x: number,
  y: number,
  radiusPx = 14,
): Scene3DGizmoAxis | null {
  const gizmo = plan?.transformGizmo;
  if (!gizmo || !Number.isFinite(x) || !Number.isFinite(y)) return null;

  let bestAxis: Scene3DGizmoAxis | null = null;
  let bestDist = radiusPx;

  for (const handle of gizmo.handles) {
    const tipDist = Math.hypot(x - handle.endX, y - handle.endY);
    const shaftDist = distanceToSegment2D(
      x,
      y,
      gizmo.originX,
      gizmo.originY,
      handle.endX,
      handle.endY,
    );
    const dist = Math.min(tipDist, shaftDist + 2);
    if (dist <= bestDist) {
      bestDist = dist;
      bestAxis = handle.axis;
    }
  }
  return bestAxis;
}

/**
 * ギズモドラッグ量（開始点からの差分）を対象軸の画面投影方向へ射影し、
 * 移動・回転・拡縮の安全な Transform パッチを返す（スケールは正の最小値へクランプ）。
 */
export function computeGizmoDragTransformPatch(params: {
  startTransform: Transform3D;
  mode: Scene3DGizmoMode;
  axis: Scene3DGizmoAxis;
  handle: TransformGizmoHandle2D;
  deltaX: number;
  deltaY: number;
  worldUnitsPerPx?: number;
}): {
  position?: Partial<Vec3>;
  rotationDeg?: Partial<Vec3>;
  scale?: Partial<Vec3>;
} {
  const { startTransform, mode, axis, handle, deltaX, deltaY } = params;
  const projectedPx = deltaX * handle.screenDirX + deltaY * handle.screenDirY;

  if (mode === "translate") {
    const scale = params.worldUnitsPerPx ?? 0.018;
    const nextValue = startTransform.position[axis] + projectedPx * scale;
    return {
      position: {
        [axis]: Number(clampNumber(nextValue, -200, 200).toFixed(3)),
      },
    };
  }

  if (mode === "rotate") {
    // 回転操作は軸に直交するスクリーン移動（または軸方向ドラッグ）でも直感的に回せるよう両方を反映
    const tangentPx = -deltaX * handle.screenDirY + deltaY * handle.screenDirX;
    const rotPx = Math.abs(tangentPx) >= Math.abs(projectedPx) * 0.5 ? tangentPx : projectedPx;
    const nextDeg = startTransform.rotationDeg[axis] + rotPx * 0.75;
    return {
      rotationDeg: {
        [axis]: Number(nextDeg.toFixed(1)),
      },
    };
  }

  // scale: 正の最小値 0.05〜20 へ安全クランプ
  const nextScale = clampNumber(startTransform.scale[axis] + projectedPx * 0.012, 0.05, 20);
  return {
    scale: {
      [axis]: Number(nextScale.toFixed(3)),
    },
  };
}

function buildTransformGizmo2D(params: {
  viewProj: ReturnType<typeof mat4Multiply>;
  cameraEye: Vec3;
  object: Scene3DRenderObject;
  mode: Scene3DGizmoMode;
  width: number;
  height: number;
}): TransformGizmo2D | null {
  const { viewProj, cameraEye, object, mode, width, height } = params;
  const origin = object.transform.position;
  const originScreen = projectToScreen(viewProj, origin, width, height);
  if (!originScreen.visible) return null;

  const camDist = Math.max(
    1.2,
    Math.hypot(origin.x - cameraEye.x, origin.y - cameraEye.y, origin.z - cameraEye.z),
  );
  const axisWorldLen = clampNumber(camDist * 0.16, 0.55, 2.4);

  const axisDefs: ReadonlyArray<{
    axis: Scene3DGizmoAxis;
    label: "X" | "Y" | "Z";
    dir: Vec3;
    color: string;
  }> = [
    { axis: "x", label: "X", dir: { x: 1, y: 0, z: 0 }, color: "#f07171" },
    { axis: "y", label: "Y", dir: { x: 0, y: 1, z: 0 }, color: "#4fd18b" },
    { axis: "z", label: "Z", dir: { x: 0, y: 0, z: 1 }, color: "#6ba5ff" },
  ];

  const handles: TransformGizmoHandle2D[] = [];
  for (const def of axisDefs) {
    const tipWorld: Vec3 = {
      x: origin.x + def.dir.x * axisWorldLen,
      y: origin.y + def.dir.y * axisWorldLen,
      z: origin.z + def.dir.z * axisWorldLen,
    };
    const tipScreen = projectToScreen(viewProj, tipWorld, width, height);
    if (!tipScreen.visible) continue;
    const rawDx = tipScreen.x - originScreen.x;
    const rawDy = tipScreen.y - originScreen.y;
    const rawLen = Math.hypot(rawDx, rawDy);
    if (rawLen < 2) continue;
    // ハンドルが短すぎたり長すぎたりしても常に掴みやすい 52〜82px に収める
    const targetLen = clampNumber(rawLen, 52, 82);
    const screenDirX = rawDx / rawLen;
    const screenDirY = rawDy / rawLen;
    handles.push({
      axis: def.axis,
      label: def.label,
      endX: originScreen.x + screenDirX * targetLen,
      endY: originScreen.y + screenDirY * targetLen,
      screenDirX,
      screenDirY,
      color: def.color,
    });
  }

  if (handles.length === 0) return null;
  return {
    objectId: object.id,
    mode,
    originX: originScreen.x,
    originY: originScreen.y,
    handles,
  };
}

function projectToScreen(
  viewProj: ReturnType<typeof mat4Multiply>,
  point: Vec3,
  width: number,
  height: number,
): { x: number; y: number; depth: number; visible: boolean } {
  const projected = mat4ProjectPoint(viewProj, point);
  if (!projected.visible) {
    return { x: 0, y: 0, depth: projected.ndcZ, visible: false };
  }
  return {
    x: (projected.ndcX * 0.5 + 0.5) * width,
    y: (0.5 - projected.ndcY * 0.5) * height,
    depth: projected.clipW,
    visible: true,
  };
}

function buildGroundGridSegments(
  viewProj: ReturnType<typeof mat4Multiply>,
  width: number,
  height: number,
  isLightBackdrop: boolean,
): ProjectedLineSegment2D[] {
  const segments: ProjectedLineSegment2D[] = [];
  const halfExtent = 6;

  for (let i = -halfExtent; i <= halfExtent; i += 1) {
    const isMajor = i === 0;
    const isSubMajor = i % 2 === 0;

    // Z 方向ライン（X = i）
    const p1 = projectToScreen(viewProj, { x: i, y: 0, z: -halfExtent }, width, height);
    const p2 = projectToScreen(viewProj, { x: i, y: 0, z: halfExtent }, width, height);
    if (p1.visible && p2.visible) {
      segments.push({
        x1: p1.x,
        y1: p1.y,
        x2: p2.x,
        y2: p2.y,
        strokeStyle: isMajor
          ? isLightBackdrop
            ? "rgba(56, 118, 218, 0.58)"
            : "rgba(84, 148, 245, 0.72)"
          : isSubMajor
            ? isLightBackdrop
              ? "rgba(84, 96, 118, 0.24)"
              : "rgba(128, 138, 156, 0.25)"
            : isLightBackdrop
              ? "rgba(96, 108, 128, 0.14)"
              : "rgba(104, 112, 128, 0.14)",
        lineWidth: isMajor ? 1.35 : 1,
      });
    }

    // X 方向ライン（Z = i）
    const q1 = projectToScreen(viewProj, { x: -halfExtent, y: 0, z: i }, width, height);
    const q2 = projectToScreen(viewProj, { x: halfExtent, y: 0, z: i }, width, height);
    if (q1.visible && q2.visible) {
      segments.push({
        x1: q1.x,
        y1: q1.y,
        x2: q2.x,
        y2: q2.y,
        strokeStyle: isMajor
          ? isLightBackdrop
            ? "rgba(208, 74, 74, 0.58)"
            : "rgba(232, 96, 96, 0.72)"
          : isSubMajor
            ? isLightBackdrop
              ? "rgba(84, 96, 118, 0.24)"
              : "rgba(128, 138, 156, 0.25)"
            : isLightBackdrop
              ? "rgba(96, 108, 128, 0.14)"
              : "rgba(104, 112, 128, 0.14)",
        lineWidth: isMajor ? 1.35 : 1,
      });
    }
  }

  return segments;
}

function buildGizmoAxes(
  viewMatrix: ReturnType<typeof buildViewMatrix>,
  width: number,
  height: number,
): { center: readonly [number, number]; axes: GizmoAxis2D[] } {
  const centerX = Math.max(44, width - 48);
  const centerY = Math.min(height - 44, 48);
  const radius = 24;

  const rawAxes: Array<{ label: "X" | "Y" | "Z"; dir: Vec3; color: string }> = [
    { label: "X", dir: { x: 1, y: 0, z: 0 }, color: "#e56363" },
    { label: "Y", dir: { x: 0, y: 1, z: 0 }, color: "#4ac782" },
    { label: "Z", dir: { x: 0, y: 0, z: 1 }, color: "#5898f8" },
  ];

  const axes = rawAxes
    .map((axis) => {
      // ビュー行列の回転成分のみ適用
      const vx =
        viewMatrix[0] * axis.dir.x + viewMatrix[4] * axis.dir.y + viewMatrix[8] * axis.dir.z;
      const vy =
        viewMatrix[1] * axis.dir.x + viewMatrix[5] * axis.dir.y + viewMatrix[9] * axis.dir.z;
      const vz =
        viewMatrix[2] * axis.dir.x + viewMatrix[6] * axis.dir.y + viewMatrix[10] * axis.dir.z;
      return {
        label: axis.label,
        endX: centerX + vx * radius,
        endY: centerY - vy * radius,
        depth: vz,
        color: axis.color,
      };
    })
    .sort((a, b) => a.depth - b.depth);

  return { center: [centerX, centerY], axes };
}

/**
 * 3D シーン全体をバックフェースカリング＋深度ソート（Painter's algorithm）＋シェーディング済みの描画計画へ変換する。
 */
export function buildScene3DRenderPlan(options: Scene3DRenderOptions): Scene3DRenderPlan {
  const width = Math.max(1, options.width);
  const height = Math.max(1, options.height);
  const aspect = width / height;
  const viewMatrix = buildViewMatrix(options.camera);
  const projMatrix = buildProjectionMatrix(options.camera, aspect);
  const viewProj = mat4Multiply(projMatrix, viewMatrix);
  const cameraEye = computeCameraEye(options.camera);

  const isLightBackdrop =
    options.environment !== undefined &&
    getScene3DBackdropPreset(options.environment.backdropId).isLight &&
    (options.background?.mode ?? "studio") === "studio";

  const gridSegments =
    options.showGrid === false
      ? []
      : buildGroundGridSegments(viewProj, width, height, isLightBackdrop);
  const gizmo = buildGizmoAxes(viewMatrix, width, height);

  const effectiveShadingMode: LookDevShadingMode =
    options.shadingMode ?? (options.showWireframeOverlay ? "wireframe" : "pbr");

  const projectedTriangles: ProjectedTriangle2D[] = [];
  const textExtrusions: Scene3DTextExtrusionPlanItem[] = [];
  const studioRig = options.lightingRigId ? getStudioLightingRig(options.lightingRigId) : null;
  const envPreset = options.environment?.environmentPreset ?? "none";
  const envIntensity = options.environment?.environmentIntensity ?? 0.85;
  const rimLightIntensity = options.environment?.rimLightIntensity ?? 0;
  const hasStudioEnvironment = (envPreset !== "none" && envIntensity > 0) || rimLightIntensity > 0;
  const dofConfig = options.dof;
  const dofActive = Boolean(dofConfig?.enabled && dofConfig.blurRadius > 0.01);
  const dofResolvedFocusDistance = dofConfig
    ? resolveScene3DDofFocusDistance(dofConfig, options.camera)
    : options.camera.distance;
  let dofBlurredTriangleCount = 0;
  let totalTriangles = 0;
  let culledTriangles = 0;
  let visibleObjects = 0;
  let luminanceSum = 0;
  let redSum = 0;
  let greenSum = 0;
  let blueSum = 0;

  for (const obj of options.objects) {
    const materialPreset = obj.materialPreset ? getMaterialPreset3D(obj.materialPreset) : null;
    const effectiveOpacity =
      materialPreset?.id === "glass_clear"
        ? Math.min(obj.material.opacity, materialPreset.opacity)
        : obj.material.opacity;
    if (!obj.visible || effectiveOpacity <= 0.01) {
      continue;
    }
    visibleObjects += 1;
    const modelMatrix = mat4FromTransform(obj.transform);
    const worldVertices = obj.mesh.vertices.map((v) => mat4TransformPoint(modelMatrix, v));

    const isText3D = obj.kind === "text3d";
    const textExtrusionStyle = isText3D
      ? normalizeText3DExtrusionStyle({
          extrudeDepth: obj.extrudeDepth,
          sideShade: obj.sideShade,
          rimGlow: obj.rimGlow,
        })
      : null;
    const textExtrusionTriangles: Text3DExtrusionTriangleInput[] = [];
    let textDepthSum = 0;
    const objectTriStartIdx = projectedTriangles.length;
    let objectMinDepth = Number.POSITIVE_INFINITY;
    let objectMaxDepth = Number.NEGATIVE_INFINITY;

    for (const [i0, i1, i2] of obj.mesh.triangles) {
      totalTriangles += 1;
      const w0 = worldVertices[i0];
      const w1 = worldVertices[i1];
      const w2 = worldVertices[i2];
      if (!w0 || !w1 || !w2) {
        culledTriangles += 1;
        continue;
      }

      const center: Vec3 = {
        x: (w0.x + w1.x + w2.x) / 3,
        y: (w0.y + w1.y + w2.y) / 3,
        z: (w0.z + w1.z + w2.z) / 3,
      };
      let faceNormal = computeFaceNormal(w0, w1, w2);
      const toCamera = subVec3(cameraEye, center);
      const facing = dotVec3(faceNormal, toCamera);
      const isBackface = facing <= 0;

      if (isBackface) {
        if (
          effectiveShadingMode !== "normals" &&
          !obj.material.doubleSided &&
          !obj.material.wireframe &&
          effectiveShadingMode !== "wireframe" &&
          !options.showWireframeOverlay &&
          materialPreset?.id !== "glass_clear"
        ) {
          culledTriangles += 1;
          continue;
        }
        faceNormal = { x: -faceNormal.x, y: -faceNormal.y, z: -faceNormal.z };
      }

      const p0 = projectToScreen(viewProj, w0, width, height);
      const p1 = projectToScreen(viewProj, w1, width, height);
      const p2 = projectToScreen(viewProj, w2, width, height);
      if (!p0.visible || !p1.visible || !p2.visible) {
        culledTriangles += 1;
        continue;
      }

      const rawShaded =
        effectiveShadingMode === "clay"
          ? shadeClaySurface({
              normal: faceNormal,
              worldPos: center,
              cameraPos: cameraEye,
            })
          : effectiveShadingMode === "wireframe"
            ? shadeWireframeBaseSurface({
                normal: faceNormal,
                worldPos: center,
                cameraPos: cameraEye,
              })
            : effectiveShadingMode === "normals"
              ? shadeNormalDirectionSurface({
                  normal: faceNormal,
                  worldPos: center,
                  cameraPos: cameraEye,
                  isBackface,
                })
              : studioRig || materialPreset || hasStudioEnvironment
                ? shadeSurfaceWithStudioRig({
                    normal: faceNormal,
                    worldPos: center,
                    cameraPos: cameraEye,
                    material: obj.material,
                    materialPreset,
                    studioRig,
                    fallbackLighting: options.lighting,
                    environmentPreset: envPreset,
                    environmentIntensity: envIntensity,
                    rimLightIntensity,
                  })
                : shadeSurfacePoint({
                    normal: faceNormal,
                    worldPos: center,
                    cameraPos: cameraEye,
                    material: obj.material,
                    lighting: options.lighting,
                  });

      const lv0 = obj.mesh.vertices[i0];
      const lv1 = obj.mesh.vertices[i1];
      const lv2 = obj.mesh.vertices[i2];
      const isFrontCap =
        isText3D &&
        Boolean(lv0 && lv1 && lv2) &&
        lv0.z > 0 &&
        Math.abs(lv0.z - lv1.z) < 1e-4 &&
        Math.abs(lv1.z - lv2.z) < 1e-4;
      const isSideWall =
        isText3D &&
        Boolean(lv0 && lv1 && lv2) &&
        Math.max(lv0.z, lv1.z, lv2.z) - Math.min(lv0.z, lv1.z, lv2.z) > 1e-4;

      const sideShadeFactor =
        effectiveShadingMode === "pbr" && isSideWall && textExtrusionStyle
          ? clampNumber(1 - textExtrusionStyle.sideShade * 0.48, 0.22, 1)
          : 1;
      const shaded =
        sideShadeFactor < 0.999
          ? {
              r: Math.round(clampNumber(rawShaded.r * sideShadeFactor, 0, 255)),
              g: Math.round(clampNumber(rawShaded.g * sideShadeFactor, 0, 255)),
              b: Math.round(clampNumber(rawShaded.b * sideShadeFactor, 0, 255)),
              luminance: rawShaded.luminance * sideShadeFactor,
            }
          : rawShaded;

      const depth = (p0.depth + p1.depth + p2.depth) / 3;
      if (depth < objectMinDepth) objectMinDepth = depth;
      if (depth > objectMaxDepth) objectMaxDepth = depth;
      const isPureWireframe = obj.material.wireframe && effectiveShadingMode === "pbr";
      const isWireframeOverlay = effectiveShadingMode === "wireframe";
      const triOpacity = effectiveShadingMode === "pbr" ? effectiveOpacity : 1;
      luminanceSum += shaded.luminance;
      redSum += shaded.r;
      greenSum += shaded.g;
      blueSum += shaded.b;

      const defaultStrokeStyle =
        effectiveShadingMode === "normals"
          ? isBackface
            ? "rgba(255, 224, 96, 0.85)"
            : rgbToCss(shaded, 0.92)
          : effectiveShadingMode === "clay"
            ? rgbToCss(shaded, 0.95)
            : materialPreset?.id === "glass_clear"
              ? "rgba(218, 240, 255, 0.52)"
              : materialPreset?.id === "neon_emissive"
                ? "rgba(72, 244, 255, 0.48)"
                : rgbToCss(shaded, Math.min(1, triOpacity));

      const triPoints: readonly [
        readonly [number, number],
        readonly [number, number],
        readonly [number, number],
      ] = [
        [p0.x, p0.y],
        [p1.x, p1.y],
        [p2.x, p2.y],
      ];

      const dofBlurPx =
        dofActive && dofConfig
          ? computeScene3DDofBlurPx(depth, dofConfig, dofResolvedFocusDistance)
          : 0;
      if (dofBlurPx > 0.25) {
        dofBlurredTriangleCount += 1;
      }

      projectedTriangles.push({
        objectId: obj.id,
        selected: obj.selected,
        points: triPoints,
        depth,
        sortDepth: depth,
        fillStyle: rgbToCss(shaded, triOpacity),
        strokeStyle: isWireframeOverlay
          ? obj.selected
            ? "rgba(92, 225, 255, 0.92)"
            : "rgba(180, 218, 255, 0.72)"
          : isPureWireframe
            ? obj.selected
              ? "rgba(75, 141, 248, 0.9)"
              : "rgba(218, 226, 240, 0.55)"
            : effectiveShadingMode === "pbr" && obj.selected
              ? "rgba(75, 141, 248, 0.28)"
              : defaultStrokeStyle,
        opacity: triOpacity,
        wireframe: isPureWireframe,
        wireframeOverlay: isWireframeOverlay,
        isBackface,
        luminance: shaded.luminance,
        shadedRgb: { r: shaded.r, g: shaded.g, b: shaded.b },
        dofBlurPx,
      });

      if (effectiveShadingMode === "pbr" && isText3D && !isPureWireframe) {
        textDepthSum += depth;
        textExtrusionTriangles.push({
          points: triPoints,
          depth,
          opacity: triOpacity,
          shadedRgb: { r: shaded.r, g: shaded.g, b: shaded.b },
          isFrontCap,
        });
      }
    }

    if (
      effectiveShadingMode === "normals" &&
      projectedTriangles.length > objectTriStartIdx &&
      Number.isFinite(objectMinDepth) &&
      Number.isFinite(objectMaxDepth)
    ) {
      const objectDepthSpan = Math.max(0.25, objectMaxDepth - objectMinDepth) + 0.08;
      for (let tIdx = objectTriStartIdx; tIdx < projectedTriangles.length; tIdx += 1) {
        const tri = projectedTriangles[tIdx];
        if (tri.isBackface) {
          tri.sortDepth = tri.depth + objectDepthSpan;
        }
      }
    }

    if (
      isText3D &&
      textExtrusionStyle &&
      textExtrusionTriangles.length > 0 &&
      (textExtrusionStyle.extrudeDepth > 0 || textExtrusionStyle.rimGlow > 0.01)
    ) {
      const originWorld = mat4TransformPoint(modelMatrix, { x: 0, y: 0, z: 0 });
      const backStepWorld = mat4TransformPoint(modelMatrix, { x: 0, y: 0, z: -0.026 });
      const pOrigin = projectToScreen(viewProj, originWorld, width, height);
      const pBack = projectToScreen(viewProj, backStepWorld, width, height);
      let stepScreenX = pOrigin.visible && pBack.visible ? pBack.x - pOrigin.x : 0.45;
      let stepScreenY = pOrigin.visible && pBack.visible ? pBack.y - pOrigin.y : 0.35;
      const stepLen = Math.hypot(stepScreenX, stepScreenY);
      if (stepLen < 0.38) {
        stepScreenX += 0.42;
        stepScreenY += 0.32;
      } else if (stepLen > 2.6) {
        const ratio = 2.6 / stepLen;
        stepScreenX *= ratio;
        stepScreenY *= ratio;
      }

      textExtrusions.push({
        objectId: obj.id,
        extrudeDepth: textExtrusionStyle.extrudeDepth,
        sideShade: textExtrusionStyle.sideShade,
        rimGlow: textExtrusionStyle.rimGlow,
        stepScreenX,
        stepScreenY,
        rimColorHex:
          obj.material.emissiveIntensity > 0.1
            ? obj.material.emissiveHex
            : obj.material.baseColorHex,
        averageDepth: textDepthSum / textExtrusionTriangles.length,
        triangles: textExtrusionTriangles,
      });
    }
  }

  // Painter's algorithm: 奥（sortDepth が大きい）から手前（sortDepth が小さい）へソート
  projectedTriangles.sort((a, b) => (b.sortDepth ?? b.depth) - (a.sortDepth ?? a.depth));
  textExtrusions.sort((a, b) => b.averageDepth - a.averageDepth);

  const selectedObj = options.objects.find((obj) => obj.visible && obj.selected) ?? null;
  const transformGizmo =
    options.renderTarget !== "export" && options.showGizmo !== false && selectedObj
      ? buildTransformGizmo2D({
          viewProj,
          cameraEye,
          object: selectedObj,
          mode: options.gizmoMode ?? "translate",
          width,
          height,
        })
      : null;

  const drawnTriangles = projectedTriangles.length;
  return {
    gridSegments,
    triangles: projectedTriangles,
    textExtrusions,
    gizmoCenter: gizmo.center,
    gizmoAxes: options.showGizmo === false ? [] : gizmo.axes,
    transformGizmo,
    stats: {
      totalTriangles,
      drawnTriangles,
      culledTriangles,
      visibleObjects,
      averageLuminance: drawnTriangles > 0 ? luminanceSum / drawnTriangles : 0,
      averageRgb:
        drawnTriangles > 0
          ? {
              r: Math.round(redSum / drawnTriangles),
              g: Math.round(greenSum / drawnTriangles),
              b: Math.round(blueSum / drawnTriangles),
            }
          : { r: 0, g: 0, b: 0 },
      dofActive,
      dofBlurredTriangleCount,
      dofResolvedFocusDistance,
    },
  };
}

/**
 * 3D シーンを HTML5 Canvas 2D コンテキストへリアルタイム描画する。
 * 環境背景・床接地影・床映り込み・3D グリッド床・3D文字押し出し厚み・シェーディング付きポリゴン・XYZ ギズモを一括描画する。
 */
export function renderScene3DToCanvas(
  ctx: CanvasRenderingContext2D,
  options: Scene3DRenderOptions,
): Scene3DRenderPlan {
  const width = Math.max(1, options.width);
  const height = Math.max(1, options.height);
  const background = options.background ?? { mode: "studio" };
  const studioRig = options.lightingRigId ? getStudioLightingRig(options.lightingRigId) : null;
  const renderTarget: Scene3DRenderTarget = options.renderTarget ?? "viewport";
  const effectiveEnvironment: Scene3DEnvironmentConfig = options.environment
    ? normalizeScene3DEnvironment(options.environment)
    : {
        backdropId: "studio_dark",
        environmentPreset: "none",
        environmentIntensity: 0.85,
        rimLightIntensity: 0,
        contactShadowEnabled: false,
        shadowOpacity: 0,
        shadowBlur: 0.55,
        floorReflection: 0,
      };

  const aspect = width / height;
  const viewProj = mat4Multiply(
    buildProjectionMatrix(options.camera, aspect),
    buildViewMatrix(options.camera),
  );

  ctx.clearRect(0, 0, width, height);

  // 1. 環境背景＆プロダクト展示台（透過合成用 + export 時は完全 alpha=0 を維持）
  const backdropResult = renderScene3DBackdropAndFloor(ctx, {
    width,
    height,
    environment: effectiveEnvironment,
    backgroundMode: background.mode,
    imageSource: background.imageSource,
    studioRig,
    viewProj,
    objects: options.objects,
    renderTarget,
    phase: "backdrop_only",
  });

  const plan = buildScene3DRenderPlan(options);

  // 2. 3D グリッド床
  for (const seg of plan.gridSegments) {
    ctx.beginPath();
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
    ctx.strokeStyle = seg.strokeStyle;
    ctx.lineWidth = seg.lineWidth;
    ctx.stroke();
  }

  // 3. 床映り込み＆ソフト接地影（グリッドの上・3D 本体の下へ自然に接地）
  const floorResult = renderScene3DBackdropAndFloor(ctx, {
    width,
    height,
    environment: effectiveEnvironment,
    backgroundMode: background.mode,
    imageSource: background.imageSource,
    studioRig,
    viewProj,
    objects: options.objects,
    renderTarget,
    phase: "floor_effects_only",
  });

  // 4. 3D 文字の多層押し出し厚み（背面層を奥→手前へ描画）
  let extrusionLayerPasses = 0;
  for (const item of plan.textExtrusions) {
    const extRes = render3DTextExtrusion(ctx, {
      triangles: item.triangles,
      extrudeDepth: item.extrudeDepth,
      sideShade: item.sideShade,
      rimGlow: item.rimGlow,
      stepScreenX: item.stepScreenX,
      stepScreenY: item.stepScreenY,
      rimColorHex: item.rimColorHex,
      phase: "back_layers",
    });
    extrusionLayerPasses += extRes.layerPasses;
  }

  // 5. 深度ソート済みポリゴン描画（被写界深度有効時は深度に応じた視覚ボケを適用）
  ctx.lineJoin = "round";
  const supportsFilter = "filter" in ctx;
  let activeFilter = "none";
  for (const tri of plan.triangles) {
    if (supportsFilter && plan.stats.dofActive) {
      const blurPx = tri.dofBlurPx ?? 0;
      const quantized = blurPx > 0.25 ? Math.round(blurPx * 2) / 2 : 0;
      const nextFilter = quantized > 0 ? `blur(${quantized}px)` : "none";
      if (nextFilter !== activeFilter) {
        ctx.filter = nextFilter;
        activeFilter = nextFilter;
      }
    }
    const [[x0, y0], [x1, y1], [x2, y2]] = tri.points;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();

    if (!tri.wireframe) {
      ctx.fillStyle = tri.fillStyle;
      ctx.fill();
    }
    if (tri.strokeStyle) {
      ctx.strokeStyle = tri.strokeStyle;
      ctx.lineWidth = tri.wireframeOverlay
        ? 1.05
        : tri.wireframe
          ? 1
          : tri.isBackface
            ? 1.15
            : 0.65;
      ctx.stroke();
    }
  }
  if (supportsFilter && activeFilter !== "none") {
    ctx.filter = "none";
  }

  // 6. 3D 文字の輪郭リム発光オーバーレイ
  for (const item of plan.textExtrusions) {
    if (item.rimGlow > 0.01) {
      render3DTextExtrusion(ctx, {
        triangles: item.triangles,
        extrudeDepth: item.extrudeDepth,
        sideShade: item.sideShade,
        rimGlow: item.rimGlow,
        stepScreenX: item.stepScreenX,
        stepScreenY: item.stepScreenY,
        rimColorHex: item.rimColorHex,
        phase: "rim_glow",
      });
    }
  }

  // 6.5 選択中オブジェクトの対話 X/Y/Z 変形ギズモ（プレビュー表示時のみ描画）
  if (renderTarget !== "export" && plan.transformGizmo) {
    const tg = plan.transformGizmo;
    const activeAxis = options.activeGizmoAxis ?? null;

    if (tg.mode === "rotate") {
      ctx.save();
      ctx.beginPath();
      ctx.arc(tg.originX, tg.originY, 44, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(226, 232, 240, 0.35)";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.restore();
    }

    for (const handle of tg.handles) {
      const isActive = activeAxis === handle.axis;
      const strokeColor = isActive ? "#ffffff" : handle.color;
      ctx.beginPath();
      ctx.moveTo(tg.originX, tg.originY);
      ctx.lineTo(handle.endX, handle.endY);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = isActive ? 3.5 : 2.5;
      ctx.stroke();

      if (tg.mode === "translate") {
        const angle = Math.atan2(handle.screenDirY, handle.screenDirX);
        const arrowLen = 10;
        ctx.beginPath();
        ctx.moveTo(handle.endX, handle.endY);
        ctx.lineTo(
          handle.endX - arrowLen * Math.cos(angle - 0.45),
          handle.endY - arrowLen * Math.sin(angle - 0.45),
        );
        ctx.lineTo(
          handle.endX - arrowLen * Math.cos(angle + 0.45),
          handle.endY - arrowLen * Math.sin(angle + 0.45),
        );
        ctx.closePath();
        ctx.fillStyle = strokeColor;
        ctx.fill();
      } else if (tg.mode === "scale") {
        ctx.fillStyle = strokeColor;
        ctx.fillRect(handle.endX - 5.5, handle.endY - 5.5, 11, 11);
      } else {
        ctx.beginPath();
        ctx.arc(handle.endX, handle.endY, isActive ? 8.5 : 7, 0, Math.PI * 2);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 2;
        ctx.fillStyle = "rgba(17, 19, 23, 0.85)";
        ctx.fill();
        ctx.stroke();
      }

      const labelX = handle.endX + handle.screenDirX * 14;
      const labelY = handle.endY + handle.screenDirY * 14;
      ctx.beginPath();
      ctx.arc(labelX, labelY, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = isActive ? handle.color : "rgba(17, 19, 23, 0.85)";
      ctx.fill();
      ctx.strokeStyle = handle.color;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.font = "700 9px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = isActive ? "#111317" : handle.color;
      ctx.fillText(handle.label, labelX, labelY + 0.5);
    }

    ctx.beginPath();
    ctx.arc(tg.originX, tg.originY, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = "#f8fafc";
    ctx.fill();
    ctx.strokeStyle = "#111317";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // 7. 右上 XYZ ギズモ軸
  if (plan.gizmoAxes.length > 0) {
    const [cx, cy] = plan.gizmoCenter;
    ctx.beginPath();
    ctx.arc(cx, cy, 30, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(20, 22, 27, 0.72)";
    ctx.fill();
    ctx.strokeStyle = "rgba(62, 68, 82, 0.85)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const axis of plan.gizmoAxes) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(axis.endX, axis.endY);
      ctx.strokeStyle = axis.color;
      ctx.lineWidth = 1.75;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(axis.endX, axis.endY, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = axis.color;
      ctx.fill();

      ctx.fillStyle = "#111317";
      ctx.fillText(axis.label, axis.endX, axis.endY + 0.5);
    }
  }

  plan.stats.contactShadowCount = floorResult.contactShadowCount;
  plan.stats.reflectionTriangleCount = floorResult.reflectionTriangleCount;
  plan.stats.extrusionLayerPasses = extrusionLayerPasses;
  plan.stats.transparentExport = backdropResult.transparentExport;

  return plan;
}
