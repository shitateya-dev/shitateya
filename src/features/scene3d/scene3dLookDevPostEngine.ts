/**
 * 3D 環境照明（IBL 5 プリセット＋水平回転）・環境遮蔽（SSAO）・HDR ブルーム・
 * トーンマッピング（ACES Filmic / Reinhard / Neutral）の純粋計算エンジン。
 * 数理契約は `postprocess_ibl.rs`（`StudioIblPreset`, `SsaoConfig`, `HdrPostprocessConfig`,
 * `ToneMapMode`, `rotate_y`, `extract_bloom_soft_knee`, `tonemap_rgb`）と整合させる。
 * UI・DOM・I/O へ依存しない純粋計算モジュール。
 */

export type StudioIblPreset =
  "studio_softbox" | "golden_hour" | "cyberpunk_neon" | "overcast_sky" | "noir_key";

export type ToneMapMode = "aces_filmic" | "reinhard" | "neutral";

export type LookDevPreviewMode = "beauty" | "ao_pass" | "bloom_pass" | "split_wipe";

export interface SsaoSettings {
  readonly enabled: boolean;
  readonly radiusPx: number;
  readonly bias: number;
  /** 正本 `SsaoConfig.power`（指数コントラスト）に 1:1 対応。範囲 [0.5, 4.0]。 */
  readonly intensity: number;
  readonly sampleCount: number;
  readonly bilateralBlurRadius: number;
  /** 段差エッジ黒ハロー抑制の depth cutoff（既定 2.0、範囲 (0.0, 10_000.0]）。 */
  readonly rangeCheckDepth: number;
}

export interface BloomSettings {
  readonly enabled: boolean;
  readonly threshold: number;
  readonly softKnee: number;
  readonly intensity: number;
  readonly radiusPx: number;
  readonly mipLevels: number;
}

export interface Scene3DLookDevPostState {
  readonly version: 1;
  readonly label: string;
  readonly envPreset: StudioIblPreset;
  readonly envRotationDeg: number;
  readonly envIntensity: number;
  readonly ssao: SsaoSettings;
  readonly bloom: BloomSettings;
  readonly toneMapMode: ToneMapMode;
  readonly exposureEv: number;
  readonly previewMode: LookDevPreviewMode;
  readonly splitPercent: number;
  readonly updatedAt: string;
}

export interface StudioIblPresetSpec {
  readonly id: StudioIblPreset;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export interface ToneMapModeSpec {
  readonly id: ToneMapMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export interface LookDevPreviewModeSpec {
  readonly id: LookDevPreviewMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export interface LookDevPostMetrics {
  readonly beforeMeanLuminance: number;
  readonly afterMeanLuminance: number;
  readonly peakHdrLuminance: number;
  readonly meanAo: number;
  readonly minAo: number;
  readonly bloomActivePct: number;
  readonly clippedPct: number;
  readonly highlightCompressionPct: number;
  readonly transparentPixels: number;
}

export interface LookDevPreviewResult {
  readonly width: number;
  readonly height: number;
  readonly splitX: number;
  readonly buffer: Uint8ClampedArray;
  readonly beforeBuffer: Uint8ClampedArray;
  readonly beautyBuffer: Uint8ClampedArray;
  readonly aoBuffer: Uint8ClampedArray;
  readonly bloomBuffer: Uint8ClampedArray;
  readonly metrics: LookDevPostMetrics;
}

export interface ToneCurvePoint {
  readonly inputEv: number;
  readonly linearIn: number;
  readonly mapped: number;
  readonly srgbOut: number;
  readonly x: number;
  readonly y: number;
}

export interface ToneCurveSeriesData {
  readonly width: number;
  readonly height: number;
  readonly padding: number;
  readonly acesPathD: string;
  readonly reinhardPathD: string;
  readonly neutralPathD: string;
  readonly activeExposedPathD: string;
  readonly points: Record<ToneMapMode, readonly ToneCurvePoint[]>;
  readonly activeExposedPoints: readonly ToneCurvePoint[];
}

export interface StrictJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantinedKey?: boolean;
}

export const LOOKDEV_POST_PACK_FORMAT = "shitateya-scene3d-lookdev-post-pack";
export const LOOKDEV_POST_PACK_VERSION = 1;
export const MAX_LABEL_LEN = 64;
export const DEFAULT_SSAO_RANGE_CHECK_DEPTH = 2.0;

export const LOOKDEV_FIELD_RANGES = {
  envRotationDeg: { min: 0, max: 360 },
  envIntensity: { min: 0, max: 3.0 },
  ssaoRadiusPx: { min: 1, max: 32 },
  ssaoBias: { min: 0, max: 0.2 },
  ssaoIntensity: { min: 0.5, max: 4.0 },
  ssaoSampleCount: { min: 4, max: 64 },
  ssaoBilateralBlurRadius: { min: 0, max: 4 },
  ssaoRangeCheckDepth: { min: 0.001, max: 10_000 },
  bloomThreshold: { min: 0.2, max: 4.0 },
  bloomSoftKnee: { min: 0, max: 1.0 },
  bloomIntensity: { min: 0, max: 2.0 },
  bloomRadiusPx: { min: 0, max: 24 },
  bloomMipLevels: { min: 1, max: 5 },
  exposureEv: { min: -4, max: 4 },
  splitPercent: { min: 0, max: 100 },
} as const;

export const PACK_JSON_LIMITS: StrictJsonLimits = {
  maxBytes: 1_048_576,
  maxNodes: 10_000,
  maxDepth: 16,
  rejectQuarantinedKey: true,
};

export const STORAGE_JSON_LIMITS: StrictJsonLimits = {
  maxBytes: 4 * 1_048_576,
  maxNodes: 100_000,
  maxDepth: 16,
  rejectQuarantinedKey: false,
};

export const STUDIO_IBL_PRESETS: readonly StudioIblPresetSpec[] = [
  {
    id: "studio_softbox",
    label: "スタジオソフトボックス",
    shortLabel: "ソフト",
    description: "天面＋左右ソフトボックス＋リム光の商品撮影向け標準環境",
  },
  {
    id: "golden_hour",
    label: "ゴールデンアワー",
    shortLabel: "夕暮れ",
    description: "低い暖色太陽光と寒色天球の対比が映える映画調環境",
  },
  {
    id: "cyberpunk_neon",
    label: "サイバーパンクネオン",
    shortLabel: "ネオン",
    description: "シアンとマゼンタの双方向ネオンが金属面に映り込む夜景環境",
  },
  {
    id: "overcast_sky",
    label: "曇天拡散光",
    shortLabel: "曇天",
    description: "低コントラストで柔らかなニュートラルドーム光",
  },
  {
    id: "noir_key",
    label: "ノワール強キー",
    shortLabel: "ノワール",
    description: "暗室に鋭い側面キーと冷たいリム光のみを置く高コントラスト環境",
  },
];

export const TONE_MAP_MODES: readonly ToneMapModeSpec[] = [
  {
    id: "aces_filmic",
    label: "ACES Filmic",
    shortLabel: "ACES",
    description: "Narkowicz 近似による映画調ハイライトロールオフ",
  },
  {
    id: "reinhard",
    label: "Reinhard",
    shortLabel: "Reinhard",
    description: "滑らかで扱いやすい古典的グローバル圧縮 x / (1 + x)",
  },
  {
    id: "neutral",
    label: "Khronos Neutral",
    shortLabel: "Neutral",
    description: "中間調の色相忠実度を保つ PBR 標準トーンマッパー",
  },
];

export const LOOKDEV_PREVIEW_MODES: readonly LookDevPreviewModeSpec[] = [
  {
    id: "beauty",
    label: "通常仕上げ",
    shortLabel: "通常",
    description: "環境照明・SSAO・ブルーム・露出・トーン仕上げを統合表示",
  },
  {
    id: "ao_pass",
    label: "環境遮蔽（AO）",
    shortLabel: "AO単体",
    description: "凹み・接地部に効く遮蔽係数をグレースケールで検品",
  },
  {
    id: "bloom_pass",
    label: "ブルーム抽出",
    shortLabel: "発光",
    description: "しきい値を超えた高輝度成分の抽出・滲み領域を単体確認",
  },
  {
    id: "split_wipe",
    label: "前後分割比較",
    shortLabel: "分割比較",
    description: "左=処理前（線形クランプ）/ 右=現在のルック仕上げを比較",
  },
];

const TAU = Math.PI * 2;
const MAX_SATURATED_HDR = 1.0e12;
const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";
const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const QUARANTINED_KEY = "__quarantined";

const VALID_IBL_PRESETS = new Set<string>(STUDIO_IBL_PRESETS.map((p) => p.id));
const VALID_TONE_MAPS = new Set<string>(TONE_MAP_MODES.map((m) => m.id));
const VALID_PREVIEW_MODES = new Set<string>(LOOKDEV_PREVIEW_MODES.map((m) => m.id));

export function isStudioIblPreset(value: unknown): value is StudioIblPreset {
  return typeof value === "string" && VALID_IBL_PRESETS.has(value);
}

export function isToneMapMode(value: unknown): value is ToneMapMode {
  return typeof value === "string" && VALID_TONE_MAPS.has(value);
}

export function isLookDevPreviewMode(value: unknown): value is LookDevPreviewMode {
  return typeof value === "string" && VALID_PREVIEW_MODES.has(value);
}

export function normPosZero(v: number): number {
  return v === 0 ? 0 : v;
}

export function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return normPosZero(Math.min(max, Math.max(min, v)));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(edge0) || !Number.isFinite(edge1) || !Number.isFinite(x) || edge1 <= edge0) {
    return 0;
  }
  const t = clampNum((x - edge0) / (edge1 - edge0), 0, 1);
  return normPosZero(t * t * (3 - 2 * t));
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function validateLookDevLabel(label: string): string | null {
  if (typeof label !== "string") return "プリセット名は文字列で入力してください。";
  if (hasControlChar(label)) return "プリセット名に制御文字は使用できません。";
  const trimmed = label.trim();
  if (trimmed.length === 0) return "プリセット名を入力してください。";
  if (trimmed.length > MAX_LABEL_LEN) {
    return `プリセット名は ${MAX_LABEL_LEN} 文字以内で入力してください。`;
  }
  return null;
}

export function createDefaultLookDevPostState(): Scene3DLookDevPostState {
  return {
    version: 1,
    label: "スタジオ標準ルック",
    envPreset: "studio_softbox",
    envRotationDeg: 0,
    envIntensity: 1.0,
    ssao: {
      enabled: true,
      radiusPx: 8,
      bias: 0.05,
      intensity: 1.5,
      sampleCount: 24,
      bilateralBlurRadius: 2,
      rangeCheckDepth: DEFAULT_SSAO_RANGE_CHECK_DEPTH,
    },
    bloom: {
      enabled: true,
      threshold: 1.0,
      softKnee: 0.5,
      intensity: 0.35,
      radiusPx: 6,
      mipLevels: 4,
    },
    toneMapMode: "aces_filmic",
    exposureEv: 0,
    previewMode: "split_wipe",
    splitPercent: 50,
    updatedAt: DEFAULT_UPDATED_AT,
  };
}

export function cloneLookDevPostState(state: Scene3DLookDevPostState): Scene3DLookDevPostState {
  return {
    version: 1,
    label: state.label,
    envPreset: state.envPreset,
    envRotationDeg: normPosZero(state.envRotationDeg),
    envIntensity: normPosZero(state.envIntensity),
    ssao: {
      enabled: state.ssao.enabled,
      radiusPx: normPosZero(state.ssao.radiusPx),
      bias: normPosZero(state.ssao.bias),
      intensity: normPosZero(state.ssao.intensity),
      sampleCount: state.ssao.sampleCount,
      bilateralBlurRadius: state.ssao.bilateralBlurRadius,
      rangeCheckDepth: normPosZero(state.ssao.rangeCheckDepth),
    },
    bloom: {
      enabled: state.bloom.enabled,
      threshold: normPosZero(state.bloom.threshold),
      softKnee: normPosZero(state.bloom.softKnee),
      intensity: normPosZero(state.bloom.intensity),
      radiusPx: normPosZero(state.bloom.radiusPx),
      mipLevels: state.bloom.mipLevels,
    },
    toneMapMode: state.toneMapMode,
    exposureEv: normPosZero(state.exposureEv),
    previewMode: state.previewMode,
    splitPercent: normPosZero(state.splitPercent),
    updatedAt: state.updatedAt,
  };
}

export function areLookDevPostStatesEqual(
  a: Scene3DLookDevPostState,
  b: Scene3DLookDevPostState,
): boolean {
  return (
    a.label === b.label &&
    a.envPreset === b.envPreset &&
    a.envRotationDeg === b.envRotationDeg &&
    a.envIntensity === b.envIntensity &&
    a.ssao.enabled === b.ssao.enabled &&
    a.ssao.radiusPx === b.ssao.radiusPx &&
    a.ssao.bias === b.ssao.bias &&
    a.ssao.intensity === b.ssao.intensity &&
    a.ssao.sampleCount === b.ssao.sampleCount &&
    a.ssao.bilateralBlurRadius === b.ssao.bilateralBlurRadius &&
    a.ssao.rangeCheckDepth === b.ssao.rangeCheckDepth &&
    a.bloom.enabled === b.bloom.enabled &&
    a.bloom.threshold === b.bloom.threshold &&
    a.bloom.softKnee === b.bloom.softKnee &&
    a.bloom.intensity === b.bloom.intensity &&
    a.bloom.radiusPx === b.bloom.radiusPx &&
    a.bloom.mipLevels === b.bloom.mipLevels &&
    a.toneMapMode === b.toneMapMode &&
    a.exposureEv === b.exposureEv &&
    a.previewMode === b.previewMode &&
    a.splitPercent === b.splitPercent
  );
}

// ---------------------------------------------------------------------------
// 3D Vector & IBL / ToneMap math matching postprocess_ibl.rs
// ---------------------------------------------------------------------------

export type Vec3Tuple = readonly [number, number, number];

function add3(a: Vec3Tuple, b: Vec3Tuple): Vec3Tuple {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function mul3(a: Vec3Tuple, s: number): Vec3Tuple {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function lerp3(a: Vec3Tuple, b: Vec3Tuple, t: number): Vec3Tuple {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function normalizeOr(v: Vec3Tuple, fallback: Vec3Tuple): Vec3Tuple {
  const lenSq = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  if (!Number.isFinite(lenSq) || lenSq <= 1e-12) return fallback;
  const inv = 1 / Math.sqrt(lenSq);
  return [v[0] * inv, v[1] * inv, v[2] * inv];
}

/** `postprocess_ibl.rs` L703–709 と同一符号契約の Y 軸環境回転。 */
export function rotateEnvY(dir: Vec3Tuple, angleRad: number): Vec3Tuple {
  if (!Number.isFinite(angleRad)) return dir;
  const reduced = ((angleRad % TAU) + TAU) % TAU;
  const s = Math.sin(reduced);
  const c = Math.cos(reduced);
  return [
    normPosZero(dir[0] * c - dir[2] * s),
    normPosZero(dir[1]),
    normPosZero(dir[0] * s + dir[2] * c),
  ];
}

function softboxLobe(
  dir: Vec3Tuple,
  center: Vec3Tuple,
  halfCos: number,
  roughness: number,
): number {
  const c = normalizeOr(center, [0, 1, 0]);
  const d = clampNum(dot3(dir, c), -1, 1);
  const soft = 0.03 + roughness * roughness * 0.85;
  const shape = smoothstep(halfCos - soft, halfCos + soft * 0.25, d);
  const peakGain = 1.0 / (0.18 + roughness * roughness * 2.4);
  return shape * peakGain;
}

function evalPresetEnvRaw(preset: StudioIblPreset, dir: Vec3Tuple, roughness: number): Vec3Tuple {
  const d = normalizeOr(dir, [0, 1, 0]);
  const r = clampNum(roughness, 0.02, 1.0);
  const y = clampNum(d[1], -1, 1);
  const skyT = smoothstep(-0.2, 0.8, y);

  switch (preset) {
    case "studio_softbox": {
      const floor: Vec3Tuple = [0.04, 0.045, 0.055];
      const horizon: Vec3Tuple = [0.14, 0.16, 0.2];
      const ceil: Vec3Tuple = [0.26, 0.29, 0.34];
      const base =
        y >= 0 ? lerp3(horizon, ceil, skyT) : lerp3(floor, horizon, smoothstep(-0.7, 0, y));
      const top = softboxLobe(d, [0.08, 0.94, 0.32], 0.86, r);
      const key = softboxLobe(d, [-0.74, 0.36, 0.56], 0.88, r);
      const fill = softboxLobe(d, [0.8, 0.24, 0.54], 0.89, r);
      const rim = softboxLobe(d, [-0.18, 0.45, -0.87], 0.9, r);
      return add3(
        add3(base, mul3([1.55, 1.58, 1.66], top)),
        add3(
          mul3([1.3, 1.22, 1.12], key),
          add3(mul3([0.95, 1.08, 1.26], fill), mul3([0.75, 0.82, 0.96], rim)),
        ),
      );
    }
    case "golden_hour": {
      const ground: Vec3Tuple = [0.18, 0.09, 0.04];
      const horizon: Vec3Tuple = [0.76, 0.32, 0.1];
      const zenith: Vec3Tuple = [0.11, 0.12, 0.28];
      const base =
        y >= 0
          ? lerp3(horizon, zenith, smoothstep(0.05, 0.85, y))
          : lerp3(ground, mul3(horizon, 0.65), smoothstep(-0.65, 0, y));
      const sun = softboxLobe(d, [0.68, 0.24, 0.69], 0.92, r);
      const glow = softboxLobe(d, [0.32, 0.18, 0.93], 0.65, r);
      const bounce = softboxLobe(d, [-0.75, 0.28, 0.59], 0.82, r);
      return add3(
        base,
        add3(
          mul3([2.35, 1.05, 0.22], sun),
          add3(mul3([0.85, 0.4, 0.12], glow), mul3([0.36, 0.16, 0.22], bounce)),
        ),
      );
    }
    case "cyberpunk_neon": {
      const darkFloor: Vec3Tuple = [0.015, 0.018, 0.045];
      const darkSky: Vec3Tuple = [0.025, 0.025, 0.095];
      const base = lerp3(darkFloor, darkSky, smoothstep(-0.5, 0.6, y));
      const cyan = softboxLobe(d, [-0.78, 0.22, 0.59], 0.87, r);
      const magenta = softboxLobe(d, [0.78, 0.2, 0.59], 0.87, r);
      const uvTop = softboxLobe(d, [0, 0.88, 0.47], 0.88, r);
      return add3(
        base,
        add3(
          mul3([0.08, 1.95, 2.55], cyan),
          add3(mul3([2.45, 0.14, 1.9], magenta), mul3([0.55, 0.18, 1.5], uvTop)),
        ),
      );
    }
    case "overcast_sky": {
      const ground: Vec3Tuple = [0.28, 0.29, 0.3];
      const horizon: Vec3Tuple = [0.56, 0.6, 0.66];
      const zenith: Vec3Tuple = [0.68, 0.74, 0.84];
      const base =
        y >= 0
          ? lerp3(horizon, zenith, smoothstep(0, 0.9, y))
          : lerp3(ground, horizon, smoothstep(-0.8, 0, y));
      const cloudGlow = softboxLobe(d, [0.1, 0.95, 0.28], 0.35, Math.max(r, 0.55));
      return add3(base, mul3([0.14, 0.15, 0.17], cloudGlow));
    }
    case "noir_key": {
      const base: Vec3Tuple = [0.012, 0.012, 0.016];
      const key = softboxLobe(d, [0.65, 0.58, 0.49], 0.93, r);
      const rim = softboxLobe(d, [-0.78, 0.3, -0.55], 0.92, r);
      return add3(base, add3(mul3([2.6, 2.5, 2.35], key), mul3([0.28, 0.34, 0.44], rim)));
    }
  }
}

function evalPresetDiffuseSh(preset: StudioIblPreset, normal: Vec3Tuple): Vec3Tuple {
  const n = normalizeOr(normal, [0, 1, 0]);
  const yT = clampNum(n[1] * 0.5 + 0.5, 0, 1);
  const xT = clampNum(n[0] * 0.5 + 0.5, 0, 1);
  switch (preset) {
    case "studio_softbox":
      return lerp3([0.14, 0.15, 0.18], [0.66, 0.7, 0.76], yT);
    case "golden_hour": {
      const side = lerp3([0.2, 0.17, 0.32], [0.86, 0.42, 0.16], xT);
      return lerp3([0.18, 0.1, 0.06], side, 0.3 + 0.7 * yT);
    }
    case "cyberpunk_neon":
      return mul3(lerp3([0.06, 0.58, 0.78], [0.76, 0.1, 0.62], xT), 0.35 + 0.65 * yT);
    case "overcast_sky":
      return lerp3([0.3, 0.31, 0.33], [0.68, 0.72, 0.8], yT);
    case "noir_key": {
      const keyNdotL = Math.max(0, dot3(n, normalizeOr([0.65, 0.58, 0.49], [0, 1, 0])));
      return add3([0.02, 0.02, 0.028], mul3([0.48, 0.46, 0.42], keyNdotL * 0.85));
    }
  }
}

export function sampleIblEnvironment(
  preset: StudioIblPreset,
  dir: Vec3Tuple,
  roughness: number,
  rotationDeg: number,
): Vec3Tuple {
  const d = normalizeOr(dir, [0, 1, 0]);
  const rad = (clampNum(rotationDeg, -3600, 3600) * Math.PI) / 180;
  const rDir = rotateEnvY(d, rad);
  const r = clampNum(roughness, 0, 1);
  const sharp = evalPresetEnvRaw(preset, rDir, r);
  const wrap = evalPresetDiffuseSh(preset, rDir);
  const wrapT = smoothstep(0.45, 0.98, r);
  const mixed = lerp3(sharp, wrap, wrapT * 0.92);
  return [
    mixed[0] > 0 && Number.isFinite(mixed[0]) ? mixed[0] : 0,
    mixed[1] > 0 && Number.isFinite(mixed[1]) ? mixed[1] : 0,
    mixed[2] > 0 && Number.isFinite(mixed[2]) ? mixed[2] : 0,
  ];
}

function fresnelSchlickRoughness(nDotV: number, f0: Vec3Tuple, roughness: number): Vec3Tuple {
  const om = clampNum(1 - nDotV, 0, 1);
  const om2 = om * om;
  const om5 = om2 * om2 * om;
  const maxR = 1 - roughness;
  return [
    f0[0] + (Math.max(maxR, f0[0]) - f0[0]) * om5,
    f0[1] + (Math.max(maxR, f0[1]) - f0[1]) * om5,
    f0[2] + (Math.max(maxR, f0[2]) - f0[2]) * om5,
  ];
}

function envBrdfApprox(roughness: number, nDotV: number): readonly [number, number] {
  const r = clampNum(roughness, 0.04, 1.0);
  const q0 = -r + 1.0;
  const q1 = -0.0275 * r + 0.0425;
  const q2 = -0.572 * r + 1.04;
  const q3 = 0.022 * r - 0.04;
  const a004 = Math.min(q0 * q0, 2 ** (-9.28 * nDotV)) * q0 + q1;
  const scale = clampNum(-1.04 * a004 + q2, 0, 1);
  const bias = clampNum(1.04 * a004 + q3, 0, 1);
  return [scale, bias];
}

function computeSpecularOcclusion(nDotV: number, ao: number, roughness: number): number {
  const exp = 2 ** (-16.0 * roughness - 1.0);
  return clampNum((nDotV + ao) ** exp - 1.0 + ao, 0, 1);
}

export function evaluateIblPbrPoint(params: {
  readonly preset: StudioIblPreset;
  readonly rotationDeg: number;
  readonly intensity: number;
  readonly normal: Vec3Tuple;
  readonly viewDir: Vec3Tuple;
  readonly albedo: Vec3Tuple;
  readonly metallic: number;
  readonly roughness: number;
  readonly ao: number;
}): Vec3Tuple {
  const n = normalizeOr(params.normal, [0, 0, 1]);
  const v = normalizeOr(params.viewDir, [0, 0, 1]);
  const nDotV = clampNum(dot3(n, v), 0.001, 1.0);
  const r = normalizeOr(add3(mul3(n, 2 * dot3(n, v)), mul3(v, -1)), n);
  const rad = (params.rotationDeg * Math.PI) / 180;
  const nRot = rotateEnvY(n, rad);
  const rRot = rotateEnvY(r, rad);

  const irr = evalPresetDiffuseSh(params.preset, nRot);
  const sharp = evalPresetEnvRaw(params.preset, rRot, params.roughness);
  const wrap = evalPresetDiffuseSh(params.preset, rRot);
  const wrapT = smoothstep(0.45, 0.98, params.roughness);
  const pre = lerp3(sharp, wrap, wrapT * 0.92);

  const metal = clampNum(params.metallic, 0, 1);
  const rough = clampNum(params.roughness, 0, 1);
  const ao = clampNum(params.ao, 0, 1);
  const inten = clampNum(params.intensity, 0, 16);

  const f0: Vec3Tuple = [
    0.04 + (params.albedo[0] - 0.04) * metal,
    0.04 + (params.albedo[1] - 0.04) * metal,
    0.04 + (params.albedo[2] - 0.04) * metal,
  ];
  const f = fresnelSchlickRoughness(nDotV, f0, rough);
  const [brdfScale, brdfBias] = envBrdfApprox(rough, nDotV);
  const specAo = computeSpecularOcclusion(nDotV, ao, rough);

  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    const specWeight = clampNum(f[c] * brdfScale + brdfBias, 0, 1);
    const kD = Math.max(0, 1 - specWeight) * (1 - metal);
    const diffuse = kD * params.albedo[c] * irr[c] * ao;
    const specular = pre[c] * specWeight * specAo;
    const total = (diffuse + specular) * inten;
    out[c] = Number.isFinite(total) && total > 0 ? Math.min(total, MAX_SATURATED_HDR) : 0;
  }
  return out;
}

/**
 * IEC 61966-2-1 sRGB OETF（正本 `linear_to_srgb` 準拠）。
 * `c <= 0.0031308` で線形 `12.92 * c`、それ以上で `1.055 * c^(1/2.4) - 0.055`。
 */
export function linearToSrgb(c: number): number {
  if (Number.isNaN(c)) return 0;
  if (!Number.isFinite(c)) return c > 0 ? 1 : 0;
  const v = Math.min(1, Math.max(0, c));
  const out = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  return normPosZero(Math.min(1, Math.max(0, out)));
}

export function rec709Luminance(rgb: Vec3Tuple): number {
  const l = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  if (!Number.isFinite(l) || l <= 0) return 0;
  return normPosZero(Math.min(l, MAX_SATURATED_HDR));
}

function sanitizeToneChannel(x: number): number {
  if (Number.isNaN(x)) return 0;
  if (!Number.isFinite(x)) return x > 0 ? MAX_SATURATED_HDR : 0;
  if (x <= 0) return 0;
  return Math.min(x, MAX_SATURATED_HDR);
}

export function tonemapScalar(x: number, mode: ToneMapMode): number {
  return tonemapRgb([x, x, x], mode)[0];
}

/**
 * `postprocess_ibl.rs` L1295–1372 と数理一致する 3 種トーンマッパー。
 * 極端 HDR / `+Inf` は `1.0` へ飽和、`-Inf` / `<= 0` / `NaN` は `0.0` へ、`-0` は `+0` へ正規化。
 */
export function tonemapRgb(rgb: Vec3Tuple, mode: ToneMapMode): Vec3Tuple {
  if (mode === "aces_filmic") {
    const map = (raw: number): number => {
      if (Number.isNaN(raw)) return 0;
      if (!Number.isFinite(raw)) return raw > 0 ? 1 : 0;
      if (raw <= 0) return 0;
      if (raw > MAX_SATURATED_HDR) return 1;
      const v = raw;
      const num = v * (2.51 * v + 0.03);
      const den = v * (2.43 * v + 0.59) + 0.14;
      if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return 1;
      return normPosZero(Math.min(1, Math.max(0, num / den)));
    };
    return [map(rgb[0]), map(rgb[1]), map(rgb[2])];
  }

  if (mode === "reinhard") {
    const map = (raw: number): number => {
      if (Number.isNaN(raw)) return 0;
      if (!Number.isFinite(raw)) return raw > 0 ? 1 : 0;
      if (raw <= 0) return 0;
      if (raw > MAX_SATURATED_HDR) return 1;
      return normPosZero(Math.min(1, Math.max(0, raw / (1 + raw))));
    };
    return [map(rgb[0]), map(rgb[1]), map(rgb[2])];
  }

  // Khronos PBR Neutral（postprocess_ibl.rs L1326–1370）
  const START_COMPRESSION = 0.8 - 0.04;
  const DESATURATION = 0.15;
  const D = 1.0 - START_COMPRESSION;

  const r = sanitizeToneChannel(rgb[0]);
  const g = sanitizeToneChannel(rgb[1]);
  const b = sanitizeToneChannel(rgb[2]);
  if (r >= MAX_SATURATED_HDR && g >= MAX_SATURATED_HDR && b >= MAX_SATURATED_HDR) {
    return [1, 1, 1];
  }
  const x = Math.min(r, g, b);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  const cr = Math.max(0, r - offset);
  const cg = Math.max(0, g - offset);
  const cb = Math.max(0, b - offset);
  const peak = Math.max(cr, cg, cb);
  if (peak < START_COMPRESSION) {
    return [
      normPosZero(Math.min(1, Math.max(0, cr))),
      normPosZero(Math.min(1, Math.max(0, cg))),
      normPosZero(Math.min(1, Math.max(0, cb))),
    ];
  }
  const newPeak = 1.0 - (D * D) / (peak + D - START_COMPRESSION);
  const scale = newPeak / peak;
  const desat = 1.0 - 1.0 / (DESATURATION * (peak - newPeak) + 1.0);
  const outR = cr * scale;
  const outG = cg * scale;
  const outB = cb * scale;
  return [
    normPosZero(Math.min(1, Math.max(0, outR + (newPeak - outR) * desat))),
    normPosZero(Math.min(1, Math.max(0, outG + (newPeak - outG) * desat))),
    normPosZero(Math.min(1, Math.max(0, outB + (newPeak - outB) * desat))),
  ];
}

/**
 * `postprocess_ibl.rs` L1139–1166 と数理一致する HDR ソフトニーブルーム抽出。
 * 各出力チャンネルを `1.0e12` 上限で飽和させてブラー／ダウンサンプル時のオーバーフローを防ぐ。
 */
export function extractBloomSoftKnee(
  rgb: Vec3Tuple,
  threshold: number,
  softKnee: number,
): Vec3Tuple {
  const safeR = sanitizeToneChannel(rgb[0]);
  const safeG = sanitizeToneChannel(rgb[1]);
  const safeB = sanitizeToneChannel(rgb[2]);
  const lum = 0.2126 * safeR + 0.7152 * safeG + 0.0722 * safeB;
  if (!Number.isFinite(lum) || lum <= 0) return [0, 0, 0];

  const thresh = Math.max(0, Number.isFinite(threshold) ? threshold : 1.0);
  const knee = thresh * clampNum(softKnee, 0, 1);
  let contribution: number;
  if (knee > 0) {
    const soft = Math.min(2 * knee, Math.max(0, lum - thresh + knee));
    const softTerm = (soft * soft) / (4 * knee + 1e-6);
    contribution = Math.max(lum - thresh, softTerm);
  } else {
    contribution = Math.max(0, lum - thresh);
  }
  if (!Number.isFinite(contribution) || contribution <= 0) return [0, 0, 0];
  const scale = Math.min(1, Math.max(0, contribution / lum));
  return [
    normPosZero(Math.min(MAX_SATURATED_HDR, Math.max(0, safeR * scale))),
    normPosZero(Math.min(MAX_SATURATED_HDR, Math.max(0, safeG * scale))),
    normPosZero(Math.min(MAX_SATURATED_HDR, Math.max(0, safeB * scale))),
  ];
}

function buildGaussianKernel1d(sigma: number): number[] {
  const radius = Math.min(12, Math.max(1, Math.ceil(sigma * 3)));
  const k: number[] = [];
  const invTwoSigma2 = 0.5 / (sigma * sigma);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) * invTwoSigma2);
    k.push(w);
    sum += w;
  }
  if (sum > 0) {
    const inv = 1 / sum;
    for (let i = 0; i < k.length; i += 1) k[i] *= inv;
  }
  return k;
}

function separableGaussianBlur(
  src: Float32Array,
  w: number,
  h: number,
  sigma: number,
): Float32Array {
  if (sigma <= 0.05 || (w <= 1 && h <= 1)) return new Float32Array(src);
  const kernel = buildGaussianKernel1d(sigma);
  const r = Math.floor(kernel.length / 2);
  const maxX = w - 1;
  const maxY = h - 1;
  const tmp = new Float32Array(w * h * 3);

  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      for (let ki = 0; ki < kernel.length; ki += 1) {
        const sx = Math.min(maxX, Math.max(0, x + ki - r));
        const si = (row + sx) * 3;
        const wt = kernel[ki];
        accR += src[si] * wt;
        accG += src[si + 1] * wt;
        accB += src[si + 2] * wt;
      }
      const di = (row + x) * 3;
      tmp[di] = accR;
      tmp[di + 1] = accG;
      tmp[di + 2] = accB;
    }
  }

  const dst = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      for (let ki = 0; ki < kernel.length; ki += 1) {
        const sy = Math.min(maxY, Math.max(0, y + ki - r));
        const si = (sy * w + x) * 3;
        const wt = kernel[ki];
        accR += tmp[si] * wt;
        accG += tmp[si + 1] * wt;
        accB += tmp[si + 2] * wt;
      }
      const di = (row + x) * 3;
      dst[di] = accR;
      dst[di + 1] = accG;
      dst[di + 2] = accB;
    }
  }
  return dst;
}

function downsample2x(
  src: Float32Array,
  w: number,
  h: number,
): { readonly buf: Float32Array; readonly w: number; readonly h: number } {
  const nw = Math.max(1, Math.floor(w / 2));
  const nh = Math.max(1, Math.floor(h / 2));
  const dst = new Float32Array(nw * nh * 3);
  for (let ny = 0; ny < nh; ny += 1) {
    const y0 = Math.min(h - 1, ny * 2);
    const y1 = Math.min(h - 1, y0 + 1);
    for (let nx = 0; nx < nw; nx += 1) {
      const x0 = Math.min(w - 1, nx * 2);
      const x1 = Math.min(w - 1, x0 + 1);
      const i00 = (y0 * w + x0) * 3;
      const i10 = (y0 * w + x1) * 3;
      const i01 = (y1 * w + x0) * 3;
      const i11 = (y1 * w + x1) * 3;
      const di = (ny * nw + nx) * 3;
      dst[di] = (src[i00] + src[i10] + src[i01] + src[i11]) * 0.25;
      dst[di + 1] = (src[i00 + 1] + src[i10 + 1] + src[i01 + 1] + src[i11 + 1]) * 0.25;
      dst[di + 2] = (src[i00 + 2] + src[i10 + 2] + src[i01 + 2] + src[i11 + 2]) * 0.25;
    }
  }
  return { buf: dst, w: nw, h: nh };
}

function upsampleBilinearAdd(
  dst: Float32Array,
  dw: number,
  dh: number,
  src: Float32Array,
  sw: number,
  sh: number,
  weight: number,
): void {
  const scaleX = sw / dw;
  const scaleY = sh / dh;
  const maxSx = sw - 1;
  const maxSy = sh - 1;
  for (let y = 0; y < dh; y += 1) {
    const fy = Math.max(0, (y + 0.5) * scaleY - 0.5);
    const y0 = Math.min(maxSy, Math.max(0, Math.floor(fy)));
    const y1 = Math.min(maxSy, y0 + 1);
    const ty = clampNum(fy - y0, 0, 1);
    for (let x = 0; x < dw; x += 1) {
      const fx = Math.max(0, (x + 0.5) * scaleX - 0.5);
      const x0 = Math.min(maxSx, Math.max(0, Math.floor(fx)));
      const x1 = Math.min(maxSx, x0 + 1);
      const tx = clampNum(fx - x0, 0, 1);
      const i00 = (y0 * sw + x0) * 3;
      const i10 = (y0 * sw + x1) * 3;
      const i01 = (y1 * sw + x0) * 3;
      const i11 = (y1 * sw + x1) * 3;
      const di = (y * dw + x) * 3;
      for (let c = 0; c < 3; c += 1) {
        const top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * tx;
        const bot = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * tx;
        dst[di + c] += (top + (bot - top) * ty) * weight;
      }
    }
  }
}

function halton(index: number, base: number): number {
  let f = 1;
  let r = 0;
  let idx = index;
  while (idx > 0) {
    f /= base;
    r += f * (idx % base);
    idx = Math.floor(idx / base);
  }
  return r;
}

function interleavedGradientNoise(x: number, y: number): number {
  const v = (0.06711056 * x + 0.00583715 * y) % 1;
  return (52.9829189 * v) % 1;
}

/**
 * 決定論的 SSAO（正本 `compute_ssao_buffer` 準拠）。
 * `power` = `settings.intensity`、`rangeCheckDepth` で段差エッジの黒ハローを厳密 `0.0` カットオフ。
 */
export function computeDeterministicSsao(
  depth: Float32Array,
  normals: Float32Array,
  width: number,
  height: number,
  settings: SsaoSettings,
): Float32Array {
  const count = width * height;
  const ao = new Float32Array(count);
  ao.fill(1.0);
  if (!settings.enabled || count === 0) return ao;

  const sampleCount = Math.round(clampNum(settings.sampleCount, 4, 64));
  const radiusPx = clampNum(settings.radiusPx, 1, 64);
  const bias = clampNum(settings.bias, 0, 10);
  const power = clampNum(settings.intensity, 0.1, 8.0);
  const rangeFull = Math.max(0.001, clampNum(settings.rangeCheckDepth, 0.001, 10_000));
  const rangeHalf = rangeFull * 0.5;
  const blurRadius = Math.round(clampNum(settings.bilateralBlurRadius, 0, 6));

  const focalPx = Math.max(1, (Math.min(width, height) * 0.5) / 0.57735026);
  const invFocal = 1 / focalPx;
  const cxPx = width * 0.5;
  const cyPx = height * 0.5;
  const maxX = width - 1;
  const maxY = height - 1;

  const kernel: Array<readonly [number, number, number, number]> = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const u1 = halton(i + 1, 2);
    const u2 = halton(i + 1, 3);
    const phi = i * 2.3999632 + u2 * (TAU / sampleCount);
    const cosTheta = Math.sqrt(Math.max(0, 1 - u1));
    const sinTheta = Math.sqrt(clampNum(u1, 0, 1));
    const t = (i + 0.5) / sampleCount;
    const rFrac = 0.15 + 0.85 * t * t;
    kernel.push([sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), cosTheta, rFrac]);
  }
  const invSamples = 1 / kernel.length;

  const rawAo = new Float32Array(count);
  rawAo.fill(1.0);

  for (let py = 0; py < height; py += 1) {
    const row = py * width;
    const uyC = (cyPx - py) * invFocal;
    for (let px = 0; px < width; px += 1) {
      const idx = row + px;
      const zC = depth[idx];
      if (!Number.isFinite(zC)) {
        rawAo[idx] = 1.0;
        continue;
      }
      const ni = idx * 3;
      const nx = normals[ni];
      const ny = normals[ni + 1];
      const nz = normals[ni + 2];

      const helper: Vec3Tuple = Math.abs(nz) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      // helper x normal
      const t0x = helper[1] * nz - helper[2] * ny;
      const t0y = helper[2] * nx - helper[0] * nz;
      const t0z = helper[0] * ny - helper[1] * nx;
      const t0 = normalizeOr([t0x, t0y, t0z], [1, 0, 0]);
      // normal x t0
      const b0 = normalizeOr(
        [ny * t0[2] - nz * t0[1], nz * t0[0] - nx * t0[2], nx * t0[1] - ny * t0[0]],
        [0, 1, 0],
      );
      const rot = interleavedGradientNoise(px, py) * TAU;
      const sRot = Math.sin(rot);
      const cRot = Math.cos(rot);
      const tx = t0[0] * cRot + b0[0] * sRot;
      const ty = t0[1] * cRot + b0[1] * sRot;
      const tz = t0[2] * cRot + b0[2] * sRot;
      const t = normalizeOr([tx, ty, tz], t0);
      const b = normalizeOr(
        [ny * t[2] - nz * t[1], nz * t[0] - nx * t[2], nx * t[1] - ny * t[0]],
        b0,
      );

      const pCx = (px - cxPx) * invFocal * zC;
      const pCy = uyC * zC;
      const pCz = -zC;

      let occSum = 0;
      for (const s of kernel) {
        const dxDir = t[0] * s[0] + b[0] * s[1] + nx * s[2];
        const dyDir = t[1] * s[0] + b[1] * s[1] + ny * s[2];
        const stepR = Math.max(1, radiusPx * s[3]);
        const offX = dxDir * stepR;
        const offY = -dyDir * stepR;
        let dxI = Math.round(offX);
        let dyI = Math.round(offY);
        if (dxI === 0 && dyI === 0) {
          const pLen = Math.hypot(offX, offY);
          if (pLen > 1e-4) {
            dxI = Math.round(offX / pLen);
            dyI = Math.round(offY / pLen);
          } else {
            continue;
          }
        }
        const sx = Math.min(maxX, Math.max(0, px + dxI));
        const sy = Math.min(maxY, Math.max(0, py + dyI));
        if (sx === px && sy === py) continue;
        const qIdx = sy * width + sx;
        const zQ = depth[qIdx];
        if (!Number.isFinite(zQ)) continue;
        const absDiff = Math.abs(zC - zQ);
        if (absDiff >= rangeFull) continue;
        const pQx = (sx - cxPx) * invFocal * zQ;
        const pQy = (cyPx - sy) * invFocal * zQ;
        const pQz = -zQ;
        const vx = pQx - pCx;
        const vy = pQy - pCy;
        const vz = pQz - pCz;
        const distSq = vx * vx + vy * vy + vz * vz;
        if (!Number.isFinite(distSq) || distSq <= 1e-12) continue;
        const cosTheta = (nx * vx + ny * vy + nz * vz) / Math.sqrt(distSq);
        const contrib = Math.max(0, cosTheta - bias);
        if (contrib <= 0) continue;
        const rangeWeight = 1.0 - smoothstep(rangeHalf, rangeFull, absDiff);
        occSum += contrib * rangeWeight;
      }
      const raw = clampNum(1.0 - occSum * invSamples * 2.0, 0, 1);
      rawAo[idx] = normPosZero(clampNum(raw ** power, 0, 1));
    }
  }

  if (blurRadius === 0) return rawAo;

  const sigmaS = Math.max(0.75, blurRadius * 0.65);
  const invTwoSigmaS2 = 0.5 / (sigmaS * sigmaS);
  const sigmaD = Math.max(1e-4, rangeFull * 0.25);
  const invSigmaD2 = 1 / (sigmaD * sigmaD);
  const maxDepthDiff = rangeFull * 0.5;

  for (let py = 0; py < height; py += 1) {
    const row = py * width;
    for (let px = 0; px < width; px += 1) {
      const idx = row + px;
      const zC = depth[idx];
      if (!Number.isFinite(zC)) {
        ao[idx] = 1.0;
        continue;
      }
      const ni = idx * 3;
      const nCx = normals[ni];
      const nCy = normals[ni + 1];
      const nCz = normals[ni + 2];
      let sum = 0;
      let wtSum = 0;
      for (let dy = -blurRadius; dy <= blurRadius; dy += 1) {
        const sy = Math.min(maxY, Math.max(0, py + dy));
        for (let dx = -blurRadius; dx <= blurRadius; dx += 1) {
          const sx = Math.min(maxX, Math.max(0, px + dx));
          const qIdx = sy * width + sx;
          const zQ = depth[qIdx];
          if (!Number.isFinite(zQ)) continue;
          const dz = Math.abs(zC - zQ);
          if (dz > maxDepthDiff) continue;
          const qni = qIdx * 3;
          const ndot = Math.max(
            0,
            nCx * normals[qni] + nCy * normals[qni + 1] + nCz * normals[qni + 2],
          );
          const wn2 = ndot * ndot;
          const wn = wn2 * wn2 * wn2 * wn2;
          if (wn <= 1e-4) continue;
          const ws = Math.exp(-(dx * dx + dy * dy) * invTwoSigmaS2);
          const wd = Math.exp(-(dz * dz) * invSigmaD2);
          const wt = ws * wd * wn;
          sum += rawAo[qIdx] * wt;
          wtSum += wt;
        }
      }
      ao[idx] =
        wtSum > 1e-8 && Number.isFinite(sum)
          ? normPosZero(clampNum(sum / wtSum, 0, 1))
          : rawAo[idx];
    }
  }
  return ao;
}

function floatToU8(v: number): number {
  return Math.min(255, Math.max(0, Math.round(clampNum(v, 0, 1) * 255)));
}

/**
 * 透明画素（`alpha === 0`）を統計・ブルーム抽出から厳密除外する HDR ポストプロセス評価器。
 */
export function applyHdrPostprocessBuffer(params: {
  readonly hdrRgba: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly aoBuffer: Float32Array | null;
  readonly bloom: BloomSettings;
  readonly toneMapMode: ToneMapMode;
  readonly exposureEv: number;
}): {
  readonly beforeBuffer: Uint8ClampedArray;
  readonly beautyBuffer: Uint8ClampedArray;
  readonly aoVisBuffer: Uint8ClampedArray;
  readonly bloomVisBuffer: Uint8ClampedArray;
  readonly metrics: LookDevPostMetrics;
} {
  const w = params.width;
  const h = params.height;
  const count = w * h;
  const bloomSrc = new Float32Array(count * 3);
  const aoVisBuffer = new Uint8ClampedArray(count * 4);
  const bloomVisBuffer = new Uint8ClampedArray(count * 4);
  const beforeBuffer = new Uint8ClampedArray(count * 4);
  const beautyBuffer = new Uint8ClampedArray(count * 4);

  let transparentPixels = 0;
  let bloomActivePixels = 0;
  let peakHdrLuminance = 0;
  let beforeLumSum = 0;
  let afterLumSum = 0;
  let clippedPixels = 0;
  let compressedPixels = 0;
  let aoSum = 0;
  let minAo = 1.0;

  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    const a = params.hdrRgba[o + 3];
    if (a <= 0) {
      transparentPixels += 1;
      continue;
    }
    const aoVal = params.aoBuffer ? clampNum(params.aoBuffer[i], 0, 1) : 1.0;
    aoSum += aoVal;
    if (aoVal < minAo) minAo = aoVal;

    const r = sanitizeToneChannel(params.hdrRgba[o]);
    const g = sanitizeToneChannel(params.hdrRgba[o + 1]);
    const b = sanitizeToneChannel(params.hdrRgba[o + 2]);
    const straight: Vec3Tuple = [r * aoVal, g * aoVal, b * aoVal];
    const lum = rec709Luminance(straight);
    if (lum > peakHdrLuminance) peakHdrLuminance = lum;

    if (params.bloom.enabled) {
      const ex = extractBloomSoftKnee(straight, params.bloom.threshold, params.bloom.softKnee);
      if (ex[0] > 0 || ex[1] > 0 || ex[2] > 0) {
        bloomActivePixels += 1;
        const bi = i * 3;
        bloomSrc[bi] = ex[0] * a;
        bloomSrc[bi + 1] = ex[1] * a;
        bloomSrc[bi + 2] = ex[2] * a;
      }
    }
  }

  let bloomComp: Float32Array | null = null;
  if (
    params.bloom.enabled &&
    bloomActivePixels > 0 &&
    params.bloom.intensity > 0 &&
    params.bloom.radiusPx > 0
  ) {
    const sigma0 = Math.max(0.25, params.bloom.radiusPx * 0.5);
    const levels: Array<{ readonly buf: Float32Array; readonly w: number; readonly h: number }> = [
      { buf: separableGaussianBlur(bloomSrc, w, h, sigma0), w, h },
    ];
    const mipLevels = Math.round(clampNum(params.bloom.mipLevels, 1, 5));
    for (let lvl = 1; lvl < mipLevels; lvl += 1) {
      const prev = levels[levels.length - 1];
      if (prev.w <= 1 && prev.h <= 1) break;
      const ds = downsample2x(prev.buf, prev.w, prev.h);
      const sigmaLvl = Math.max(0.5, sigma0 * (0.75 + 0.35 * lvl));
      levels.push({ buf: separableGaussianBlur(ds.buf, ds.w, ds.h, sigmaLvl), w: ds.w, h: ds.h });
    }
    const lvlWeight = 1 / levels.length;
    bloomComp = new Float32Array(count * 3);
    for (const lvl of levels) {
      if (lvl.w === w && lvl.h === h) {
        for (let k = 0; k < bloomComp.length; k += 1) {
          bloomComp[k] += lvl.buf[k] * lvlWeight;
        }
      } else {
        upsampleBilinearAdd(bloomComp, w, h, lvl.buf, lvl.w, lvl.h, lvlWeight);
      }
    }
  }

  const exposureScale = 2 ** clampNum(params.exposureEv, -16, 16);
  const opaqueCount = count - transparentPixels;

  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    const a = params.hdrRgba[o + 3];
    if (a <= 0) {
      beforeBuffer[o] = 0;
      beforeBuffer[o + 1] = 0;
      beforeBuffer[o + 2] = 0;
      beforeBuffer[o + 3] = 0;
      beautyBuffer[o] = 0;
      beautyBuffer[o + 1] = 0;
      beautyBuffer[o + 2] = 0;
      beautyBuffer[o + 3] = 0;
      aoVisBuffer[o] = 0;
      aoVisBuffer[o + 1] = 0;
      aoVisBuffer[o + 2] = 0;
      aoVisBuffer[o + 3] = 0;
      bloomVisBuffer[o] = 0;
      bloomVisBuffer[o + 1] = 0;
      bloomVisBuffer[o + 2] = 0;
      bloomVisBuffer[o + 3] = 0;
      continue;
    }

    const r0 = sanitizeToneChannel(params.hdrRgba[o]);
    const g0 = sanitizeToneChannel(params.hdrRgba[o + 1]);
    const b0 = sanitizeToneChannel(params.hdrRgba[o + 2]);
    const a8 = floatToU8(a);

    // 処理前ベースライン: SSAO OFF / Bloom OFF / 0 EV / 線形 [0, 1] クランプ -> sRGB OETF
    const br8 = floatToU8(linearToSrgb(Math.min(1, r0)));
    const bg8 = floatToU8(linearToSrgb(Math.min(1, g0)));
    const bb8 = floatToU8(linearToSrgb(Math.min(1, b0)));
    beforeBuffer[o] = br8;
    beforeBuffer[o + 1] = bg8;
    beforeBuffer[o + 2] = bb8;
    beforeBuffer[o + 3] = a8;
    beforeLumSum += rec709Luminance([Math.min(1, r0), Math.min(1, g0), Math.min(1, b0)]);

    const aoVal = params.aoBuffer ? clampNum(params.aoBuffer[i], 0, 1) : 1.0;
    const ao8 = floatToU8(linearToSrgb(aoVal));
    aoVisBuffer[o] = ao8;
    aoVisBuffer[o + 1] = ao8;
    aoVisBuffer[o + 2] = ao8;
    aoVisBuffer[o + 3] = a8;

    let hr = r0 * aoVal;
    let hg = g0 * aoVal;
    let hb = b0 * aoVal;
    let blR = 0;
    let blG = 0;
    let blB = 0;
    if (bloomComp) {
      const bi = i * 3;
      blR = bloomComp[bi] * params.bloom.intensity;
      blG = bloomComp[bi + 1] * params.bloom.intensity;
      blB = bloomComp[bi + 2] * params.bloom.intensity;
      hr += blR;
      hg += blG;
      hb += blB;
    }

    const blMapped = tonemapRgb([blR, blG, blB], params.toneMapMode);
    bloomVisBuffer[o] = floatToU8(linearToSrgb(blMapped[0]));
    bloomVisBuffer[o + 1] = floatToU8(linearToSrgb(blMapped[1]));
    bloomVisBuffer[o + 2] = floatToU8(linearToSrgb(blMapped[2]));
    bloomVisBuffer[o + 3] = a8;

    const exposed: Vec3Tuple = [
      Math.min(MAX_SATURATED_HDR, hr * exposureScale),
      Math.min(MAX_SATURATED_HDR, hg * exposureScale),
      Math.min(MAX_SATURATED_HDR, hb * exposureScale),
    ];
    if (Math.max(exposed[0], exposed[1], exposed[2]) > 1.0) {
      compressedPixels += 1;
    }
    const mapped = tonemapRgb(exposed, params.toneMapMode);
    afterLumSum += rec709Luminance(mapped);

    const mr8 = floatToU8(linearToSrgb(mapped[0]));
    const mg8 = floatToU8(linearToSrgb(mapped[1]));
    const mb8 = floatToU8(linearToSrgb(mapped[2]));
    if (mr8 === 255 || mg8 === 255 || mb8 === 255) {
      clippedPixels += 1;
    }
    beautyBuffer[o] = mr8;
    beautyBuffer[o + 1] = mg8;
    beautyBuffer[o + 2] = mb8;
    beautyBuffer[o + 3] = a8;
  }

  return {
    beforeBuffer,
    beautyBuffer,
    aoVisBuffer,
    bloomVisBuffer,
    metrics: {
      beforeMeanLuminance: opaqueCount > 0 ? normPosZero(beforeLumSum / opaqueCount) : 0,
      afterMeanLuminance: opaqueCount > 0 ? normPosZero(afterLumSum / opaqueCount) : 0,
      peakHdrLuminance: opaqueCount > 0 ? normPosZero(peakHdrLuminance) : 0,
      meanAo: opaqueCount > 0 ? normPosZero(aoSum / opaqueCount) : 1.0,
      minAo: opaqueCount > 0 ? normPosZero(minAo) : 1.0,
      bloomActivePct: opaqueCount > 0 ? normPosZero((bloomActivePixels / opaqueCount) * 100) : 0,
      clippedPct: opaqueCount > 0 ? normPosZero((clippedPixels / opaqueCount) * 100) : 0,
      highlightCompressionPct:
        opaqueCount > 0 ? normPosZero((compressedPixels / opaqueCount) * 100) : 0,
      transparentPixels,
    },
  };
}

/**
 * 2 バッファを `splitPercent`（0..100）でビット一致分割合成する。
 */
export function composeSplitWipeBuffer(
  leftBuffer: Uint8ClampedArray,
  rightBuffer: Uint8ClampedArray,
  width: number,
  height: number,
  splitPercent: number,
): { readonly buffer: Uint8ClampedArray; readonly splitX: number } {
  const safeSplit = clampNum(splitPercent, 0, 100);
  const splitX = Math.round((width * safeSplit) / 100);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const o = (row + x) * 4;
      const src = x < splitX ? leftBuffer : rightBuffer;
      out[o] = src[o];
      out[o + 1] = src[o + 1];
      out[o + 2] = src[o + 2];
      out[o + 3] = src[o + 3];
    }
  }
  return { buffer: out, splitX };
}

/**
 * 専用 PBR 球・接地台座ライブプレビューを生成する。
 * 球（右：高光沢金属、左：低金属マット）と接地台座を配置し、SSAO 接地遮蔽・IBL 回転反射・
 * HDR ブルーム・トーンマッピングを即時に視覚比較できる。
 */
export function evaluateLookDevPreview(
  state: Scene3DLookDevPostState,
  rawWidth = 192,
  rawHeight = 108,
): LookDevPreviewResult {
  const width = Math.round(clampNum(Number.isFinite(rawWidth) ? rawWidth : 192, 16, 512));
  const height = Math.round(clampNum(Number.isFinite(rawHeight) ? rawHeight : 108, 16, 512));
  const count = width * height;
  const hdrRgba = new Float32Array(count * 4);
  const depth = new Float32Array(count);
  const normals = new Float32Array(count * 3);
  depth.fill(Number.POSITIVE_INFINITY);

  const aspect = width / height;
  const envRad = (state.envRotationDeg * Math.PI) / 180;
  const groundY = -0.44;
  const spheres: ReadonlyArray<{
    readonly cx: number;
    readonly cy: number;
    readonly cz: number;
    readonly r: number;
    readonly albedo: Vec3Tuple;
    readonly metallic: number;
    readonly roughness: number;
  }> = [
    {
      cx: -0.46,
      cy: -0.02,
      cz: -3.2,
      r: 0.42,
      albedo: [0.84, 0.78, 0.72],
      metallic: 0.08,
      roughness: 0.48,
    },
    {
      cx: 0.46,
      cy: 0.04,
      cz: -3.25,
      r: 0.48,
      albedo: [0.95, 0.88, 0.78],
      metallic: 0.96,
      roughness: 0.14,
    },
  ];

  for (let py = 0; py < height; py += 1) {
    const ndcY = 1 - (2 * (py + 0.5)) / height;
    for (let px = 0; px < width; px += 1) {
      const ndcX = ((2 * (px + 0.5)) / width - 1) * aspect;
      const dir = normalizeOr([ndcX * 0.58, ndcY * 0.58, -1], [0, 0, -1]);
      const idx = py * width + px;
      const o = idx * 4;
      const ni = idx * 3;

      let hitT = Number.POSITIVE_INFINITY;
      let hitN: Vec3Tuple = [0, 1, 0];
      let hitAlbedo: Vec3Tuple = [0.22, 0.24, 0.28];
      let hitMetallic = 0.05;
      let hitRoughness = 0.65;

      // Sphere intersections
      for (const s of spheres) {
        const ox = -s.cx;
        const oy = -s.cy;
        const oz = -s.cz;
        const b = ox * dir[0] + oy * dir[1] + oz * dir[2];
        const c = ox * ox + oy * oy + oz * oz - s.r * s.r;
        const disc = b * b - c;
        if (disc > 0) {
          const t = -b - Math.sqrt(disc);
          if (t > 0.1 && t < hitT) {
            hitT = t;
            const hx = dir[0] * t - s.cx;
            const hy = dir[1] * t - s.cy;
            const hz = dir[2] * t - s.cz;
            hitN = normalizeOr([hx, hy, hz], [0, 0, 1]);
            hitAlbedo = s.albedo;
            hitMetallic = s.metallic;
            hitRoughness = s.roughness;
          }
        }
      }

      // Ground plane
      if (dir[1] < -1e-4) {
        const tg = groundY / dir[1];
        if (tg > 0.1 && tg < 10.5 && tg < hitT) {
          const gx = dir[0] * tg;
          const gz = dir[2] * tg;
          if (Math.abs(gx) < 2.2 && gz > -6.5 && gz < -1.0) {
            hitT = tg;
            hitN = [0, 1, 0];
            const checker = (Math.floor(gx * 2.5) + Math.floor(gz * 2.5)) & 1;
            hitAlbedo = checker === 0 ? [0.18, 0.2, 0.24] : [0.26, 0.28, 0.33];
            hitMetallic = 0.08;
            hitRoughness = 0.58;
          }
        }
      }

      if (Number.isFinite(hitT)) {
        depth[idx] = hitT * -dir[2];
        normals[ni] = hitN[0];
        normals[ni + 1] = hitN[1];
        normals[ni + 2] = hitN[2];
        const viewDir: Vec3Tuple = [-dir[0], -dir[1], -dir[2]];
        const rad = evaluateIblPbrPoint({
          preset: state.envPreset,
          rotationDeg: state.envRotationDeg,
          intensity: state.envIntensity,
          normal: hitN,
          viewDir,
          albedo: hitAlbedo,
          metallic: hitMetallic,
          roughness: hitRoughness,
          ao: 1.0,
        });
        hdrRgba[o] = rad[0];
        hdrRgba[o + 1] = rad[1];
        hdrRgba[o + 2] = rad[2];
        hdrRgba[o + 3] = 1.0;
      } else {
        // Subtle rotated environment backdrop
        const envDir = rotateEnvY(dir, envRad);
        const bg = mul3(evalPresetEnvRaw(state.envPreset, envDir, 0.72), state.envIntensity * 0.38);
        hdrRgba[o] = Math.max(0, bg[0]);
        hdrRgba[o + 1] = Math.max(0, bg[1]);
        hdrRgba[o + 2] = Math.max(0, bg[2]);
        hdrRgba[o + 3] = 1.0;
      }
    }
  }

  const aoBuffer = computeDeterministicSsao(depth, normals, width, height, state.ssao);
  const post = applyHdrPostprocessBuffer({
    hdrRgba,
    width,
    height,
    aoBuffer: state.ssao.enabled ? aoBuffer : null,
    bloom: state.bloom,
    toneMapMode: state.toneMapMode,
    exposureEv: state.exposureEv,
  });

  let buffer: Uint8ClampedArray;
  let splitX = Math.round((width * clampNum(state.splitPercent, 0, 100)) / 100);
  if (state.previewMode === "ao_pass") {
    buffer = post.aoVisBuffer;
  } else if (state.previewMode === "bloom_pass") {
    buffer = post.bloomVisBuffer;
  } else if (state.previewMode === "split_wipe") {
    const composed = composeSplitWipeBuffer(
      post.beforeBuffer,
      post.beautyBuffer,
      width,
      height,
      state.splitPercent,
    );
    buffer = composed.buffer;
    splitX = composed.splitX;
  } else {
    buffer = post.beautyBuffer;
  }

  return {
    width,
    height,
    splitX,
    buffer,
    beforeBuffer: post.beforeBuffer,
    beautyBuffer: post.beautyBuffer,
    aoBuffer: post.aoVisBuffer,
    bloomBuffer: post.bloomVisBuffer,
    metrics: post.metrics,
  };
}

// ---------------------------------------------------------------------------
// Tone Curve SVG Coordinates & Standalone SVG Export
// ---------------------------------------------------------------------------

function buildSvgPolylinePath(points: readonly ToneCurvePoint[]): string {
  if (points.length === 0) return "";
  return points
    .map((p, idx) => {
      const fx = Number.isFinite(p.x) ? p.x.toFixed(2) : "0";
      const fy = Number.isFinite(p.y) ? p.y.toFixed(2) : "0";
      return `${idx === 0 ? "M" : "L"}${fx},${fy}`;
    })
    .join(" ");
}

export function computeToneCurveSvgData(
  activeMode: ToneMapMode,
  exposureEv: number,
  width = 240,
  height = 104,
  padding = 12,
): ToneCurveSeriesData {
  const safeW = Number.isFinite(width) && width > 40 ? width : 240;
  const safeH = Number.isFinite(height) && height > 40 ? height : 104;
  const safePad = Number.isFinite(padding) && padding >= 0 ? Math.min(padding, safeH / 3) : 12;
  const plotW = safeW - safePad * 2;
  const plotH = safeH - safePad * 2;
  const evMin = -4;
  const evMax = 4;
  const steps = 32;
  const expScale = 2 ** clampNum(exposureEv, -16, 16);

  const sampleSeries = (mode: ToneMapMode, applyExp: boolean): ToneCurvePoint[] => {
    const pts: ToneCurvePoint[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const ev = evMin + (evMax - evMin) * t;
      const linearIn = 2 ** ev;
      const scaled = applyExp ? Math.min(MAX_SATURATED_HDR, linearIn * expScale) : linearIn;
      const mapped = tonemapScalar(scaled, mode);
      const srgbOut = linearToSrgb(mapped);
      const x = normPosZero(safePad + t * plotW);
      const y = normPosZero(safePad + (1 - srgbOut) * plotH);
      pts.push({ inputEv: ev, linearIn, mapped, srgbOut, x, y });
    }
    return pts;
  };

  const aces = sampleSeries("aces_filmic", false);
  const reinhard = sampleSeries("reinhard", false);
  const neutral = sampleSeries("neutral", false);
  const activeExposed = sampleSeries(activeMode, true);

  return {
    width: safeW,
    height: safeH,
    padding: safePad,
    acesPathD: buildSvgPolylinePath(aces),
    reinhardPathD: buildSvgPolylinePath(reinhard),
    neutralPathD: buildSvgPolylinePath(neutral),
    activeExposedPathD: buildSvgPolylinePath(activeExposed),
    points: {
      aces_filmic: aces,
      reinhard,
      neutral,
    },
    activeExposedPoints: activeExposed,
  };
}

function escapeXml(text: string): string {
  return stripLocalPaths(String(text))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtSafe(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function fmtXmlNum(value: number, fallback = "0"): string {
  return Number.isFinite(value) ? value.toFixed(2) : fallback;
}

/** 書き出し用スタンドアロン SVG（HEX 解決・XML エスケープ・有限座標保証）。 */
export function buildLookDevReportSvg(
  state: Scene3DLookDevPostState,
  metrics: LookDevPostMetrics,
): string {
  const curve = computeToneCurveSvgData(state.toneMapMode, state.exposureEv, 360, 160, 24);
  const title = escapeXml(state.label);
  const envLabel = escapeXml(
    STUDIO_IBL_PRESETS.find((p) => p.id === state.envPreset)?.label ?? state.envPreset,
  );
  const tmLabel = escapeXml(
    TONE_MAP_MODES.find((m) => m.id === state.toneMapMode)?.label ?? state.toneMapMode,
  );
  const summary = escapeXml(
    `EV ${fmtSafe(state.exposureEv, 2)} / Peak ${fmtSafe(metrics.peakHdrLuminance, 2)} / AO ${fmtSafe(metrics.meanAo, 2)} / Bloom ${fmtSafe(metrics.bloomActivePct, 1)}%`,
  );
  const x0 = fmtXmlNum(curve.padding);
  const x1 = fmtXmlNum(curve.width - curve.padding);
  const y0 = fmtXmlNum(curve.padding);
  const y1 = fmtXmlNum(curve.height - curve.padding);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="224" viewBox="0 0 360 224">`,
    `<rect x="0" y="0" width="360" height="224" fill="#141518"/>`,
    `<text x="16" y="22" fill="#e6e8ec" font-size="13" font-family="sans-serif" font-weight="600">${title}</text>`,
    `<text x="16" y="40" fill="#b0b6c2" font-size="10" font-family="sans-serif">${envLabel} / ${tmLabel}</text>`,
    `<g transform="translate(0,48)">`,
    `<rect x="${x0}" y="${y0}" width="${fmtXmlNum(curve.width - curve.padding * 2)}" height="${fmtXmlNum(curve.height - curve.padding * 2)}" fill="#1e2024" stroke="#343841" stroke-width="1"/>`,
    `<line x1="${x0}" y1="${y1}" x2="${x1}" y2="${y1}" stroke="#343841" stroke-width="1"/>`,
    `<line x1="${x0}" y1="${y0}" x2="${x0}" y2="${y1}" stroke="#343841" stroke-width="1"/>`,
    `<path d="${escapeXml(curve.acesPathD)}" fill="none" stroke="#4b8df8" stroke-width="1.5" stroke-dasharray="3,2"/>`,
    `<path d="${escapeXml(curve.reinhardPathD)}" fill="none" stroke="#3fb97a" stroke-width="1.5" stroke-dasharray="3,2"/>`,
    `<path d="${escapeXml(curve.neutralPathD)}" fill="none" stroke="#d9a441" stroke-width="1.5" stroke-dasharray="3,2"/>`,
    `<path d="${escapeXml(curve.activeExposedPathD)}" fill="none" stroke="#f3f5f8" stroke-width="2.2"/>`,
    `</g>`,
    `<text x="16" y="212" fill="#939aa9" font-size="10" font-family="monospace">${summary}</text>`,
    `</svg>`,
  ].join("");
}

// ---------------------------------------------------------------------------
// Strict Pre-Parse JSON Scanner & Atomic Schema Validation
// ---------------------------------------------------------------------------

export function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

export function validateStrictJsonText(
  raw: unknown,
  limits: StrictJsonLimits,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON テキストが文字列ではありません。" };
  }
  if (raw.trim().length === 0) {
    return { ok: false, error: "JSON テキストが空です。" };
  }
  const byteLen = measureUtf8Bytes(raw);
  if (byteLen > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズ（${byteLen} bytes）が上限（${limits.maxBytes} bytes）を超過しています。`,
    };
  }

  let pos = 0;
  let nodes = 0;
  const len = raw.length;
  const rejectQuarantined = Boolean(limits.rejectQuarantinedKey);

  const fail = (message: string): never => {
    throw new Error(message);
  };
  const countNode = () => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      fail(`JSON ノード数が上限（${limits.maxNodes}）を超過しています。`);
    }
  };
  const skipWs = () => {
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const parseHex4 = (): number => {
    if (pos + 4 > len) fail("\\uXXXX エスケープが途中で切れています。");
    let v = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = raw.charCodeAt(pos + i);
      let d: number;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x37;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x57;
      else return fail("不正な \\uXXXX エスケープです。");
      v = (v << 4) | d;
    }
    pos += 4;
    return v;
  };

  const parseString = (): string => {
    if (pos >= len || raw.charCodeAt(pos) !== 0x22) fail("文字列の開始引用符がありません。");
    pos += 1;
    let out = "";
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return out;
      }
      if (c <= 0x1f || c === 0x7f) {
        fail("JSON 文字列内に制御文字は許可されていません。");
      }
      if (c >= 0xdc00 && c <= 0xdfff) {
        fail("JSON 文字列内に孤立下位サロゲートが含まれています。");
      }
      if (c >= 0xd800 && c <= 0xdbff) {
        if (pos + 1 >= len) fail("JSON 文字列内に孤立上位サロゲートが含まれています。");
        const next = raw.charCodeAt(pos + 1);
        if (next < 0xdc00 || next > 0xdfff) {
          fail("JSON 文字列内に孤立上位サロゲートが含まれています。");
        }
        out += raw.slice(pos, pos + 2);
        pos += 2;
        continue;
      }
      if (c === 0x5c) {
        pos += 1;
        if (pos >= len) fail("エスケープが途中で切れています。");
        const esc = raw.charCodeAt(pos);
        pos += 1;
        if (esc === 0x22) out += '"';
        else if (esc === 0x5c) out += "\\";
        else if (esc === 0x2f) out += "/";
        else if (esc === 0x62 || esc === 0x66 || esc === 0x6e || esc === 0x72 || esc === 0x74) {
          fail("JSON 文字列内に制御文字エスケープは許可されていません。");
        } else if (esc === 0x75) {
          const code = parseHex4();
          if (code <= 0x1f || code === 0x7f) {
            fail("JSON 文字列内に制御文字 \\uXXXX は許可されていません。");
          }
          if (code >= 0xdc00 && code <= 0xdfff) {
            fail("JSON 文字列内に \\uXXXX 孤立下位サロゲートが含まれています。");
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            if (pos + 2 > len || raw.charCodeAt(pos) !== 0x5c || raw.charCodeAt(pos + 1) !== 0x75) {
              fail("JSON 文字列内に \\uXXXX 孤立上位サロゲートが含まれています。");
            }
            pos += 2;
            const low = parseHex4();
            if (low < 0xdc00 || low > 0xdfff) {
              fail("JSON 文字列内に不正な \\uXXXX サロゲートペアが含まれています。");
            }
            out += String.fromCharCode(code, low);
          } else {
            out += String.fromCharCode(code);
          }
        } else {
          fail("不正なエスケープシーケンスが含まれています。");
        }
        continue;
      }
      out += raw[pos];
      pos += 1;
    }
    return fail("文字列が閉じられていません。");
  };

  const parseNumber = (): number => {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) fail("数値が途中で切れています。");
    const first = raw.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    } else {
      fail("数値形式が不正です。");
    }
    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      const fracStart = pos;
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
      if (pos === fracStart) fail("小数部が不正です。");
    }
    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) pos += 1;
      const expStart = pos;
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
      if (pos === expStart) fail("指数部が不正です。");
    }
    const num = Number(raw.slice(start, pos));
    if (!Number.isFinite(num)) {
      fail("非有限数（NaN / Infinity / オーバーフロー）が含まれています。");
    }
    return normPosZero(num);
  };

  const parseValue = (depth: number): unknown => {
    skipWs();
    if (pos >= len) fail("JSON 値が不足しています。");
    const ch = raw.charCodeAt(pos);
    if (ch === 0x7b) {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超過しています。`);
      }
      countNode();
      pos += 1;
      skipWs();
      const obj: Record<string, unknown> = Object.create(null);
      const seenKeys = new Set<string>();
      if (pos < len && raw.charCodeAt(pos) === 0x7d) {
        pos += 1;
        return obj;
      }
      while (pos < len) {
        skipWs();
        const key = parseString();
        if (POLLUTION_KEYS.has(key)) {
          fail(`不正なキー「${key}」は許可されていません。`);
        }
        if (rejectQuarantined && key === QUARANTINED_KEY) {
          fail(`不正なキー「${key}」は単一パックでは許可されていません。`);
        }
        if (seenKeys.has(key)) {
          fail(`重複キー「${key}」が含まれています。`);
        }
        seenKeys.add(key);
        skipWs();
        if (pos >= len || raw.charCodeAt(pos) !== 0x3a) {
          fail("オブジェクト区切り「:」が不足しています。");
        }
        pos += 1;
        obj[key] = parseValue(nextDepth);
        skipWs();
        if (pos >= len) fail("オブジェクトが閉じられていません。");
        const sep = raw.charCodeAt(pos);
        if (sep === 0x7d) {
          pos += 1;
          return obj;
        }
        if (sep !== 0x2c) fail("オブジェクト区切り「,」が不正です。");
        pos += 1;
      }
      fail("オブジェクトが閉じられていません。");
    }
    if (ch === 0x5b) {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超過しています。`);
      }
      countNode();
      pos += 1;
      skipWs();
      const arr: unknown[] = [];
      if (pos < len && raw.charCodeAt(pos) === 0x5d) {
        pos += 1;
        return arr;
      }
      while (pos < len) {
        arr.push(parseValue(nextDepth));
        skipWs();
        if (pos >= len) fail("配列が閉じられていません。");
        const sep = raw.charCodeAt(pos);
        if (sep === 0x5d) {
          pos += 1;
          return arr;
        }
        if (sep !== 0x2c) fail("配列区切り「,」が不正です。");
        pos += 1;
      }
      fail("配列が閉じられていません。");
    }
    if (ch === 0x22) {
      countNode();
      return parseString();
    }
    if (ch === 0x74 && raw.startsWith("true", pos)) {
      countNode();
      pos += 4;
      return true;
    }
    if (ch === 0x66 && raw.startsWith("false", pos)) {
      countNode();
      pos += 5;
      return false;
    }
    if (ch === 0x6e && raw.startsWith("null", pos)) {
      countNode();
      pos += 4;
      return null;
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      countNode();
      return parseNumber();
    }
    return fail("不正な JSON 構文が含まれています。");
  };

  try {
    skipWs();
    if (pos >= len || raw.charCodeAt(pos) !== 0x7b) {
      return { ok: false, error: "JSON ルートは単一オブジェクトである必要があります。" };
    }
    const value = parseValue(0);
    skipWs();
    if (pos !== len) {
      return { ok: false, error: "JSON の末尾に不正な文字が含まれています。" };
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "JSON ルートは単一オブジェクトである必要があります。" };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 検証に失敗しました。",
    };
  }
}

function assertOnlyKnownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): string | null {
  for (const key of Object.keys(obj)) {
    if (!Object.hasOwn(obj, key)) continue;
    if (!allowed.has(key)) {
      return `${context}に未知のキー「${key}」が含まれています。`;
    }
  }
  return null;
}

function expectFiniteRange(
  raw: unknown,
  min: number,
  max: number,
  label: string,
  requireInteger = false,
): number | string {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return `${label}が有限な数値ではありません。`;
  }
  if (requireInteger && !Number.isInteger(raw)) {
    return `${label}は整数である必要があります。`;
  }
  if (raw < min || raw > max) {
    return `${label}が有効範囲（${min}〜${max}）外です。`;
  }
  return normPosZero(raw);
}

const ROOT_KEYS = new Set(["format", "version", "state"]);
const STATE_KEYS = new Set([
  "version",
  "label",
  "envPreset",
  "envRotationDeg",
  "envIntensity",
  "ssao",
  "bloom",
  "toneMapMode",
  "exposureEv",
  "previewMode",
  "splitPercent",
  "updatedAt",
]);
const SSAO_KEYS = new Set([
  "enabled",
  "radiusPx",
  "bias",
  "intensity",
  "sampleCount",
  "bilateralBlurRadius",
  "rangeCheckDepth",
]);
const BLOOM_KEYS = new Set([
  "enabled",
  "threshold",
  "softKnee",
  "intensity",
  "radiusPx",
  "mipLevels",
]);

export function validateLookDevPostStateObject(
  raw: Record<string, unknown>,
):
  | { readonly ok: true; readonly state: Scene3DLookDevPostState }
  | { readonly ok: false; readonly error: string } {
  const unknownErr = assertOnlyKnownKeys(raw, STATE_KEYS, "状態オブジェクト");
  if (unknownErr) return { ok: false, error: unknownErr };

  if (raw.version !== 1) return { ok: false, error: "状態バージョンが未対応です。" };
  if (typeof raw.label !== "string") return { ok: false, error: "プリセット名が不正です。" };
  const labelErr = validateLookDevLabel(raw.label);
  if (labelErr) return { ok: false, error: labelErr };

  if (!isStudioIblPreset(raw.envPreset)) {
    return { ok: false, error: "スタジオ環境照明プリセットが未対応です。" };
  }
  const envRotationDeg = expectFiniteRange(
    raw.envRotationDeg,
    LOOKDEV_FIELD_RANGES.envRotationDeg.min,
    LOOKDEV_FIELD_RANGES.envRotationDeg.max,
    "環境回転角度",
  );
  if (typeof envRotationDeg === "string") return { ok: false, error: envRotationDeg };
  const envIntensity = expectFiniteRange(
    raw.envIntensity,
    LOOKDEV_FIELD_RANGES.envIntensity.min,
    LOOKDEV_FIELD_RANGES.envIntensity.max,
    "環境照明強度",
  );
  if (typeof envIntensity === "string") return { ok: false, error: envIntensity };

  if (!raw.ssao || typeof raw.ssao !== "object" || Array.isArray(raw.ssao)) {
    return { ok: false, error: "SSAO 設定がオブジェクトではありません。" };
  }
  const ssaoRaw = raw.ssao as Record<string, unknown>;
  const ssaoUnknown = assertOnlyKnownKeys(ssaoRaw, SSAO_KEYS, "SSAO 設定");
  if (ssaoUnknown) return { ok: false, error: ssaoUnknown };
  if (typeof ssaoRaw.enabled !== "boolean")
    return { ok: false, error: "SSAO 有効設定が不正です。" };
  const radiusPx = expectFiniteRange(
    ssaoRaw.radiusPx,
    LOOKDEV_FIELD_RANGES.ssaoRadiusPx.min,
    LOOKDEV_FIELD_RANGES.ssaoRadiusPx.max,
    "SSAO 半径",
  );
  if (typeof radiusPx === "string") return { ok: false, error: radiusPx };
  const bias = expectFiniteRange(
    ssaoRaw.bias,
    LOOKDEV_FIELD_RANGES.ssaoBias.min,
    LOOKDEV_FIELD_RANGES.ssaoBias.max,
    "SSAO バイアス",
  );
  if (typeof bias === "string") return { ok: false, error: bias };
  const ssaoIntensity = expectFiniteRange(
    ssaoRaw.intensity,
    LOOKDEV_FIELD_RANGES.ssaoIntensity.min,
    LOOKDEV_FIELD_RANGES.ssaoIntensity.max,
    "SSAO 強度",
  );
  if (typeof ssaoIntensity === "string") return { ok: false, error: ssaoIntensity };
  const sampleCount = expectFiniteRange(
    ssaoRaw.sampleCount,
    LOOKDEV_FIELD_RANGES.ssaoSampleCount.min,
    LOOKDEV_FIELD_RANGES.ssaoSampleCount.max,
    "SSAO サンプル数",
    true,
  );
  if (typeof sampleCount === "string") return { ok: false, error: sampleCount };
  const bilateralBlurRadius = expectFiniteRange(
    ssaoRaw.bilateralBlurRadius,
    LOOKDEV_FIELD_RANGES.ssaoBilateralBlurRadius.min,
    LOOKDEV_FIELD_RANGES.ssaoBilateralBlurRadius.max,
    "SSAO 平滑化半径",
    true,
  );
  if (typeof bilateralBlurRadius === "string") return { ok: false, error: bilateralBlurRadius };
  const rangeCheckDepth =
    ssaoRaw.rangeCheckDepth === undefined
      ? DEFAULT_SSAO_RANGE_CHECK_DEPTH
      : expectFiniteRange(
          ssaoRaw.rangeCheckDepth,
          LOOKDEV_FIELD_RANGES.ssaoRangeCheckDepth.min,
          LOOKDEV_FIELD_RANGES.ssaoRangeCheckDepth.max,
          "SSAO 深度レンジ",
        );
  if (typeof rangeCheckDepth === "string") return { ok: false, error: rangeCheckDepth };

  if (!raw.bloom || typeof raw.bloom !== "object" || Array.isArray(raw.bloom)) {
    return { ok: false, error: "ブルーム設定がオブジェクトではありません。" };
  }
  const bloomRaw = raw.bloom as Record<string, unknown>;
  const bloomUnknown = assertOnlyKnownKeys(bloomRaw, BLOOM_KEYS, "ブルーム設定");
  if (bloomUnknown) return { ok: false, error: bloomUnknown };
  if (typeof bloomRaw.enabled !== "boolean") {
    return { ok: false, error: "ブルーム有効設定が不正です。" };
  }
  const threshold = expectFiniteRange(
    bloomRaw.threshold,
    LOOKDEV_FIELD_RANGES.bloomThreshold.min,
    LOOKDEV_FIELD_RANGES.bloomThreshold.max,
    "ブルームしきい値",
  );
  if (typeof threshold === "string") return { ok: false, error: threshold };
  const softKnee = expectFiniteRange(
    bloomRaw.softKnee,
    LOOKDEV_FIELD_RANGES.bloomSoftKnee.min,
    LOOKDEV_FIELD_RANGES.bloomSoftKnee.max,
    "ブルームソフトニー",
  );
  if (typeof softKnee === "string") return { ok: false, error: softKnee };
  const bloomIntensity = expectFiniteRange(
    bloomRaw.intensity,
    LOOKDEV_FIELD_RANGES.bloomIntensity.min,
    LOOKDEV_FIELD_RANGES.bloomIntensity.max,
    "ブルーム強度",
  );
  if (typeof bloomIntensity === "string") return { ok: false, error: bloomIntensity };
  const bloomRadiusPx = expectFiniteRange(
    bloomRaw.radiusPx,
    LOOKDEV_FIELD_RANGES.bloomRadiusPx.min,
    LOOKDEV_FIELD_RANGES.bloomRadiusPx.max,
    "ブルーム半径",
  );
  if (typeof bloomRadiusPx === "string") return { ok: false, error: bloomRadiusPx };
  const mipLevels = expectFiniteRange(
    bloomRaw.mipLevels,
    LOOKDEV_FIELD_RANGES.bloomMipLevels.min,
    LOOKDEV_FIELD_RANGES.bloomMipLevels.max,
    "ブルーム段数",
    true,
  );
  if (typeof mipLevels === "string") return { ok: false, error: mipLevels };

  if (!isToneMapMode(raw.toneMapMode)) {
    return { ok: false, error: "トーンマッピング方式が未対応です。" };
  }
  const exposureEv = expectFiniteRange(
    raw.exposureEv,
    LOOKDEV_FIELD_RANGES.exposureEv.min,
    LOOKDEV_FIELD_RANGES.exposureEv.max,
    "露出補正",
  );
  if (typeof exposureEv === "string") return { ok: false, error: exposureEv };

  if (!isLookDevPreviewMode(raw.previewMode)) {
    return { ok: false, error: "プレビュー表示モードが未対応です。" };
  }
  const splitPercent = expectFiniteRange(
    raw.splitPercent,
    LOOKDEV_FIELD_RANGES.splitPercent.min,
    LOOKDEV_FIELD_RANGES.splitPercent.max,
    "分割比較位置",
  );
  if (typeof splitPercent === "string") return { ok: false, error: splitPercent };

  if (typeof raw.updatedAt !== "string" || hasControlChar(raw.updatedAt)) {
    return { ok: false, error: "更新日時が不正です。" };
  }

  return {
    ok: true,
    state: {
      version: 1,
      label: raw.label.trim(),
      envPreset: raw.envPreset,
      envRotationDeg,
      envIntensity,
      ssao: {
        enabled: ssaoRaw.enabled,
        radiusPx,
        bias,
        intensity: ssaoIntensity,
        sampleCount,
        bilateralBlurRadius,
        rangeCheckDepth,
      },
      bloom: {
        enabled: bloomRaw.enabled,
        threshold,
        softKnee,
        intensity: bloomIntensity,
        radiusPx: bloomRadiusPx,
        mipLevels,
      },
      toneMapMode: raw.toneMapMode,
      exposureEv,
      previewMode: raw.previewMode,
      splitPercent,
      updatedAt: raw.updatedAt,
    },
  };
}

export function buildLookDevPostJsonPack(state: Scene3DLookDevPostState): string {
  return JSON.stringify(
    {
      format: LOOKDEV_POST_PACK_FORMAT,
      version: LOOKDEV_POST_PACK_VERSION,
      state: cloneLookDevPostState(state),
    },
    null,
    2,
  );
}

export function parseLookDevPostJsonPack(
  raw: unknown,
):
  | { readonly ok: true; readonly state: Scene3DLookDevPostState }
  | { readonly ok: false; readonly error: string } {
  const checked = validateStrictJsonText(raw, PACK_JSON_LIMITS);
  if (!checked.ok) return checked;
  const root = checked.value;
  const unknownErr = assertOnlyKnownKeys(root, ROOT_KEYS, "パックルート");
  if (unknownErr) return { ok: false, error: unknownErr };
  if (root.format !== LOOKDEV_POST_PACK_FORMAT) {
    return { ok: false, error: "ルック仕上げパックの形式識別子が一致しません。" };
  }
  if (root.version !== LOOKDEV_POST_PACK_VERSION) {
    return { ok: false, error: "未対応のパックバージョンです。" };
  }
  if (!root.state || typeof root.state !== "object" || Array.isArray(root.state)) {
    return { ok: false, error: "パック内の状態オブジェクトが不正です。" };
  }
  return validateLookDevPostStateObject(root.state as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Local Path Stripping + CSV (single BOM + formula guard) + Markdown Escape
// ---------------------------------------------------------------------------

const PATH_OR_URL_RE =
  /https?:\/\/[^\s"'<>|]+|file:\/\/(?:localhost)?\/[^\s"'<>|)]+|\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9$._-]+(?:\\[^\s"'<>|]+)*|[A-Za-z]:\\(?:[^\s"'<>|]+\\)*[^\s"'<>|]*|[A-Za-z]:\/(?:[^\s"'<>|]+\/)*[^\s"'<>|]*|(?<![A-Za-z0-9:/])\/(?:Users|home|tmp|var|private|opt|etc)\/[^\s"'<>|,;)]+/gi;

export function stripLocalPaths(text: string): string {
  const src = typeof text === "string" ? text : "";
  return src.replace(PATH_OR_URL_RE, (match) => {
    if (/^https?:\/\//i.test(match)) return match;
    return "[local-path-removed]";
  });
}

function isCsvIgnorableLeadChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  // \t (0x09) と \r (0x0d) は絶対にスキップしない
  if (code === 0x09 || code === 0x0d) return false;
  if (code <= 0x20 || code === 0x7f) return true;
  return (
    code === 0x00a0 || // NBSP
    code === 0x3000 || // 全角空白
    code === 0xfeff || // 混入 BOM
    (code >= 0x200b && code <= 0x200d) // ゼロ幅文字
  );
}

function isCsvFormulaLeading(value: string): boolean {
  let i = 0;
  while (i < value.length && isCsvIgnorableLeadChar(value[i])) {
    i += 1;
  }
  if (i >= value.length) return false;
  const ch = value[i];
  return (
    ch === "\t" ||
    ch === "\r" ||
    ch === "=" ||
    ch === "+" ||
    ch === "-" ||
    ch === "@" ||
    ch === "＝" ||
    ch === "＋" ||
    ch === "－" ||
    ch === "＠"
  );
}

export function sanitizeCsvCell(raw: string): string {
  const cleaned = stripLocalPaths(String(raw));
  const guarded = isCsvFormulaLeading(cleaned) ? `'${cleaned}` : cleaned;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

const DANGEROUS_SCHEME_NAMES = ["javascript", "vbscript", "data", "file"] as const;

function isSchemeIgnorableChar(code: number): boolean {
  return (
    code <= 0x20 ||
    code === 0x7f ||
    code === 0xfeff ||
    code === 0x00a0 ||
    code === 0x3000 ||
    (code >= 0x200b && code <= 0x200d)
  );
}

function neutralizeDangerousSchemes(text: string): string {
  let out = "";
  let i = 0;
  const len = text.length;
  while (i < len) {
    let matchedEnd = -1;
    const ch = text[i].toLowerCase();
    if (ch === "j" || ch === "v" || ch === "d" || ch === "f") {
      for (const scheme of DANGEROUS_SCHEME_NAMES) {
        if (scheme[0] !== ch) continue;
        let si = 0;
        let ti = i;
        while (si < scheme.length && ti < len) {
          const code = text.charCodeAt(ti);
          if (isSchemeIgnorableChar(code)) {
            ti += 1;
            continue;
          }
          if (text[ti].toLowerCase() === scheme[si]) {
            si += 1;
            ti += 1;
          } else {
            break;
          }
        }
        if (si === scheme.length) {
          while (ti < len && isSchemeIgnorableChar(text.charCodeAt(ti))) ti += 1;
          if (ti < len && text[ti] === ":") {
            matchedEnd = ti + 1;
            break;
          }
        }
      }
    }
    if (matchedEnd > i) {
      out += "[blocked-scheme]:";
      i = matchedEnd;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}

const MD_ESCAPE_MAP: Record<string, string> = {
  "\\": "\\\\",
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "|": "\\|",
};

export function escapeMarkdownCell(raw: string): string {
  const pathCleaned = stripLocalPaths(String(raw));
  const schemeCleaned = neutralizeDangerousSchemes(pathCleaned);
  let singleLine = "";
  for (let i = 0; i < schemeCleaned.length; i += 1) {
    const code = schemeCleaned.charCodeAt(i);
    if (code === 0x0a || code === 0x0d || code === 0x09) {
      singleLine += " ";
    } else if (code <= 0x1f || code === 0x7f || code === 0xfeff) {
      // strip control characters & embedded BOM
    } else {
      singleLine += schemeCleaned[i];
    }
  }
  // 単一パス置換（二重エスケープ防止）
  return singleLine.replace(/[\\&<>|]/g, (ch) => MD_ESCAPE_MAP[ch] ?? ch);
}

export function buildLookDevPostCsv(
  state: Scene3DLookDevPostState,
  metrics: LookDevPostMetrics,
): string {
  const envLabel =
    STUDIO_IBL_PRESETS.find((p) => p.id === state.envPreset)?.label ?? state.envPreset;
  const tmLabel =
    TONE_MAP_MODES.find((m) => m.id === state.toneMapMode)?.label ?? state.toneMapMode;
  const rows: string[][] = [
    ["区分", "項目", "値", "備考"],
    ["概要", "プリセット名", state.label, `環境=${envLabel}`],
    [
      "IBL",
      "水平回転(deg)",
      fmtSafe(state.envRotationDeg, 1),
      `強度=${fmtSafe(state.envIntensity, 2)}`,
    ],
    [
      "SSAO",
      state.ssao.enabled ? "有効" : "無効",
      `半径=${fmtSafe(state.ssao.radiusPx, 1)} / 強度=${fmtSafe(state.ssao.intensity, 2)}`,
      `バイアス=${fmtSafe(state.ssao.bias, 3)} / サンプル=${fmtSafe(state.ssao.sampleCount, 0)} / 平滑=${fmtSafe(state.ssao.bilateralBlurRadius, 0)}`,
    ],
    [
      "ブルーム",
      state.bloom.enabled ? "有効" : "無効",
      `しきい値=${fmtSafe(state.bloom.threshold, 2)} / 強度=${fmtSafe(state.bloom.intensity, 2)}`,
      `ソフトニー=${fmtSafe(state.bloom.softKnee, 2)} / 半径=${fmtSafe(state.bloom.radiusPx, 1)} / 段数=${fmtSafe(state.bloom.mipLevels, 0)}`,
    ],
    [
      "トーン仕上げ",
      tmLabel,
      `露出=${fmtSafe(state.exposureEv, 2)} EV`,
      `分割=${fmtSafe(state.splitPercent, 0)}%`,
    ],
    [
      "指標",
      "平均輝度（前→後）",
      `${fmtSafe(metrics.beforeMeanLuminance, 3)} -> ${fmtSafe(metrics.afterMeanLuminance, 3)}`,
      `Peak=${fmtSafe(metrics.peakHdrLuminance, 3)} / AO平均=${fmtSafe(metrics.meanAo, 3)} / AO最小=${fmtSafe(metrics.minAo, 3)} / 発光率=${fmtSafe(metrics.bloomActivePct, 1)}% / 白飛び=${fmtSafe(metrics.clippedPct, 1)}%`,
    ],
  ];
  const body = rows.map((r) => r.map(sanitizeCsvCell).join(",")).join("\r\n");
  return `\uFEFF${body}`;
}

export function buildLookDevPostMarkdown(
  state: Scene3DLookDevPostState,
  metrics: LookDevPostMetrics,
): string {
  const envLabel =
    STUDIO_IBL_PRESETS.find((p) => p.id === state.envPreset)?.label ?? state.envPreset;
  const tmLabel =
    TONE_MAP_MODES.find((m) => m.id === state.toneMapMode)?.label ?? state.toneMapMode;
  return [
    "# 3D 環境照明・SSAO・HDR ブルーム／トーン仕上げレポート",
    "",
    "| 項目 | 値 |",
    "| --- | --- |",
    `| プリセット名 | ${escapeMarkdownCell(state.label)} |`,
    `| 環境照明 (IBL) | ${escapeMarkdownCell(envLabel)} / 回転 ${fmtSafe(state.envRotationDeg, 1)}° / 強度 ${fmtSafe(state.envIntensity, 2)} |`,
    `| SSAO | ${state.ssao.enabled ? "有効" : "無効"} / 半径 ${fmtSafe(state.ssao.radiusPx, 1)}px / バイアス ${fmtSafe(state.ssao.bias, 3)} / 強度(power) ${fmtSafe(state.ssao.intensity, 2)} / サンプル ${fmtSafe(state.ssao.sampleCount, 0)} / 平滑 ${fmtSafe(state.ssao.bilateralBlurRadius, 0)} |`,
    `| HDR ブルーム | ${state.bloom.enabled ? "有効" : "無効"} / しきい値 ${fmtSafe(state.bloom.threshold, 2)} / ソフトニー ${fmtSafe(state.bloom.softKnee, 2)} / 強度 ${fmtSafe(state.bloom.intensity, 2)} / 半径 ${fmtSafe(state.bloom.radiusPx, 1)}px / 段数 ${fmtSafe(state.bloom.mipLevels, 0)} |`,
    `| トーンマッピング | ${escapeMarkdownCell(tmLabel)} / 露出 ${fmtSafe(state.exposureEv, 2)} EV |`,
    `| 輝度（前→後） | ${fmtSafe(metrics.beforeMeanLuminance, 3)} → ${fmtSafe(metrics.afterMeanLuminance, 3)} (Peak ${fmtSafe(metrics.peakHdrLuminance, 3)}) |`,
    `| AO（平均 / 最小） | ${fmtSafe(metrics.meanAo, 3)} / ${fmtSafe(metrics.minAo, 3)} |`,
    `| 発光反応 / 白飛び / 圧縮 | ${fmtSafe(metrics.bloomActivePct, 1)}% / ${fmtSafe(metrics.clippedPct, 1)}% / ${fmtSafe(metrics.highlightCompressionPct, 1)}% |`,
  ].join("\n");
}
