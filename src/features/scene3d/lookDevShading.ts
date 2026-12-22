/**
 * 3D スタジオの Look-Dev シェーディング計算（通常質感 / クレイ造形 / ワイヤー重ね / 法線・面向き確認）。
 * UI・DOM・I/O へ依存しない純粋計算モジュール。
 */

import {
  clampNumber,
  dotVec3,
  normalizeVec3,
  type ShadedColorResult,
  subVec3,
  type Vec3,
} from "./scene3dMath";

export type LookDevShadingMode = "pbr" | "clay" | "wireframe" | "normals";

export interface LookDevShadingModeSpec {
  readonly id: LookDevShadingMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const LOOK_DEV_SHADING_MODES: readonly LookDevShadingModeSpec[] = [
  {
    id: "pbr",
    label: "通常質感",
    shortLabel: "通常質感",
    description: "スタジオ照明とマテリアル設定による標準の見た目でプレビュー",
  },
  {
    id: "clay",
    label: "クレイ造形",
    shortLabel: "クレイ",
    description: "色や光沢を除いたマット粘土表示で面の凹凸・曲率・シルエットを検品",
  },
  {
    id: "wireframe",
    label: "ワイヤー重ね",
    shortLabel: "ワイヤー",
    description: "造形の上にポリゴン辺を重ねて網目密度とトポロジーを確認",
  },
  {
    id: "normals",
    label: "法線・面向き",
    shortLabel: "法線",
    description: "法線方向を RGB で可視化し、裏返った面を警告色で即座に判別",
  },
];

const CLAY_KEY_DIR = normalizeVec3({ x: 0.52, y: 0.78, z: 0.68 });
const CLAY_FILL_DIR = normalizeVec3({ x: -0.68, y: -0.28, z: 0.48 });

export function isLookDevShadingMode(value: unknown): value is LookDevShadingMode {
  return value === "pbr" || value === "clay" || value === "wireframe" || value === "normals";
}

export function getLookDevShadingModeSpec(mode: LookDevShadingMode): LookDevShadingModeSpec {
  return LOOK_DEV_SHADING_MODES.find((item) => item.id === mode) ?? LOOK_DEV_SHADING_MODES[0];
}

/**
 * 彫刻・プロダクト検品向けのマット粘土（MatCap クレイ）シェーディング。
 * 柔らかなラップ拡散光＋わずかな寒色フィル＋輪郭を際立たせるリムライトで凹凸の視認性を高める。
 */
export function shadeClaySurface(params: {
  normal: Vec3;
  worldPos: Vec3;
  cameraPos: Vec3;
}): ShadedColorResult {
  const n = normalizeVec3(params.normal);
  const viewDir = normalizeVec3(subVec3(params.cameraPos, params.worldPos));

  const keyRaw = dotVec3(n, CLAY_KEY_DIR);
  const keyWrap = clampNumber((keyRaw + 0.35) / 1.35, 0, 1);
  const fillWrap = clampNumber((dotVec3(n, CLAY_FILL_DIR) + 0.2) / 1.2, 0, 1);

  const ndotv = clampNumber(dotVec3(n, viewDir), 0, 1);
  const rim = (1 - ndotv) ** 2.35 * 0.24;

  // 温かみのあるニュートラル粘土ベース (214, 203, 191)
  const ambient = 0.24;
  const keyGain = keyWrap * 0.66;
  const fillGain = fillWrap * 0.16;

  const rNorm = clampNumber(
    (ambient * 0.94 + keyGain * 1.02 + fillGain * 0.78) * 0.86 + rim * 0.96,
    0.08,
    0.98,
  );
  const gNorm = clampNumber(
    (ambient * 0.91 + keyGain * 0.97 + fillGain * 0.84) * 0.82 + rim * 0.94,
    0.08,
    0.96,
  );
  const bNorm = clampNumber(
    (ambient * 0.88 + keyGain * 0.91 + fillGain * 0.96) * 0.78 + rim * 0.92,
    0.08,
    0.94,
  );

  const r = Math.round(rNorm * 255);
  const g = Math.round(gNorm * 255);
  const b = Math.round(bNorm * 255);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

  return { r, g, b, luminance };
}

/**
 * ワイヤー重ね表示用の落ち着いた下地シェーディング。
 * ポリゴン辺（シアン系ライン）が背景やハイライトに埋もれないよう中明度ニュートラルへ整える。
 */
export function shadeWireframeBaseSurface(params: {
  normal: Vec3;
  worldPos: Vec3;
  cameraPos: Vec3;
}): ShadedColorResult {
  const clay = shadeClaySurface(params);
  const r = Math.round(clampNumber(clay.r * 0.44 + 14, 16, 132));
  const g = Math.round(clampNumber(clay.g * 0.48 + 18, 20, 146));
  const b = Math.round(clampNumber(clay.b * 0.56 + 26, 26, 168));
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return { r, g, b, luminance };
}

/**
 * 法線・面の向き確認シェーディング。
 * 表向き面はワールド法線 (nx, ny, nz) を RGB [0..255] へ写像し、
 * 裏返り面（カメラから見て背面向き）は鮮やかな警告クリムゾンで強調表示する。
 */
export function shadeNormalDirectionSurface(params: {
  normal: Vec3;
  worldPos: Vec3;
  cameraPos: Vec3;
  isBackface: boolean;
}): ShadedColorResult {
  const n = normalizeVec3(params.normal);
  if (params.isBackface) {
    const viewDir = normalizeVec3(subVec3(params.cameraPos, params.worldPos));
    const facingStrength = clampNumber(Math.abs(dotVec3(n, viewDir)), 0.2, 1);
    const r = Math.round(clampNumber(218 + facingStrength * 37, 210, 255));
    const g = Math.round(clampNumber(22 + facingStrength * 38, 18, 68));
    const b = Math.round(clampNumber(62 + facingStrength * 44, 54, 114));
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return { r, g, b, luminance };
  }

  const r = Math.round(clampNumber((n.x * 0.5 + 0.5) * 255, 0, 255));
  const g = Math.round(clampNumber((n.y * 0.5 + 0.5) * 255, 0, 255));
  const b = Math.round(clampNumber((n.z * 0.5 + 0.5) * 255, 0, 255));
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return { r, g, b, luminance };
}
