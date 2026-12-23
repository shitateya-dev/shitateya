import { getScene3DBackdropPreset, getStudioEnvPreset } from "./scene3dEnvironment";
import { getMaterialPreset3D, getStudioLightingRig } from "./scene3dMotionLighting";
import type { Scene3DCameraBookmark, Scene3DCustomLightingRig } from "./scene3dRigPresetStore";
import type { Scene3DObject, Scene3DState } from "./scene3dStore";

function escapeMarkdownCell(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function objectKindLabel(kind: Scene3DObject["kind"]): string {
  switch (kind) {
    case "primitive":
      return "基本形状";
    case "text3d":
      return "立体文字";
    case "imported_obj":
      return "OBJ モデル";
    case "imported_glb":
      return "GLB モデル";
    case "imported_gltf":
      return "glTF モデル";
    case "imported_stl":
      return "STL モデル";
  }
}

function fmtVec3(v: { x: number; y: number; z: number }): string {
  return `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;
}

function resolveMaterialLabel(obj: Scene3DObject): string {
  if (obj.materialPreset) {
    return getMaterialPreset3D(obj.materialPreset).label;
  }
  return "カスタム";
}

function computeTotals(objects: readonly Scene3DObject[]): {
  vertices: number;
  triangles: number;
} {
  let vertices = 0;
  let triangles = 0;
  for (const obj of objects) {
    vertices += obj.mesh.vertices.length;
    triangles += obj.mesh.triangles.length;
  }
  return { vertices, triangles };
}

export function buildScene3DSpecMarkdown(
  scene: Scene3DState,
  cameraBookmarks: readonly Scene3DCameraBookmark[],
  customLightingRigs: readonly Scene3DCustomLightingRig[],
): string {
  const totals = computeTotals(scene.objects);
  const rig = getStudioLightingRig(scene.lightingRigId);
  const envPreset = getStudioEnvPreset(scene.environment.environmentPreset);
  const backdropPreset = getScene3DBackdropPreset(scene.environment.backdropId);
  const activeLightingLabel = scene.useCustomLighting
    ? `カスタム（${rig.shortLabel}系）`
    : rig.label;

  const lines: string[] = [
    "# 3D シーン構成仕様書",
    "",
    "## 概要",
    `- 配置オブジェクト数: ${scene.objects.length} 件`,
    `- 総頂点数 / 総ポリゴン数: ${totals.vertices.toLocaleString("ja-JP")} / ${totals.triangles.toLocaleString("ja-JP")}`,
    `- 現在の照明構成: ${activeLightingLabel}`,
    `- 環境映り込み / 背景: ${envPreset.label} / ${scene.backgroundMode === "image" ? "背景合成" : backdropPreset.label}`,
    `- 保存済みカメラ構図: ${cameraBookmarks.length} 件`,
    `- 保存済み自作照明リグ: ${customLightingRigs.length} 件`,
    "",
    "## カメラ・被写界深度",
    `| 項目 | 設定値 |`,
    `| --- | --- |`,
    `| 注視点 | ${fmtVec3(scene.camera.target)} |`,
    `| 距離 | ${scene.camera.distance.toFixed(2)} |`,
    `| 水平角 / 上下角 | ${scene.camera.yawDeg.toFixed(1)}° / ${scene.camera.pitchDeg.toFixed(1)}° |`,
    `| 画角 | ${scene.camera.fovDeg.toFixed(0)}° |`,
    `| 被写界深度 | ${scene.dof.enabled ? `有効（ピント ${scene.dof.focusDistance.toFixed(1)}m / 幅 ${scene.dof.focusRange.toFixed(2)} / ボケ ${scene.dof.blurRadius.toFixed(1)}px）` : "無効"} |`,
    "",
    "## 照明・床表現",
    `| 項目 | 設定値 |`,
    `| --- | --- |`,
    `| 平行光（主照明） | ${scene.lighting.directional.enabled ? `有効（光量 ${scene.lighting.directional.intensity.toFixed(2)} / 方向 ${fmtVec3(scene.lighting.directional.direction)}）` : "無効"} |`,
    `| 環境光 | 光量 ${scene.lighting.ambient.intensity.toFixed(2)} |`,
    `| ポイントライト（輪郭光） | ${scene.lighting.point.enabled ? `有効（光量 ${scene.lighting.point.intensity.toFixed(2)} / 位置 ${fmtVec3(scene.lighting.point.position)}）` : "無効"} |`,
    `| 接地影 / 床映り込み | ${scene.environment.contactShadowEnabled ? `有効（濃さ ${scene.environment.shadowOpacity.toFixed(2)} / 広がり ${scene.environment.shadowBlur.toFixed(2)}）` : "無効"} / ${scene.environment.floorReflection.toFixed(2)} |`,
    "",
    "## 配置オブジェクト一覧",
  ];

  if (scene.objects.length === 0) {
    lines.push("配置されているオブジェクトはありません。");
  } else {
    lines.push("| 名称 | 種別 | 頂点/面 | 位置 | 回転 | スケール | 質感 | 状態 |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const obj of scene.objects) {
      const status = `${obj.visible ? "表示" : "非表示"}${obj.locked ? "・ロック" : ""}`;
      lines.push(
        `| ${escapeMarkdownCell(obj.name)} | ${objectKindLabel(obj.kind)} | ${obj.mesh.vertices.length}/${obj.mesh.triangles.length} | ${fmtVec3(obj.transform.position)} | ${fmtVec3(obj.transform.rotationDeg)} | ${fmtVec3(obj.transform.scale)} | ${resolveMaterialLabel(obj)} | ${status} |`,
      );
    }
  }

  lines.push("", "## 保存済みカメラ構図ブックマーク");
  if (cameraBookmarks.length === 0) {
    lines.push("保存済みのカメラ構図はありません。");
  } else {
    lines.push("| 名称 | 画角 | 距離 | 水平角 / 上下角 | 被写界深度 | メモ |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const bm of cameraBookmarks) {
      lines.push(
        `| ${escapeMarkdownCell(bm.name)} | ${bm.camera.fovDeg.toFixed(0)}° | ${bm.camera.distance.toFixed(2)} | ${bm.camera.yawDeg.toFixed(1)}° / ${bm.camera.pitchDeg.toFixed(1)}° | ${bm.dof.enabled ? "有効" : "無効"} | ${escapeMarkdownCell(bm.memo || "—")} |`,
      );
    }
  }

  lines.push("", "## 自作スタジオ照明リグ");
  if (customLightingRigs.length === 0) {
    lines.push("保存済みの自作照明リグはありません。");
  } else {
    lines.push("| 名称 | ベース照明 | 主光 / 環境光 / 輪郭光 | 環境映り込み | メモ |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const custom of customLightingRigs) {
      const base = getStudioLightingRig(custom.baseRigId);
      const env = getStudioEnvPreset(custom.environment.environmentPreset);
      lines.push(
        `| ${escapeMarkdownCell(custom.name)} | ${base.shortLabel} | ${custom.lighting.directional.intensity.toFixed(2)} / ${custom.lighting.ambient.intensity.toFixed(2)} / ${custom.lighting.point.intensity.toFixed(2)} | ${env.shortLabel} | ${escapeMarkdownCell(custom.memo || "—")} |`,
      );
    }
  }

  return lines.join("\n");
}

export function buildScene3DSpecCsv(
  scene: Scene3DState,
  cameraBookmarks: readonly Scene3DCameraBookmark[],
  customLightingRigs: readonly Scene3DCustomLightingRig[],
): string {
  const rows: string[][] = [["区分", "名称", "種別", "状態", "主要設定", "メモ"]];
  const totals = computeTotals(scene.objects);
  const rig = getStudioLightingRig(scene.lightingRigId);
  const envPreset = getStudioEnvPreset(scene.environment.environmentPreset);
  const backdropPreset = getScene3DBackdropPreset(scene.environment.backdropId);

  rows.push([
    "概要",
    "3D シーン",
    "集計",
    `${scene.objects.length}件`,
    `頂点 ${totals.vertices} / ポリゴン ${totals.triangles}`,
    `構図 ${cameraBookmarks.length}件・自作照明 ${customLightingRigs.length}件`,
  ]);

  rows.push([
    "カメラ",
    "メインカメラ",
    "現在値",
    scene.dof.enabled ? "被写界深度ON" : "被写界深度OFF",
    `画角 ${scene.camera.fovDeg.toFixed(0)}° / 距離 ${scene.camera.distance.toFixed(2)} / 水平 ${scene.camera.yawDeg.toFixed(1)}° / 上下 ${scene.camera.pitchDeg.toFixed(1)}°`,
    `注視点 ${fmtVec3(scene.camera.target)}`,
  ]);

  rows.push([
    "照明",
    scene.useCustomLighting ? `カスタム（${rig.shortLabel}系）` : rig.label,
    envPreset.label,
    scene.backgroundMode === "image" ? "背景合成" : backdropPreset.label,
    `主光 ${scene.lighting.directional.intensity.toFixed(2)} / 環境光 ${scene.lighting.ambient.intensity.toFixed(2)} / 輪郭光 ${scene.lighting.point.intensity.toFixed(2)}`,
    `接地影 ${scene.environment.contactShadowEnabled ? "ON" : "OFF"} / 床映り込み ${scene.environment.floorReflection.toFixed(2)}`,
  ]);

  for (const obj of scene.objects) {
    rows.push([
      "オブジェクト",
      obj.name,
      objectKindLabel(obj.kind),
      `${obj.visible ? "表示" : "非表示"}${obj.locked ? "・ロック" : ""}`,
      `頂点 ${obj.mesh.vertices.length} / 面 ${obj.mesh.triangles.length} / 質感 ${resolveMaterialLabel(obj)}`,
      `位置 ${fmtVec3(obj.transform.position)} / 回転 ${fmtVec3(obj.transform.rotationDeg)} / 拡大 ${fmtVec3(obj.transform.scale)}`,
    ]);
  }

  for (const bm of cameraBookmarks) {
    rows.push([
      "カメラ構図",
      bm.name,
      "ブックマーク",
      bm.dof.enabled ? "被写界深度ON" : "被写界深度OFF",
      `画角 ${bm.camera.fovDeg.toFixed(0)}° / 距離 ${bm.camera.distance.toFixed(2)} / 水平 ${bm.camera.yawDeg.toFixed(1)}° / 上下 ${bm.camera.pitchDeg.toFixed(1)}°`,
      bm.memo,
    ]);
  }

  for (const custom of customLightingRigs) {
    const base = getStudioLightingRig(custom.baseRigId);
    rows.push([
      "照明リグ",
      custom.name,
      base.shortLabel,
      getStudioEnvPreset(custom.environment.environmentPreset).shortLabel,
      `主光 ${custom.lighting.directional.intensity.toFixed(2)} / 環境光 ${custom.lighting.ambient.intensity.toFixed(2)} / 輪郭光 ${custom.lighting.point.intensity.toFixed(2)}`,
      custom.memo,
    ]);
  }

  return `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\r\n")}`;
}
