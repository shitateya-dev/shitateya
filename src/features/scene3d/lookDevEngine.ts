/**
 * 3D スタジオ Look-Dev 検品エンジン:
 * - 4 種シェーディングモード（通常質感 / クレイ造形 / ワイヤー重ね / 法線・面向き確認）
 * - 純粋メッシュ診断（頂点数 / 三角形数 / 境界寸法 / 寸法比 / 法線・UV有無 / 縮退面・裏返り面検知）
 * - 4 面確認シート（正面 / 右側面 / 上面 / 斜め確認）の実ピクセル PNG レンダラー
 * - 共有素材ライブラリー登録フォームへのワンクリック引き継ぎペイロード生成
 */

import {
  getLookDevShadingModeSpec,
  isLookDevShadingMode,
  LOOK_DEV_SHADING_MODES,
  type LookDevShadingMode,
  type LookDevShadingModeSpec,
  shadeClaySurface,
  shadeNormalDirectionSurface,
  shadeWireframeBaseSurface,
} from "./lookDevShading";
import {
  type Camera3D,
  clampNumber,
  computeFitCameraForObjects,
  computeMeshBounds,
  crossVec3,
  dotVec3,
  lengthVec3,
  type Mesh3D,
  subVec3,
  type Vec3,
} from "./scene3dMath";
import { getMaterialPreset3D, getStudioLightingRig } from "./scene3dMotionLighting";
import { renderScene3DToCanvas, type Scene3DRenderPlan } from "./scene3dRenderer";
import { evaluateScene3DAtTime, type Scene3DObject, type Scene3DState } from "./scene3dStore";

export {
  getLookDevShadingModeSpec,
  isLookDevShadingMode,
  LOOK_DEV_SHADING_MODES,
  type LookDevShadingMode,
  type LookDevShadingModeSpec,
  shadeClaySurface,
  shadeNormalDirectionSurface,
  shadeWireframeBaseSurface,
};

export interface MeshDiagnostics {
  vertexCount: number;
  triangleCount: number;
  width: number;
  height: number;
  depth: number;
  aspectRatioLabel: string;
  hasNormals: boolean;
  hasUvs: boolean;
  degenerateTriangleCount: number;
  invertedFaceEstimateCount: number;
  windingSummaryJa: string;
  health: "ok" | "warning";
}

export type FourViewId = "front" | "side" | "top" | "perspective";

export interface FourViewCameraSpec {
  readonly id: FourViewId;
  readonly labelJa: string;
  readonly labelEn: string;
  readonly yawDeg: number;
  readonly pitchDeg: number;
}

export const FOUR_VIEW_SPECS: readonly FourViewCameraSpec[] = [
  { id: "front", labelJa: "正面", labelEn: "Front", yawDeg: 0, pitchDeg: 0 },
  { id: "side", labelJa: "右側面", labelEn: "Side", yawDeg: 90, pitchDeg: 0 },
  { id: "top", labelJa: "上面", labelEn: "Top", yawDeg: 0, pitchDeg: 85 },
  { id: "perspective", labelJa: "斜め確認", labelEn: "3/4 Perspective", yawDeg: 35, pitchDeg: 22 },
];

export interface FourViewQuadrantPlan {
  id: FourViewId;
  labelJa: string;
  labelEn: string;
  yawDeg: number;
  pitchDeg: number;
  rect: { x: number; y: number; width: number; height: number };
  camera: Camera3D;
  plan: Scene3DRenderPlan;
}

export interface FourViewContactSheetExtraOptions {
  shadingMode?: LookDevShadingMode;
  targetObjectId?: string | null;
  canvas?: HTMLCanvasElement | null;
  ctx?: CanvasRenderingContext2D | null;
}

export interface FourViewContactSheetResult {
  width: number;
  height: number;
  shadingMode: LookDevShadingMode;
  modelTitle: string;
  fileName: string;
  diagnostics: MeshDiagnostics;
  quadrants: FourViewQuadrantPlan[];
  canvas: HTMLCanvasElement | null;
  dataUrl: string | null;
}

export interface Scene3DAssetLibraryHandoff {
  kind: "model3d";
  title: string;
  sourcePath: string;
  tagsText: string;
  styleSummary: string;
  qualityNotes: string;
  diagnostics: MeshDiagnostics;
}

const DEGENERATE_AREA_EPSILON = 1e-8;
const DIMENSION_EPSILON = 1e-5;

function formatAspectRatioLabel(width: number, height: number, depth: number): string {
  const dims = [Math.max(0, width), Math.max(0, height), Math.max(0, depth)];
  const maxDim = Math.max(dims[0], dims[1], dims[2]);
  if (maxDim <= DIMENSION_EPSILON) {
    return "0.0 : 0.0 : 0.0";
  }
  const positiveDims = dims.filter((d) => d > DIMENSION_EPSILON);
  const minPositive = positiveDims.length > 0 ? Math.min(...positiveDims) : maxDim;
  const divisor = maxDim / minPositive <= 20 ? minPositive : maxDim;
  const parts = dims.map((d) => {
    const normalized = d / divisor;
    return normalized <= 0.005 ? "0.0" : normalized.toFixed(1);
  });
  return `${parts[0]} : ${parts[1]} : ${parts[2]}`;
}

/**
 * 3D メッシュの造形品質を純粋計算で診断する。
 * 頂点数・三角形数・境界寸法（W/H/D）・正規化寸法比・法線/UV有無・極小/縮退三角形数・面の向き所見を返す。
 */
export function computeMeshDiagnostics(mesh: Mesh3D, scale?: Vec3): MeshDiagnostics {
  const sx = Math.abs(scale?.x ?? 1);
  const sy = Math.abs(scale?.y ?? 1);
  const sz = Math.abs(scale?.z ?? 1);

  const bounds = computeMeshBounds(mesh);
  const width = Number((bounds.size.x * sx).toFixed(4));
  const height = Number((bounds.size.y * sy).toFixed(4));
  const depth = Number((bounds.size.z * sz).toFixed(4));
  const aspectRatioLabel = formatAspectRatioLabel(width, height, depth);

  const vertexCount = mesh.vertices.length;
  const triangleCount = mesh.triangles.length;

  let degenerateTriangleCount = 0;
  let validTriangleCount = 0;
  let signedVolume6 = 0;
  const directedEdgeCounts = new Map<string, number>();

  for (const [i0, i1, i2] of mesh.triangles) {
    if (
      i0 === i1 ||
      i1 === i2 ||
      i2 === i0 ||
      i0 < 0 ||
      i1 < 0 ||
      i2 < 0 ||
      i0 >= vertexCount ||
      i1 >= vertexCount ||
      i2 >= vertexCount
    ) {
      degenerateTriangleCount += 1;
      continue;
    }

    const v0 = mesh.vertices[i0];
    const v1 = mesh.vertices[i1];
    const v2 = mesh.vertices[i2];
    if (!v0 || !v1 || !v2) {
      degenerateTriangleCount += 1;
      continue;
    }

    const e1 = subVec3(v1, v0);
    const e2 = subVec3(v2, v0);
    const cross = crossVec3(e1, e2);
    const crossLen = lengthVec3(cross);
    const area = 0.5 * crossLen;

    if (!Number.isFinite(area) || area < DEGENERATE_AREA_EPSILON) {
      degenerateTriangleCount += 1;
      continue;
    }

    validTriangleCount += 1;

    // 境界中心基準の符号付き体積 (6 * V): 閉じた外向きメッシュ（複数パーツ・凹形状含む）では正、裏面反転では負
    const p0 = subVec3(v0, bounds.center);
    const p1 = subVec3(v1, bounds.center);
    const p2 = subVec3(v2, bounds.center);
    signedVolume6 += dotVec3(p0, crossVec3(p1, p2));

    // 有向ハーフエッジ整合性（頂点インデックス基準）: 隣接する2面が同一方向の辺を共有する場合は巻き順が矛盾（部分的裏返り）
    const edges = [`${i0}->${i1}`, `${i1}->${i2}`, `${i2}->${i0}`];
    for (const edge of edges) {
      directedEdgeCounts.set(edge, (directedEdgeCounts.get(edge) ?? 0) + 1);
    }
  }

  let conflictingHalfEdgeCount = 0;
  let sharedOppositeEdgeCount = 0;
  for (const [edge, count] of directedEdgeCounts.entries()) {
    if (count > 1) {
      conflictingHalfEdgeCount += count - 1;
    }
    const [a, b] = edge.split("->");
    if (directedEdgeCounts.has(`${b}->${a}`)) {
      sharedOppositeEdgeCount += 1;
    }
  }

  const signedVolume = signedVolume6 / 6;
  const isClosedLike = sharedOppositeEdgeCount >= validTriangleCount * 2;
  const clearlyInverted = isClosedLike && signedVolume < -1e-5;
  const partiallyInverted = conflictingHalfEdgeCount > 0;
  const invertedFaceEstimateCount = clearlyInverted
    ? validTriangleCount
    : Math.ceil(conflictingHalfEdgeCount / 2);

  const hasNormals = mesh.hasNormals !== undefined ? mesh.hasNormals : validTriangleCount > 0;
  const hasUvs = Boolean(mesh.hasUvs);

  let windingSummaryJa = "法線・面の向き良好（外向き整合）";
  let health: "ok" | "warning" = "ok";

  if (triangleCount === 0 || validTriangleCount === 0) {
    windingSummaryJa = "有効な三角形面がありません";
    health = "warning";
  } else if (degenerateTriangleCount > 0 && (clearlyInverted || partiallyInverted)) {
    windingSummaryJa = `縮退面 ${degenerateTriangleCount} 件・裏返り面の疑いあり（法線確認推奨）`;
    health = "warning";
  } else if (degenerateTriangleCount > 0) {
    windingSummaryJa = `縮退面 ${degenerateTriangleCount} 件を検出（ポリゴン整理推奨）`;
    health = "warning";
  } else if (clearlyInverted) {
    windingSummaryJa = "裏面反転の疑いあり（法線モードで確認推奨）";
    health = "warning";
  } else if (partiallyInverted) {
    windingSummaryJa = "一部に裏返り面の可能性あり（法線モードで確認推奨）";
    health = "warning";
  }

  return {
    vertexCount,
    triangleCount,
    width,
    height,
    depth,
    aspectRatioLabel,
    hasNormals,
    hasUvs,
    degenerateTriangleCount,
    invertedFaceEstimateCount,
    windingSummaryJa,
    health,
  };
}

export function resolvePrimaryScene3DObject(
  scene: Scene3DState,
  targetObjectId?: string | null,
): Scene3DObject | null {
  const preferredId = targetObjectId ?? scene.selectedObjectId;
  if (preferredId) {
    const exact = scene.objects.find((obj) => obj.id === preferredId);
    if (exact) return exact;
  }
  return scene.objects.find((obj) => obj.visible) ?? scene.objects[0] ?? null;
}

export function buildFourViewContactSheetFileName(modelTitle: string): string {
  const sanitized = modelTitle
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return `${sanitized || "scene3d_model"}_4view_sheet.png`;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.lineTo(x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.lineTo(x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.lineTo(x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.closePath();
}

/**
 * 現在の 3D シーンを正面・右側面・上面・斜め確認の 4 視点で 1 枚のスタジオシートへ描画する。
 * 現在選択中の Look-Dev シェーディングモード（通常質感 / クレイ / ワイヤー / 法線）をそのまま反映し、
 * 実ピクセル PNG 書き出し（`dataUrl` / `canvas`）と 4 象限の描画計画を返す。
 */
export function renderFourViewContactSheet(
  scene: Scene3DState,
  width = 1280,
  height = 720,
  extra?: FourViewContactSheetExtraOptions,
): FourViewContactSheetResult {
  const safeW = Math.max(320, Math.round(clampNumber(width, 320, 4096)));
  const safeH = Math.max(240, Math.round(clampNumber(height, 240, 4096)));
  const shadingMode: LookDevShadingMode = extra?.shadingMode ?? scene.shadingMode;
  const shadingSpec = getLookDevShadingModeSpec(shadingMode);

  const evaluated = evaluateScene3DAtTime(scene);
  const primaryObj = resolvePrimaryScene3DObject(scene, extra?.targetObjectId);
  const modelTitle = primaryObj?.name?.trim() || "3D シーン";
  const fileName = buildFourViewContactSheetFileName(modelTitle);
  const diagnostics: MeshDiagnostics = primaryObj
    ? computeMeshDiagnostics(primaryObj.mesh, primaryObj.transform.scale)
    : computeMeshDiagnostics({ name: modelTitle, vertices: [], triangles: [] });

  let canvas: HTMLCanvasElement | null = extra?.canvas ?? null;
  let ctx: CanvasRenderingContext2D | null = extra?.ctx ?? null;

  if (!ctx && !canvas && typeof document !== "undefined") {
    canvas = document.createElement("canvas");
    canvas.width = safeW;
    canvas.height = safeH;
  }
  if (!ctx && canvas) {
    if (canvas.width !== safeW) canvas.width = safeW;
    if (canvas.height !== safeH) canvas.height = safeH;
    ctx = canvas.getContext("2d");
  }

  const headerH = Math.round(clampNumber(safeH * 0.06, 36, 52));
  const footerH = Math.round(clampNumber(safeH * 0.05, 30, 44));
  const pad = 10;
  const gap = 8;
  const gridTop = headerH + pad;
  const gridW = safeW - pad * 2;
  const gridH = Math.max(120, safeH - headerH - footerH - pad * 2);
  const cellW = Math.floor((gridW - gap) / 2);
  const cellH = Math.floor((gridH - gap) / 2);

  // 4面図シート全体の下地
  if (ctx) {
    ctx.save();
    ctx.fillStyle = "#0e1015";
    ctx.fillRect(0, 0, safeW, safeH);

    // 上部ヘッダーバー
    ctx.fillStyle = "#151821";
    ctx.fillRect(0, 0, safeW, headerH);
    ctx.fillStyle = "#2b3140";
    ctx.fillRect(0, headerH - 1, safeW, 1);

    ctx.font = '600 13px "Inter", "Noto Sans JP", system-ui, sans-serif';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#e8ecf4";
    ctx.fillText(`SHITATEYA 3D LOOK-DEV  |  ${modelTitle}`, 16, headerH / 2);

    ctx.font = '500 11px "Inter", "Noto Sans JP", system-ui, sans-serif';
    ctx.textAlign = "right";
    ctx.fillStyle = "#8bc2ff";
    ctx.fillText(
      `表示モード: ${shadingSpec.label}  ·  ${safeW}×${safeH} PNG`,
      safeW - 16,
      headerH / 2,
    );
    ctx.restore();
  }

  const sheetEnvironment = {
    ...evaluated.environment,
    backdropId:
      evaluated.environment.backdropId === "transparent"
        ? ("studio_dark" as const)
        : evaluated.environment.backdropId,
  };

  const quadrants: FourViewQuadrantPlan[] = [];

  for (let idx = 0; idx < FOUR_VIEW_SPECS.length; idx += 1) {
    const spec = FOUR_VIEW_SPECS[idx];
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = pad + col * (cellW + gap);
    const y = gridTop + row * (cellH + gap);

    const baseCamera: Camera3D = {
      ...evaluated.camera,
      yawDeg: spec.yawDeg,
      pitchDeg: spec.pitchDeg,
      fovDeg: 40,
    };
    const fittedCamera = computeFitCameraForObjects(
      evaluated.renderObjects,
      baseCamera,
      cellW / Math.max(1, cellH),
      1.34,
    );

    let plan: Scene3DRenderPlan;

    if (ctx) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, cellW, cellH);
      ctx.clip();
      ctx.translate(x, y);

      plan = renderScene3DToCanvas(ctx, {
        width: cellW,
        height: cellH,
        camera: fittedCamera,
        lighting: evaluated.lighting,
        lightingRigId: evaluated.lightingRigId,
        objects: evaluated.renderObjects,
        environment: sheetEnvironment,
        renderTarget: "viewport",
        showGrid: spec.id !== "top",
        showGizmo: true,
        shadingMode,
        background: { mode: "studio" },
      });

      // 各象限のラベルバッジ（左上）
      const badgeLabel = `${spec.labelJa} (${spec.labelEn})`;
      const badgeW = Math.min(cellW - 24, Math.max(122, badgeLabel.length * 8.2 + 22));
      const badgeH = 22;
      drawRoundedRectPath(ctx, 10, 10, badgeW, badgeH, 4);
      ctx.fillStyle = "rgba(15, 18, 25, 0.84)";
      ctx.fill();
      ctx.strokeStyle = "rgba(92, 134, 214, 0.55)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = '600 11px "Inter", "Noto Sans JP", system-ui, sans-serif';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#eef2f8";
      ctx.fillText(badgeLabel, 18, 10 + badgeH / 2 + 0.5);

      // 象限のスタジオ枠線
      ctx.strokeStyle = "#313746";
      ctx.lineWidth = 1.25;
      ctx.strokeRect(0.5, 0.5, cellW - 1, cellH - 1);
      ctx.restore();
    } else {
      // Canvas2D が利用できない場合でも決定論的な 4 視点プランを構築
      plan = renderScene3DToCanvas(createNoopCanvasContext(), {
        width: cellW,
        height: cellH,
        camera: fittedCamera,
        lighting: evaluated.lighting,
        lightingRigId: evaluated.lightingRigId,
        objects: evaluated.renderObjects,
        environment: sheetEnvironment,
        renderTarget: "viewport",
        showGrid: spec.id !== "top",
        showGizmo: true,
        shadingMode,
        background: { mode: "studio" },
      });
    }

    quadrants.push({
      id: spec.id,
      labelJa: spec.labelJa,
      labelEn: spec.labelEn,
      yawDeg: spec.yawDeg,
      pitchDeg: spec.pitchDeg,
      rect: { x, y, width: cellW, height: cellH },
      camera: fittedCamera,
      plan,
    });
  }

  // 下部フッター（頂点数・三角形数・W×H×D 寸法・面の向き診断）
  if (ctx) {
    const footerY = safeH - footerH;
    ctx.save();
    ctx.fillStyle = "#151821";
    ctx.fillRect(0, footerY, safeW, footerH);
    ctx.fillStyle = "#2b3140";
    ctx.fillRect(0, footerY, safeW, 1);

    const footerLeft = `頂点: ${diagnostics.vertexCount.toLocaleString("ja-JP")}  ·  三角形: ${diagnostics.triangleCount.toLocaleString("ja-JP")}  ·  寸法 W×H×D: ${diagnostics.width.toFixed(2)} × ${diagnostics.height.toFixed(2)} × ${diagnostics.depth.toFixed(2)} (比率 ${diagnostics.aspectRatioLabel})`;
    ctx.font = '500 11px "JetBrains Mono", "Inter", "Noto Sans JP", monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#c9d2e3";
    ctx.fillText(footerLeft, 16, footerY + footerH / 2);

    ctx.font = '600 11px "Inter", "Noto Sans JP", system-ui, sans-serif';
    ctx.textAlign = "right";
    ctx.fillStyle = diagnostics.health === "ok" ? "#6ee7b7" : "#fbbf24";
    ctx.fillText(diagnostics.windingSummaryJa, safeW - 16, footerY + footerH / 2);
    ctx.restore();
  }

  let dataUrl: string | null = null;
  if (canvas && typeof canvas.toDataURL === "function") {
    try {
      dataUrl = canvas.toDataURL("image/png");
    } catch {
      dataUrl = null;
    }
  }

  return {
    width: safeW,
    height: safeH,
    shadingMode,
    modelTitle,
    fileName,
    diagnostics,
    quadrants,
    canvas,
    dataUrl,
  };
}

function createNoopCanvasContext(): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return {
    save: noop,
    restore: noop,
    translate: noop,
    scale: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    rect: noop,
    clip: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    arc: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineJoin: "round",
    font: "",
    textAlign: "left",
    textBaseline: "middle",
    shadowColor: "",
    shadowBlur: 0,
  } as unknown as CanvasRenderingContext2D;
}

function objectKindTagJa(kind: Scene3DObject["kind"]): string {
  switch (kind) {
    case "imported_glb":
      return "GLBモデル";
    case "imported_gltf":
      return "glTFモデル";
    case "imported_obj":
      return "OBJモデル";
    case "imported_stl":
      return "STLモデル";
    case "text3d":
      return "3D立体文字";
    default:
      return "3D造形";
  }
}

/**
 * 3D スタジオで現在選択中のモデルから、共有素材ライブラリー登録フォームへ引き継ぐ
 * メタデータ（種別 model3d・タイトル・ソースパス・造形品質診断メモ）を組み立てる。
 */
export function buildAssetLibraryHandoffFromScene3D(
  scene: Scene3DState,
  targetObjectId?: string | null,
): Scene3DAssetLibraryHandoff {
  const target = resolvePrimaryScene3DObject(scene, targetObjectId);
  const title = target?.name?.trim() || "3D スタジオモデル";
  const diagnostics = target
    ? computeMeshDiagnostics(target.mesh, target.transform.scale)
    : computeMeshDiagnostics({ name: title, vertices: [], triangles: [] });

  const rawSource = target?.sourceFileName?.trim() ?? "";
  let sourcePath: string;
  if (rawSource) {
    sourcePath =
      rawSource.includes("/") || rawSource.includes("\\") || rawSource.includes("://")
        ? rawSource
        : `local://${rawSource}`;
  } else {
    const slug = title
      .replace(/[\\/:*?"<>|\s]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40);
    sourcePath = `local://${slug || "scene3d_model"}.glb`;
  }

  const materialLabel = target?.materialPreset
    ? getMaterialPreset3D(target.materialPreset).label
    : "カスタムPBR";
  const lightingLabel = scene.useCustomLighting
    ? "カスタム照明"
    : getStudioLightingRig(scene.lightingRigId).label;
  const kindTag = target ? objectKindTagJa(target.kind) : "3D造形";
  const tags = ["3Dモデル", kindTag, "Look-Dev検品済"];
  if (target?.materialPreset) {
    tags.push(materialLabel);
  }

  const styleSummary = `${title}（質感: ${materialLabel} / 照明: ${lightingLabel}）`;
  const qualityNotes = [
    `頂点 ${diagnostics.vertexCount.toLocaleString("ja-JP")} / 三角形 ${diagnostics.triangleCount.toLocaleString("ja-JP")}`,
    `寸法 W×H×D: ${diagnostics.width.toFixed(2)} × ${diagnostics.height.toFixed(2)} × ${diagnostics.depth.toFixed(2)}（比率 ${diagnostics.aspectRatioLabel}）`,
    `法線: ${diagnostics.hasNormals ? "あり" : "なし"} / UV: ${diagnostics.hasUvs ? "あり" : "なし"} / 縮退面: ${diagnostics.degenerateTriangleCount} 件`,
    `造形検品所見: ${diagnostics.windingSummaryJa}`,
  ].join("\n");

  return {
    kind: "model3d",
    title,
    sourcePath,
    tagsText: tags.join(", "),
    styleSummary,
    qualityNotes,
    diagnostics,
  };
}
