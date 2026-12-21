import {
  buildProjectionMatrix,
  buildViewMatrix,
  type Camera3D,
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
  type StudioLightingRig,
  type StudioLightingRigId,
  shadeSurfaceWithStudioRig,
} from "./scene3dMotionLighting";

export interface Scene3DRenderObject {
  id: string;
  name: string;
  visible: boolean;
  selected: boolean;
  mesh: Mesh3D;
  transform: Transform3D;
  material: Material3D;
  materialPreset?: MaterialPreset3DId;
}

export interface Scene3DBackgroundSpec {
  mode: "studio" | "transparent" | "checker" | "image";
  imageSource?: CanvasImageSource | null;
}

export interface Scene3DRenderOptions {
  width: number;
  height: number;
  camera: Camera3D;
  lighting: LightingRig3D;
  lightingRigId?: StudioLightingRigId;
  objects: readonly Scene3DRenderObject[];
  background?: Scene3DBackgroundSpec;
  showGrid?: boolean;
  showGizmo?: boolean;
  showWireframeOverlay?: boolean;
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
  fillStyle: string;
  strokeStyle: string | null;
  opacity: number;
  wireframe: boolean;
  luminance: number;
  shadedRgb?: { r: number; g: number; b: number };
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
}

export interface Scene3DRenderPlan {
  gridSegments: ProjectedLineSegment2D[];
  triangles: ProjectedTriangle2D[];
  gizmoCenter: readonly [number, number];
  gizmoAxes: GizmoAxis2D[];
  stats: Scene3DRenderStats;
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
          ? "rgba(84, 148, 245, 0.72)"
          : isSubMajor
            ? "rgba(128, 138, 156, 0.25)"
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
          ? "rgba(232, 96, 96, 0.72)"
          : isSubMajor
            ? "rgba(128, 138, 156, 0.25)"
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

  const gridSegments =
    options.showGrid === false ? [] : buildGroundGridSegments(viewProj, width, height);
  const gizmo = buildGizmoAxes(viewMatrix, width, height);

  const projectedTriangles: ProjectedTriangle2D[] = [];
  const studioRig = options.lightingRigId ? getStudioLightingRig(options.lightingRigId) : null;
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

      if (facing <= 0) {
        if (
          !obj.material.doubleSided &&
          !obj.material.wireframe &&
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

      const shaded =
        studioRig || materialPreset
          ? shadeSurfaceWithStudioRig({
              normal: faceNormal,
              worldPos: center,
              cameraPos: cameraEye,
              material: obj.material,
              materialPreset,
              studioRig,
              fallbackLighting: options.lighting,
            })
          : shadeSurfacePoint({
              normal: faceNormal,
              worldPos: center,
              cameraPos: cameraEye,
              material: obj.material,
              lighting: options.lighting,
            });

      const depth = (p0.depth + p1.depth + p2.depth) / 3;
      const isWireframe = obj.material.wireframe || Boolean(options.showWireframeOverlay);
      luminanceSum += shaded.luminance;
      redSum += shaded.r;
      greenSum += shaded.g;
      blueSum += shaded.b;

      const defaultStrokeStyle =
        materialPreset?.id === "glass_clear"
          ? "rgba(218, 240, 255, 0.52)"
          : materialPreset?.id === "neon_emissive"
            ? "rgba(72, 244, 255, 0.48)"
            : rgbToCss(shaded, Math.min(1, effectiveOpacity));

      projectedTriangles.push({
        objectId: obj.id,
        selected: obj.selected,
        points: [
          [p0.x, p0.y],
          [p1.x, p1.y],
          [p2.x, p2.y],
        ],
        depth,
        fillStyle: rgbToCss(shaded, effectiveOpacity),
        strokeStyle: isWireframe
          ? obj.selected
            ? "rgba(75, 141, 248, 0.9)"
            : "rgba(218, 226, 240, 0.55)"
          : obj.selected
            ? "rgba(75, 141, 248, 0.28)"
            : defaultStrokeStyle,
        opacity: effectiveOpacity,
        wireframe: isWireframe,
        luminance: shaded.luminance,
        shadedRgb: { r: shaded.r, g: shaded.g, b: shaded.b },
      });
    }
  }

  // Painter's algorithm: 奥（depth が大きい）から手前（depth が小さい）へソート
  projectedTriangles.sort((a, b) => b.depth - a.depth);

  const drawnTriangles = projectedTriangles.length;
  return {
    gridSegments,
    triangles: projectedTriangles,
    gizmoCenter: gizmo.center,
    gizmoAxes: options.showGizmo === false ? [] : gizmo.axes,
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
    },
  };
}

function drawCheckerBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const tile = 16;
  ctx.fillStyle = "#1c1e22";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#252930";
  for (let y = 0; y < height; y += tile) {
    const rowOffset = (Math.floor(y / tile) % 2) * tile;
    for (let x = rowOffset; x < width; x += tile * 2) {
      ctx.fillRect(x, y, tile, tile);
    }
  }
}

function drawStudioBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  studioRig?: StudioLightingRig | null,
): void {
  const topHex = studioRig?.backdropTopHex ?? "#191c22";
  const bottomHex = studioRig?.backdropBottomHex ?? "#111317";
  if (typeof ctx.createLinearGradient === "function") {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, topHex);
    grad.addColorStop(0.65, bottomHex);
    grad.addColorStop(1, bottomHex);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = bottomHex;
  }
  ctx.fillRect(0, 0, width, height);
}

/**
 * 3D シーンを HTML5 Canvas 2D コンテキストへリアルタイム描画する。
 * 背景画像/動画上への透過合成、3D グリッド床、シェーディング付きポリゴン、XYZ ギズモを一括描画する。
 */
export function renderScene3DToCanvas(
  ctx: CanvasRenderingContext2D,
  options: Scene3DRenderOptions,
): Scene3DRenderPlan {
  const width = Math.max(1, options.width);
  const height = Math.max(1, options.height);
  const background = options.background ?? { mode: "studio" };
  const studioRig = options.lightingRigId ? getStudioLightingRig(options.lightingRigId) : null;

  ctx.clearRect(0, 0, width, height);

  if (background.mode === "studio") {
    drawStudioBackdrop(ctx, width, height, studioRig);
  } else if (background.mode === "checker") {
    drawCheckerBackdrop(ctx, width, height);
  } else if (background.mode === "image") {
    drawCheckerBackdrop(ctx, width, height);
    if (background.imageSource && typeof ctx.drawImage === "function") {
      ctx.drawImage(background.imageSource, 0, 0, width, height);
    }
  }
  // background.mode === "transparent" の場合は透過背景のまま 3D レイヤーのみ描画する

  const plan = buildScene3DRenderPlan(options);

  // 1. 3D グリッド床
  for (const seg of plan.gridSegments) {
    ctx.beginPath();
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
    ctx.strokeStyle = seg.strokeStyle;
    ctx.lineWidth = seg.lineWidth;
    ctx.stroke();
  }

  // 2. 深度ソート済みポリゴン描画
  ctx.lineJoin = "round";
  for (const tri of plan.triangles) {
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
      ctx.lineWidth = tri.wireframe ? 1 : 0.65;
      ctx.stroke();
    }
  }

  // 3. 右上 XYZ ギズモ軸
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

  return plan;
}
