/**
 * シネマカメラ光学・物理被写界深度・ドリーズーム（Vertigo 効果）同期・
 * AOV マルチパス合成エネルギー＆Z-Depth フォグ監査の純粋計算エンジン。
 *
 * UI・DOM・I/O へ一切依存しない純粋計算モジュール。
 * 厳格 JSON スキャナ（再帰なし状態機械・極深非 SO）、2 種 SVG 生成（HEX 解決）、
 * 4 形式書き出し（JSON / CSV / Markdown / SVG）とサニタイズを一貫提供する。
 */

export type CinemaSensorId = "super35" | "full_frame" | "mft" | "imax_70mm" | "super16";

export type CinemaOpticsPresetId =
  | "s35_cinema_50mm"
  | "ff_portrait_85mm_f14"
  | "vertigo_dolly_zoom"
  | "imax_epic_wide"
  | "aov_overdrive_warn"
  | "optics_clip_fail";

export type OpticsAuditStatus = "pass" | "warn" | "fail";

export interface CinemaSensorSpec {
  readonly id: CinemaSensorId;
  readonly label: string;
  readonly shortLabel: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly diagonalMm: number;
  readonly cocMm: number;
}

export interface CinemaCameraOpticsState {
  readonly version: 1;
  readonly presetId: CinemaOpticsPresetId | "custom";
  readonly label: string;
  readonly sensorId: CinemaSensorId;
  readonly focalLengthMm: number;
  readonly apertureFStop: number;
  readonly focusDistanceM: number;
  readonly backgroundDistanceM: number;
  readonly dollyZoomEnabled: boolean;
  readonly dollyBaseFocalMm: number;
  readonly dollyBaseDistanceM: number;
  readonly aovDiffuseWeight: number;
  readonly aovSpecularWeight: number;
  readonly aovEmissionWeight: number;
  readonly aovAoStrength: number;
  readonly zFogNearM: number;
  readonly zFogFarM: number;
  readonly zFogDensity: number;
  readonly updatedAt: string;
}

export interface OpticsAuditIssue {
  readonly level: "warn" | "fail";
  readonly code: string;
  readonly message: string;
}

export interface CinemaCameraOpticsEvaluation {
  readonly sensor: CinemaSensorSpec;
  readonly hfovDeg: number;
  readonly vfovDeg: number;
  readonly dfovDeg: number;
  readonly equiv35mmFocalMm: number;
  readonly effectiveCameraDistanceM: number;
  readonly effectiveBackgroundDistanceM: number;
  readonly subjectWidthM: number;
  readonly baseSubjectWidthM: number;
  readonly subjectWidthRatioError: number;
  readonly bgScaleRatio: number;
  readonly bgGapInvalid: boolean;
  readonly hyperfocalM: number;
  readonly nearFocusM: number;
  readonly farFocusM: number | null;
  readonly farFocusInfinite: boolean;
  readonly dofWidthM: number | null;
  readonly focusPhysicallyInvalid: boolean;
  readonly aoFactor: number;
  readonly diffuseEnergy: number;
  readonly specularEnergy: number;
  readonly emissionEnergy: number;
  readonly rawWeightSum: number;
  readonly totalCompositeEnergy: number;
  readonly fogRangeInvalid: boolean;
  readonly fogAtFocus: number;
  readonly fogAtBackground: number;
  readonly auditStatus: OpticsAuditStatus;
  readonly auditIssues: readonly OpticsAuditIssue[];
}

export interface CinemaOpticsPresetSpec {
  readonly id: CinemaOpticsPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly expectedStatus: OpticsAuditStatus;
  readonly config: Omit<CinemaCameraOpticsState, "version" | "presetId" | "updatedAt">;
}

export interface StrictJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantinedKey?: boolean;
}

export const CINEMA_OPTICS_PACK_FORMAT = "shitateya-cinema-camera-optics-aov-pack";
export const CINEMA_OPTICS_PACK_VERSION = 1;
export const MAX_OPTICS_LABEL_LEN = 64;

export const DIFFUSE_BASE_REFLECTANCE = 0.6;
export const SPECULAR_BASE_REFLECTANCE = 0.25;

export const OPTICS_FIELD_RANGES = {
  focalLengthMm: { min: 12, max: 300 },
  apertureFStop: { min: 1.0, max: 22.0 },
  focusDistanceM: { min: 0.3, max: 100.0 },
  backgroundDistanceM: { min: 1.0, max: 200.0 },
  dollyBaseFocalMm: { min: 12, max: 300 },
  dollyBaseDistanceM: { min: 0.3, max: 100.0 },
  aovDiffuseWeight: { min: 0, max: 2.0 },
  aovSpecularWeight: { min: 0, max: 2.0 },
  aovEmissionWeight: { min: 0, max: 2.0 },
  aovAoStrength: { min: 0, max: 1.0 },
  zFogNearM: { min: 0.5, max: 100.0 },
  zFogFarM: { min: 1.0, max: 300.0 },
  zFogDensity: { min: 0, max: 1.0 },
} as const;

export const PACK_JSON_LIMITS: StrictJsonLimits = {
  maxBytes: 1_048_576,
  maxNodes: 10_000,
  maxDepth: 16,
  rejectQuarantinedKey: true,
};

export const STORAGE_JSON_LIMITS: StrictJsonLimits = {
  maxBytes: 4_194_304,
  maxNodes: 100_000,
  maxDepth: 16,
  rejectQuarantinedKey: false,
};

export const POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "hasOwnProperty",
  "toString",
  "valueOf",
]);

const QUARANTINED_KEY = "__quarantined";

export const CINEMA_SENSORS: readonly CinemaSensorSpec[] = [
  {
    id: "super35",
    label: "Super 35 (24.89×18.66mm)",
    shortLabel: "Super35",
    widthMm: 24.89,
    heightMm: 18.66,
    diagonalMm: Math.hypot(24.89, 18.66),
    cocMm: 0.019,
  },
  {
    id: "full_frame",
    label: "Full Frame (36.0×24.0mm)",
    shortLabel: "FullFrame",
    widthMm: 36.0,
    heightMm: 24.0,
    diagonalMm: Math.hypot(36.0, 24.0),
    cocMm: 0.029,
  },
  {
    id: "mft",
    label: "Micro Four Thirds (17.3×13.0mm)",
    shortLabel: "MFT",
    widthMm: 17.3,
    heightMm: 13.0,
    diagonalMm: Math.hypot(17.3, 13.0),
    cocMm: 0.015,
  },
  {
    id: "imax_70mm",
    label: "IMAX 70mm (70.41×52.63mm)",
    shortLabel: "IMAX 70",
    widthMm: 70.41,
    heightMm: 52.63,
    diagonalMm: Math.hypot(70.41, 52.63),
    cocMm: 0.058,
  },
  {
    id: "super16",
    label: "Super 16 (12.52×7.41mm)",
    shortLabel: "Super16",
    widthMm: 12.52,
    heightMm: 7.41,
    diagonalMm: Math.hypot(12.52, 7.41),
    cocMm: 0.01,
  },
];

const SENSOR_MAP = new Map<CinemaSensorId, CinemaSensorSpec>(CINEMA_SENSORS.map((s) => [s.id, s]));

export const CINEMA_OPTICS_PRESETS: readonly CinemaOpticsPresetSpec[] = [
  {
    id: "s35_cinema_50mm",
    label: "Super35 標準 50mm T2.8",
    shortLabel: "S35 50mm",
    description: "劇映画の基準となる標準画角・自然な被写界深度と適正なパス合成配分",
    expectedStatus: "pass",
    config: {
      label: "Super35 標準 50mm T2.8",
      sensorId: "super35",
      focalLengthMm: 50,
      apertureFStop: 2.8,
      focusDistanceM: 4.0,
      backgroundDistanceM: 18.0,
      dollyZoomEnabled: false,
      dollyBaseFocalMm: 50,
      dollyBaseDistanceM: 4.0,
      aovDiffuseWeight: 1.0,
      aovSpecularWeight: 0.7,
      aovEmissionWeight: 0.1,
      aovAoStrength: 0.3,
      zFogNearM: 12.0,
      zFogFarM: 80.0,
      zFogDensity: 0.25,
    },
  },
  {
    id: "ff_portrait_85mm_f14",
    label: "FullFrame 浅深度 85mm f/1.4",
    shortLabel: "FF 85mm",
    description: "大口径中望遠による浅いピント面で人物と背景を立体的に分離",
    expectedStatus: "pass",
    config: {
      label: "FullFrame 浅深度 85mm f/1.4",
      sensorId: "full_frame",
      focalLengthMm: 85,
      apertureFStop: 1.4,
      focusDistanceM: 2.5,
      backgroundDistanceM: 12.0,
      dollyZoomEnabled: false,
      dollyBaseFocalMm: 85,
      dollyBaseDistanceM: 2.5,
      aovDiffuseWeight: 1.0,
      aovSpecularWeight: 0.75,
      aovEmissionWeight: 0.05,
      aovAoStrength: 0.25,
      zFogNearM: 10.0,
      zFogFarM: 60.0,
      zFogDensity: 0.2,
    },
  },
  {
    id: "vertigo_dolly_zoom",
    label: "ドリーズーム同期演出",
    shortLabel: "ドリーズーム",
    description: "基準35mm/5mから85mmへ同期後退し被写体幅を固定しつつ背景を圧縮拡大",
    expectedStatus: "pass",
    config: {
      label: "ドリーズーム同期演出",
      sensorId: "super35",
      focalLengthMm: 85,
      apertureFStop: 4.0,
      focusDistanceM: 5.0,
      backgroundDistanceM: 25.0,
      dollyZoomEnabled: true,
      dollyBaseFocalMm: 35,
      dollyBaseDistanceM: 5.0,
      aovDiffuseWeight: 1.0,
      aovSpecularWeight: 0.6,
      aovEmissionWeight: 0.0,
      aovAoStrength: 0.3,
      zFogNearM: 20.0,
      zFogFarM: 90.0,
      zFogDensity: 0.25,
    },
  },
  {
    id: "imax_epic_wide",
    label: "IMAX 70mm 広角 28mm 過焦点",
    shortLabel: "IMAX 28mm",
    description: "大判センサーと絞り込みにより遠景まで無限遠合焦する雄大なパンフォーカス",
    expectedStatus: "pass",
    config: {
      label: "IMAX 70mm 広角 28mm 過焦点",
      sensorId: "imax_70mm",
      focalLengthMm: 28,
      apertureFStop: 11.0,
      focusDistanceM: 15.0,
      backgroundDistanceM: 120.0,
      dollyZoomEnabled: false,
      dollyBaseFocalMm: 28,
      dollyBaseDistanceM: 15.0,
      aovDiffuseWeight: 1.0,
      aovSpecularWeight: 0.6,
      aovEmissionWeight: 0.05,
      aovAoStrength: 0.2,
      zFogNearM: 40.0,
      zFogFarM: 220.0,
      zFogDensity: 0.35,
    },
  },
  {
    id: "aov_overdrive_warn",
    label: "AOV 発光・反射過多（警告確認）",
    shortLabel: "過多警告",
    description: "発光・拡散・反射パスの重みが基準を上回る警告状態の検証用プリセット",
    expectedStatus: "warn",
    config: {
      label: "AOV 発光・反射過多（警告確認）",
      sensorId: "super35",
      focalLengthMm: 35,
      apertureFStop: 2.8,
      focusDistanceM: 5.0,
      backgroundDistanceM: 20.0,
      dollyZoomEnabled: false,
      dollyBaseFocalMm: 35,
      dollyBaseDistanceM: 5.0,
      aovDiffuseWeight: 1.3,
      aovSpecularWeight: 0.8,
      aovEmissionWeight: 0.75,
      aovAoStrength: 0.1,
      zFogNearM: 15.0,
      zFogFarM: 70.0,
      zFogDensity: 0.3,
    },
  },
  {
    id: "optics_clip_fail",
    label: "AOV 極端白飛び（破綻確認）",
    shortLabel: "破綻確認",
    description: "合成エネルギー過多により白飛び破綻する検証用プリセット",
    expectedStatus: "fail",
    config: {
      label: "AOV 極端白飛び（破綻確認）",
      sensorId: "full_frame",
      focalLengthMm: 50,
      apertureFStop: 2.0,
      focusDistanceM: 3.5,
      backgroundDistanceM: 16.0,
      dollyZoomEnabled: false,
      dollyBaseFocalMm: 50,
      dollyBaseDistanceM: 3.5,
      aovDiffuseWeight: 1.8,
      aovSpecularWeight: 1.6,
      aovEmissionWeight: 1.9,
      aovAoStrength: 0.0,
      zFogNearM: 10.0,
      zFogFarM: 60.0,
      zFogDensity: 0.4,
    },
  },
];

const PRESET_MAP = new Map<CinemaOpticsPresetId, CinemaOpticsPresetSpec>(
  CINEMA_OPTICS_PRESETS.map((p) => [p.id, p]),
);

const ALLOWED_ROOT_KEYS = new Set(["format", "version", "state"]);
const ALLOWED_STATE_KEYS = new Set([
  "version",
  "presetId",
  "label",
  "sensorId",
  "focalLengthMm",
  "apertureFStop",
  "focusDistanceM",
  "backgroundDistanceM",
  "dollyZoomEnabled",
  "dollyBaseFocalMm",
  "dollyBaseDistanceM",
  "aovDiffuseWeight",
  "aovSpecularWeight",
  "aovEmissionWeight",
  "aovAoStrength",
  "zFogNearM",
  "zFogFarM",
  "zFogDensity",
  "updatedAt",
]);

function normPosZero(value: number): number {
  return value === 0 ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return normPosZero(Math.max(min, Math.min(max, value)));
}

export function getCinemaSensorSpec(id: CinemaSensorId): CinemaSensorSpec {
  return SENSOR_MAP.get(id) ?? CINEMA_SENSORS[0];
}

export function getCinemaOpticsPresetSpec(id: CinemaOpticsPresetId): CinemaOpticsPresetSpec {
  return PRESET_MAP.get(id) ?? CINEMA_OPTICS_PRESETS[0];
}

export function createStateFromPreset(
  presetId: CinemaOpticsPresetId,
  updatedAt = "2026-12-24T00:00:00.000Z",
): CinemaCameraOpticsState {
  const preset = getCinemaOpticsPresetSpec(presetId);
  return {
    version: 1,
    presetId: preset.id,
    ...preset.config,
    updatedAt,
  };
}

export function createDefaultCinemaCameraOpticsState(): CinemaCameraOpticsState {
  return createStateFromPreset("s35_cinema_50mm");
}

export function cloneCinemaCameraOpticsState(
  state: CinemaCameraOpticsState,
): CinemaCameraOpticsState {
  return { ...state };
}

export function areCinemaCameraOpticsStatesEqual(
  a: CinemaCameraOpticsState,
  b: CinemaCameraOpticsState,
): boolean {
  return (
    a.version === b.version &&
    a.presetId === b.presetId &&
    a.label === b.label &&
    a.sensorId === b.sensorId &&
    a.focalLengthMm === b.focalLengthMm &&
    a.apertureFStop === b.apertureFStop &&
    a.focusDistanceM === b.focusDistanceM &&
    a.backgroundDistanceM === b.backgroundDistanceM &&
    a.dollyZoomEnabled === b.dollyZoomEnabled &&
    a.dollyBaseFocalMm === b.dollyBaseFocalMm &&
    a.dollyBaseDistanceM === b.dollyBaseDistanceM &&
    a.aovDiffuseWeight === b.aovDiffuseWeight &&
    a.aovSpecularWeight === b.aovSpecularWeight &&
    a.aovEmissionWeight === b.aovEmissionWeight &&
    a.aovAoStrength === b.aovAoStrength &&
    a.zFogNearM === b.zFogNearM &&
    a.zFogFarM === b.zFogFarM &&
    a.zFogDensity === b.zFogDensity
  );
}

export function validateOpticsLabel(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください。" };
  }
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0xfeff) {
      return { ok: false, error: "ラベルに制御文字・BOM は使用できません。" };
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= raw.length) {
        return { ok: false, error: "ラベルに不正なサロゲート文字が含まれています。" };
      }
      const next = raw.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        return { ok: false, error: "ラベルに不正なサロゲート文字が含まれています。" };
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return { ok: false, error: "ラベルに不正なサロゲート文字が含まれています。" };
    }
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "ラベルを入力してください。" };
  }
  if (Array.from(trimmed).length > MAX_OPTICS_LABEL_LEN) {
    return { ok: false, error: `ラベルは ${MAX_OPTICS_LABEL_LEN} 文字以内で入力してください。` };
  }
  return { ok: true, value: trimmed };
}

function checkFiniteRange(
  value: unknown,
  min: number,
  max: number,
  label: string,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${label}は有限の数値で指定してください。` };
  }
  if (value < min || value > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normPosZero(value) };
}

export function validateCinemaCameraOpticsInput(
  state: CinemaCameraOpticsState,
):
  | { readonly ok: true; readonly state: CinemaCameraOpticsState }
  | { readonly ok: false; readonly error: string } {
  if (!SENSOR_MAP.has(state.sensorId)) {
    return { ok: false, error: "未対応のセンサー規格です。" };
  }
  if (state.presetId !== "custom" && !PRESET_MAP.has(state.presetId)) {
    return { ok: false, error: "未対応のプリセット識別子です。" };
  }
  const labelRes = validateOpticsLabel(state.label);
  if (!labelRes.ok) return labelRes;

  const r = OPTICS_FIELD_RANGES;
  const checks = [
    checkFiniteRange(state.focalLengthMm, r.focalLengthMm.min, r.focalLengthMm.max, "焦点距離"),
    checkFiniteRange(state.apertureFStop, r.apertureFStop.min, r.apertureFStop.max, "絞り値"),
    checkFiniteRange(
      state.focusDistanceM,
      r.focusDistanceM.min,
      r.focusDistanceM.max,
      "ピント距離",
    ),
    checkFiniteRange(
      state.backgroundDistanceM,
      r.backgroundDistanceM.min,
      r.backgroundDistanceM.max,
      "背景距離",
    ),
    checkFiniteRange(
      state.dollyBaseFocalMm,
      r.dollyBaseFocalMm.min,
      r.dollyBaseFocalMm.max,
      "ドリーズーム基準焦点距離",
    ),
    checkFiniteRange(
      state.dollyBaseDistanceM,
      r.dollyBaseDistanceM.min,
      r.dollyBaseDistanceM.max,
      "ドリーズーム基準距離",
    ),
    checkFiniteRange(
      state.aovDiffuseWeight,
      r.aovDiffuseWeight.min,
      r.aovDiffuseWeight.max,
      "拡散光重み",
    ),
    checkFiniteRange(
      state.aovSpecularWeight,
      r.aovSpecularWeight.min,
      r.aovSpecularWeight.max,
      "反射光重み",
    ),
    checkFiniteRange(
      state.aovEmissionWeight,
      r.aovEmissionWeight.min,
      r.aovEmissionWeight.max,
      "発光重み",
    ),
    checkFiniteRange(state.aovAoStrength, r.aovAoStrength.min, r.aovAoStrength.max, "環境遮蔽強度"),
    checkFiniteRange(state.zFogNearM, r.zFogNearM.min, r.zFogNearM.max, "フォグ開始距離"),
    checkFiniteRange(state.zFogFarM, r.zFogFarM.min, r.zFogFarM.max, "フォグ終了距離"),
    checkFiniteRange(state.zFogDensity, r.zFogDensity.min, r.zFogDensity.max, "フォグ密度"),
  ] as const;

  for (const c of checks) {
    if (!c.ok) return c;
  }
  if (typeof state.dollyZoomEnabled !== "boolean") {
    return { ok: false, error: "ドリーズーム有効フラグが不正です。" };
  }
  if (state.backgroundDistanceM <= state.focusDistanceM) {
    return { ok: false, error: "背景距離は被写体ピント距離より大きく設定してください。" };
  }
  if (state.dollyZoomEnabled && state.backgroundDistanceM <= state.dollyBaseDistanceM) {
    return {
      ok: false,
      error: "ドリーズーム有効時は背景距離を基準被写体距離より大きく設定してください。",
    };
  }
  if (state.zFogFarM <= state.zFogNearM) {
    return { ok: false, error: "Z-Depth フォグ終了距離は開始距離より大きく設定してください。" };
  }
  return {
    ok: true,
    state: {
      ...state,
      label: labelRes.value,
      focalLengthMm: normPosZero(state.focalLengthMm),
      apertureFStop: normPosZero(state.apertureFStop),
      focusDistanceM: normPosZero(state.focusDistanceM),
      backgroundDistanceM: normPosZero(state.backgroundDistanceM),
      dollyBaseFocalMm: normPosZero(state.dollyBaseFocalMm),
      dollyBaseDistanceM: normPosZero(state.dollyBaseDistanceM),
      aovDiffuseWeight: normPosZero(state.aovDiffuseWeight),
      aovSpecularWeight: normPosZero(state.aovSpecularWeight),
      aovEmissionWeight: normPosZero(state.aovEmissionWeight),
      aovAoStrength: normPosZero(state.aovAoStrength),
      zFogNearM: normPosZero(state.zFogNearM),
      zFogFarM: normPosZero(state.zFogFarM),
      zFogDensity: normPosZero(state.zFogDensity),
    },
  };
}

/**
 * 映画用センサー画角・物理被写界深度・ドリーズーム同期距離＆背景倍率・
 * AOV 合成エネルギー＆Z-Depth フォグ監査を実行する。
 */
export function evaluateCinemaCameraOptics(
  state: CinemaCameraOpticsState,
): CinemaCameraOpticsEvaluation {
  const sensor = getCinemaSensorSpec(state.sensorId);
  const f = state.focalLengthMm;
  const N = state.apertureFStop;
  const c = sensor.cocMm;

  const radToDeg = 180 / Math.PI;
  const hfovDeg = normPosZero(2 * Math.atan(sensor.widthMm / (2 * f)) * radToDeg);
  const vfovDeg = normPosZero(2 * Math.atan(sensor.heightMm / (2 * f)) * radToDeg);
  const dfovDeg = normPosZero(2 * Math.atan(sensor.diagonalMm / (2 * f)) * radToDeg);
  const equiv35mmFocalMm = normPosZero(f * (36.0 / sensor.widthMm));

  // ドリーズーム同期計算
  const f0 = state.dollyBaseFocalMm;
  const d0 = state.dollyBaseDistanceM;
  const baseHfovRad = 2 * Math.atan(sensor.widthMm / (2 * f0));
  const curHfovRad = 2 * Math.atan(sensor.widthMm / (2 * f));
  const baseSubjectWidthM = normPosZero(2 * d0 * Math.tan(baseHfovRad / 2));

  let effectiveCameraDistanceM: number;
  let effectiveBackgroundDistanceM: number;
  let subjectWidthM: number;
  let subjectWidthRatioError: number;
  let bgScaleRatio: number;
  let bgGapInvalid: boolean;

  if (state.dollyZoomEnabled) {
    effectiveCameraDistanceM = normPosZero(d0 * (f / f0));
    subjectWidthM = normPosZero(2 * effectiveCameraDistanceM * Math.tan(curHfovRad / 2));
    subjectWidthRatioError =
      baseSubjectWidthM > 0
        ? normPosZero(Math.abs(subjectWidthM - baseSubjectWidthM) / baseSubjectWidthM)
        : 0;
    const rawDelta = state.backgroundDistanceM - d0;
    bgGapInvalid = rawDelta <= 0;
    const safeDelta = Math.max(0.01, rawDelta);
    effectiveBackgroundDistanceM = normPosZero(effectiveCameraDistanceM + safeDelta);
    const baseBgDist = d0 + safeDelta;
    bgScaleRatio = normPosZero(
      (baseBgDist / effectiveBackgroundDistanceM) * (effectiveCameraDistanceM / d0),
    );
  } else {
    effectiveCameraDistanceM = normPosZero(state.focusDistanceM);
    bgGapInvalid = state.backgroundDistanceM <= state.focusDistanceM;
    effectiveBackgroundDistanceM = normPosZero(state.backgroundDistanceM);
    subjectWidthM = normPosZero(2 * effectiveCameraDistanceM * Math.tan(curHfovRad / 2));
    subjectWidthRatioError = 0;
    bgScaleRatio = 1.0;
  }

  // 物理被写界深度（mm 統一）
  const sMm = effectiveCameraDistanceM * 1000;
  const hyperfocalMm = (f * f) / (N * c) + f;
  const hyperfocalM = normPosZero(hyperfocalMm / 1000);

  let focusPhysicallyInvalid = false;
  let nearFocusM: number;
  let farFocusM: number | null;
  let farFocusInfinite: boolean;
  let dofWidthM: number | null;

  if (sMm <= f) {
    focusPhysicallyInvalid = true;
    nearFocusM = normPosZero(f / 1000);
    farFocusM = normPosZero(f / 1000);
    farFocusInfinite = false;
    dofWidthM = 0;
  } else {
    const denNear = hyperfocalMm + (sMm - f);
    if (denNear <= 0) {
      focusPhysicallyInvalid = true;
      nearFocusM = normPosZero(f / 1000);
      farFocusM = normPosZero(f / 1000);
      farFocusInfinite = false;
      dofWidthM = 0;
    } else {
      nearFocusM = normPosZero((hyperfocalMm * sMm) / denNear / 1000);
      const denFar = hyperfocalMm - (sMm - f);
      if (sMm >= hyperfocalMm || denFar <= 0) {
        farFocusInfinite = true;
        farFocusM = null;
        dofWidthM = null;
      } else {
        farFocusInfinite = false;
        farFocusM = normPosZero((hyperfocalMm * sMm) / denFar / 1000);
        dofWidthM = normPosZero(Math.max(0, farFocusM - nearFocusM));
      }
    }
  }

  // AOV マルチパス合成エネルギー計算（厳密式）
  const aoFactor = normPosZero(1.0 - 0.5 * state.aovAoStrength);
  const diffuseEnergy = normPosZero(DIFFUSE_BASE_REFLECTANCE * state.aovDiffuseWeight * aoFactor);
  const specularEnergy = normPosZero(SPECULAR_BASE_REFLECTANCE * state.aovSpecularWeight);
  const emissionEnergy = normPosZero(state.aovEmissionWeight);
  const rawWeightSum = normPosZero(state.aovDiffuseWeight + state.aovSpecularWeight);
  const totalCompositeEnergy = normPosZero(diffuseEnergy + specularEnergy + emissionEnergy);

  // Z-Depth フォグ厳密式（線形ランプ × 密度）
  const fogRangeInvalid = state.zFogFarM <= state.zFogNearM;
  let fogAtFocus: number;
  let fogAtBackground: number;
  if (fogRangeInvalid) {
    fogAtFocus = 1.0;
    fogAtBackground = 1.0;
  } else {
    const span = state.zFogFarM - state.zFogNearM;
    fogAtFocus = normPosZero(
      clamp((effectiveCameraDistanceM - state.zFogNearM) / span, 0, 1) * state.zFogDensity,
    );
    fogAtBackground = normPosZero(
      clamp((effectiveBackgroundDistanceM - state.zFogNearM) / span, 0, 1) * state.zFogDensity,
    );
  }

  // 監査判定（fail > warn > pass）
  const auditIssues: OpticsAuditIssue[] = [];
  const pushIssue = (level: "warn" | "fail", code: string, message: string) => {
    auditIssues.push({ level, code, message });
  };

  if (focusPhysicallyInvalid) {
    pushIssue(
      "fail",
      "focus_physically_invalid",
      "実効カメラ距離が焦点距離以下となり物理的にピントが合いません。",
    );
  }
  if (bgGapInvalid) {
    pushIssue(
      "fail",
      "background_gap_invalid",
      state.dollyZoomEnabled
        ? "背景距離がドリーズーム基準被写体距離以下です。"
        : "背景距離が被写体ピント距離以下です。",
    );
  }
  if (fogRangeInvalid) {
    pushIssue(
      "fail",
      "fog_range_invalid",
      "Z-Depth フォグの終了距離が開始距離以下で破綻しています。",
    );
  }
  if (state.dollyZoomEnabled) {
    if (effectiveCameraDistanceM < 0.15 || effectiveCameraDistanceM > 500) {
      pushIssue(
        "fail",
        "dolly_distance_extreme_fail",
        `ドリーズーム同期距離 (${effectiveCameraDistanceM.toFixed(2)}m) が物理配置限界を超えています。`,
      );
    } else if (effectiveCameraDistanceM < 0.3 || effectiveCameraDistanceM > 100) {
      pushIssue(
        "warn",
        "dolly_distance_extreme_warn",
        `ドリーズーム同期距離 (${effectiveCameraDistanceM.toFixed(2)}m) が推奨範囲外です。`,
      );
    }
  }
  if (totalCompositeEnergy > 2.2 || state.aovEmissionWeight > 1.5 || rawWeightSum > 2.8) {
    pushIssue(
      "fail",
      "aov_energy_clip_fail",
      "AOV 合成エネルギーまたは発光・反射重みが極端に過大で白飛び破綻しています。",
    );
  } else if (totalCompositeEnergy > 1.25 || rawWeightSum > 1.8 || state.aovEmissionWeight > 0.6) {
    pushIssue(
      "warn",
      "aov_energy_overdrive_warn",
      "AOV 合成エネルギーまたは発光・反射重みが基準を超過しています。",
    );
  }
  if (!fogRangeInvalid) {
    if (fogAtFocus > 0.7) {
      pushIssue(
        "fail",
        "fog_subject_obscured_fail",
        "被写体位置のフォグ濃度が過大でコントラストが喪失します。",
      );
    } else if (fogAtFocus > 0.35) {
      pushIssue("warn", "fog_subject_haze_warn", "被写体位置に強めのフォグがかかっています。");
    }
  }

  let auditStatus: OpticsAuditStatus = "pass";
  for (const issue of auditIssues) {
    if (issue.level === "fail") {
      auditStatus = "fail";
      break;
    }
    if (issue.level === "warn") {
      auditStatus = "warn";
    }
  }

  return {
    sensor,
    hfovDeg,
    vfovDeg,
    dfovDeg,
    equiv35mmFocalMm,
    effectiveCameraDistanceM,
    effectiveBackgroundDistanceM,
    subjectWidthM,
    baseSubjectWidthM,
    subjectWidthRatioError,
    bgScaleRatio,
    bgGapInvalid,
    hyperfocalM,
    nearFocusM,
    farFocusM,
    farFocusInfinite,
    dofWidthM,
    focusPhysicallyInvalid,
    aoFactor,
    diffuseEnergy,
    specularEnergy,
    emissionEnergy,
    rawWeightSum,
    totalCompositeEnergy,
    fogRangeInvalid,
    fogAtFocus,
    fogAtBackground,
    auditStatus,
    auditIssues,
  };
}

// ---------- SVG エクスポート＆リアルタイム描画 ----------

export interface OpticsSvgPalette {
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly accent: string;
  readonly ok: string;
  readonly warn: string;
  readonly danger: string;
  readonly diffuse: string;
  readonly specular: string;
  readonly emission: string;
  readonly fog: string;
}

export const DARK_SVG_PALETTE: OpticsSvgPalette = {
  bg: "#141518",
  surface: "#1e2024",
  border: "#343841",
  textPrimary: "#e6e8ec",
  textSecondary: "#b0b6c2",
  accent: "#4b8df8",
  ok: "#3fb97a",
  warn: "#d9a441",
  danger: "#e05a5a",
  diffuse: "#4b8df8",
  specular: "#38bdf8",
  emission: "#f59e0b",
  fog: "#a855f7",
};

export const LIGHT_SVG_PALETTE: OpticsSvgPalette = {
  bg: "#f6f8fb",
  surface: "#ffffff",
  border: "#cbd5e1",
  textPrimary: "#0f172a",
  textSecondary: "#334155",
  accent: "#1d4ed8",
  ok: "#065f46",
  warn: "#92400e",
  danger: "#991b1b",
  diffuse: "#2563eb",
  specular: "#0284c7",
  emission: "#d97706",
  fog: "#7c3aed",
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function safeHex(raw: string | undefined, fallback: string): string {
  return typeof raw === "string" && HEX_COLOR_RE.test(raw) ? raw : fallback;
}

function resolvePalette(palette?: Partial<OpticsSvgPalette>): OpticsSvgPalette {
  const base = DARK_SVG_PALETTE;
  return {
    bg: safeHex(palette?.bg, base.bg),
    surface: safeHex(palette?.surface, base.surface),
    border: safeHex(palette?.border, base.border),
    textPrimary: safeHex(palette?.textPrimary, base.textPrimary),
    textSecondary: safeHex(palette?.textSecondary, base.textSecondary),
    accent: safeHex(palette?.accent, base.accent),
    ok: safeHex(palette?.ok, base.ok),
    warn: safeHex(palette?.warn, base.warn),
    danger: safeHex(palette?.danger, base.danger),
    diffuse: safeHex(palette?.diffuse, base.diffuse),
    specular: safeHex(palette?.specular, base.specular),
    emission: safeHex(palette?.emission, base.emission),
    fog: safeHex(palette?.fog, base.fog),
  };
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function svgNum(value: number, digits = 1, fallback = "0"): string {
  if (!Number.isFinite(value)) return fallback;
  return normPosZero(Number(value.toFixed(digits))).toString();
}

function fmtSafe(value: number | null | undefined, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return normPosZero(value).toFixed(digits);
}

/**
 * ① 俯瞰カメラ視錐台（Frustum）・近点/遠点 DoF ゾーン・被写体＆背景距離・ドリーズーム比較図 SVG
 */
export function buildOpticsFrustumDofSvg(
  state: CinemaCameraOpticsState,
  evalResult: CinemaCameraOpticsEvaluation,
  paletteOverride?: Partial<OpticsSvgPalette>,
): string {
  const p = resolvePalette(paletteOverride);
  const w = 360;
  const h = 160;
  const camX = 36;
  const midY = 80;
  const maxPlotW = 296;

  const farPlotRef = Math.max(
    evalResult.effectiveBackgroundDistanceM * 1.1,
    evalResult.effectiveCameraDistanceM * 1.3,
    evalResult.farFocusInfinite
      ? evalResult.effectiveBackgroundDistanceM
      : (evalResult.farFocusM ?? 0) * 1.05,
    10,
  );
  const scaleX = maxPlotW / farPlotRef;
  const toX = (distM: number) => clamp(camX + Math.max(0, distM) * scaleX, camX, camX + maxPlotW);

  const halfAngleRad = Math.min(Math.PI * 0.42, (evalResult.hfovDeg * Math.PI) / 360);
  const endDist = farPlotRef;
  const halfH = Math.min(54, Math.max(12, Math.tan(halfAngleRad) * maxPlotW * 0.28));
  const endX = toX(endDist);
  const subjX = toX(evalResult.effectiveCameraDistanceM);
  const bgX = toX(evalResult.effectiveBackgroundDistanceM);
  const nearX = toX(evalResult.nearFocusM);
  const farX = evalResult.farFocusInfinite
    ? camX + maxPlotW
    : toX(evalResult.farFocusM ?? evalResult.effectiveCameraDistanceM);
  const dofX = Math.min(nearX, farX);
  const dofW = Math.max(2, Math.abs(farX - nearX));

  const statusColor =
    evalResult.auditStatus === "fail"
      ? p.danger
      : evalResult.auditStatus === "warn"
        ? p.warn
        : p.ok;

  // SVG テキストは常に XML 5 文字エスケープ（label 含む属性値とテキストの二重安全性）
  const labelText = escapeXml(
    `${evalResult.sensor.shortLabel} ${svgNum(state.focalLengthMm, 0)}mm f/${svgNum(state.apertureFStop, 1)} | HFOV ${svgNum(evalResult.hfovDeg, 1)}°`,
  );
  const titleText = escapeXml(state.label);
  const dofText = escapeXml(
    evalResult.farFocusInfinite
      ? `DoF: ${fmtSafe(evalResult.nearFocusM, 2)}m - ∞`
      : `DoF: ${fmtSafe(evalResult.nearFocusM, 2)}-${fmtSafe(evalResult.farFocusM, 2)}m`,
  );
  const dollyLine = state.dollyZoomEnabled
    ? `<line x1="${svgNum(toX(state.dollyBaseDistanceM))}" y1="26" x2="${svgNum(toX(state.dollyBaseDistanceM))}" y2="134" stroke="${p.warn}" stroke-width="1" stroke-dasharray="3,2"/><text x="${svgNum(Math.min(286, toX(state.dollyBaseDistanceM) + 3))}" y="35" fill="${p.warn}" font-size="9" font-family="sans-serif">${escapeXml(`基準 ${fmtSafe(state.dollyBaseDistanceM, 1)}m`)}</text>`
    : "";

  const dollyInfo = state.dollyZoomEnabled
    ? ` | 背景倍率 ${fmtSafe(evalResult.bgScaleRatio, 2)}x`
    : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${escapeXml("俯瞰カメラ視錐台と被写界深度図")}">`,
    `<title>${titleText}</title>`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${p.bg}" rx="4"/>`,
    `<rect x="6" y="6" width="${w - 12}" height="${h - 12}" fill="${p.surface}" stroke="${p.border}" stroke-width="1" rx="3"/>`,
    `<text x="14" y="21" fill="${p.textPrimary}" font-size="10" font-weight="600" font-family="sans-serif">${labelText}</text>`,
    `<text x="346" y="21" text-anchor="end" fill="${statusColor}" font-size="10" font-weight="600" font-family="sans-serif">${escapeXml(`${dofText}${dollyInfo}`)}</text>`,
    `<line x1="${camX}" y1="${midY}" x2="${camX + maxPlotW}" y2="${midY}" stroke="${p.border}" stroke-width="1" stroke-dasharray="4,3"/>`,
    `<polygon points="${camX},${midY} ${svgNum(endX)},${svgNum(midY - halfH)} ${svgNum(endX)},${svgNum(midY + halfH)}" fill="${p.accent}" fill-opacity="0.14" stroke="${p.accent}" stroke-width="1.2"/>`,
    `<rect x="${svgNum(dofX)}" y="${midY - 38}" width="${svgNum(dofW)}" height="76" fill="${statusColor}" fill-opacity="0.18" stroke="${statusColor}" stroke-width="1" stroke-dasharray="3,2"/>`,
    dollyLine,
    `<line x1="${svgNum(subjX)}" y1="36" x2="${svgNum(subjX)}" y2="124" stroke="${p.ok}" stroke-width="2"/>`,
    `<circle cx="${svgNum(subjX)}" cy="${midY}" r="4.5" fill="${p.ok}"/>`,
    `<text x="${svgNum(Math.min(310, subjX))}" y="138" text-anchor="middle" fill="${p.ok}" font-size="9" font-family="sans-serif">${escapeXml(`被写体 ${fmtSafe(evalResult.effectiveCameraDistanceM, 1)}m`)}</text>`,
    `<line x1="${svgNum(bgX)}" y1="34" x2="${svgNum(bgX)}" y2="126" stroke="${p.fog}" stroke-width="1.6"/>`,
    `<text x="${svgNum(Math.min(316, bgX))}" y="149" text-anchor="middle" fill="${p.fog}" font-size="9" font-family="sans-serif">${escapeXml(`背景 ${fmtSafe(evalResult.effectiveBackgroundDistanceM, 1)}m`)}</text>`,
    `<rect x="${camX - 16}" y="${midY - 7}" width="16" height="14" fill="${p.accent}" rx="2"/>`,
    `<polygon points="${camX},${midY - 4} ${camX + 6},${midY - 7} ${camX + 6},${midY + 7} ${camX},${midY + 4}" fill="${p.textPrimary}"/>`,
    `<text x="14" y="149" fill="${p.textSecondary}" font-size="9" font-family="sans-serif">${escapeXml(`H=${fmtSafe(evalResult.hyperfocalM, 2)}m`)}</text>`,
    `</svg>`,
  ].join("");
}

/**
 * ② AOV マルチパス合成エネルギー寄与バー＆Z-Depth フォグ減衰プロファイル図 SVG
 */
export function buildAovFogProfileSvg(
  state: CinemaCameraOpticsState,
  evalResult: CinemaCameraOpticsEvaluation,
  paletteOverride?: Partial<OpticsSvgPalette>,
): string {
  const p = resolvePalette(paletteOverride);
  const w = 360;
  const h = 152;
  const barX = 74;
  const maxBarW = 228;
  const maxEnergy = Math.max(2.5, evalResult.totalCompositeEnergy * 1.1);
  const eWidth = (v: number) => svgNum(clamp((Math.max(0, v) / maxEnergy) * maxBarW, 0, maxBarW));

  const diffW = eWidth(evalResult.diffuseEnergy);
  const specW = eWidth(evalResult.specularEnergy);
  const emitW = eWidth(evalResult.emissionEnergy);
  const totalW = eWidth(evalResult.totalCompositeEnergy);
  const warnX = barX + (1.25 / maxEnergy) * maxBarW;
  const failX = barX + (2.2 / maxEnergy) * maxBarW;

  const statusColor =
    evalResult.auditStatus === "fail"
      ? p.danger
      : evalResult.auditStatus === "warn"
        ? p.warn
        : p.ok;

  // Z-Depth Fog profile curve (bottom panel)
  const gx = 40;
  const gy = 98;
  const gw = 300;
  const gh = 38;
  const maxZ = Math.max(state.zFogFarM * 1.15, evalResult.effectiveBackgroundDistanceM * 1.1, 20);
  const fogPts: string[] = [];
  const steps = 20;
  for (let i = 0; i <= steps; i += 1) {
    const d = (maxZ * i) / steps;
    const fVal = evalResult.fogRangeInvalid
      ? 1
      : clamp((d - state.zFogNearM) / Math.max(0.001, state.zFogFarM - state.zFogNearM), 0, 1) *
        state.zFogDensity;
    const px = gx + (d / maxZ) * gw;
    const py = gy + gh - fVal * gh;
    fogPts.push(`${svgNum(px)},${svgNum(py)}`);
  }
  const focusFx = gx + clamp(evalResult.effectiveCameraDistanceM / maxZ, 0, 1) * gw;
  const bgFx = gx + clamp(evalResult.effectiveBackgroundDistanceM / maxZ, 0, 1) * gw;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${escapeXml("AOV合成エネルギー寄与とZ-Depthフォグ減衰図")}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${p.bg}" rx="4"/>`,
    `<rect x="6" y="6" width="${w - 12}" height="${h - 12}" fill="${p.surface}" stroke="${p.border}" stroke-width="1" rx="3"/>`,
    `<text x="14" y="20" fill="${p.textPrimary}" font-size="10" font-weight="600" font-family="sans-serif">${escapeXml("AOV 合成エネルギー寄与")}</text>`,
    `<text x="346" y="20" text-anchor="end" fill="${statusColor}" font-size="10" font-weight="600" font-family="sans-serif">${escapeXml(`合計 ${fmtSafe(evalResult.totalCompositeEnergy, 2)} / 重み和 ${fmtSafe(evalResult.rawWeightSum, 2)}`)}</text>`,
    // Bars
    `<text x="14" y="37" fill="${p.textSecondary}" font-size="9" font-family="sans-serif">Diffuse</text>`,
    `<rect x="${barX}" y="28" width="${diffW}" height="10" fill="${p.diffuse}" rx="1"/>`,
    `<text x="${barX + maxBarW + 6}" y="37" fill="${p.textPrimary}" font-size="9" font-family="monospace">${escapeXml(fmtSafe(evalResult.diffuseEnergy, 2))}</text>`,
    `<text x="14" y="51" fill="${p.textSecondary}" font-size="9" font-family="sans-serif">Specular</text>`,
    `<rect x="${barX}" y="42" width="${specW}" height="10" fill="${p.specular}" rx="1"/>`,
    `<text x="${barX + maxBarW + 6}" y="51" fill="${p.textPrimary}" font-size="9" font-family="monospace">${escapeXml(fmtSafe(evalResult.specularEnergy, 2))}</text>`,
    `<text x="14" y="65" fill="${p.textSecondary}" font-size="9" font-family="sans-serif">Emission</text>`,
    `<rect x="${barX}" y="56" width="${emitW}" height="10" fill="${p.emission}" rx="1"/>`,
    `<text x="${barX + maxBarW + 6}" y="65" fill="${p.textPrimary}" font-size="9" font-family="monospace">${escapeXml(fmtSafe(evalResult.emissionEnergy, 2))}</text>`,
    `<text x="14" y="79" fill="${p.textSecondary}" font-size="9" font-family="sans-serif">Total</text>`,
    `<rect x="${barX}" y="70" width="${totalW}" height="10" fill="${statusColor}" rx="1"/>`,
    `<line x1="${svgNum(warnX)}" y1="26" x2="${svgNum(warnX)}" y2="82" stroke="${p.warn}" stroke-width="1" stroke-dasharray="2,2"/>`,
    `<line x1="${svgNum(failX)}" y1="26" x2="${svgNum(failX)}" y2="82" stroke="${p.danger}" stroke-width="1" stroke-dasharray="2,2"/>`,
    `<text x="${barX + maxBarW + 6}" y="79" fill="${statusColor}" font-size="9" font-weight="600" font-family="monospace">${escapeXml(fmtSafe(evalResult.totalCompositeEnergy, 2))}</text>`,
    // Z-Depth Fog profile
    `<text x="14" y="95" fill="${p.textPrimary}" font-size="9" font-weight="600" font-family="sans-serif">${escapeXml(`Z-Depth フォグ (被写体 ${fmtSafe(evalResult.fogAtFocus * 100, 0)}% / 背景 ${fmtSafe(evalResult.fogAtBackground * 100, 0)}%)`)}</text>`,
    `<rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" fill="${p.bg}" stroke="${p.border}" stroke-width="1"/>`,
    `<polyline points="${fogPts.join(" ")}" fill="none" stroke="${p.fog}" stroke-width="2"/>`,
    `<line x1="${svgNum(focusFx)}" y1="${gy}" x2="${svgNum(focusFx)}" y2="${gy + gh}" stroke="${p.ok}" stroke-width="1.4" stroke-dasharray="2,2"/>`,
    `<line x1="${svgNum(bgFx)}" y1="${gy}" x2="${svgNum(bgFx)}" y2="${gy + gh}" stroke="${p.warn}" stroke-width="1.4" stroke-dasharray="2,2"/>`,
    `<text x="${gx}" y="${gy + gh + 10}" fill="${p.textSecondary}" font-size="8" font-family="sans-serif">0m</text>`,
    `<text x="${gx + gw}" y="${gy + gh + 10}" text-anchor="end" fill="${p.textSecondary}" font-size="8" font-family="sans-serif">${escapeXml(`${fmtSafe(maxZ, 0)}m`)}</text>`,
    `</svg>`,
  ].join("");
}

// ---------- UTF-8 計測 & 厳格 JSON スキャナ（再帰なし状態機械） ----------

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

type JsonContainerFrame =
  | {
      readonly kind: "object";
      readonly obj: Record<string, unknown>;
      readonly seenKeys: Set<string>;
      phase: "start_or_end" | "key" | "colon" | "value" | "comma_or_end";
      pendingKey: string;
    }
  | {
      readonly kind: "array";
      readonly arr: unknown[];
      phase: "start_or_end" | "value" | "comma_or_end";
    };

/**
 * 再帰を一切使わない厳格 JSON スキャナ／パーサ（極深入力でも StackOverflow 不可）。
 * - UTF-8 実バイト上限を BOM 除去前に検査
 * - 先頭の単一 \uFEFF のみ除去（BOM のみ・二重 BOM・本文生/エスケープ \uFEFF は拒否）
 * - ルート `{}` 突入で深さ 1（maxDepth=16 で深さ 16 葉あり受理、17 および未閉鎖超過即拒否）
 * - 汚染キー 6 種（\uXXXX 含む）・単一パック内 __quarantined・重複復号キー・制御文字・
 *   キー短縮エスケープ 5 種・値 \b/\f・孤立サロゲート・不正数値/1e309・末尾ゴミを拒否
 */
export function validateStrictJsonText(
  rawInput: unknown,
  limits: StrictJsonLimits,
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  if (typeof rawInput !== "string") {
    return { ok: false, error: "JSON テキストが文字列ではありません。" };
  }
  // UTF-8 バイト長は必ず BOM 除去前に検査する
  const byteLen = measureUtf8Bytes(rawInput);
  if (byteLen > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズ（${byteLen} bytes）が上限（${limits.maxBytes} bytes）を超過しています。`,
    };
  }
  if (rawInput.length === 0) {
    return { ok: false, error: "JSON テキストが空です。" };
  }

  let raw = rawInput;
  if (raw.charCodeAt(0) === 0xfeff) {
    raw = raw.slice(1);
    if (raw.length === 0) {
      return { ok: false, error: "BOM のみの JSON テキストは無効です。" };
    }
    if (raw.charCodeAt(0) === 0xfeff) {
      return { ok: false, error: "二重 BOM を含む JSON テキストは無効です。" };
    }
  }
  if (raw.trim().length === 0) {
    return { ok: false, error: "JSON テキストが空です。" };
  }

  const len = raw.length;
  let pos = 0;
  let nodes = 0;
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

  const parseString = (isKey: boolean): string => {
    if (pos >= len || raw.charCodeAt(pos) !== 0x22) fail("文字列の開始引用符がありません。");
    pos += 1;
    let out = "";
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 0x22) {
        pos += 1;
        return out;
      }
      if (c === 0xfeff) {
        fail("JSON 本文内に生の BOM (\\uFEFF) は許可されていません。");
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
        else if (esc === 0x62 || esc === 0x66) {
          fail("JSON 文字列内に \\b / \\f エスケープは許可されていません。");
        } else if (esc === 0x6e || esc === 0x72 || esc === 0x74) {
          if (isKey) {
            fail("JSON キー内に短縮制御文字エスケープは許可されていません。");
          }
          // 値（例: 隔離レコードの整形済み rawPayload）では RFC 8259 の \n / \r / \t を復号許可する
          if (esc === 0x6e) out += "\n";
          else if (esc === 0x72) out += "\r";
          else out += "\t";
        } else if (esc === 0x75) {
          const code = parseHex4();
          if (code === 0xfeff) {
            fail("JSON 文字列内に \\uFEFF エスケープは許可されていません。");
          }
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
      if (pos < len) {
        const afterZero = raw.charCodeAt(pos);
        if (afterZero >= 0x30 && afterZero <= 0x39) {
          fail("先頭ゼロ付きの数値は許可されていません。");
        }
      }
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

  try {
    skipWs();
    if (pos >= len || raw.charCodeAt(pos) !== 0x7b) {
      return { ok: false, error: "JSON ルートは単一オブジェクトである必要があります。" };
    }

    const stack: JsonContainerFrame[] = [];
    let rootValue: unknown;
    let hasRootValue = false;

    const attachValue = (val: unknown) => {
      if (stack.length === 0) {
        rootValue = val;
        hasRootValue = true;
        return;
      }
      const parent = stack[stack.length - 1];
      if (parent.kind === "object") {
        parent.obj[parent.pendingKey] = val;
        parent.phase = "comma_or_end";
      } else {
        parent.arr.push(val);
        parent.phase = "comma_or_end";
      }
    };

    const beginValue = () => {
      skipWs();
      if (pos >= len) fail("JSON 値が不足しています。");
      const ch = raw.charCodeAt(pos);
      if (ch === 0x7b) {
        if (stack.length + 1 > limits.maxDepth) {
          fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超過しています。`);
        }
        countNode();
        pos += 1;
        stack.push({
          kind: "object",
          obj: Object.create(null) as Record<string, unknown>,
          seenKeys: new Set<string>(),
          phase: "start_or_end",
          pendingKey: "",
        });
        return;
      }
      if (ch === 0x5b) {
        if (stack.length + 1 > limits.maxDepth) {
          fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超過しています。`);
        }
        countNode();
        pos += 1;
        stack.push({ kind: "array", arr: [], phase: "start_or_end" });
        return;
      }
      if (ch === 0x22) {
        countNode();
        attachValue(parseString(false));
        return;
      }
      if (ch === 0x74 && raw.startsWith("true", pos)) {
        countNode();
        pos += 4;
        attachValue(true);
        return;
      }
      if (ch === 0x66 && raw.startsWith("false", pos)) {
        countNode();
        pos += 5;
        attachValue(false);
        return;
      }
      if (ch === 0x6e && raw.startsWith("null", pos)) {
        countNode();
        pos += 4;
        attachValue(null);
        return;
      }
      if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
        countNode();
        attachValue(parseNumber());
        return;
      }
      fail("不正な JSON 構文が含まれています。");
    };

    beginValue();

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      skipWs();
      if (pos >= len) {
        fail(
          frame.kind === "object"
            ? "オブジェクトが閉じられていません。"
            : "配列が閉じられていません。",
        );
      }
      const ch = raw.charCodeAt(pos);

      if (frame.kind === "object") {
        if (frame.phase === "start_or_end") {
          if (ch === 0x7d) {
            pos += 1;
            stack.pop();
            attachValue(frame.obj);
            continue;
          }
          frame.phase = "key";
        }
        if (frame.phase === "key") {
          const key = parseString(true);
          if (POLLUTION_KEYS.has(key)) {
            fail(`不正なキー「${key}」は許可されていません。`);
          }
          if (rejectQuarantined && key === QUARANTINED_KEY) {
            fail(`不正なキー「${key}」は単一パックでは許可されていません。`);
          }
          if (frame.seenKeys.has(key)) {
            fail(`重複キー「${key}」が含まれています。`);
          }
          frame.seenKeys.add(key);
          frame.pendingKey = key;
          frame.phase = "colon";
          continue;
        }
        if (frame.phase === "colon") {
          if (ch !== 0x3a) fail("オブジェクト区切り「:」が不足しています。");
          pos += 1;
          frame.phase = "value";
          beginValue();
          continue;
        }
        if (frame.phase === "comma_or_end") {
          if (ch === 0x7d) {
            pos += 1;
            stack.pop();
            attachValue(frame.obj);
            continue;
          }
          if (ch !== 0x2c) fail("オブジェクト区切り「,」が不正です。");
          pos += 1;
          frame.phase = "key";
        }
      } else {
        if (frame.phase === "start_or_end") {
          if (ch === 0x5d) {
            pos += 1;
            stack.pop();
            attachValue(frame.arr);
            continue;
          }
          frame.phase = "value";
          beginValue();
          continue;
        }
        if (frame.phase === "comma_or_end") {
          if (ch === 0x5d) {
            pos += 1;
            stack.pop();
            attachValue(frame.arr);
            continue;
          }
          if (ch !== 0x2c) fail("配列区切り「,」が不正です。");
          pos += 1;
          frame.phase = "value";
          beginValue();
        }
      }
    }

    skipWs();
    if (pos !== len) {
      return { ok: false, error: "JSON の末尾に不正な文字が含まれています。" };
    }
    if (!hasRootValue || !rootValue || typeof rootValue !== "object" || Array.isArray(rootValue)) {
      return { ok: false, error: "JSON ルートは単一オブジェクトである必要があります。" };
    }
    return { ok: true, value: rootValue as Record<string, unknown> };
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

export function validateCinemaCameraOpticsStateObject(
  raw: unknown,
):
  | { readonly ok: true; readonly state: CinemaCameraOpticsState }
  | { readonly ok: false; readonly error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "状態データがオブジェクトではありません。" };
  }
  const obj = raw as Record<string, unknown>;
  const unknownErr = assertOnlyKnownKeys(obj, ALLOWED_STATE_KEYS, "光学状態");
  if (unknownErr) return { ok: false, error: unknownErr };

  for (const key of ALLOWED_STATE_KEYS) {
    if (!Object.hasOwn(obj, key)) {
      return { ok: false, error: `必須キー「${key}」が不足しています。` };
    }
  }

  if (obj.version !== 1) {
    return { ok: false, error: "未対応の状態バージョンです。" };
  }
  if (typeof obj.updatedAt !== "string") {
    return { ok: false, error: "updatedAt が文字列ではありません。" };
  }
  const sensorId = obj.sensorId;
  if (typeof sensorId !== "string" || !SENSOR_MAP.has(sensorId as CinemaSensorId)) {
    return { ok: false, error: "未対応の sensorId です。" };
  }
  const presetId = obj.presetId;
  if (
    typeof presetId !== "string" ||
    (presetId !== "custom" && !PRESET_MAP.has(presetId as CinemaOpticsPresetId))
  ) {
    return { ok: false, error: "未対応の presetId です。" };
  }

  const candidate: CinemaCameraOpticsState = {
    version: 1,
    presetId: presetId as CinemaOpticsPresetId | "custom",
    label: obj.label as string,
    sensorId: sensorId as CinemaSensorId,
    focalLengthMm: obj.focalLengthMm as number,
    apertureFStop: obj.apertureFStop as number,
    focusDistanceM: obj.focusDistanceM as number,
    backgroundDistanceM: obj.backgroundDistanceM as number,
    dollyZoomEnabled: obj.dollyZoomEnabled as boolean,
    dollyBaseFocalMm: obj.dollyBaseFocalMm as number,
    dollyBaseDistanceM: obj.dollyBaseDistanceM as number,
    aovDiffuseWeight: obj.aovDiffuseWeight as number,
    aovSpecularWeight: obj.aovSpecularWeight as number,
    aovEmissionWeight: obj.aovEmissionWeight as number,
    aovAoStrength: obj.aovAoStrength as number,
    zFogNearM: obj.zFogNearM as number,
    zFogFarM: obj.zFogFarM as number,
    zFogDensity: obj.zFogDensity as number,
    updatedAt: obj.updatedAt,
  };
  return validateCinemaCameraOpticsInput(candidate);
}

export function buildCinemaCameraOpticsJsonPack(state: CinemaCameraOpticsState): string {
  return JSON.stringify(
    {
      format: CINEMA_OPTICS_PACK_FORMAT,
      version: CINEMA_OPTICS_PACK_VERSION,
      state,
    },
    null,
    2,
  );
}

export function parseCinemaCameraOpticsJsonPack(
  rawText: unknown,
):
  | { readonly ok: true; readonly state: CinemaCameraOpticsState }
  | { readonly ok: false; readonly error: string } {
  const checked = validateStrictJsonText(rawText, PACK_JSON_LIMITS);
  if (!checked.ok) return checked;
  const root = checked.value;
  const unknownErr = assertOnlyKnownKeys(root, ALLOWED_ROOT_KEYS, "パック");
  if (unknownErr) return { ok: false, error: unknownErr };

  if (root.format !== CINEMA_OPTICS_PACK_FORMAT) {
    return { ok: false, error: "パック形式識別子が一致しません。" };
  }
  if (root.version !== CINEMA_OPTICS_PACK_VERSION) {
    return { ok: false, error: "未対応のパックバージョンです。" };
  }
  if (!Object.hasOwn(root, "state")) {
    return { ok: false, error: "パックに state が含まれていません。" };
  }
  return validateCinemaCameraOpticsStateObject(root.state);
}

// ---------- ローカルパス除去・CSV / Markdown サニタイズ ----------

// 単一パス /gi でローカルパス（file:// 含む）を除去しつつ https?://・v1.0・1/2・f/1.4・1/48s を保持
const LOCAL_PATH_SINGLE_PASS_RE =
  /https?:\/\/[^\s"'<>|]+|file:\/\/[^\s"'<>]*|\\\\[^\s"'<>\\/]+\\[^\s"'<>\\/]+(?:\\[^\s"'<>|]*)?|(?<![A-Za-z0-9])[A-Za-z]:\\(?:[^\s"'<>|]+\\)*[^\s"'<>|]*|(?<![A-Za-z0-9])[A-Za-z]:\/(?:[^\s"'<>|]+\/)*[^\s"'<>|]*|(?<![A-Za-z0-9:/])\/(?:Users|home|tmp|var|private|opt|etc)\/[^\s"'<>|,;)]+/gi;

export function stripLocalPaths(text: string): string {
  const src = typeof text === "string" ? text : "";
  return src.replace(LOCAL_PATH_SINGLE_PASS_RE, (match) => {
    if (/^https?:\/\//i.test(match)) return match;
    return "[local-path-removed]";
  });
}

const PURE_NEGATIVE_NUMBER_RE = /^-(?:\d+\.?\d*|\.\d+)$/;

function isCsvIgnorableLeadChar(code: number): boolean {
  // \t (0x09), \r (0x0d), \n (0x0a) は絶対にスキップしない
  if (code === 0x09 || code === 0x0d || code === 0x0a) return false;
  return (
    code === 0x0020 ||
    code <= 0x0008 ||
    code === 0x000b ||
    code === 0x000c ||
    (code >= 0x000e && code <= 0x001f) ||
    code === 0x007f ||
    code === 0x00a0 ||
    code === 0x3000 ||
    code === 0xfeff ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2060 && code <= 0x2069)
  );
}

function isCsvFormulaLeading(value: string): boolean {
  if (PURE_NEGATIVE_NUMBER_RE.test(value)) return false;
  let i = 0;
  while (i < value.length && isCsvIgnorableLeadChar(value.charCodeAt(i))) {
    i += 1;
  }
  if (i >= value.length) return false;
  const ch = value[i];
  return (
    ch === "\t" ||
    ch === "\r" ||
    ch === "\n" ||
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

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
});

const HTML_ENTITY_RE = /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);?/g;

function decodeHtmlRefsOnce(text: string): string {
  return text.replace(HTML_ENTITY_RE, (full, body: string) => {
    if (body[0] === "#") {
      const isHex = body[1] === "x" || body[1] === "X";
      const numStr = isHex ? body.slice(2) : body.slice(1);
      const cp = Number.parseInt(numStr, isHex ? 16 : 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return "";
      // C0 / C1 制御文字およびサロゲート参照は無効化（除去してスキーム分断回避を防ぐ）
      if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      try {
        return String.fromCodePoint(cp);
      } catch {
        return "";
      }
    }
    const key = body.toLowerCase();
    if (Object.hasOwn(NAMED_HTML_ENTITIES, key)) {
      return NAMED_HTML_ENTITIES[key];
    }
    return full;
  });
}

function stripInvisibleForMarkdown(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xfeff ||
      code === 0x00a0 ||
      code === 0x3000 ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x2060 && code <= 0x2069)
    ) {
      continue;
    }
    out += text[i];
  }
  return out;
}

const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file)\s*:/gi;

const MD_ESCAPE_MAP: Readonly<Record<string, string>> = Object.freeze({
  "\\": "\\\\",
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  "|": "\\|",
});

export function escapeMarkdownCell(raw: string): string {
  // 1. 先にローカルパス除去
  let cur = stripLocalPaths(String(raw));
  // 2. HTML 参照復号＋不可視除去を最大 8 回反復
  let converged = false;
  for (let iter = 0; iter < 8; iter += 1) {
    const next = stripInvisibleForMarkdown(decodeHtmlRefsOnce(cur));
    if (next === cur) {
      converged = true;
      break;
    }
    cur = next;
  }
  // 8 回で収束しない場合は fail-closed 遮断
  if (!converged) {
    return "[blocked-content]";
  }
  // 3. 危険スキーム遮断
  const schemeCleaned = cur.replace(DANGEROUS_SCHEME_RE, "[blocked-scheme]:");
  // 4. 単一パスエスケープ
  return schemeCleaned.replace(/[\\&<>|]/g, (ch) => MD_ESCAPE_MAP[ch] ?? ch);
}

export function buildCinemaCameraOpticsCsv(
  state: CinemaCameraOpticsState,
  evalResult: CinemaCameraOpticsEvaluation,
): string {
  const rows: readonly (readonly string[])[] = [
    ["項目", "値", "単位/備考"],
    ["プリセットラベル", state.label, state.presetId],
    ["センサー規格", evalResult.sensor.label, evalResult.sensor.id],
    ["焦点距離", fmtSafe(state.focalLengthMm, 1), "mm"],
    ["35mm水平換算焦点距離", fmtSafe(evalResult.equiv35mmFocalMm, 2), "mm"],
    ["絞り", fmtSafe(state.apertureFStop, 1), "f/T"],
    ["水平画角 (HFOV)", fmtSafe(evalResult.hfovDeg, 2), "deg"],
    ["垂直画角 (VFOV)", fmtSafe(evalResult.vfovDeg, 2), "deg"],
    ["対角画角 (DFOV)", fmtSafe(evalResult.dfovDeg, 2), "deg"],
    ["実効カメラ距離", fmtSafe(evalResult.effectiveCameraDistanceM, 3), "m"],
    ["実効背景距離", fmtSafe(evalResult.effectiveBackgroundDistanceM, 3), "m"],
    ["ドリーズーム有効", state.dollyZoomEnabled ? "true" : "false", "Vertigo同期"],
    ["背景見かけ倍率", fmtSafe(evalResult.bgScaleRatio, 4), "倍"],
    ["被写体画幅誤差", fmtSafe(evalResult.subjectWidthRatioError, 8), "比率"],
    ["過焦点距離 (H)", fmtSafe(evalResult.hyperfocalM, 3), "m"],
    ["近側ピント限界 (Dn)", fmtSafe(evalResult.nearFocusM, 3), "m"],
    [
      "遠側ピント限界 (Df)",
      evalResult.farFocusInfinite ? "無限遠" : fmtSafe(evalResult.farFocusM, 3),
      "m",
    ],
    [
      "被写界深度幅 (DoF)",
      evalResult.dofWidthM === null ? "無限遠" : fmtSafe(evalResult.dofWidthM, 3),
      "m",
    ],
    ["Diffuse エネルギー", fmtSafe(evalResult.diffuseEnergy, 4), "重み×0.60×AO係数"],
    ["Specular エネルギー", fmtSafe(evalResult.specularEnergy, 4), "重み×0.25"],
    ["Emission エネルギー", fmtSafe(evalResult.emissionEnergy, 4), "直接加算"],
    ["生重み和 (D+S)", fmtSafe(evalResult.rawWeightSum, 4), "基準<=1.8/限界<=2.8"],
    ["合成総エネルギー", fmtSafe(evalResult.totalCompositeEnergy, 4), "基準<=1.25/限界<=2.2"],
    ["被写体フォグ係数", fmtSafe(evalResult.fogAtFocus, 4), "0..1"],
    ["背景フォグ係数", fmtSafe(evalResult.fogAtBackground, 4), "0..1"],
    [
      "総合監査判定",
      evalResult.auditStatus,
      evalResult.auditIssues.map((i) => i.code).join(" / ") || "ok",
    ],
  ];
  const body = rows.map((cols) => cols.map(sanitizeCsvCell).join(",")).join("\r\n");
  return `\uFEFF${body}\r\n`;
}

export function buildCinemaCameraOpticsMarkdown(
  state: CinemaCameraOpticsState,
  evalResult: CinemaCameraOpticsEvaluation,
): string {
  const mdNum = (v: number | null | undefined, digits = 2) => fmtSafe(v, digits);
  const lines = [
    `# シネマカメラ光学・AOV 合成仕様書: ${escapeMarkdownCell(state.label)}`,
    "",
    "| 項目 | 値 |",
    "|---|---|",
    `| センサー規格 | ${escapeMarkdownCell(evalResult.sensor.label)} |`,
    `| 焦点距離 / 35mm水平換算 | ${mdNum(state.focalLengthMm, 1)} mm / ${mdNum(evalResult.equiv35mmFocalMm, 2)} mm |`,
    `| 絞り | f/${mdNum(state.apertureFStop, 1)} |`,
    `| 画角 (H / V / D) | ${mdNum(evalResult.hfovDeg, 2)}° / ${mdNum(evalResult.vfovDeg, 2)}° / ${mdNum(evalResult.dfovDeg, 2)}° |`,
    `| 過焦点距離 | ${mdNum(evalResult.hyperfocalM, 3)} m |`,
    `| 近側 / 遠側ピント限界 | ${mdNum(evalResult.nearFocusM, 3)} m / ${evalResult.farFocusInfinite ? "無限遠" : `${mdNum(evalResult.farFocusM, 3)} m`} |`,
    `| ドリーズーム | ${state.dollyZoomEnabled ? `有効 (同期距離 ${mdNum(evalResult.effectiveCameraDistanceM, 3)} m / 背景倍率 ${mdNum(evalResult.bgScaleRatio, 3)}x)` : "無効"} |`,
    `| AOV 合成エネルギー | Diffuse ${mdNum(evalResult.diffuseEnergy, 3)} / Specular ${mdNum(evalResult.specularEnergy, 3)} / Emission ${mdNum(evalResult.emissionEnergy, 3)} / Total ${mdNum(evalResult.totalCompositeEnergy, 3)} |`,
    `| Z-Depth フォグ | Near ${mdNum(state.zFogNearM, 1)} m / Far ${mdNum(state.zFogFarM, 1)} m / 密度 ${mdNum(state.zFogDensity, 2)} (被写体 ${mdNum(evalResult.fogAtFocus, 3)}) |`,
    `| 総合監査判定 | ${escapeMarkdownCell(evalResult.auditStatus)} |`,
  ];
  if (evalResult.auditIssues.length > 0) {
    lines.push("", "## 監査指摘", "");
    for (const issue of evalResult.auditIssues) {
      lines.push(`- [${escapeMarkdownCell(issue.level)}] ${escapeMarkdownCell(issue.message)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
