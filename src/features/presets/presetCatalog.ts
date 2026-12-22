import {
  BEZIER_EASE_IN,
  BEZIER_EASE_IN_OUT,
  BEZIER_EASE_OUT,
  BEZIER_LINEAR,
  BEZIER_OVERSHOOT_POP,
  BEZIER_WHIP_SNAP,
  type CubicBezierCurve,
  cloneCubicBezier,
  validateCubicBezier,
} from "./bezierMath";

export type PresetCategory =
  | "transition"
  | "animation"
  | "effect"
  | "color_grade"
  | "crop_mask"
  | "subtitle_style"
  | "audio_mix"
  | "macro";

export type PresetBrowserTabId =
  | "all"
  | "transition"
  | "animation"
  | "effect_look"
  | "crop_mask"
  | "subtitle_style"
  | "audio_mix"
  | "my_macros";

export type PresetWorkspaceMode = "photo" | "timeline" | "audio" | "scene3d";

export interface PresetWorkspaceCompatibility {
  applicable: boolean;
  requiredWorkspaceLabel: string;
  reasonJa: string | null;
}

export type PresetParamValue =
  | {
      kind: "number";
      value: number;
    }
  | {
      kind: "range";
      value: number;
      min: number;
      max: number;
      step?: number | null;
      unit?: string | null;
    }
  | {
      kind: "color_hex";
      value: string;
    }
  | {
      kind: "text";
      value: string;
      options?: string[];
    }
  | {
      kind: "bool";
      value: boolean;
    };

export interface PresetKeyframeTemplate {
  property: string;
  normalized_time: number;
  value: number;
  curve?: CubicBezierCurve | null;
}

export interface PresetEffectTemplate {
  kind: string;
  enabled: boolean;
  intensity: number;
  color_hex?: string | null;
  secondary?: number | null;
  params: Record<string, PresetParamValue>;
}

export interface PresetColorTemplate {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  temperature: number;
  tint: number;
}

export type PresetMaskShape =
  "rectangle" | "rounded_rect" | "circle" | "ellipse" | "linear_gradient_fade";

export interface PresetMaskTemplate {
  shape: PresetMaskShape;
  aspect_ratio?: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  corner_radius: number;
  feather: number;
  gradient_angle_deg: number;
  invert: boolean;
  fit_cover: boolean;
}

export interface PresetSubtitleTemplate {
  font_family: string;
  font_size: number;
  font_weight: number;
  color_hex: string;
  outline_color_hex: string;
  outline_width: number;
  background_hex: string;
  background_opacity: number;
  position: "top" | "center" | "bottom";
  offset_x: number;
  offset_y: number;
  letter_spacing: number;
  animation: string;
}

export interface CreativePreset {
  id: string;
  name: string;
  category: PresetCategory;
  is_builtin: boolean;
  tags: string[];
  description: string;
  duration_ms: number | null;
  curve: CubicBezierCurve;
  parameters: Record<string, PresetParamValue>;
  keyframes: PresetKeyframeTemplate[];
  effects: PresetEffectTemplate[];
  color_grade: PresetColorTemplate | null;
  crop_mask: PresetMaskTemplate | null;
  subtitle_style: PresetSubtitleTemplate | null;
  source_preset_ids: string[];
}

export interface PresetTuningOverrides {
  new_id?: string | null;
  new_name?: string | null;
  new_description?: string | null;
  new_category?: PresetCategory | null;
  extra_tags?: string[];
  duration_ms?: number | null;
  curve?: CubicBezierCurve | null;
  parameter_overrides?: Record<string, PresetParamValue>;
  keyframes_override?: PresetKeyframeTemplate[] | null;
  effects_override?: PresetEffectTemplate[] | null;
  append_effects?: PresetEffectTemplate[];
  color_grade_override?: PresetColorTemplate | null;
  crop_mask_override?: PresetMaskTemplate | null;
  subtitle_style_override?: PresetSubtitleTemplate | null;
}

export interface PresetSearchQuery {
  tab?: PresetBrowserTabId;
  category?: PresetCategory | null;
  tag?: string | null;
  text?: string | null;
  builtin_only?: boolean;
  custom_only?: boolean;
}

export interface PresetBrowserTabMeta {
  id: PresetBrowserTabId;
  label: string;
  shortLabel: string;
}

export const PRESET_BROWSER_TABS: readonly PresetBrowserTabMeta[] = [
  { id: "all", label: "すべて", shortLabel: "すべて" },
  { id: "transition", label: "トランジション", shortLabel: "切替" },
  { id: "animation", label: "アニメーション", shortLabel: "動き" },
  { id: "effect_look", label: "エフェクト", shortLabel: "演出" },
  { id: "crop_mask", label: "切り抜き・マスク", shortLabel: "マスク" },
  { id: "subtitle_style", label: "字幕", shortLabel: "字幕" },
  { id: "audio_mix", label: "音響", shortLabel: "音響" },
  { id: "my_macros", label: "マイマクロ", shortLabel: "独自" },
] as const;

export const MAX_PRESET_ID_LEN = 128;
export const MAX_PRESET_DURATION_MS = 600_000;

export const AVAILABLE_EFFECT_KINDS: readonly {
  kind: string;
  label: string;
  defaultIntensity: number;
  defaultColorHex?: string;
}[] = [
  { kind: "gaussian_blur", label: "ガウスぼかし", defaultIntensity: 12 },
  { kind: "glow", label: "グロー光彩", defaultIntensity: 0.55, defaultColorHex: "#fff2df" },
  { kind: "rgb_split", label: "RGB 色ずれ", defaultIntensity: 0.35 },
  {
    kind: "vignette",
    label: "周辺減光ビネット",
    defaultIntensity: 0.35,
    defaultColorHex: "#0a0908",
  },
  { kind: "film_grain", label: "フィルムグレイン", defaultIntensity: 0.3 },
  {
    kind: "drop_shadow",
    label: "ドロップシャドウ",
    defaultIntensity: 0.45,
    defaultColorHex: "#000000",
  },
  { kind: "border", label: "フレーム枠線", defaultIntensity: 18, defaultColorHex: "#fafafa" },
  { kind: "flash", label: "フラッシュ閃光", defaultIntensity: 0.85, defaultColorHex: "#ffffff" },
  {
    kind: "light_leak",
    label: "ライトリーク光漏れ",
    defaultIntensity: 0.8,
    defaultColorHex: "#ffb347",
  },
  {
    kind: "film_burn",
    label: "フィルムバーン",
    defaultIntensity: 0.85,
    defaultColorHex: "#ff5e1a",
  },
  { kind: "scanline", label: "スキャンライン", defaultIntensity: 0.35, defaultColorHex: "#00f5ff" },
  { kind: "color_dip", label: "カラーディップ", defaultIntensity: 1.0, defaultColorHex: "#000000" },
  { kind: "wipe", label: "ワイプ掃き出し", defaultIntensity: 1.0, defaultColorHex: "#ffffff" },
] as const;

const CATEGORY_LABELS: Record<PresetCategory, string> = {
  transition: "トランジション",
  animation: "アニメーション",
  effect: "エフェクト",
  color_grade: "色調ルック",
  crop_mask: "切り抜き・マスク",
  subtitle_style: "字幕スタイル",
  audio_mix: "音響ミックス",
  macro: "独自マクロ",
};

const PARAMETER_LABELS: Record<string, string> = {
  blend_strength: "ブレンド強度",
  overlap_ratio: "重なり比率",
  dip_color: "ディップ色",
  hold_black_ratio: "暗転ホールド比率",
  flash_color: "フラッシュ色",
  exposure_boost: "露出ブースト",
  glow_amount: "グロー量",
  peak_zoom: "最大ズーム倍率",
  blur_strength: "ブラー強度",
  chromatic_aberration: "色収差",
  start_zoom: "開始ズーム倍率",
  end_zoom: "終了ズーム倍率",
  spin_angle_deg: "回転角",
  zoom_punch: "ズームパンチ",
  blur_radius: "ブラー半径",
  soft_opacity: "ソフト不透明度",
  leak_color: "光漏れ色",
  leak_intensity: "光漏れ強度",
  glow_spread: "光彩の広がり",
  rgb_offset_px: "RGB ずれ量",
  jitter_amount: "ジッター量",
  scanline_opacity: "走査線濃さ",
  burn_color: "焼け込み色",
  burn_intensity: "焼け込み強度",
  grain_amount: "粒子量",
  angle_deg: "角度",
  feather: "境界フェザー",
  edge_color: "エッジ色",
  pan_x_end: "終了パン X",
  pan_x_start: "開始パン X",
  start_scale: "開始スケール",
  target_scale: "到達スケール",
  travel_y: "縦移動距離",
  fade_in: "フェードイン併用",
  offset_x: "横オフセット",
  motion_blur: "モーションブラー",
  amplitude: "揺れ振幅",
  rotation_jitter_deg: "回転ジッター",
  overscan_zoom: "余白補正ズーム",
  peak_scale: "最大スケール",
  base_scale: "基準スケール",
  exposure: "露出",
  shadows_lift: "シャドウ持ち上げ",
  saturation: "彩度",
  temperature: "色温度",
  contrast: "コントラスト",
  vignette_amount: "ビネット量",
  grain_strength: "グレイン強度",
  vignette_strength: "ビネット強度",
  vignette_color: "ビネット色",
  glow_intensity: "グロー強度",
  glow_tint: "グロー色味",
  soft_blur: "ソフトブラー",
  border_px: "枠幅",
  border_color: "枠色",
  shadow_opacity: "影の濃さ",
  tilt_deg: "傾き角度",
  fit_cover: "全面フィット",
  focal_x: "注目点 X",
  focal_y: "注目点 Y",
  bar_height_ratio: "黒帯高さ比率",
  diameter: "直径比率",
  corner_radius: "角丸半径",
  fade_feather: "フェード幅",
  font_size: "文字サイズ",
  background_opacity: "背景座布団濃さ",
  letter_spacing: "字間",
  box_color: "ボックス背景色",
  accent_text_color: "アクセント文字色",
  highlight_bg: "見出し背景色",
  bgm_duck_db: "BGM 減衰量",
  attack_ms: "アタック時間",
  release_ms: "リリース時間",
  bgm_gain_db: "BGM 音量",
  ambient_gain_db: "環境音音量",
  fade_in_ms: "フェードイン時間",
};

const MASK_SHAPE_LABELS: Record<PresetMaskShape, string> = {
  rectangle: "矩形",
  rounded_rect: "角丸矩形",
  circle: "円形",
  ellipse: "楕円",
  linear_gradient_fade: "直線グラデーション",
};

const KEYFRAME_PROPERTY_LABELS: Record<string, string> = {
  zoom: "ズーム倍率",
  pan_x: "横位置",
  pan_y: "縦位置",
  rotation: "回転角",
  opacity: "不透明度",
  crop_x: "切り抜き X",
  crop_y: "切り抜き Y",
  crop_width: "切り抜き幅",
  crop_height: "切り抜き高さ",
  blur_radius: "ぼかし強度",
  blur: "ぼかし量",
  exposure: "露出",
};

export function formatCategoryLabel(category: PresetCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

export function formatParameterLabel(key: string): string {
  return PARAMETER_LABELS[key] ?? key;
}

export function formatEffectKindLabel(kind: string): string {
  const found = AVAILABLE_EFFECT_KINDS.find((item) => item.kind === kind);
  return found ? found.label : kind;
}

export function formatMaskShapeLabel(shape: PresetMaskShape): string {
  return MASK_SHAPE_LABELS[shape] ?? shape;
}

export function formatKeyframePropertyLabel(property: string): string {
  return KEYFRAME_PROPERTY_LABELS[property] ?? PARAMETER_LABELS[property] ?? property;
}

function rangeParam(
  value: number,
  min: number,
  max: number,
  step?: number,
  unit?: string,
): PresetParamValue {
  return {
    kind: "range",
    value,
    min,
    max,
    step: step ?? null,
    unit: unit ?? null,
  };
}

function colorParam(value: string): PresetParamValue {
  return { kind: "color_hex", value };
}

function boolParam(value: boolean): PresetParamValue {
  return { kind: "bool", value };
}

function kf(
  property: string,
  normalized_time: number,
  value: number,
  curve: CubicBezierCurve | null = null,
): PresetKeyframeTemplate {
  return {
    property,
    normalized_time,
    value,
    curve: curve ? cloneCubicBezier(curve) : null,
  };
}

function fx(
  kind: string,
  intensity: number,
  color_hex: string | null = null,
  secondary: number | null = null,
): PresetEffectTemplate {
  return {
    kind,
    enabled: true,
    intensity,
    color_hex,
    secondary,
    params: {},
  };
}

function colorGrade(partial: Partial<PresetColorTemplate>): PresetColorTemplate {
  return {
    exposure: partial.exposure ?? 0,
    contrast: partial.contrast ?? 0,
    highlights: partial.highlights ?? 0,
    shadows: partial.shadows ?? 0,
    saturation: partial.saturation ?? 0,
    temperature: partial.temperature ?? 0,
    tint: partial.tint ?? 0,
  };
}

/**
 * 35 built-in presets strictly mirrored from Rust `crates/shitateya-core/src/features/presets/domain/catalog.rs`:
 * - 11 transitions
 * - 7 animations
 * - 6 effects & color grades (3 effect + 3 color_grade)
 * - 5 crop & mask shapes
 * - 4 subtitle styles
 * - 2 audio mix presets
 */
const BUILTIN_PRESETS_RAW: readonly CreativePreset[] = [
  // === Transitions (11) ===
  {
    id: "builtin_transition_cross_dissolve",
    name: "クロスディゾルブ",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "dissolve", "smooth", "クロスディゾルブ"],
    description: "前後のクリップを滑らかな不透明度ブレンドで自然につなぐ定番トランジション",
    duration_ms: 500,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      blend_strength: rangeParam(1.0, 0.0, 1.0, 0.05),
      overlap_ratio: rangeParam(0.5, 0.1, 1.0, 0.05),
    },
    keyframes: [
      kf("opacity", 0.0, 0.0, BEZIER_EASE_IN_OUT),
      kf("opacity", 1.0, 1.0, BEZIER_EASE_IN_OUT),
    ],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_dip_to_black",
    name: "黒ディップ",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "dip", "black", "黒ディップ", "場面転換"],
    description: "一度黒画面へ沈めてから次のシーンを立ち上げる、時間経過や章の切り替え向け演出",
    duration_ms: 700,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      dip_color: colorParam("#000000"),
      hold_black_ratio: rangeParam(0.15, 0.0, 0.6, 0.05),
    },
    keyframes: [
      kf("opacity", 0.0, 1.0, BEZIER_EASE_IN),
      kf("opacity", 0.5, 0.0, BEZIER_EASE_OUT),
      kf("opacity", 1.0, 1.0, BEZIER_EASE_OUT),
    ],
    effects: [fx("color_dip", 1.0, "#000000", 0.15)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_white_flash",
    name: "白フラッシュ",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "flash", "white", "白フラッシュ", "ビート"],
    description: "ストロボのような白飛びフラッシュで勢いよくカットをつなぐビート合わせ向け演出",
    duration_ms: 320,
    curve: BEZIER_WHIP_SNAP,
    parameters: {
      flash_color: colorParam("#ffffff"),
      exposure_boost: rangeParam(2.4, 0.5, 4.5, 0.1, "EV"),
      glow_amount: rangeParam(0.65, 0.0, 1.0, 0.05),
    },
    keyframes: [
      kf("exposure", 0.0, 0.0, BEZIER_EASE_IN),
      kf("exposure", 0.45, 2.4, BEZIER_WHIP_SNAP),
      kf("exposure", 1.0, 0.0, BEZIER_EASE_OUT),
    ],
    effects: [fx("flash", 0.9, "#ffffff", null), fx("glow", 0.65, "#ffffff", null)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_whip_zoom_in",
    name: "ホイップズームイン",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "zoom", "whip", "ホイップズームイン", "ダイナミック"],
    description:
      "急加速カーブで被写体中心へ吸い込まれるようにズームインし、モーションブラーで切り替える演出",
    duration_ms: 400,
    curve: BEZIER_WHIP_SNAP,
    parameters: {
      peak_zoom: rangeParam(2.6, 1.1, 6.0, 0.1, "x"),
      blur_strength: rangeParam(18.0, 0.0, 50.0, 1.0, "px"),
      chromatic_aberration: rangeParam(0.25, 0.0, 1.0, 0.05),
    },
    keyframes: [
      kf("zoom", 0.0, 1.0, BEZIER_WHIP_SNAP),
      kf("zoom", 0.5, 2.6, BEZIER_WHIP_SNAP),
      kf("zoom", 1.0, 1.0, BEZIER_EASE_OUT),
    ],
    effects: [fx("gaussian_blur", 18.0, null, 0.5), fx("rgb_split", 0.25, null, null)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_whip_zoom_out",
    name: "ホイップズームアウト",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "zoom", "whip", "ホイップズームアウト", "ダイナミック"],
    description: "急激にカメラを引くスピード感とブラーで次カットへ引き継ぐトランジション",
    duration_ms: 400,
    curve: BEZIER_WHIP_SNAP,
    parameters: {
      start_zoom: rangeParam(2.4, 1.1, 6.0, 0.1, "x"),
      blur_strength: rangeParam(16.0, 0.0, 50.0, 1.0, "px"),
    },
    keyframes: [kf("zoom", 0.0, 2.4, BEZIER_WHIP_SNAP), kf("zoom", 1.0, 1.0, BEZIER_EASE_OUT)],
    effects: [fx("gaussian_blur", 16.0, null, 0.5)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_spin_rotate",
    name: "スピン回転",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "spin", "rotate", "スピン回転", "ショート動画"],
    description: "画面を勢いよく回転させてブラー越しに次カットへつなぐスピントランジション",
    duration_ms: 450,
    curve: BEZIER_WHIP_SNAP,
    parameters: {
      spin_angle_deg: rangeParam(180.0, -720.0, 720.0, 15.0, "deg"),
      blur_strength: rangeParam(14.0, 0.0, 50.0, 1.0, "px"),
      zoom_punch: rangeParam(1.25, 1.0, 3.0, 0.05, "x"),
    },
    keyframes: [
      kf("rotation", 0.0, 0.0, BEZIER_WHIP_SNAP),
      kf("rotation", 1.0, 180.0, BEZIER_WHIP_SNAP),
      kf("zoom", 0.0, 1.0, BEZIER_EASE_IN),
      kf("zoom", 0.5, 1.25, BEZIER_EASE_OUT),
      kf("zoom", 1.0, 1.0, BEZIER_EASE_OUT),
    ],
    effects: [fx("gaussian_blur", 14.0, null, 0.5)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_blur_dissolve",
    name: "ブラーディゾルブ",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "blur", "dissolve", "ブラーディゾルブ", "ソフト"],
    description:
      "ピントが柔らかく溶けるようなガウスブラーを挟みながら切り替える上品なトランジション",
    duration_ms: 600,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      blur_radius: rangeParam(22.0, 1.0, 50.0, 1.0, "px"),
      soft_opacity: rangeParam(0.5, 0.0, 1.0, 0.05),
    },
    keyframes: [
      kf("opacity", 0.0, 0.0, BEZIER_EASE_IN_OUT),
      kf("opacity", 1.0, 1.0, BEZIER_EASE_IN_OUT),
      kf("blur", 0.0, 0.0, BEZIER_EASE_IN),
      kf("blur", 0.5, 22.0, BEZIER_EASE_OUT),
      kf("blur", 1.0, 0.0, BEZIER_EASE_OUT),
    ],
    effects: [fx("gaussian_blur", 22.0, null, null)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_light_leak",
    name: "ライトリーク光漏れ",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "light_leak", "film", "ライトリーク", "光漏れ", "シネマティック"],
    description: "フィルムカメラの光漏れのように暖かなフレアが画面を横切って切り替わる演出",
    duration_ms: 650,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      leak_color: colorParam("#ffb347"),
      leak_intensity: rangeParam(0.85, 0.1, 1.0, 0.05),
      glow_spread: rangeParam(0.55, 0.0, 1.0, 0.05),
    },
    keyframes: [
      kf("opacity", 0.0, 0.0, BEZIER_EASE_IN),
      kf("opacity", 0.5, 1.0, BEZIER_EASE_OUT),
      kf("opacity", 1.0, 1.0, BEZIER_EASE_OUT),
    ],
    effects: [fx("light_leak", 0.85, "#ffb347", 30.0), fx("glow", 0.55, "#ffd180", null)],
    color_grade: colorGrade({ exposure: 0.25, temperature: 0.22, highlights: 0.2 }),
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_rgb_glitch",
    name: "RGB グリッチ",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "glitch", "rgb", "グリッチ", "サイバー"],
    description: "RGB 色ずれと一瞬の水平ジッターでデジタルノイズ風に切り替えるトランジション",
    duration_ms: 280,
    curve: BEZIER_WHIP_SNAP,
    parameters: {
      rgb_offset_px: rangeParam(14.0, 1.0, 60.0, 1.0, "px"),
      jitter_amount: rangeParam(0.06, 0.0, 0.3, 0.01),
      scanline_opacity: rangeParam(0.35, 0.0, 1.0, 0.05),
    },
    keyframes: [
      kf("pan_x", 0.0, 0.0, BEZIER_LINEAR),
      kf("pan_x", 0.35, 0.05, BEZIER_WHIP_SNAP),
      kf("pan_x", 0.65, -0.04, BEZIER_WHIP_SNAP),
      kf("pan_x", 1.0, 0.0, BEZIER_LINEAR),
    ],
    effects: [fx("rgb_split", 0.75, null, 14.0), fx("scanline", 0.35, "#00f5ff", null)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_film_burn",
    name: "フィルムバーン",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "film_burn", "vintage", "フィルムバーン", "アナログ"],
    description: "映写機でフィルムが焼け込むようなオレンジの閃光と粒状感で切り替えるアナログ風演出",
    duration_ms: 580,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      burn_color: colorParam("#ff5e1a"),
      burn_intensity: rangeParam(0.9, 0.1, 1.0, 0.05),
      grain_amount: rangeParam(0.45, 0.0, 1.0, 0.05),
    },
    keyframes: [
      kf("opacity", 0.0, 0.0, BEZIER_EASE_IN),
      kf("opacity", 0.55, 1.0, BEZIER_EASE_OUT),
      kf("opacity", 1.0, 1.0, BEZIER_LINEAR),
    ],
    effects: [
      fx("film_burn", 0.9, "#ff5e1a", 0.45),
      fx("film_grain", 0.45, null, null),
      fx("vignette", 0.35, "#1a0800", null),
    ],
    color_grade: colorGrade({ exposure: 0.35, contrast: 0.18, temperature: 0.35 }),
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_transition_angled_wipe",
    name: "角度ワイプ",
    category: "transition",
    is_builtin: true,
    tags: ["transition", "wipe", "angle", "角度ワイプ", "スライド"],
    description: "指定角度とぼかし幅で斜めに画面を掃き出すシャープなワイプトランジション",
    duration_ms: 480,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      angle_deg: rangeParam(45.0, -180.0, 180.0, 5.0, "deg"),
      feather: rangeParam(0.08, 0.0, 0.5, 0.01),
      edge_color: colorParam("#ffffff"),
    },
    keyframes: [
      kf("crop_width", 0.0, 0.01, BEZIER_EASE_IN_OUT),
      kf("crop_width", 1.0, 1.0, BEZIER_EASE_IN_OUT),
    ],
    effects: [fx("wipe", 1.0, "#ffffff", 45.0)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },

  // === Animations (7) ===
  {
    id: "builtin_anim_ken_burns_in",
    name: "ケン・バーンズ寄り",
    category: "animation",
    is_builtin: true,
    tags: ["animation", "ken_burns", "zoom", "ケン・バーンズ寄り", "写真スライド"],
    description: "静止画や風景カットへゆっくり寄りながら微かにパンして生命感を与える定番モーション",
    duration_ms: 3000,
    curve: BEZIER_LINEAR,
    parameters: {
      start_zoom: rangeParam(1.0, 0.5, 3.0, 0.02, "x"),
      end_zoom: rangeParam(1.18, 0.5, 4.0, 0.02, "x"),
      pan_x_end: rangeParam(0.03, -0.5, 0.5, 0.01),
    },
    keyframes: [
      kf("zoom", 0.0, 1.0, BEZIER_LINEAR),
      kf("zoom", 1.0, 1.18, BEZIER_LINEAR),
      kf("pan_x", 0.0, 0.0, BEZIER_LINEAR),
      kf("pan_x", 1.0, 0.03, BEZIER_LINEAR),
    ],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_anim_ken_burns_pan_out",
    name: "引きパン",
    category: "animation",
    is_builtin: true,
    tags: ["animation", "pan", "zoom_out", "引きパン", "エンディング"],
    description: "寄りの構図から全体像へ引きながら横に流して余韻を作るカメラワーク",
    duration_ms: 3000,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      start_zoom: rangeParam(1.22, 1.0, 4.0, 0.02, "x"),
      end_zoom: rangeParam(1.0, 0.5, 3.0, 0.02, "x"),
      pan_x_start: rangeParam(-0.06, -0.5, 0.5, 0.01),
    },
    keyframes: [
      kf("zoom", 0.0, 1.22, BEZIER_EASE_IN_OUT),
      kf("zoom", 1.0, 1.0, BEZIER_EASE_IN_OUT),
      kf("pan_x", 0.0, -0.06, BEZIER_EASE_IN_OUT),
      kf("pan_x", 1.0, 0.02, BEZIER_EASE_IN_OUT),
    ],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_anim_pop_in",
    name: "ポップイン",
    category: "animation",
    is_builtin: true,
    tags: ["animation", "pop", "overshoot", "ポップイン", "テロップ"],
    description:
      "オーバーシュート付きの弾むベジェ曲線でカードやタイトルが飛び出す登場アニメーション",
    duration_ms: 420,
    curve: BEZIER_OVERSHOOT_POP,
    parameters: {
      start_scale: rangeParam(0.25, 0.05, 1.0, 0.05, "x"),
      target_scale: rangeParam(1.0, 0.2, 3.0, 0.05, "x"),
    },
    keyframes: [
      kf("zoom", 0.0, 0.25, BEZIER_OVERSHOOT_POP),
      kf("zoom", 1.0, 1.0, BEZIER_OVERSHOOT_POP),
      kf("opacity", 0.0, 0.0, BEZIER_EASE_OUT),
      kf("opacity", 0.4, 1.0, BEZIER_EASE_OUT),
    ],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_anim_slide_up",
    name: "下スライド",
    category: "animation",
    is_builtin: true,
    tags: ["animation", "slide", "slide_up", "下スライド", "登場"],
    description: "画面下側から滑らかに浮き上がりフェードインする定番のインモーション",
    duration_ms: 480,
    curve: BEZIER_EASE_OUT,
    parameters: {
      travel_y: rangeParam(0.32, 0.05, 1.5, 0.02),
      fade_in: boolParam(true),
    },
    keyframes: [
      kf("pan_y", 0.0, 0.32, BEZIER_EASE_OUT),
      kf("pan_y", 1.0, 0.0, BEZIER_EASE_OUT),
      kf("opacity", 0.0, 0.0, BEZIER_EASE_OUT),
      kf("opacity", 0.7, 1.0, BEZIER_EASE_OUT),
    ],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_anim_horizontal_snap",
    name: "横スナップ",
    category: "animation",
    is_builtin: true,
    tags: ["animation", "snap", "horizontal", "横スナップ", "リズム"],
    description: "キレのあるホイップ曲線で横から一瞬で定位置へ吸い付くスライドイン",
    duration_ms: 360,
    curve: BEZIER_WHIP_SNAP,
    parameters: {
      offset_x: rangeParam(-0.65, -2.0, 2.0, 0.05),
      motion_blur: rangeParam(8.0, 0.0, 30.0, 1.0, "px"),
    },
    keyframes: [kf("pan_x", 0.0, -0.65, BEZIER_WHIP_SNAP), kf("pan_x", 1.0, 0.0, BEZIER_WHIP_SNAP)],
    effects: [fx("gaussian_blur", 8.0, null, null)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_anim_camera_shake",
    name: "カメラシェイク",
    category: "animation",
    is_builtin: true,
    tags: ["animation", "shake", "handheld", "カメラシェイク", "衝撃"],
    description: "手持ちカメラの臨場感や打撃の衝撃を再現する微小な揺れキーフレーム構成",
    duration_ms: 600,
    curve: BEZIER_LINEAR,
    parameters: {
      amplitude: rangeParam(0.035, 0.005, 0.25, 0.005),
      rotation_jitter_deg: rangeParam(1.8, 0.0, 15.0, 0.2, "deg"),
      overscan_zoom: rangeParam(1.08, 1.0, 1.5, 0.02, "x"),
    },
    keyframes: [
      kf("zoom", 0.0, 1.08, BEZIER_LINEAR),
      kf("pan_x", 0.0, 0.0, BEZIER_LINEAR),
      kf("pan_x", 0.2, 0.035, BEZIER_LINEAR),
      kf("pan_x", 0.45, -0.028, BEZIER_LINEAR),
      kf("pan_x", 0.75, 0.018, BEZIER_LINEAR),
      kf("pan_x", 1.0, 0.0, BEZIER_LINEAR),
      kf("rotation", 0.0, 0.0, BEZIER_LINEAR),
      kf("rotation", 0.3, 1.8, BEZIER_LINEAR),
      kf("rotation", 0.65, -1.4, BEZIER_LINEAR),
      kf("rotation", 1.0, 0.0, BEZIER_LINEAR),
    ],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_anim_pulse",
    name: "パルス",
    category: "animation",
    is_builtin: true,
    tags: ["animation", "pulse", "beat", "パルス", "強調"],
    description: "BGM の拍や注目ポイントに合わせて軽く膨らんで戻る鼓動ズームアニメーション",
    duration_ms: 500,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      peak_scale: rangeParam(1.09, 1.01, 1.6, 0.01, "x"),
      base_scale: rangeParam(1.0, 0.5, 2.0, 0.05, "x"),
    },
    keyframes: [
      kf("zoom", 0.0, 1.0, BEZIER_EASE_OUT),
      kf("zoom", 0.4, 1.09, BEZIER_EASE_IN_OUT),
      kf("zoom", 1.0, 1.0, BEZIER_EASE_IN_OUT),
    ],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },

  // === Effects & Color Looks (6: 3 color_grade + 3 effect) ===
  {
    id: "builtin_look_bright_vivid_rescue",
    name: "明るく華やか暗所救済",
    category: "color_grade",
    is_builtin: true,
    tags: ["look", "color_grade", "bright", "rescue", "明るく華やか", "暗所救済"],
    description: "暗く沈んだ室内・逆光カットのシャドウを持ち上げ、肌色と彩度を華やかに整えるルック",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      exposure: rangeParam(0.65, -2.0, 3.0, 0.05, "EV"),
      shadows_lift: rangeParam(0.45, -1.0, 1.0, 0.05),
      saturation: rangeParam(0.22, -1.0, 1.0, 0.05),
    },
    keyframes: [],
    effects: [],
    color_grade: colorGrade({
      exposure: 0.65,
      contrast: 0.12,
      highlights: -0.1,
      shadows: 0.45,
      saturation: 0.22,
      temperature: 0.08,
      tint: 0.03,
    }),
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_look_cinematic_warm",
    name: "シネマティック暖色",
    category: "color_grade",
    is_builtin: true,
    tags: ["look", "color_grade", "cinematic", "warm", "シネマティック暖色", "映画調"],
    description: "ハイライトに黄金色の暖かみを残しつつ暗部を引き締める映画調カラーグレード",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      temperature: rangeParam(0.26, -1.0, 1.0, 0.02),
      contrast: rangeParam(0.24, -1.0, 1.0, 0.02),
      vignette_amount: rangeParam(0.22, 0.0, 1.0, 0.02),
    },
    keyframes: [],
    effects: [fx("vignette", 0.22, "#0d0b0a", null)],
    color_grade: colorGrade({
      exposure: 0.05,
      contrast: 0.24,
      highlights: -0.08,
      shadows: -0.14,
      saturation: 0.08,
      temperature: 0.26,
      tint: -0.04,
    }),
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_effect_film_grain_vignette",
    name: "フィルムグレイン＆ビネット",
    category: "effect",
    is_builtin: true,
    tags: ["effect", "look", "film", "grain", "vignette", "フィルムグレイン"],
    description: "35mm フィルムの粒子感と周辺減光でデジタル映像に有機的な質感を足すエフェクト",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      grain_strength: rangeParam(0.32, 0.0, 1.0, 0.02),
      vignette_strength: rangeParam(0.42, 0.0, 1.0, 0.02),
      vignette_color: colorParam("#0a0908"),
    },
    keyframes: [],
    effects: [fx("film_grain", 0.32, null, 1.4), fx("vignette", 0.42, "#0a0908", null)],
    color_grade: colorGrade({ contrast: 0.1, saturation: -0.08 }),
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_effect_dream_glow",
    name: "ドリームグロー",
    category: "effect",
    is_builtin: true,
    tags: ["effect", "look", "glow", "dream", "ドリームグロー", "幻想的"],
    description: "ハイライトを柔らかく滲ませるブラックミスト風の幻想的なグロー演出",
    duration_ms: null,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      glow_intensity: rangeParam(0.58, 0.0, 1.0, 0.02),
      glow_tint: colorParam("#fff2df"),
      soft_blur: rangeParam(4.0, 0.0, 20.0, 0.5, "px"),
    },
    keyframes: [],
    effects: [fx("glow", 0.58, "#fff2df", 0.7), fx("gaussian_blur", 4.0, null, null)],
    color_grade: colorGrade({
      exposure: 0.12,
      contrast: -0.1,
      highlights: 0.22,
      shadows: 0.12,
      saturation: 0.06,
      temperature: 0.1,
      tint: 0.05,
    }),
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_effect_polaroid_frame",
    name: "ポラロイド枠＆影",
    category: "effect",
    is_builtin: true,
    tags: ["effect", "look", "polaroid", "border", "shadow", "ポラロイド枠"],
    description: "白い印画紙フレームと立体的なドロップシャドウで写真カード風に飾るコラージュ演出",
    duration_ms: null,
    curve: BEZIER_EASE_OUT,
    parameters: {
      border_px: rangeParam(26.0, 4.0, 96.0, 2.0, "px"),
      border_color: colorParam("#fafafa"),
      shadow_opacity: rangeParam(0.55, 0.0, 1.0, 0.05),
      tilt_deg: rangeParam(-3.0, -25.0, 25.0, 0.5, "deg"),
    },
    keyframes: [kf("rotation", 0.0, -3.0, null)],
    effects: [fx("border", 26.0, "#fafafa", null), fx("drop_shadow", 0.55, "#000000", 16.0)],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_look_monochrome_high_contrast",
    name: "モノクロ高コントラスト",
    category: "color_grade",
    is_builtin: true,
    tags: ["look", "color_grade", "monochrome", "bw", "モノクロ高コントラスト"],
    description: "彩度を完全に抜き、深い黒と際立つ白の階調でドラマチックに見せるモノクロルック",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      contrast: rangeParam(0.48, 0.0, 1.0, 0.02),
      grain_strength: rangeParam(0.18, 0.0, 1.0, 0.02),
    },
    keyframes: [],
    effects: [fx("film_grain", 0.18, null, null)],
    color_grade: colorGrade({
      exposure: 0.05,
      contrast: 0.48,
      highlights: 0.15,
      shadows: -0.25,
      saturation: -1.0,
    }),
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },

  // === Crop & Mask (5) ===
  {
    id: "builtin_mask_vertical_9_16_cover",
    name: "9:16 全面カバー",
    category: "crop_mask",
    is_builtin: true,
    tags: ["crop", "mask", "9:16", "shorts", "reels", "全面カバー"],
    description: "縦型ショート動画向けに黒帯を残さず 9:16 画面全体へフルカバー切り抜きする設定",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      fit_cover: boolParam(true),
      focal_x: rangeParam(0.5, 0.0, 1.0, 0.05),
      focal_y: rangeParam(0.5, 0.0, 1.0, 0.05),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: {
      shape: "rectangle",
      aspect_ratio: "9:16",
      x: 0.0,
      y: 0.0,
      width: 1.0,
      height: 1.0,
      corner_radius: 0.0,
      feather: 0.0,
      gradient_angle_deg: 0.0,
      invert: false,
      fit_cover: true,
    },
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_mask_cinemascope_235",
    name: "シネスコ 2.35:1",
    category: "crop_mask",
    is_builtin: true,
    tags: ["crop", "mask", "cinemascope", "2.35:1", "シネスコ", "映画"],
    description: "上下にシネマスコープ比率の黒帯を設けて映画的な横長フレームに仕立てるクロップ",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      bar_height_ratio: rangeParam(0.12, 0.0, 0.3, 0.01),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: {
      shape: "rectangle",
      aspect_ratio: "2.35:1",
      x: 0.0,
      y: 0.12,
      width: 1.0,
      height: 0.76,
      corner_radius: 0.0,
      feather: 0.0,
      gradient_angle_deg: 0.0,
      invert: false,
      fit_cover: false,
    },
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_mask_circle_portrait",
    name: "円形ポートレート",
    category: "crop_mask",
    is_builtin: true,
    tags: ["crop", "mask", "circle", "pip", "円形ポートレート", "ワイプ"],
    description: "人物ワイプやアイコン合成に使える柔らかな境界付き円形マスク",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      feather: rangeParam(0.02, 0.0, 0.3, 0.01),
      diameter: rangeParam(0.8, 0.1, 1.0, 0.02),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: {
      shape: "circle",
      aspect_ratio: "1:1",
      x: 0.1,
      y: 0.1,
      width: 0.8,
      height: 0.8,
      corner_radius: 0.5,
      feather: 0.02,
      gradient_angle_deg: 0.0,
      invert: false,
      fit_cover: true,
    },
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_mask_rounded_card",
    name: "角丸カード",
    category: "crop_mask",
    is_builtin: true,
    tags: ["crop", "mask", "rounded", "card", "角丸カード", "UI"],
    description: "スクリーンショットや解説画像をモダンな角丸カードへ切り抜くマスク＋影セット",
    duration_ms: null,
    curve: BEZIER_LINEAR,
    parameters: {
      corner_radius: rangeParam(0.08, 0.0, 0.5, 0.01),
      shadow_opacity: rangeParam(0.38, 0.0, 1.0, 0.05),
    },
    keyframes: [],
    effects: [fx("drop_shadow", 0.38, "#000000", 12.0)],
    color_grade: null,
    crop_mask: {
      shape: "rounded_rect",
      aspect_ratio: null,
      x: 0.05,
      y: 0.05,
      width: 0.9,
      height: 0.9,
      corner_radius: 0.08,
      feather: 0.005,
      gradient_angle_deg: 0.0,
      invert: false,
      fit_cover: true,
    },
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_mask_top_gradient_fade",
    name: "上部グラデーションフェード",
    category: "crop_mask",
    is_builtin: true,
    tags: ["crop", "mask", "gradient", "fade", "上部グラデーションフェード"],
    description:
      "映像の上端を背景へ滑らかに溶かし込み、タイトル合成の視認性を高めるグラデーションマスク",
    duration_ms: null,
    curve: BEZIER_EASE_OUT,
    parameters: {
      fade_feather: rangeParam(0.35, 0.05, 1.0, 0.05),
      angle_deg: rangeParam(180.0, -360.0, 360.0, 15.0, "deg"),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: {
      shape: "linear_gradient_fade",
      aspect_ratio: null,
      x: 0.0,
      y: 0.0,
      width: 1.0,
      height: 1.0,
      corner_radius: 0.0,
      feather: 0.35,
      gradient_angle_deg: 180.0,
      invert: false,
      fit_cover: false,
    },
    subtitle_style: null,
    source_preset_ids: [],
  },

  // === Subtitle Styles (4) ===
  {
    id: "builtin_subtitle_standard_bottom",
    name: "標準下部",
    category: "subtitle_style",
    is_builtin: true,
    tags: ["subtitle", "bottom", "standard", "標準下部", "字幕"],
    description: "白文字＋黒縁＋控えめな半透明座布団でどんな背景でも読みやすい定番下部字幕",
    duration_ms: null,
    curve: BEZIER_EASE_OUT,
    parameters: {
      font_size: rangeParam(44.0, 16.0, 140.0, 2.0, "px"),
      background_opacity: rangeParam(0.45, 0.0, 1.0, 0.05),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: {
      font_family: "Noto Sans JP",
      font_size: 44,
      font_weight: 600,
      color_hex: "#ffffff",
      outline_color_hex: "#000000",
      outline_width: 2.5,
      background_hex: "#000000",
      background_opacity: 0.45,
      position: "bottom",
      offset_x: 0.0,
      offset_y: -0.04,
      letter_spacing: 0.5,
      animation: "fade",
    },
    source_preset_ids: [],
  },
  {
    id: "builtin_subtitle_cinematic_thin",
    name: "シネマティック細字",
    category: "subtitle_style",
    is_builtin: true,
    tags: ["subtitle", "cinematic", "thin", "シネマティック細字", "映画"],
    description: "座布団を排し、字間を少し広げた上品な細字明朝・サンセリフの映画字幕スタイル",
    duration_ms: null,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      font_size: rangeParam(34.0, 14.0, 100.0, 2.0, "px"),
      letter_spacing: rangeParam(2.5, 0.0, 20.0, 0.5, "px"),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: {
      font_family: "Noto Serif JP",
      font_size: 34,
      font_weight: 300,
      color_hex: "#f5f2eb",
      outline_color_hex: "#0d0d0d",
      outline_width: 1.0,
      background_hex: "#000000",
      background_opacity: 0.0,
      position: "bottom",
      offset_x: 0.0,
      offset_y: -0.06,
      letter_spacing: 2.5,
      animation: "fade",
    },
    source_preset_ids: [],
  },
  {
    id: "builtin_subtitle_emphasis_box",
    name: "強調ボックス",
    category: "subtitle_style",
    is_builtin: true,
    tags: ["subtitle", "box", "emphasis", "強調ボックス", "解説"],
    description: "高コントラストなアクセント帯と太字＋ポップ登場で重要ポイントを際立たせる字幕",
    duration_ms: null,
    curve: BEZIER_OVERSHOOT_POP,
    parameters: {
      font_size: rangeParam(52.0, 20.0, 160.0, 2.0, "px"),
      box_color: colorParam("#141824"),
      accent_text_color: colorParam("#ffd447"),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: {
      font_family: "Noto Sans JP",
      font_size: 52,
      font_weight: 800,
      color_hex: "#ffd447",
      outline_color_hex: "#101218",
      outline_width: 3.0,
      background_hex: "#141824",
      background_opacity: 0.88,
      position: "bottom",
      offset_x: 0.0,
      offset_y: -0.08,
      letter_spacing: 1.0,
      animation: "pop",
    },
    source_preset_ids: [],
  },
  {
    id: "builtin_subtitle_top_highlight",
    name: "上部ハイライト",
    category: "subtitle_style",
    is_builtin: true,
    tags: ["subtitle", "top", "highlight", "上部ハイライト", "見出し"],
    description: "画面上部に見出し・チャプター名・歌詞フックを浮かせるスライド登場スタイル",
    duration_ms: null,
    curve: BEZIER_EASE_OUT,
    parameters: {
      font_size: rangeParam(48.0, 18.0, 150.0, 2.0, "px"),
      highlight_bg: colorParam("#1b2a4a"),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: {
      font_family: "Noto Sans JP",
      font_size: 48,
      font_weight: 700,
      color_hex: "#ffffff",
      outline_color_hex: "#0a1020",
      outline_width: 2.0,
      background_hex: "#1b2a4a",
      background_opacity: 0.78,
      position: "top",
      offset_x: 0.0,
      offset_y: 0.06,
      letter_spacing: 1.2,
      animation: "slide_up",
    },
    source_preset_ids: [],
  },

  // === Audio Mix (2) ===
  {
    id: "builtin_audio_voice_ducking",
    name: "会話優先ダッキング",
    category: "audio_mix",
    is_builtin: true,
    tags: ["audio", "ducking", "voice", "会話優先ダッキング", "ナレーション"],
    description:
      "ナレーションや会話が鳴っている間だけ BGM を自動で下げて聞き取りやすく保つミックス設定",
    duration_ms: null,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      bgm_duck_db: rangeParam(-12.0, -30.0, 0.0, 1.0, "dB"),
      attack_ms: rangeParam(120.0, 10.0, 1000.0, 10.0, "ms"),
      release_ms: rangeParam(380.0, 50.0, 2000.0, 10.0, "ms"),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
  {
    id: "builtin_audio_cinematic_balance",
    name: "シネマティックBGMバランス",
    category: "audio_mix",
    is_builtin: true,
    tags: ["audio", "bgm", "cinematic", "シネマティックBGMバランス"],
    description: "音楽・環境音・効果音の奥行きを保ちつつフェードイン／アウトを整えるバランス設定",
    duration_ms: null,
    curve: BEZIER_EASE_IN_OUT,
    parameters: {
      bgm_gain_db: rangeParam(-6.0, -24.0, 6.0, 0.5, "dB"),
      ambient_gain_db: rangeParam(-16.0, -36.0, 0.0, 1.0, "dB"),
      fade_in_ms: rangeParam(600.0, 0.0, 5000.0, 50.0, "ms"),
    },
    keyframes: [],
    effects: [],
    color_grade: null,
    crop_mask: null,
    subtitle_style: null,
    source_preset_ids: [],
  },
];

const BUILTIN_ID_SET = new Set(BUILTIN_PRESETS_RAW.map((preset) => preset.id));

export function clonePresetParamValue(param: PresetParamValue): PresetParamValue {
  switch (param.kind) {
    case "number":
      return { kind: "number", value: param.value };
    case "range":
      return {
        kind: "range",
        value: param.value,
        min: param.min,
        max: param.max,
        step: param.step ?? null,
        unit: param.unit ?? null,
      };
    case "color_hex":
      return { kind: "color_hex", value: param.value };
    case "text":
      return {
        kind: "text",
        value: param.value,
        ...(param.options ? { options: [...param.options] } : {}),
      };
    case "bool":
      return { kind: "bool", value: param.value };
  }
}

export function cloneCreativePreset(preset: CreativePreset): CreativePreset {
  const parameters: Record<string, PresetParamValue> = {};
  for (const [key, val] of Object.entries(preset.parameters)) {
    parameters[key] = clonePresetParamValue(val);
  }
  return {
    id: preset.id,
    name: preset.name,
    category: preset.category,
    is_builtin: preset.is_builtin,
    tags: [...preset.tags],
    description: preset.description,
    duration_ms: preset.duration_ms,
    curve: cloneCubicBezier(preset.curve),
    parameters,
    keyframes: preset.keyframes.map((item) => ({
      property: item.property,
      normalized_time: item.normalized_time,
      value: item.value,
      curve: item.curve ? cloneCubicBezier(item.curve) : null,
    })),
    effects: preset.effects.map((item) => {
      const fxParams: Record<string, PresetParamValue> = {};
      for (const [k, v] of Object.entries(item.params ?? {})) {
        fxParams[k] = clonePresetParamValue(v);
      }
      return {
        kind: item.kind,
        enabled: item.enabled,
        intensity: item.intensity,
        color_hex: item.color_hex ?? null,
        secondary: item.secondary ?? null,
        params: fxParams,
      };
    }),
    color_grade: preset.color_grade ? { ...preset.color_grade } : null,
    crop_mask: preset.crop_mask ? { ...preset.crop_mask } : null,
    subtitle_style: preset.subtitle_style ? { ...preset.subtitle_style } : null,
    source_preset_ids: [...preset.source_preset_ids],
  };
}

export function getBuiltinPresets(): CreativePreset[] {
  return BUILTIN_PRESETS_RAW.map(cloneCreativePreset);
}

export function findBuiltinPreset(id: string): CreativePreset | null {
  const found = BUILTIN_PRESETS_RAW.find((preset) => preset.id === id);
  return found ? cloneCreativePreset(found) : null;
}

export function isBuiltinPresetId(id: string): boolean {
  return BUILTIN_ID_SET.has(id);
}

export function validateColorHex(value: string, field: string): string | null {
  if (!/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)) {
    return `${field} は #RRGGBB または #RRGGBBAA 形式の HEX 色である必要があります: '${value}'`;
  }
  return null;
}

export function validatePresetId(id: string): string | null {
  const trimmed = id.trim();
  if (!trimmed || trimmed !== id) {
    return "プリセット ID は空文字や前後空白を含められません";
  }
  if (id.length > MAX_PRESET_ID_LEN) {
    return `プリセット ID は ${MAX_PRESET_ID_LEN} 文字以内である必要があります`;
  }
  if (id.includes("..")) {
    return "プリセット ID に '..' は含められません";
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(id)) {
    return `プリセット ID '${id}' は半角英数字・_・-・. のみ使用できます`;
  }
  return null;
}

export function validatePresetParamValue(key: string, param: PresetParamValue): string | null {
  if (!key.trim()) {
    return "パラメータ名は空にできません";
  }
  switch (param.kind) {
    case "number":
      if (!Number.isFinite(param.value)) {
        return `パラメータ '${key}' は有限の数値である必要があります`;
      }
      return null;
    case "range":
      if (
        !Number.isFinite(param.value) ||
        !Number.isFinite(param.min) ||
        !Number.isFinite(param.max)
      ) {
        return `範囲パラメータ '${key}' の値と上下限は有限である必要があります`;
      }
      if (param.min > param.max) {
        return `範囲パラメータ '${key}' の下限 (${param.min}) が上限 (${param.max}) を超えています`;
      }
      if (param.value < param.min || param.value > param.max) {
        return `範囲パラメータ '${key}' の値 ${param.value} は [${param.min}, ${param.max}] の範囲外です`;
      }
      if (param.step !== undefined && param.step !== null) {
        if (!Number.isFinite(param.step) || param.step <= 0) {
          return `範囲パラメータ '${key}' の step は正の有限値である必要があります`;
        }
      }
      return null;
    case "color_hex":
      return validateColorHex(param.value, key);
    case "text":
      if (param.value.includes("\0")) {
        return `テキストパラメータ '${key}' に不正な制御文字が含まれています`;
      }
      return null;
    case "bool":
      return null;
  }
}

export function validateCreativePreset(preset: CreativePreset): string | null {
  const idErr = validatePresetId(preset.id);
  if (idErr) return idErr;
  if (!preset.name.trim()) {
    return "プリセット名は空にできません";
  }
  if (preset.duration_ms !== null) {
    if (
      !Number.isInteger(preset.duration_ms) ||
      preset.duration_ms <= 0 ||
      preset.duration_ms > MAX_PRESET_DURATION_MS
    ) {
      return `尺 (${preset.duration_ms}ms) は 1〜${MAX_PRESET_DURATION_MS}ms の整数である必要があります`;
    }
  }
  const curveErr = validateCubicBezier(preset.curve);
  if (curveErr) return curveErr;

  for (const [key, value] of Object.entries(preset.parameters)) {
    const paramErr = validatePresetParamValue(key, value);
    if (paramErr) return paramErr;
  }

  for (const effect of preset.effects) {
    if (!effect.kind.trim()) {
      return "エフェクト種別は空にできません";
    }
    if (!Number.isFinite(effect.intensity) || effect.intensity < 0 || effect.intensity > 100) {
      return `エフェクト '${effect.kind}' の強度は 0〜100 の範囲である必要があります`;
    }
    if (effect.color_hex) {
      const hexErr = validateColorHex(effect.color_hex, `effect.${effect.kind}.color_hex`);
      if (hexErr) return hexErr;
    }
  }

  if (preset.subtitle_style) {
    const sub = preset.subtitle_style;
    if (!sub.font_family.trim()) return "字幕フォント名は空にできません";
    if (sub.font_size < 8 || sub.font_size > 240) return "字幕フォントサイズは 8〜240px の範囲です";
    const c1 = validateColorHex(sub.color_hex, "subtitle_style.color_hex");
    if (c1) return c1;
    const c2 = validateColorHex(sub.outline_color_hex, "subtitle_style.outline_color_hex");
    if (c2) return c2;
    const c3 = validateColorHex(sub.background_hex, "subtitle_style.background_hex");
    if (c3) return c3;
  }

  return null;
}

export function applyParameterOverride(
  existing: PresetParamValue,
  key: string,
  incoming: PresetParamValue,
): { ok: true; value: PresetParamValue } | { ok: false; error: string } {
  const err = validatePresetParamValue(key, incoming);
  if (err) return { ok: false, error: err };

  if (existing.kind === "range" && incoming.kind === "number") {
    const updated: PresetParamValue = {
      kind: "range",
      value: incoming.value,
      min: existing.min,
      max: existing.max,
      step: existing.step ?? null,
      unit: existing.unit ?? null,
    };
    const mergedErr = validatePresetParamValue(key, updated);
    if (mergedErr) return { ok: false, error: mergedErr };
    return { ok: true, value: updated };
  }

  if (existing.kind === "range" && incoming.kind === "range") {
    if (incoming.value < existing.min || incoming.value > existing.max) {
      return {
        ok: false,
        error: `範囲パラメータ '${key}' の値 ${incoming.value} は許容範囲 [${existing.min}, ${existing.max}] を超えています`,
      };
    }
    const updated: PresetParamValue = {
      kind: "range",
      value: incoming.value,
      min: Math.max(incoming.min, existing.min),
      max: Math.min(incoming.max, existing.max),
      step: incoming.step ?? existing.step ?? null,
      unit: incoming.unit ?? existing.unit ?? null,
    };
    const mergedErr = validatePresetParamValue(key, updated);
    if (mergedErr) return { ok: false, error: mergedErr };
    return { ok: true, value: updated };
  }

  if (existing.kind === "number" && (incoming.kind === "number" || incoming.kind === "range")) {
    return { ok: true, value: clonePresetParamValue(incoming) };
  }

  if (existing.kind === incoming.kind) {
    return { ok: true, value: clonePresetParamValue(incoming) };
  }

  return {
    ok: false,
    error: `パラメータ '${key}' の型が既存定義 (${existing.kind}) と一致しません`,
  };
}

export function tunePreset(
  base: CreativePreset,
  overrides: PresetTuningOverrides,
): { ok: true; preset: CreativePreset } | { ok: false; error: string } {
  const tuned = cloneCreativePreset(base);
  tuned.is_builtin = false;

  if (!tuned.source_preset_ids.includes(base.id)) {
    tuned.source_preset_ids.push(base.id);
  }

  if (overrides.new_id !== undefined && overrides.new_id !== null) {
    tuned.id = overrides.new_id.trim();
  } else if (base.is_builtin) {
    tuned.id = `custom_${base.id}_tuned`;
  }

  if (overrides.new_name !== undefined && overrides.new_name !== null) {
    tuned.name = overrides.new_name.trim();
  }
  if (overrides.new_description !== undefined && overrides.new_description !== null) {
    tuned.description = overrides.new_description.trim();
  }
  if (overrides.new_category !== undefined && overrides.new_category !== null) {
    tuned.category = overrides.new_category;
  }

  for (const rawTag of overrides.extra_tags ?? []) {
    const trimmed = rawTag.trim();
    if (trimmed && !tuned.tags.includes(trimmed)) {
      tuned.tags.push(trimmed);
    }
  }

  if (overrides.duration_ms !== undefined && overrides.duration_ms !== null) {
    tuned.duration_ms = overrides.duration_ms;
  }

  if (overrides.curve) {
    const curveErr = validateCubicBezier(overrides.curve);
    if (curveErr) return { ok: false, error: curveErr };
    tuned.curve = cloneCubicBezier(overrides.curve);
  }

  for (const [key, incoming] of Object.entries(overrides.parameter_overrides ?? {})) {
    const existing = tuned.parameters[key];
    if (existing) {
      const merged = applyParameterOverride(existing, key, incoming);
      if (!merged.ok) return merged;
      tuned.parameters[key] = merged.value;
    } else {
      const paramErr = validatePresetParamValue(key, incoming);
      if (paramErr) return { ok: false, error: paramErr };
      tuned.parameters[key] = clonePresetParamValue(incoming);
    }
  }

  if (overrides.keyframes_override) {
    tuned.keyframes = overrides.keyframes_override.map((item) => ({
      ...item,
      curve: item.curve ? cloneCubicBezier(item.curve) : null,
    }));
  }
  if (overrides.effects_override) {
    tuned.effects = overrides.effects_override.map((item) => ({
      ...item,
      params: { ...item.params },
    }));
  }
  for (const extraFx of overrides.append_effects ?? []) {
    tuned.effects.push({
      ...extraFx,
      params: { ...extraFx.params },
    });
  }
  if (overrides.color_grade_override !== undefined) {
    tuned.color_grade = overrides.color_grade_override
      ? { ...overrides.color_grade_override }
      : null;
  }
  if (overrides.crop_mask_override !== undefined) {
    tuned.crop_mask = overrides.crop_mask_override ? { ...overrides.crop_mask_override } : null;
  }
  if (overrides.subtitle_style_override !== undefined) {
    tuned.subtitle_style = overrides.subtitle_style_override
      ? { ...overrides.subtitle_style_override }
      : null;
  }

  const validationErr = validateCreativePreset(tuned);
  if (validationErr) return { ok: false, error: validationErr };
  return { ok: true, preset: tuned };
}

export function matchesPresetTab(preset: CreativePreset, tab: PresetBrowserTabId): boolean {
  switch (tab) {
    case "all":
      return true;
    case "transition":
      return preset.category === "transition";
    case "animation":
      return preset.category === "animation";
    case "effect_look":
      return preset.category === "effect" || preset.category === "color_grade";
    case "crop_mask":
      return preset.category === "crop_mask";
    case "subtitle_style":
      return preset.category === "subtitle_style";
    case "audio_mix":
      return preset.category === "audio_mix";
    case "my_macros":
      return !preset.is_builtin;
  }
}

export function filterPresets(
  presets: readonly CreativePreset[],
  query: PresetSearchQuery,
): CreativePreset[] {
  const tagFilter = query.tag?.trim().toLowerCase() ?? "";
  const textFilter = query.text?.trim().toLowerCase() ?? "";

  return presets.filter((preset) => {
    if (query.builtin_only && !preset.is_builtin) return false;
    if (query.custom_only && preset.is_builtin) return false;
    if (query.tab && !matchesPresetTab(preset, query.tab)) return false;
    if (query.category && preset.category !== query.category) return false;

    if (tagFilter) {
      const matchedTag = preset.tags.some((t) => t.toLowerCase().includes(tagFilter));
      if (!matchedTag) return false;
    }

    if (textFilter) {
      const inMeta =
        preset.id.toLowerCase().includes(textFilter) ||
        preset.name.toLowerCase().includes(textFilter) ||
        preset.description.toLowerCase().includes(textFilter) ||
        formatCategoryLabel(preset.category).toLowerCase().includes(textFilter);
      const inTags = preset.tags.some((t) => t.toLowerCase().includes(textFilter));
      if (!inMeta && !inTags) return false;
    }

    return true;
  });
}

const PHOTO_COMPATIBLE_EFFECT_KINDS = new Set(["gaussian_blur", "drop_shadow", "border"]);

export function evaluatePresetWorkspaceCompatibility(
  preset: CreativePreset,
  workspaceMode?: PresetWorkspaceMode,
): PresetWorkspaceCompatibility {
  if (!workspaceMode || workspaceMode === "timeline") {
    return {
      applicable: true,
      requiredWorkspaceLabel: "Timeline",
      reasonJa: null,
    };
  }

  if (workspaceMode === "photo") {
    if (
      preset.category === "color_grade" ||
      preset.category === "crop_mask" ||
      preset.category === "effect"
    ) {
      return { applicable: true, requiredWorkspaceLabel: "Photo", reasonJa: null };
    }
    if (preset.category === "macro") {
      const hasPhotoApplicablePart =
        preset.color_grade !== null ||
        preset.crop_mask !== null ||
        preset.effects.some((fx) => fx.enabled && PHOTO_COMPATIBLE_EFFECT_KINDS.has(fx.kind));
      if (hasPhotoApplicablePart) {
        return { applicable: true, requiredWorkspaceLabel: "Photo", reasonJa: null };
      }
      return {
        applicable: false,
        requiredWorkspaceLabel: "Timeline",
        reasonJa: "タイムライン画面で適用できます",
      };
    }
    if (preset.category === "audio_mix") {
      return {
        applicable: false,
        requiredWorkspaceLabel: "Audio / Timeline",
        reasonJa: "音響またはタイムライン画面で適用できます",
      };
    }
    return {
      applicable: false,
      requiredWorkspaceLabel: "Timeline",
      reasonJa: "タイムライン画面で適用できます",
    };
  }

  if (workspaceMode === "audio") {
    if (preset.category === "audio_mix") {
      return { applicable: true, requiredWorkspaceLabel: "Audio", reasonJa: null };
    }
    if (preset.category === "macro") {
      const hasAudioParam =
        "bgm_duck_db" in preset.parameters ||
        "bgm_gain_db" in preset.parameters ||
        "ambient_gain_db" in preset.parameters;
      if (hasAudioParam) {
        return { applicable: true, requiredWorkspaceLabel: "Audio", reasonJa: null };
      }
      return {
        applicable: false,
        requiredWorkspaceLabel: "Timeline",
        reasonJa: "タイムライン画面で適用できます",
      };
    }
    if (
      preset.category === "effect" ||
      preset.category === "color_grade" ||
      preset.category === "crop_mask"
    ) {
      return {
        applicable: false,
        requiredWorkspaceLabel: "Photo / Timeline",
        reasonJa: "Photo またはタイムライン画面で適用できます",
      };
    }
    return {
      applicable: false,
      requiredWorkspaceLabel: "Timeline",
      reasonJa: "タイムライン画面で適用できます",
    };
  }

  // scene3d workspace: 2D timeline / photo / audio presets do not apply directly to 3D scene objects
  if (preset.category === "audio_mix") {
    return {
      applicable: false,
      requiredWorkspaceLabel: "Audio / Timeline",
      reasonJa: "音響またはタイムライン画面で適用できます",
    };
  }
  if (
    preset.category === "effect" ||
    preset.category === "color_grade" ||
    preset.category === "crop_mask"
  ) {
    return {
      applicable: false,
      requiredWorkspaceLabel: "Photo / Timeline",
      reasonJa: "Photo またはタイムライン画面で適用できます",
    };
  }
  return {
    applicable: false,
    requiredWorkspaceLabel: "Timeline",
    reasonJa: "タイムライン画面で適用できます",
  };
}

export function slugifyMacroId(name: string, fallbackPrefix = "macro_custom"): string {
  const ascii = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  const suffix = Date.now().toString(36).slice(-5);
  return ascii ? `macro_${ascii}_${suffix}` : `${fallbackPrefix}_${suffix}`;
}
