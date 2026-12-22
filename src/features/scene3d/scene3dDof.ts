/**
 * 3D スタジオの被写界深度（Z-Buffer ボケ）設定・プリセット・錯乱円計算と
 * マルチカメラ瞬時カット割りプリセットの純粋ドメインモジュール。
 *
 * Rust `scene3d::domain::dof`（`compute_coc_px` / `DepthOfFieldConfig`）と同一の数式・
 * 境界値を共有し、確認画面と書き出し（PNG / MP4）の一貫性を保つ。
 */

import { type Camera3D, type CameraKeyframe3D, clampNumber, cloneVec3 } from "./scene3dMath";

export type Scene3DDofPresetId = "sharp" | "portrait_bokeh" | "macro_bokeh" | "cinema_shallow";

export interface Scene3DDepthOfFieldConfig {
  enabled: boolean;
  /** ピント距離（ワールド単位, 0.1..=500.0） */
  focusDistance: number;
  /** ピントが合う奥行き幅（ワールド単位, 0.05..=200.0） */
  focusRange: number;
  /** 最大ボケ半径（出力ピクセル, 0.0..=24.0） */
  blurRadius: number;
  /** 有効時は評価済みカメラ位置から注視点までの距離へ自動でピントを合わせる */
  autoFocusSubject: boolean;
}

export interface Scene3DDofPresetSpec {
  readonly id: Scene3DDofPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly config: Scene3DDepthOfFieldConfig;
}

export const DEFAULT_SCENE3D_DOF: Scene3DDepthOfFieldConfig = {
  enabled: false,
  focusDistance: 5.0,
  focusRange: 1.2,
  blurRadius: 4.0,
  autoFocusSubject: true,
};

export const SCENE3D_DOF_PRESETS: readonly Scene3DDofPresetSpec[] = [
  {
    id: "sharp",
    label: "標準（くっきり）",
    shortLabel: "標準くっきり",
    description: "被写界深度ボケを無効にし、手前から奥までパンフォーカスで鮮明に描画します",
    config: {
      enabled: false,
      focusDistance: 5.0,
      focusRange: 1.2,
      blurRadius: 0.0,
      autoFocusSubject: true,
    },
  },
  {
    id: "portrait_bokeh",
    label: "ポートレート背景ボケ",
    shortLabel: "ポートレート",
    description: "主役をくっきり保ちながら背景と手前を自然に柔らかくボカす商品紹介向け設定",
    config: {
      enabled: true,
      focusDistance: 5.0,
      focusRange: 1.4,
      blurRadius: 6.0,
      autoFocusSubject: true,
    },
  },
  {
    id: "macro_bokeh",
    label: "マクロ接写ボケ",
    shortLabel: "マクロ接写",
    description: "ごく浅いピント面でディテールを際立たせ、前後を大胆にボカす接写表現",
    config: {
      enabled: true,
      focusDistance: 3.2,
      focusRange: 0.55,
      blurRadius: 11.0,
      autoFocusSubject: true,
    },
  },
  {
    id: "cinema_shallow",
    label: "シネマ浅深度",
    shortLabel: "シネマ浅深度",
    description: "映画レンズのような滑らかな前後ボケと立体感を生むシネマティック設定",
    config: {
      enabled: true,
      focusDistance: 5.5,
      focusRange: 0.85,
      blurRadius: 9.0,
      autoFocusSubject: true,
    },
  },
];

const DOF_PRESET_MAP = new Map<Scene3DDofPresetId, Scene3DDofPresetSpec>(
  SCENE3D_DOF_PRESETS.map((preset) => [preset.id, preset]),
);

export function getScene3DDofPreset(id: Scene3DDofPresetId): Scene3DDofPresetSpec {
  return DOF_PRESET_MAP.get(id) ?? SCENE3D_DOF_PRESETS[0];
}

export function createDefaultScene3DDepthOfField(): Scene3DDepthOfFieldConfig {
  return { ...DEFAULT_SCENE3D_DOF };
}

export function cloneScene3DDepthOfField(
  dof: Scene3DDepthOfFieldConfig,
): Scene3DDepthOfFieldConfig {
  return {
    enabled: Boolean(dof.enabled),
    focusDistance: clampNumber(dof.focusDistance, 0.1, 500),
    focusRange: clampNumber(dof.focusRange, 0.05, 200),
    blurRadius: clampNumber(dof.blurRadius, 0, 24),
    autoFocusSubject: Boolean(dof.autoFocusSubject),
  };
}

export function normalizeScene3DDepthOfField(
  raw?: Partial<Scene3DDepthOfFieldConfig> | null,
): Scene3DDepthOfFieldConfig {
  if (!raw || typeof raw !== "object") {
    return createDefaultScene3DDepthOfField();
  }
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_SCENE3D_DOF.enabled,
    focusDistance: clampNumber(
      typeof raw.focusDistance === "number" ? raw.focusDistance : DEFAULT_SCENE3D_DOF.focusDistance,
      0.1,
      500,
    ),
    focusRange: clampNumber(
      typeof raw.focusRange === "number" ? raw.focusRange : DEFAULT_SCENE3D_DOF.focusRange,
      0.05,
      200,
    ),
    blurRadius: clampNumber(
      typeof raw.blurRadius === "number" ? raw.blurRadius : DEFAULT_SCENE3D_DOF.blurRadius,
      0,
      24,
    ),
    autoFocusSubject:
      typeof raw.autoFocusSubject === "boolean"
        ? raw.autoFocusSubject
        : DEFAULT_SCENE3D_DOF.autoFocusSubject,
  };
}

/**
 * 評価済みカメラと DoF 設定から実効ピント距離を算出する。
 * `autoFocusSubject` が有効な場合はカメラ位置から注視点までの距離（`camera.distance`）を用いる。
 */
export function resolveScene3DDofFocusDistance(
  dof: Scene3DDepthOfFieldConfig,
  camera: Camera3D,
): number {
  if (dof.autoFocusSubject) {
    return clampNumber(camera.distance, 0.1, 500);
  }
  return clampNumber(dof.focusDistance, 0.1, 500);
}

/**
 * Rust `scene3d::domain::dof::compute_coc_px` と同一数式で対象深度のボケ半径 (px) を返す。
 */
export function computeScene3DDofBlurPx(
  depth: number,
  dof: Scene3DDepthOfFieldConfig,
  resolvedFocusDistance: number,
): number {
  if (!dof.enabled || !Number.isFinite(depth) || dof.blurRadius <= 0.01) {
    return 0;
  }
  const halfRange = Math.max(0.025, dof.focusRange * 0.5);
  const dist = Math.abs(depth - resolvedFocusDistance);
  if (dist <= halfRange) {
    return 0;
  }
  const excess = dist - halfRange;
  const scale = Math.max(0.25, dof.focusRange);
  const t = clampNumber(excess / (scale + 0.35 * excess), 0, 1);
  return t * clampNumber(dof.blurRadius, 0, 24);
}

/**
 * ワンクリックで適用できる「3アングル・カット割り（正面 → 斜めアップ → 俯瞰）」の
 * ホールド付きマルチカメラ・キーフレーム列を生成する。
 */
export function buildThreeAngleCutKeyframes(
  baseCamera: Camera3D,
  timelineDurationMs: number,
): CameraKeyframe3D[] {
  const safeDuration = Math.max(600, Math.round(timelineDurationMs));
  const cut2Ms = Math.round(safeDuration / 3);
  const cut3Ms = Math.round((safeDuration * 2) / 3);
  const target = cloneVec3(baseCamera.target);

  return [
    {
      timeMs: 0,
      target: cloneVec3(target),
      distance: 5.6,
      yawDeg: 0,
      pitchDeg: 8,
      fovDeg: 42,
      easing: "linear",
      hold: true,
    },
    {
      timeMs: cut2Ms,
      target: cloneVec3(target),
      distance: 3.6,
      yawDeg: 38,
      pitchDeg: 14,
      fovDeg: 34,
      easing: "linear",
      hold: true,
    },
    {
      timeMs: cut3Ms,
      target: cloneVec3(target),
      distance: 6.8,
      yawDeg: -28,
      pitchDeg: 58,
      fovDeg: 46,
      easing: "linear",
      hold: false,
    },
  ];
}
