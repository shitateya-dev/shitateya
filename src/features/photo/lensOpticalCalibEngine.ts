/**
 * Physical lens optical calibration engine (pure math, zero React/DOM).
 *
 * Implements:
 * - Brown-Conrady radial (k1, k2, k3) + tangential (p1, p2) forward distortion
 * - Damped Jacobian Newton-Raphson (Levenberg-Marquardt) inverse mapping
 * - Principal point offset & anamorphic desqueeze aspect calculation
 * - Lateral chromatic aberration (red/blue scale vs green reference)
 * - Vignette compensation (EV gain, midpoint curve, roundness blend)
 * - Auto-crop inscribed rectangle zoom factor (zero black border)
 * - Realtime SVG figure builders (grid compare, CA fringe, vignette curve)
 * - 4-format safe exports (JSON / CSV / Markdown / SVG)
 * - Strict recursive-descent JSON scanner & sanitizer
 */

export const LENS_OPTICAL_CALIB_PACK_SCHEMA = "shitateya-lens-optical-calib-pack-v1";
export const LENS_OPTICAL_CALIB_STORAGE_SCHEMA = "shitateya-lens-optical-calib-storage-v1";

export const LENS_OPTICAL_MAX_PACK_BYTES = 1_048_576; // 1 MiB
export const LENS_OPTICAL_MAX_PACK_NODES = 10_000;
export const LENS_OPTICAL_MAX_PACK_DEPTH = 16;

export const LENS_OPTICAL_MAX_STORAGE_BYTES = 4_194_304; // 4 MiB
export const LENS_OPTICAL_MAX_STORAGE_NODES = 100_000;
export const LENS_OPTICAL_MAX_STORAGE_DEPTH = 16;

export const LENS_OPTICAL_UNDO_LIMIT = 50;
export const LENS_OPTICAL_MAX_LABEL_LENGTH = 80;

export const FORBIDDEN_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

export type LensOpticalPresetId =
  | "wide_24mm_arch"
  | "action_fisheye_barrel"
  | "tele_85mm_pincushion"
  | "cinema_anamorphic_2x"
  | "vintage_ca_vignette"
  | "medium_flat_reference";

export const ANAMORPHIC_DESQUEEZE_STEPS = [1.0, 1.33, 1.5, 1.8, 2.0] as const;

export type LensOpticalNumericKey =
  | "k1"
  | "k2"
  | "k3"
  | "p1"
  | "p2"
  | "principalOffsetXPct"
  | "principalOffsetYPct"
  | "anamorphicDesqueeze"
  | "redScalePct"
  | "blueScalePct"
  | "vignetteAmountPct"
  | "vignetteMidpointPct"
  | "vignetteRoundnessPct";

export interface NumericParamSpec {
  readonly key: LensOpticalNumericKey;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly decimals: number;
  readonly label: string;
  readonly unit: string;
}

export const LENS_OPTICAL_PARAM_SPECS: Readonly<Record<LensOpticalNumericKey, NumericParamSpec>> =
  Object.freeze({
    k1: {
      key: "k1",
      min: -0.8,
      max: 0.8,
      step: 0.01,
      decimals: 3,
      label: "放射歪み 1次（タル型／糸巻き）",
      unit: "",
    },
    k2: {
      key: "k2",
      min: -0.5,
      max: 0.5,
      step: 0.01,
      decimals: 3,
      label: "放射歪み 2次（周辺うねり）",
      unit: "",
    },
    k3: {
      key: "k3",
      min: -0.3,
      max: 0.3,
      step: 0.005,
      decimals: 3,
      label: "放射歪み 3次（超広角端）",
      unit: "",
    },
    p1: {
      key: "p1",
      min: -0.15,
      max: 0.15,
      step: 0.005,
      decimals: 3,
      label: "接線歪み（垂直あおり成分）",
      unit: "",
    },
    p2: {
      key: "p2",
      min: -0.15,
      max: 0.15,
      step: 0.005,
      decimals: 3,
      label: "接線歪み（水平あおり成分）",
      unit: "",
    },
    principalOffsetXPct: {
      key: "principalOffsetXPct",
      min: -20,
      max: 20,
      step: 0.5,
      decimals: 1,
      label: "光学中心オフセット（左右）",
      unit: "%",
    },
    principalOffsetYPct: {
      key: "principalOffsetYPct",
      min: -20,
      max: 20,
      step: 0.5,
      decimals: 1,
      label: "光学中心オフセット（上下）",
      unit: "%",
    },
    anamorphicDesqueeze: {
      key: "anamorphicDesqueeze",
      min: 1.0,
      max: 2.0,
      step: 0.01,
      decimals: 2,
      label: "アナモルフィック復元倍率",
      unit: "x",
    },
    redScalePct: {
      key: "redScalePct",
      min: -3.0,
      max: 3.0,
      step: 0.05,
      decimals: 2,
      label: "倍率色収差（赤チャンネル）",
      unit: "%",
    },
    blueScalePct: {
      key: "blueScalePct",
      min: -3.0,
      max: 3.0,
      step: 0.05,
      decimals: 2,
      label: "倍率色収差（青チャンネル）",
      unit: "%",
    },
    vignetteAmountPct: {
      key: "vignetteAmountPct",
      min: -100,
      max: 100,
      step: 1,
      decimals: 0,
      label: "周辺光量補正（強度）",
      unit: "%",
    },
    vignetteMidpointPct: {
      key: "vignetteMidpointPct",
      min: 0,
      max: 100,
      step: 1,
      decimals: 0,
      label: "周辺光量補正（中間点）",
      unit: "%",
    },
    vignetteRoundnessPct: {
      key: "vignetteRoundnessPct",
      min: -100,
      max: 100,
      step: 1,
      decimals: 0,
      label: "周辺光量補正（真円度）",
      unit: "%",
    },
  });

export const LENS_OPTICAL_NUMERIC_KEYS: readonly LensOpticalNumericKey[] = Object.freeze([
  "k1",
  "k2",
  "k3",
  "p1",
  "p2",
  "principalOffsetXPct",
  "principalOffsetYPct",
  "anamorphicDesqueeze",
  "redScalePct",
  "blueScalePct",
  "vignetteAmountPct",
  "vignetteMidpointPct",
  "vignetteRoundnessPct",
]);

export interface LensOpticalCalibConfig {
  readonly label: string;
  readonly presetId: LensOpticalPresetId | "custom";
  readonly k1: number;
  readonly k2: number;
  readonly k3: number;
  readonly p1: number;
  readonly p2: number;
  readonly principalOffsetXPct: number;
  readonly principalOffsetYPct: number;
  readonly anamorphicDesqueeze: number;
  readonly redScalePct: number;
  readonly blueScalePct: number;
  readonly vignetteAmountPct: number;
  readonly vignetteMidpointPct: number;
  readonly vignetteRoundnessPct: number;
  readonly autoCrop: boolean;
}

export interface LensOpticalPresetDefinition {
  readonly id: LensOpticalPresetId;
  readonly label: string;
  readonly summary: string;
  readonly config: LensOpticalCalibConfig;
}

export const LENS_OPTICAL_PRESETS: readonly LensOpticalPresetDefinition[] = Object.freeze([
  {
    id: "wide_24mm_arch",
    label: "広角24mm建築補正",
    summary: "穏やかなタル型と軽微な周辺減光を回復",
    config: Object.freeze({
      label: "広角24mm建築補正",
      presetId: "wide_24mm_arch",
      k1: -0.18,
      k2: 0.04,
      k3: -0.005,
      p1: 0,
      p2: 0,
      principalOffsetXPct: 0,
      principalOffsetYPct: 0,
      anamorphicDesqueeze: 1.0,
      redScalePct: 0.35,
      blueScalePct: -0.45,
      vignetteAmountPct: 28,
      vignetteMidpointPct: 48,
      vignetteRoundnessPct: 20,
      autoCrop: true,
    }),
  },
  {
    id: "action_fisheye_barrel",
    label: "超広角タル型除去",
    summary: "強い負の放射歪みを高次係数で直線化",
    config: Object.freeze({
      label: "超広角タル型除去",
      presetId: "action_fisheye_barrel",
      k1: -0.34,
      k2: 0.11,
      k3: -0.012,
      p1: 0.008,
      p2: -0.006,
      principalOffsetXPct: 0,
      principalOffsetYPct: 0,
      anamorphicDesqueeze: 1.0,
      redScalePct: 0.85,
      blueScalePct: -1.1,
      vignetteAmountPct: 42,
      vignetteMidpointPct: 40,
      vignetteRoundnessPct: 60,
      autoCrop: true,
    }),
  },
  {
    id: "tele_85mm_pincushion",
    label: "望遠85mm糸巻き補正",
    summary: "正の放射歪みによる内側へこみを復元",
    config: Object.freeze({
      label: "望遠85mm糸巻き補正",
      presetId: "tele_85mm_pincushion",
      k1: 0.16,
      k2: -0.03,
      k3: 0.005,
      p1: 0,
      p2: 0,
      principalOffsetXPct: 0,
      principalOffsetYPct: 0,
      anamorphicDesqueeze: 1.0,
      redScalePct: -0.25,
      blueScalePct: 0.3,
      vignetteAmountPct: 20,
      vignetteMidpointPct: 55,
      vignetteRoundnessPct: 10,
      autoCrop: true,
    }),
  },
  {
    id: "cinema_anamorphic_2x",
    label: "2倍アナモルフィック復元",
    summary: "横圧縮シネマ映像を2.0xで広画角復元",
    config: Object.freeze({
      label: "2倍アナモルフィック復元",
      presetId: "cinema_anamorphic_2x",
      k1: -0.12,
      k2: 0.02,
      k3: 0,
      p1: 0,
      p2: 0,
      principalOffsetXPct: 0,
      principalOffsetYPct: 0,
      anamorphicDesqueeze: 2.0,
      redScalePct: 0.2,
      blueScalePct: -0.35,
      vignetteAmountPct: 24,
      vignetteMidpointPct: 45,
      vignetteRoundnessPct: -40,
      autoCrop: true,
    }),
  },
  {
    id: "vintage_ca_vignette",
    label: "オールドレンズ色収差＆周辺減光",
    summary: "顕著な赤青フリンジと四隅光量落ちを補正",
    config: Object.freeze({
      label: "オールドレンズ色収差＆周辺減光",
      presetId: "vintage_ca_vignette",
      k1: -0.08,
      k2: 0.015,
      k3: 0,
      p1: -0.005,
      p2: 0.004,
      principalOffsetXPct: 0,
      principalOffsetYPct: 0,
      anamorphicDesqueeze: 1.0,
      redScalePct: 1.6,
      blueScalePct: -1.85,
      vignetteAmountPct: 65,
      vignetteMidpointPct: 35,
      vignetteRoundnessPct: 30,
      autoCrop: true,
    }),
  },
  {
    id: "medium_flat_reference",
    label: "中判標準フラット",
    summary: "完全無歪み・色収差ゼロ・周辺減光ゼロ基準",
    config: Object.freeze({
      label: "中判標準フラット",
      presetId: "medium_flat_reference",
      k1: 0,
      k2: 0,
      k3: 0,
      p1: 0,
      p2: 0,
      principalOffsetXPct: 0,
      principalOffsetYPct: 0,
      anamorphicDesqueeze: 1.0,
      redScalePct: 0,
      blueScalePct: 0,
      vignetteAmountPct: 0,
      vignetteMidpointPct: 50,
      vignetteRoundnessPct: 0,
      autoCrop: true,
    }),
  },
]);

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export interface UndistortResult {
  readonly x: number;
  readonly y: number;
  readonly converged: boolean;
  readonly iterations: number;
  readonly residual: number;
}

export interface LensOpticalMetrics {
  readonly maxEdgeDistortionPct: number;
  readonly autoCropZoom: number;
  readonly effectiveCropZoom: number;
  readonly cornerFringePx: number;
  readonly redCornerShiftPx: number;
  readonly blueCornerShiftPx: number;
  readonly cornerEvGain: number;
  readonly centerGain: number;
  readonly cornerGain: number;
  readonly effectiveAspectRatio: number;
  readonly maxInverseResidual: number;
  readonly allConverged: boolean;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface StrictJsonOptions {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantined?: boolean;
  readonly allowPollutionKeys?: boolean;
}

export interface LensOpticalPackPayload {
  readonly schema: typeof LENS_OPTICAL_CALIB_PACK_SCHEMA;
  readonly exportedAtIso: string;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly config: LensOpticalCalibConfig;
}

const VALID_PRESET_ID_SET: ReadonlySet<string> = new Set([
  "wide_24mm_arch",
  "action_fisheye_barrel",
  "tele_85mm_pincushion",
  "cinema_anamorphic_2x",
  "vintage_ca_vignette",
  "medium_flat_reference",
]);

const ALLOWED_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "label",
  "presetId",
  ...LENS_OPTICAL_NUMERIC_KEYS,
  "autoCrop",
]);

const ALLOWED_PACK_KEYS: ReadonlySet<string> = new Set([
  "schema",
  "exportedAtIso",
  "canvasWidth",
  "canvasHeight",
  "config",
]);

const COORD_CLAMP = 4.0;

export function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

export function clampFiniteNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return normalizeZero(Math.max(min, Math.min(max, 0)));
  const clamped = Math.max(min, Math.min(max, value));
  return normalizeZero(clamped);
}

export function hasControlOrLoneSurrogate(input: string): boolean {
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function stripControlAndLoneSurrogates(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      continue;
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += input[i] + input[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    out += input[i];
  }
  return out;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isForbiddenOpticalKey(key: string): boolean {
  return FORBIDDEN_POLLUTION_KEYS.has(key);
}

/**
 * Reversible scope key encoding so ("a:b", "c") and ("a", "b:c") never collide.
 */
export function buildOpticalScopeKey(
  projectId: string | null | undefined,
  layerName?: string | null,
): string {
  const p = typeof projectId === "string" && projectId.length > 0 ? projectId : "default";
  const l = typeof layerName === "string" && layerName.length > 0 ? layerName : "canvas";
  return `${p.length}:${p}|${l.length}:${l}`;
}

export function createDefaultLensOpticalConfig(): LensOpticalCalibConfig {
  return cloneLensOpticalConfig(LENS_OPTICAL_PRESETS[5].config);
}

export function applyLensOpticalPreset(presetId: LensOpticalPresetId): LensOpticalCalibConfig {
  const found = LENS_OPTICAL_PRESETS.find((p) => p.id === presetId) ?? LENS_OPTICAL_PRESETS[5];
  return cloneLensOpticalConfig(found.config);
}

export function cloneLensOpticalConfig(config: LensOpticalCalibConfig): LensOpticalCalibConfig {
  return {
    label: config.label,
    presetId: config.presetId,
    k1: normalizeZero(config.k1),
    k2: normalizeZero(config.k2),
    k3: normalizeZero(config.k3),
    p1: normalizeZero(config.p1),
    p2: normalizeZero(config.p2),
    principalOffsetXPct: normalizeZero(config.principalOffsetXPct),
    principalOffsetYPct: normalizeZero(config.principalOffsetYPct),
    anamorphicDesqueeze: normalizeZero(config.anamorphicDesqueeze),
    redScalePct: normalizeZero(config.redScalePct),
    blueScalePct: normalizeZero(config.blueScalePct),
    vignetteAmountPct: normalizeZero(config.vignetteAmountPct),
    vignetteMidpointPct: normalizeZero(config.vignetteMidpointPct),
    vignetteRoundnessPct: normalizeZero(config.vignetteRoundnessPct),
    autoCrop: Boolean(config.autoCrop),
  };
}

export function areLensOpticalConfigsEqual(
  a: LensOpticalCalibConfig,
  b: LensOpticalCalibConfig,
): boolean {
  if (a.label !== b.label || a.presetId !== b.presetId || a.autoCrop !== b.autoCrop) return false;
  for (const key of LENS_OPTICAL_NUMERIC_KEYS) {
    if (normalizeZero(a[key]) !== normalizeZero(b[key])) return false;
  }
  return true;
}

export function hasZeroOpticalDistortion(config: LensOpticalCalibConfig): boolean {
  return (
    normalizeZero(config.k1) === 0 &&
    normalizeZero(config.k2) === 0 &&
    normalizeZero(config.k3) === 0 &&
    normalizeZero(config.p1) === 0 &&
    normalizeZero(config.p2) === 0
  );
}

export function validateOpticalLabel(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベル名が文字列ではありません。" };
  }
  if (hasControlOrLoneSurrogate(raw)) {
    return { ok: false, error: "ラベル名に制御文字または不正な文字が含まれています。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "ラベル名を入力してください。" };
  }
  if (trimmed.length > LENS_OPTICAL_MAX_LABEL_LENGTH) {
    return {
      ok: false,
      error: `ラベル名は ${LENS_OPTICAL_MAX_LABEL_LENGTH} 文字以内で指定してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateOpticalNumericParam(
  key: LensOpticalNumericKey,
  raw: unknown,
): ValidationResult<number> {
  const spec = LENS_OPTICAL_PARAM_SPECS[key];
  let num: number;
  if (typeof raw === "number") {
    num = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      return { ok: false, error: `${spec.label}は有効な数値で入力してください。` };
    }
    num = Number(trimmed);
  } else {
    return { ok: false, error: `${spec.label}は数値である必要があります。` };
  }
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${spec.label}に有限でない値は指定できません。` };
  }
  if (num < spec.min || num > spec.max) {
    return {
      ok: false,
      error: `${spec.label}は ${spec.min}〜${spec.max}${spec.unit} の範囲で入力してください。`,
    };
  }
  return { ok: true, value: normalizeZero(num) };
}

export function validateLensOpticalConfig(raw: unknown): ValidationResult<LensOpticalCalibConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "光学設定がオブジェクト形式ではありません。" };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (isForbiddenOpticalKey(key) || key === "__quarantined") {
      return { ok: false, error: `光学設定に禁止キー「${key}」が含まれています。` };
    }
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      return { ok: false, error: `光学設定に未知の項目「${key}」が含まれています。` };
    }
  }
  const labelRes = validateOpticalLabel(Object.hasOwn(obj, "label") ? obj.label : undefined);
  if (!labelRes.ok) return labelRes;

  const presetRaw = Object.hasOwn(obj, "presetId") ? obj.presetId : undefined;
  if (
    typeof presetRaw !== "string" ||
    (presetRaw !== "custom" && !VALID_PRESET_ID_SET.has(presetRaw))
  ) {
    return { ok: false, error: "レンズ見本識別子が不正です。" };
  }

  const autoCropRaw = Object.hasOwn(obj, "autoCrop") ? obj.autoCrop : undefined;
  if (typeof autoCropRaw !== "boolean") {
    return { ok: false, error: "自動安全クロップは真偽値である必要があります。" };
  }

  const nums = Object.create(null) as Record<LensOpticalNumericKey, number>;
  for (const key of LENS_OPTICAL_NUMERIC_KEYS) {
    if (!Object.hasOwn(obj, key)) {
      return {
        ok: false,
        error: `光学設定に必要な項目「${LENS_OPTICAL_PARAM_SPECS[key].label}」が不足しています。`,
      };
    }
    const res = validateOpticalNumericParam(key, obj[key]);
    if (!res.ok) return res;
    nums[key] = res.value;
  }

  return {
    ok: true,
    value: {
      label: labelRes.value,
      presetId: presetRaw as LensOpticalPresetId | "custom",
      k1: nums.k1,
      k2: nums.k2,
      k3: nums.k3,
      p1: nums.p1,
      p2: nums.p2,
      principalOffsetXPct: nums.principalOffsetXPct,
      principalOffsetYPct: nums.principalOffsetYPct,
      anamorphicDesqueeze: nums.anamorphicDesqueeze,
      redScalePct: nums.redScalePct,
      blueScalePct: nums.blueScalePct,
      vignetteAmountPct: nums.vignetteAmountPct,
      vignetteMidpointPct: nums.vignetteMidpointPct,
      vignetteRoundnessPct: nums.vignetteRoundnessPct,
      autoCrop: autoCropRaw,
    },
  };
}

/**
 * Forward Brown-Conrady distortion model in normalized image coordinates.
 * r^2 = x^2 + y^2
 * radial = 1 + k1*r^2 + k2*r^4 + k3*r^6
 * x_d = x*radial + 2*p1*x*y + p2*(r^2 + 2*x^2)
 * y_d = y*radial + p1*(r^2 + 2*y^2) + 2*p2*x*y
 */
export function distortNormalizedPoint(
  x: number,
  y: number,
  config: Pick<
    LensOpticalCalibConfig,
    "k1" | "k2" | "k3" | "p1" | "p2" | "principalOffsetXPct" | "principalOffsetYPct"
  >,
): NormalizedPoint {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return { x: 0, y: 0 };
  }
  const cx = clampFiniteNumber(config.principalOffsetXPct, -20, 20) / 100;
  const cy = clampFiniteNumber(config.principalOffsetYPct, -20, 20) / 100;
  const k1 = clampFiniteNumber(config.k1, -0.8, 0.8);
  const k2 = clampFiniteNumber(config.k2, -0.5, 0.5);
  const k3 = clampFiniteNumber(config.k3, -0.3, 0.3);
  const p1 = clampFiniteNumber(config.p1, -0.15, 0.15);
  const p2 = clampFiniteNumber(config.p2, -0.15, 0.15);

  const u = x - cx;
  const v = y - cy;
  const r2 = u * u + v * v;
  const r4 = r2 * r2;
  const r6 = r4 * r2;
  const radial = 1 + k1 * r2 + k2 * r4 + k3 * r6;

  const ud = u * radial + 2 * p1 * u * v + p2 * (r2 + 2 * u * u);
  const vd = v * radial + p1 * (r2 + 2 * v * v) + 2 * p2 * u * v;

  const rx = ud + cx;
  const ry = vd + cy;
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) {
    return {
      x: clampFiniteNumber(x, -COORD_CLAMP, COORD_CLAMP),
      y: clampFiniteNumber(y, -COORD_CLAMP, COORD_CLAMP),
    };
  }
  return {
    x: clampFiniteNumber(rx, -COORD_CLAMP, COORD_CLAMP),
    y: clampFiniteNumber(ry, -COORD_CLAMP, COORD_CLAMP),
  };
}

/**
 * Exact damped-Jacobian Newton-Raphson (Levenberg-Marquardt) inverse mapping.
 * Guaranteed finite and clamped even at singular/extreme radial distortion.
 */
export function undistortNormalizedPointDetailed(
  xd: number,
  yd: number,
  config: Pick<
    LensOpticalCalibConfig,
    "k1" | "k2" | "k3" | "p1" | "p2" | "principalOffsetXPct" | "principalOffsetYPct"
  >,
  maxIterations = 36,
  tolerance = 1e-10,
): UndistortResult {
  if (!Number.isFinite(xd) || !Number.isFinite(yd)) {
    return { x: 0, y: 0, converged: false, iterations: 0, residual: 0 };
  }
  const cx = clampFiniteNumber(config.principalOffsetXPct, -20, 20) / 100;
  const cy = clampFiniteNumber(config.principalOffsetYPct, -20, 20) / 100;
  const k1 = clampFiniteNumber(config.k1, -0.8, 0.8);
  const k2 = clampFiniteNumber(config.k2, -0.5, 0.5);
  const k3 = clampFiniteNumber(config.k3, -0.3, 0.3);
  const p1 = clampFiniteNumber(config.p1, -0.15, 0.15);
  const p2 = clampFiniteNumber(config.p2, -0.15, 0.15);

  if (k1 === 0 && k2 === 0 && k3 === 0 && p1 === 0 && p2 === 0) {
    return {
      x: clampFiniteNumber(xd, -COORD_CLAMP, COORD_CLAMP),
      y: clampFiniteNumber(yd, -COORD_CLAMP, COORD_CLAMP),
      converged: true,
      iterations: 0,
      residual: 0,
    };
  }

  const tu = xd - cx;
  const tv = yd - cy;
  const rd2 = tu * tu + tv * tv;
  const guessScale = 1 / Math.max(0.35, 1 + k1 * rd2 + k2 * rd2 * rd2);
  const clampedScale = Number.isFinite(guessScale) ? Math.min(2.2, Math.max(0.4, guessScale)) : 1;
  let u = tu * clampedScale;
  let v = tv * clampedScale;
  let lambda = 1e-6;
  let bestU = u;
  let bestV = v;
  let bestErr = Number.POSITIVE_INFINITY;
  let iter = 0;

  for (let i = 1; i <= maxIterations; i += 1) {
    iter = i;
    const r2 = u * u + v * v;
    const r4 = r2 * r2;
    const r6 = r4 * r2;
    const radial = 1 + k1 * r2 + k2 * r4 + k3 * r6;

    const fu = u * radial + 2 * p1 * u * v + p2 * (r2 + 2 * u * u) - tu;
    const fv = v * radial + p1 * (r2 + 2 * v * v) + 2 * p2 * u * v - tv;
    const err = Math.hypot(fu, fv);

    if (!Number.isFinite(err)) break;
    if (err < bestErr) {
      bestErr = err;
      bestU = u;
      bestV = v;
    }
    if (err <= tolerance) {
      return {
        x: clampFiniteNumber(u + cx, -COORD_CLAMP, COORD_CLAMP),
        y: clampFiniteNumber(v + cy, -COORD_CLAMP, COORD_CLAMP),
        converged: true,
        iterations: i,
        residual: normalizeZero(err),
      };
    }

    const drFactor = 2 * (k1 + 2 * k2 * r2 + 3 * k3 * r4);
    const j00 = radial + u * u * drFactor + 2 * p1 * v + 6 * p2 * u;
    const j01 = u * v * drFactor + 2 * p1 * u + 2 * p2 * v;
    const j10 = u * v * drFactor + 2 * p1 * u + 2 * p2 * v;
    const j11 = radial + v * v * drFactor + 6 * p1 * v + 2 * p2 * u;

    // Normal equations with Levenberg-Marquardt damping: (J^T J + lambda I) d = -J^T f
    const a00 = j00 * j00 + j10 * j10 + lambda;
    const a01 = j00 * j01 + j10 * j11;
    const a11 = j01 * j01 + j11 * j11 + lambda;
    const b0 = -(j00 * fu + j10 * fv);
    const b1 = -(j01 * fu + j11 * fv);
    const det = a00 * a11 - a01 * a01;

    if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
      lambda = Math.min(lambda * 10, 1e6);
      continue;
    }

    let du = (a11 * b0 - a01 * b1) / det;
    let dv = (a00 * b1 - a01 * b0) / det;
    const stepLen = Math.hypot(du, dv);
    if (!Number.isFinite(stepLen)) {
      lambda = Math.min(lambda * 10, 1e6);
      continue;
    }
    if (stepLen > 0.75) {
      const s = 0.75 / stepLen;
      du *= s;
      dv *= s;
    }

    const nu = clampFiniteNumber(u + du, -COORD_CLAMP, COORD_CLAMP);
    const nv = clampFiniteNumber(v + dv, -COORD_CLAMP, COORD_CLAMP);
    const nr2 = nu * nu + nv * nv;
    const nr4 = nr2 * nr2;
    const nr6 = nr4 * nr2;
    const nRad = 1 + k1 * nr2 + k2 * nr4 + k3 * nr6;
    const nfu = nu * nRad + 2 * p1 * nu * nv + p2 * (nr2 + 2 * nu * nu) - tu;
    const nfv = nv * nRad + p1 * (nr2 + 2 * nv * nv) + 2 * p2 * nu * nv - tv;
    const nErr = Math.hypot(nfu, nfv);

    if (Number.isFinite(nErr) && nErr < err) {
      u = nu;
      v = nv;
      lambda = Math.max(lambda * 0.2, 1e-12);
      if (nErr < bestErr) {
        bestErr = nErr;
        bestU = u;
        bestV = v;
      }
      if (nErr <= tolerance) {
        return {
          x: clampFiniteNumber(u + cx, -COORD_CLAMP, COORD_CLAMP),
          y: clampFiniteNumber(v + cy, -COORD_CLAMP, COORD_CLAMP),
          converged: true,
          iterations: i,
          residual: normalizeZero(nErr),
        };
      }
    } else {
      lambda = Math.min(lambda * 10, 1e6);
    }
  }

  return {
    x: clampFiniteNumber(bestU + cx, -COORD_CLAMP, COORD_CLAMP),
    y: clampFiniteNumber(bestV + cy, -COORD_CLAMP, COORD_CLAMP),
    converged: Number.isFinite(bestErr) && bestErr < 1e-6,
    iterations: iter,
    residual: Number.isFinite(bestErr) ? normalizeZero(bestErr) : 0,
  };
}

export function undistortNormalizedPoint(
  xd: number,
  yd: number,
  config: Pick<
    LensOpticalCalibConfig,
    "k1" | "k2" | "k3" | "p1" | "p2" | "principalOffsetXPct" | "principalOffsetYPct"
  >,
): NormalizedPoint {
  const res = undistortNormalizedPointDetailed(xd, yd, config);
  return { x: res.x, y: res.y };
}

/**
 * Vignette linear gain at normalized position (nx, ny) in [-1, 1] x [-1, 1].
 * Center (0, 0) always returns exactly 1.000.
 */
export function computeVignetteGain(
  nx: number,
  ny: number,
  config: Pick<
    LensOpticalCalibConfig,
    "vignetteAmountPct" | "vignetteMidpointPct" | "vignetteRoundnessPct"
  >,
  aspectRatio = 16 / 9,
): number {
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return 1;
  const ax = clampFiniteNumber(nx, -1.5, 1.5);
  const ay = clampFiniteNumber(ny, -1.5, 1.5);
  if (ax === 0 && ay === 0) return 1;

  const amount = clampFiniteNumber(config.vignetteAmountPct, -100, 100);
  if (amount === 0) return 1;

  const mid = clampFiniteNumber(config.vignetteMidpointPct, 0, 100) / 100;
  const roundMix = (clampFiniteNumber(config.vignetteRoundnessPct, -100, 100) + 100) / 200;
  const aspect = Number.isFinite(aspectRatio) && aspectRatio > 0.1 ? aspectRatio : 16 / 9;

  const rCircle = Math.hypot(ax * aspect, ay) / Math.hypot(aspect, 1);
  const rRect = Math.max(Math.abs(ax), Math.abs(ay));
  const r = clampFiniteNumber((1 - roundMix) * rRect + roundMix * rCircle, 0, 1.5);
  if (r <= 0) return 1;

  const exponent = 1.0 + mid * 3.0;
  const curve = Math.min(1, r) ** exponent;
  const ev = (amount / 100) * 2.0 * curve;
  const gain = 2 ** ev;
  return Number.isFinite(gain) ? normalizeZero(gain) : 1;
}

export function computeChromaticShiftMetrics(
  canvasWidth: number,
  canvasHeight: number,
  config: Pick<LensOpticalCalibConfig, "redScalePct" | "blueScalePct">,
): {
  readonly redCornerShiftPx: number;
  readonly blueCornerShiftPx: number;
  readonly cornerFringePx: number;
} {
  const w = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 1920;
  const h = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 1080;
  const halfDiag = 0.5 * Math.hypot(w, h);
  const red = normalizeZero((clampFiniteNumber(config.redScalePct, -3, 3) / 100) * halfDiag);
  const blue = normalizeZero((clampFiniteNumber(config.blueScalePct, -3, 3) / 100) * halfDiag);
  const fringe = normalizeZero(Math.max(Math.abs(red), Math.abs(blue), Math.abs(red - blue)));
  return {
    redCornerShiftPx: red,
    blueCornerShiftPx: blue,
    cornerFringePx: fringe,
  };
}

/**
 * Computes minimum safe inscribed zoom >= 1.0 such that all perimeter samples
 * of the cropped rectangle stay within [-1, 1] x [-1, 1] under both forward and
 * inverse optical mapping (guaranteeing zero black borders for both barrel & pincushion).
 */
export function computeAutoCropZoom(config: LensOpticalCalibConfig): number {
  if (hasZeroOpticalDistortion(config)) {
    return 1.0;
  }

  const samplesPerEdge = 12;
  const edgePoints: NormalizedPoint[] = [];
  for (let i = 0; i <= samplesPerEdge; i += 1) {
    const t = -1 + (2 * i) / samplesPerEdge;
    edgePoints.push({ x: t, y: -1 });
    edgePoints.push({ x: t, y: 1 });
    if (i > 0 && i < samplesPerEdge) {
      edgePoints.push({ x: -1, y: t });
      edgePoints.push({ x: 1, y: t });
    }
  }

  // Barrel distortion (negative radial shift pulls source frame inward toward center):
  // compute magnification required to crop out empty curved borders on all 4 edges.
  let barrelZoom = 1.0;
  for (const p of edgePoints) {
    const d = distortNormalizedPoint(p.x, p.y, config);
    if (Math.abs(p.x) >= 0.999) {
      const magX = Math.max(0.2, Math.abs(d.x));
      if (magX < 1.0) {
        barrelZoom = Math.max(barrelZoom, 1.0 / magX);
      }
    }
    if (Math.abs(p.y) >= 0.999) {
      const magY = Math.max(0.2, Math.abs(d.y));
      if (magY < 1.0) {
        barrelZoom = Math.max(barrelZoom, 1.0 / magY);
      }
    }
  }

  const fitsAtZoom = (zoom: number): boolean => {
    const invZ = 1 / zoom;
    for (const p of edgePoints) {
      const px = p.x * invZ;
      const py = p.y * invZ;
      const fwd = distortNormalizedPoint(px, py, config);
      if (Math.abs(fwd.x) > 1.0 + 1e-4 || Math.abs(fwd.y) > 1.0 + 1e-4) return false;
      const inv = undistortNormalizedPointDetailed(px, py, config);
      if (inv.converged && (Math.abs(inv.x) > 1.0 + 1e-4 || Math.abs(inv.y) > 1.0 + 1e-4)) {
        return false;
      }
    }
    return true;
  };

  let lo = Math.min(4.0, barrelZoom);
  if (fitsAtZoom(lo)) {
    return Math.max(1.0, Math.round(lo * 1000) / 1000);
  }

  let hi = Math.max(lo * 1.25, 2.0);
  while (hi < 8.0 && !fitsAtZoom(hi)) {
    hi *= 1.5;
  }
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) * 0.5;
    if (fitsAtZoom(mid)) hi = mid;
    else lo = mid;
  }
  return Number.isFinite(hi) ? Math.max(1.0, Math.round(hi * 1000) / 1000) : 1.0;
}

export function computeEffectiveAspectRatio(
  canvasWidth: number,
  canvasHeight: number,
  anamorphicDesqueeze: number,
): number {
  const w = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 1920;
  const h = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 1080;
  const sq = clampFiniteNumber(anamorphicDesqueeze, 1.0, 2.0);
  return normalizeZero((w / h) * sq);
}

export function computeLensOpticalMetrics(
  config: LensOpticalCalibConfig,
  canvasWidth = 1920,
  canvasHeight = 1080,
): LensOpticalMetrics {
  const w = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 1920;
  const h = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 1080;
  const aspect = w / h;

  const testPoints: NormalizedPoint[] = [
    { x: -1, y: -1 },
    { x: 1, y: -1 },
    { x: -1, y: 1 },
    { x: 1, y: 1 },
    { x: 0, y: -1 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
    { x: 1, y: 0 },
    { x: 0.5, y: 0.25 },
  ];

  let maxEdgeDistortionPct = 0;
  let maxInverseResidual = 0;
  let allConverged = true;

  for (const pt of testPoints) {
    const fwd = distortNormalizedPoint(pt.x, pt.y, config);
    const disp = Math.hypot(fwd.x - pt.x, fwd.y - pt.y);
    const refLen = Math.max(1, Math.hypot(pt.x, pt.y));
    const pct = (disp / refLen) * 100;
    if (Number.isFinite(pct) && pct > maxEdgeDistortionPct) {
      maxEdgeDistortionPct = pct;
    }
    const back = undistortNormalizedPointDetailed(fwd.x, fwd.y, config);
    const roundtripErr = Math.hypot(back.x - pt.x, back.y - pt.y);
    if (!back.converged) allConverged = false;
    if (Number.isFinite(roundtripErr) && roundtripErr > maxInverseResidual) {
      maxInverseResidual = roundtripErr;
    }
  }

  const autoCropZoom = computeAutoCropZoom(config);
  const ca = computeChromaticShiftMetrics(w, h, config);
  const centerGain = computeVignetteGain(0, 0, config, aspect);
  const cornerGain = computeVignetteGain(1, 1, config, aspect);
  const cornerEvGain = normalizeZero(
    (clampFiniteNumber(config.vignetteAmountPct, -100, 100) / 100) * 2.0,
  );
  const effectiveAspectRatio = computeEffectiveAspectRatio(w, h, config.anamorphicDesqueeze);

  return {
    maxEdgeDistortionPct: normalizeZero(maxEdgeDistortionPct),
    autoCropZoom,
    effectiveCropZoom: config.autoCrop ? autoCropZoom : 1.0,
    cornerFringePx: ca.cornerFringePx,
    redCornerShiftPx: ca.redCornerShiftPx,
    blueCornerShiftPx: ca.blueCornerShiftPx,
    cornerEvGain,
    centerGain,
    cornerGain,
    effectiveAspectRatio,
    maxInverseResidual: normalizeZero(maxInverseResidual),
    allConverged,
  };
}

// ---------------------------------------------------------------------------
// Realtime SVG geometry helpers (used by both live UI and SVG file export)
// ---------------------------------------------------------------------------

export interface DistortionGridGeometry {
  readonly viewW: number;
  readonly viewH: number;
  readonly baseLines: readonly string[];
  readonly correctedLines: readonly string[];
  readonly cropRect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export function buildDistortionGridGeometry(
  config: LensOpticalCalibConfig,
  viewW = 236,
  viewH = 132,
): DistortionGridGeometry {
  const safeW = Number.isFinite(viewW) && viewW > 20 ? viewW : 236;
  const safeH = Number.isFinite(viewH) && viewH > 20 ? viewH : 132;
  const padX = 24;
  const padY = 16;
  const innerW = safeW - padX * 2;
  const innerH = safeH - padY * 2;
  const toSvg = (nx: number, ny: number): string => {
    const sx = padX + (nx + 1) * 0.5 * innerW;
    const sy = padY + (ny + 1) * 0.5 * innerH;
    return `${sx.toFixed(1)},${sy.toFixed(1)}`;
  };

  const gridCount = 4; // -1, -0.5, 0, 0.5, 1
  const segs = 12;
  const baseLines: string[] = [];
  const correctedLines: string[] = [];

  for (let i = 0; i <= gridCount; i += 1) {
    const coord = -1 + (2 * i) / gridCount;
    // Vertical line
    baseLines.push(`M ${toSvg(coord, -1)} L ${toSvg(coord, 1)}`);
    const vPts: string[] = [];
    for (let s = 0; s <= segs; s += 1) {
      const y = -1 + (2 * s) / segs;
      const d = distortNormalizedPoint(coord, y, config);
      const sx = clampFiniteNumber(padX + (d.x + 1) * 0.5 * innerW, 2, safeW - 2);
      const sy = clampFiniteNumber(padY + (d.y + 1) * 0.5 * innerH, 2, safeH - 2);
      vPts.push(`${s === 0 ? "M" : "L"} ${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    correctedLines.push(vPts.join(" "));

    // Horizontal line
    baseLines.push(`M ${toSvg(-1, coord)} L ${toSvg(1, coord)}`);
    const hPts: string[] = [];
    for (let s = 0; s <= segs; s += 1) {
      const x = -1 + (2 * s) / segs;
      const d = distortNormalizedPoint(x, coord, config);
      const sx = clampFiniteNumber(padX + (d.x + 1) * 0.5 * innerW, 2, safeW - 2);
      const sy = clampFiniteNumber(padY + (d.y + 1) * 0.5 * innerH, 2, safeH - 2);
      hPts.push(`${s === 0 ? "M" : "L"} ${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    correctedLines.push(hPts.join(" "));
  }

  const zoom = config.autoCrop ? computeAutoCropZoom(config) : 1.0;
  const cw = innerW / zoom;
  const ch = innerH / zoom;
  return {
    viewW: safeW,
    viewH: safeH,
    baseLines,
    correctedLines,
    cropRect: {
      x: Number((padX + (innerW - cw) * 0.5).toFixed(1)),
      y: Number((padY + (innerH - ch) * 0.5).toFixed(1)),
      width: Number(cw.toFixed(1)),
      height: Number(ch.toFixed(1)),
    },
  };
}

export interface VignetteCurvePoint {
  readonly r: number;
  readonly ev: number;
  readonly x: number;
  readonly y: number;
}

export function buildVignetteCurvePoints(
  config: LensOpticalCalibConfig,
  aspectRatio = 16 / 9,
  viewW = 236,
  viewH = 84,
): readonly VignetteCurvePoint[] {
  const safeW = Number.isFinite(viewW) && viewW > 20 ? viewW : 236;
  const safeH = Number.isFinite(viewH) && viewH > 20 ? viewH : 84;
  const padX = 16;
  const padY = 12;
  const innerW = safeW - padX * 2;
  const innerH = safeH - padY * 2;
  const steps = 20;
  const points: VignetteCurvePoint[] = [];

  for (let i = 0; i <= steps; i += 1) {
    const r = i / steps;
    const gain = computeVignetteGain(r, r, config, aspectRatio);
    const ev = gain > 0 ? Math.log2(gain) : 0;
    const x = padX + r * innerW;
    // Map EV [-2, +2] to [bottom, top], EV=0 at exact center line
    const y = padY + ((2 - clampFiniteNumber(ev, -2, 2)) / 4) * innerH;
    points.push({
      r: normalizeZero(r),
      ev: normalizeZero(ev),
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
    });
  }
  return points;
}

// ---------------------------------------------------------------------------
// Strict recursive-descent JSON scanner (zero prototype pollution / overflow)
// ---------------------------------------------------------------------------

interface ScannerState {
  readonly src: string;
  pos: number;
  nodes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantined: boolean;
  readonly allowPollutionKeys: boolean;
}

function skipWs(s: ScannerState): void {
  while (s.pos < s.src.length) {
    const ch = s.src.charCodeAt(s.pos);
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      s.pos += 1;
    } else {
      break;
    }
  }
}

function readHex4(s: ScannerState): number | null {
  if (s.pos + 4 > s.src.length) return null;
  let val = 0;
  for (let i = 0; i < 4; i += 1) {
    const code = s.src.charCodeAt(s.pos + i);
    let digit: number;
    if (code >= 0x30 && code <= 0x39) digit = code - 0x30;
    else if (code >= 0x41 && code <= 0x46) digit = code - 0x37;
    else if (code >= 0x61 && code <= 0x66) digit = code - 0x57;
    else return null;
    val = (val << 4) | digit;
  }
  s.pos += 4;
  return val;
}

function parseJsonString(s: ScannerState, isKey: boolean): ValidationResult<string> {
  if (s.src.charCodeAt(s.pos) !== 0x22) {
    return { ok: false, error: "文字列の開始引用符がありません。" };
  }
  s.pos += 1;
  let out = "";
  while (s.pos < s.src.length) {
    const ch = s.src.charCodeAt(s.pos);
    if (ch === 0x22) {
      s.pos += 1;
      if (isKey) {
        if (hasControlOrLoneSurrogate(out)) {
          return { ok: false, error: "キー名に制御文字または孤立サロゲートは使用できません。" };
        }
      }
      return { ok: true, value: out };
    }
    if (ch <= 0x1f || (ch >= 0x7f && ch <= 0x9f) || ch === 0xfeff) {
      return { ok: false, error: "JSON 文字列内に禁止制御文字が含まれています。" };
    }
    if (ch === 0x5c) {
      s.pos += 1;
      if (s.pos >= s.src.length) {
        return { ok: false, error: "JSON エスケープが途中で終了しています。" };
      }
      const esc = s.src.charCodeAt(s.pos);
      s.pos += 1;
      if (esc === 0x22) out += '"';
      else if (esc === 0x5c) out += "\\";
      else if (esc === 0x2f) out += "/";
      else if (esc === 0x62) {
        if (isKey) return { ok: false, error: "キー名に短縮制御エスケープは使用できません。" };
        out += "\b";
      } else if (esc === 0x66) {
        if (isKey) return { ok: false, error: "キー名に短縮制御エスケープは使用できません。" };
        out += "\f";
      } else if (esc === 0x6e) {
        if (isKey) return { ok: false, error: "キー名に短縮制御エスケープは使用できません。" };
        out += "\n";
      } else if (esc === 0x72) {
        if (isKey) return { ok: false, error: "キー名に短縮制御エスケープは使用できません。" };
        out += "\r";
      } else if (esc === 0x74) {
        if (isKey) return { ok: false, error: "キー名に短縮制御エスケープは使用できません。" };
        out += "\t";
      } else if (esc === 0x75) {
        const hi = readHex4(s);
        if (hi === null) return { ok: false, error: "不正な Unicode エスケープです。" };
        if (hi <= 0x1f || (hi >= 0x7f && hi <= 0x9f) || hi === 0xfeff) {
          if (isKey) return { ok: false, error: "キー名に制御文字エスケープは使用できません。" };
        }
        if (hi >= 0xd800 && hi <= 0xdbff) {
          if (s.src.charCodeAt(s.pos) !== 0x5c || s.src.charCodeAt(s.pos + 1) !== 0x75) {
            return { ok: false, error: "孤立上位サロゲートは許可されていません。" };
          }
          s.pos += 2;
          const lo = readHex4(s);
          if (lo === null || lo < 0xdc00 || lo > 0xdfff) {
            return { ok: false, error: "不正なサロゲートペアです。" };
          }
          out += String.fromCharCode(hi, lo);
        } else if (hi >= 0xdc00 && hi <= 0xdfff) {
          return { ok: false, error: "孤立下位サロゲートは許可されていません。" };
        } else {
          out += String.fromCharCode(hi);
        }
      } else {
        return { ok: false, error: "未知の JSON エスケープ文字です。" };
      }
      continue;
    }
    if (ch >= 0xd800 && ch <= 0xdbff) {
      const next = s.pos + 1 < s.src.length ? s.src.charCodeAt(s.pos + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s.src[s.pos] + s.src[s.pos + 1];
        s.pos += 2;
        continue;
      }
      return { ok: false, error: "孤立上位サロゲートは許可されていません。" };
    }
    if (ch >= 0xdc00 && ch <= 0xdfff) {
      return { ok: false, error: "孤立下位サロゲートは許可されていません。" };
    }
    out += s.src[s.pos];
    s.pos += 1;
  }
  return { ok: false, error: "文字列が閉じられていません。" };
}

function parseJsonNumber(s: ScannerState): ValidationResult<number> {
  const start = s.pos;
  if (s.src.charCodeAt(s.pos) === 0x2d) s.pos += 1;
  if (s.pos >= s.src.length) return { ok: false, error: "数値が途中で終了しています。" };
  if (s.src.charCodeAt(s.pos) === 0x30) {
    s.pos += 1;
  } else if (s.src.charCodeAt(s.pos) >= 0x31 && s.src.charCodeAt(s.pos) <= 0x39) {
    while (
      s.pos < s.src.length &&
      s.src.charCodeAt(s.pos) >= 0x30 &&
      s.src.charCodeAt(s.pos) <= 0x39
    ) {
      s.pos += 1;
    }
  } else {
    return { ok: false, error: "不正な数値形式です。" };
  }
  if (s.src.charCodeAt(s.pos) === 0x2e) {
    s.pos += 1;
    const fStart = s.pos;
    while (
      s.pos < s.src.length &&
      s.src.charCodeAt(s.pos) >= 0x30 &&
      s.src.charCodeAt(s.pos) <= 0x39
    ) {
      s.pos += 1;
    }
    if (s.pos === fStart) return { ok: false, error: "小数部の桁がありません。" };
  }
  if (s.src.charCodeAt(s.pos) === 0x65 || s.src.charCodeAt(s.pos) === 0x45) {
    s.pos += 1;
    if (s.src.charCodeAt(s.pos) === 0x2b || s.src.charCodeAt(s.pos) === 0x2d) s.pos += 1;
    const eStart = s.pos;
    while (
      s.pos < s.src.length &&
      s.src.charCodeAt(s.pos) >= 0x30 &&
      s.src.charCodeAt(s.pos) <= 0x39
    ) {
      s.pos += 1;
    }
    if (s.pos === eStart) return { ok: false, error: "指数部の桁がありません。" };
  }
  const token = s.src.slice(start, s.pos);
  const num = Number(token);
  if (!Number.isFinite(num)) {
    return { ok: false, error: "オーバーフロー数値（非有限値）は拒否されました。" };
  }
  return { ok: true, value: normalizeZero(num) };
}

function parseJsonValue(s: ScannerState, depth: number): ValidationResult<unknown> {
  s.nodes += 1;
  if (s.nodes > s.maxNodes) {
    return { ok: false, error: `JSON の要素数が上限（${s.maxNodes}）を超えています。` };
  }
  skipWs(s);
  if (s.pos >= s.src.length) return { ok: false, error: "JSON が途中で終了しています。" };
  const ch = s.src.charCodeAt(s.pos);

  if (ch === 0x7b) {
    const nextDepth = depth + 1;
    if (nextDepth > s.maxDepth) {
      return { ok: false, error: `JSON の入れ子深さが上限（${s.maxDepth}）を超えています。` };
    }
    s.pos += 1;
    skipWs(s);
    const obj = Object.create(null) as Record<string, unknown>;
    const seenKeys = new Set<string>();
    if (s.src.charCodeAt(s.pos) === 0x7d) {
      s.pos += 1;
      return { ok: true, value: obj };
    }
    while (true) {
      skipWs(s);
      const keyRes = parseJsonString(s, true);
      if (!keyRes.ok) return keyRes;
      const key = keyRes.value;
      if (!s.allowPollutionKeys && isForbiddenOpticalKey(key)) {
        return { ok: false, error: `禁止キー「${key}」は読み込めません。` };
      }
      if (s.rejectQuarantined && key === "__quarantined") {
        return {
          ok: false,
          error: "隔離マーカーキー（__quarantined）を含む JSON は読み込めません。",
        };
      }
      if (seenKeys.has(key)) {
        return { ok: false, error: `重複キー「${key}」が検出されました。` };
      }
      seenKeys.add(key);
      skipWs(s);
      if (s.src.charCodeAt(s.pos) !== 0x3a) {
        return { ok: false, error: "キーの後にコロンがありません。" };
      }
      s.pos += 1;
      const valRes = parseJsonValue(s, nextDepth);
      if (!valRes.ok) return valRes;
      Object.defineProperty(obj, key, {
        value: valRes.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipWs(s);
      const next = s.src.charCodeAt(s.pos);
      if (next === 0x2c) {
        s.pos += 1;
        continue;
      }
      if (next === 0x7d) {
        s.pos += 1;
        return { ok: true, value: obj };
      }
      return { ok: false, error: "オブジェクトの区切りまたは閉じ括弧が不正です。" };
    }
  }

  if (ch === 0x5b) {
    const nextDepth = depth + 1;
    if (nextDepth > s.maxDepth) {
      return { ok: false, error: `JSON の入れ子深さが上限（${s.maxDepth}）を超えています。` };
    }
    s.pos += 1;
    skipWs(s);
    const arr: unknown[] = [];
    if (s.src.charCodeAt(s.pos) === 0x5d) {
      s.pos += 1;
      return { ok: true, value: arr };
    }
    while (true) {
      const valRes = parseJsonValue(s, nextDepth);
      if (!valRes.ok) return valRes;
      arr.push(valRes.value);
      skipWs(s);
      const next = s.src.charCodeAt(s.pos);
      if (next === 0x2c) {
        s.pos += 1;
        continue;
      }
      if (next === 0x5d) {
        s.pos += 1;
        return { ok: true, value: arr };
      }
      return { ok: false, error: "配列の区切りまたは閉じ括弧が不正です。" };
    }
  }

  if (ch === 0x22) return parseJsonString(s, false);
  if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) return parseJsonNumber(s);
  if (s.src.startsWith("true", s.pos)) {
    s.pos += 4;
    return { ok: true, value: true };
  }
  if (s.src.startsWith("false", s.pos)) {
    s.pos += 5;
    return { ok: true, value: false };
  }
  if (s.src.startsWith("null", s.pos)) {
    s.pos += 4;
    return { ok: true, value: null };
  }
  return { ok: false, error: "JSON 構文が不正です。" };
}

export function scanStrictLensCalibJson(
  rawText: unknown,
  options: StrictJsonOptions,
): ValidationResult<unknown> {
  if (typeof rawText !== "string") {
    return { ok: false, error: "読込データが文字列ではありません。" };
  }
  if (rawText.length === 0) {
    return { ok: false, error: "空のファイルは読み込めません。" };
  }
  // Check UTF-8 byte boundary BEFORE stripping BOM
  const totalBytes = utf8ByteLength(rawText);
  if (totalBytes > options.maxBytes) {
    return {
      ok: false,
      error: `データサイズが上限（${options.maxBytes.toLocaleString()} B）を超えています（${totalBytes.toLocaleString()} B）。`,
    };
  }
  const withoutBom = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  if (withoutBom.trim().length === 0) {
    return { ok: false, error: "中身のないデータ（BOM のみまたは空白のみ）は読み込めません。" };
  }

  const state: ScannerState = {
    src: withoutBom,
    pos: 0,
    nodes: 0,
    maxNodes: options.maxNodes,
    maxDepth: options.maxDepth,
    rejectQuarantined: options.rejectQuarantined ?? true,
    allowPollutionKeys: options.allowPollutionKeys ?? false,
  };
  const valRes = parseJsonValue(state, 0);
  if (!valRes.ok) return valRes;
  skipWs(state);
  if (state.pos !== state.src.length) {
    return { ok: false, error: "JSON の末尾に余分なデータがあります。" };
  }
  return valRes;
}

export function parseAndValidateOpticalPackJson(
  rawText: unknown,
): ValidationResult<LensOpticalPackPayload> {
  const scanRes = scanStrictLensCalibJson(rawText, {
    maxBytes: LENS_OPTICAL_MAX_PACK_BYTES,
    maxNodes: LENS_OPTICAL_MAX_PACK_NODES,
    maxDepth: LENS_OPTICAL_MAX_PACK_DEPTH,
    rejectQuarantined: true,
    allowPollutionKeys: false,
  });
  if (!scanRes.ok) return scanRes;

  const val = scanRes.value;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    return { ok: false, error: "プロファイルパックのルートがオブジェクトではありません。" };
  }
  const obj = val as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知のトップレベル項目「${key}」が含まれています。` };
    }
  }
  if (obj.schema !== LENS_OPTICAL_CALIB_PACK_SCHEMA) {
    return { ok: false, error: "未対応の光学プロファイル形式です。" };
  }
  if (typeof obj.exportedAtIso !== "string" || hasControlOrLoneSurrogate(obj.exportedAtIso)) {
    return { ok: false, error: "書き出し日時が不正です。" };
  }
  const cw = obj.canvasWidth;
  const ch = obj.canvasHeight;
  if (typeof cw !== "number" || !Number.isFinite(cw) || cw < 16 || cw > 32768) {
    return { ok: false, error: "キャンバス幅が範囲外です。" };
  }
  if (typeof ch !== "number" || !Number.isFinite(ch) || ch < 16 || ch > 32768) {
    return { ok: false, error: "キャンバス高さが範囲外です。" };
  }
  const cfgRes = validateLensOpticalConfig(obj.config);
  if (!cfgRes.ok) return cfgRes;

  return {
    ok: true,
    value: {
      schema: LENS_OPTICAL_CALIB_PACK_SCHEMA,
      exportedAtIso: obj.exportedAtIso,
      canvasWidth: Math.round(cw),
      canvasHeight: Math.round(ch),
      config: cfgRes.value,
    },
  };
}

// ---------------------------------------------------------------------------
// 4-format safe exports (JSON / CSV / Markdown / SVG)
// ---------------------------------------------------------------------------

/**
 * Single-pass path redaction preserving leading https?:// URLs and trailing tokens like v1.0 or 1/2.
 */
const SINGLE_PASS_PATH_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/(?:localhost)?\/[^\s"'<>]+|\/(?:Users|home)\/[^\s"'<>]+|[A-Za-z]:[\\/][^\s"'<>]+)/gi;

export function redactLocalPaths(input: string): string {
  return input.replace(SINGLE_PASS_PATH_RE, (_full, urlGroup: string | undefined) => {
    if (urlGroup) return urlGroup;
    return "[ローカルパス除去]";
  });
}

function isCsvLeadingInvisibleCode(code: number): boolean {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  return (
    code <= 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x2000 && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function stripCsvLeadingInvisible(input: string): string {
  let i = 0;
  while (i < input.length && isCsvLeadingInvisibleCode(input.charCodeAt(i))) {
    i += 1;
  }
  return input.slice(i);
}

const PURE_NEGATIVE_NUMBER_RE = /^-(?:\d+\.?\d*|\.\d+)$/;

export function sanitizeCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  const base = raw === null || raw === undefined ? "" : String(raw);
  const redacted = redactLocalPaths(stripControlAndLoneSurrogates(base.replaceAll("\uFEFF", "")));
  // Preserve pure negative numbers without formula-prefix apostrophe
  if (PURE_NEGATIVE_NUMBER_RE.test(redacted)) {
    return redacted;
  }
  // Check leading char directly (without skipping \t, \r, \n!)
  const rawFirst = raw === null || raw === undefined ? "" : String(raw).replaceAll("\uFEFF", "");
  const withoutInvisible = stripCsvLeadingInvisible(rawFirst);
  const needsFormulaGuard =
    rawFirst.startsWith("=") ||
    rawFirst.startsWith("+") ||
    rawFirst.startsWith("-") ||
    rawFirst.startsWith("@") ||
    rawFirst.startsWith("\t") ||
    rawFirst.startsWith("\r") ||
    rawFirst.startsWith("\n") ||
    (withoutInvisible.length > 0 &&
      (withoutInvisible.startsWith("=") ||
        withoutInvisible.startsWith("+") ||
        withoutInvisible.startsWith("-") ||
        withoutInvisible.startsWith("@") ||
        withoutInvisible.startsWith("\t") ||
        withoutInvisible.startsWith("\r") ||
        withoutInvisible.startsWith("\n")));
  const guarded = needsFormulaGuard ? `'${redacted}` : redacted;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replaceAll('"', '""')}"`;
  }
  return guarded;
}

function isMdInvisibleCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0xfeff
  );
}

function stripMdInvisible(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    if (!isMdInvisibleCode(input.charCodeAt(i))) {
      out += input[i];
    }
  }
  return out;
}

const MD_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  "&tab;": "\t",
  "&newline;": "\n",
  "&nbsp;": "\u00a0",
  "&colon;": ":",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
});

const MD_DANGEROUS_SCHEME_RE = /(?:java|vb)script\s*:|data\s*:|file\s*:/i;

function decodeHtmlEntityPass(input: string): string {
  let s = input.replace(/&(tab|newline|nbsp|colon|amp|lt|gt|quot|apos);/gi, (m) => {
    const key = m.toLowerCase();
    return Object.hasOwn(MD_NAMED_ENTITIES, key) ? MD_NAMED_ENTITIES[key] : m;
  });
  s = s.replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
    const code = Number.parseInt(hex, 16);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff)) {
      return "";
    }
    return String.fromCodePoint(code);
  });
  s = s.replace(/&#(\d+);?/g, (_m, dec: string) => {
    const code = Number.parseInt(dec, 10);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff)) {
      return "";
    }
    return String.fromCodePoint(code);
  });
  return s;
}

const MD_ESCAPE_SINGLE_PASS_RE = /[\\`*_{}[\]()#+\-.!|<>]/g;

export function sanitizeMarkdownText(raw: unknown): ValidationResult<string> {
  const base = raw === null || raw === undefined ? "" : String(raw);
  // Path redaction first
  let cur = redactLocalPaths(base);
  // Up to 8 iterations of entity decode + invisible/surrogate char stripping with fail-closed non-convergence
  let converged = false;
  for (let i = 0; i < 8; i += 1) {
    const stripped = stripMdInvisible(stripControlAndLoneSurrogates(cur));
    const decoded = decodeHtmlEntityPass(stripped);
    const cleaned = stripMdInvisible(stripControlAndLoneSurrogates(decoded));
    if (MD_DANGEROUS_SCHEME_RE.test(cleaned)) {
      return {
        ok: false,
        error: "危険なスキーム表現が検出されたため Markdown 書き出しを中止しました。",
      };
    }
    if (cleaned === cur) {
      converged = true;
      break;
    }
    cur = cleaned;
  }
  if (!converged) {
    return {
      ok: false,
      error: "文字参照の正規化が収束しなかったため Markdown 書き出しを中止しました。",
    };
  }
  // Final cleanup & re-check before escaping
  const flat = stripControlAndLoneSurrogates(cur.replace(/[\r\n]+/g, " "));
  if (MD_DANGEROUS_SCHEME_RE.test(flat)) {
    return {
      ok: false,
      error: "危険なスキーム表現が検出されたため Markdown 書き出しを中止しました。",
    };
  }
  const escaped = flat.replace(MD_ESCAPE_SINGLE_PASS_RE, (ch) => `\\${ch}`);
  return { ok: true, value: escaped };
}

function fmtMetric(v: number, digits = 2, suffix = ""): string {
  if (!Number.isFinite(v)) return "—";
  return `${normalizeZero(v).toFixed(digits)}${suffix}`;
}

export function exportOpticalCalibJson(
  config: LensOpticalCalibConfig,
  canvasWidth = 1920,
  canvasHeight = 1080,
  exportedAtIso = new Date().toISOString(),
): ValidationResult<string> {
  const validated = validateLensOpticalConfig(config);
  if (!validated.ok) return validated;
  const payload: LensOpticalPackPayload = {
    schema: LENS_OPTICAL_CALIB_PACK_SCHEMA,
    exportedAtIso: stripControlAndLoneSurrogates(exportedAtIso),
    canvasWidth: Number.isFinite(canvasWidth) && canvasWidth > 0 ? Math.round(canvasWidth) : 1920,
    canvasHeight:
      Number.isFinite(canvasHeight) && canvasHeight > 0 ? Math.round(canvasHeight) : 1080,
    config: validated.value,
  };
  const json = JSON.stringify(payload, null, 2);
  if (utf8ByteLength(json) > LENS_OPTICAL_MAX_PACK_BYTES) {
    return { ok: false, error: "書き出し JSON が上限（1 MiB）を超えています。" };
  }
  return { ok: true, value: json };
}

export function exportOpticalCalibCsv(
  config: LensOpticalCalibConfig,
  canvasWidth = 1920,
  canvasHeight = 1080,
): ValidationResult<string> {
  const validated = validateLensOpticalConfig(config);
  if (!validated.ok) return validated;
  const c = validated.value;
  const metrics = computeLensOpticalMetrics(c, canvasWidth, canvasHeight);
  const rows: ReadonlyArray<readonly [string, unknown]> = [
    ["項目", "値"],
    ["ラベル", c.label],
    ["見本識別子", c.presetId],
    ["放射歪み1次", c.k1],
    ["放射歪み2次", c.k2],
    ["放射歪み3次", c.k3],
    ["接線歪み垂直", c.p1],
    ["接線歪み水平", c.p2],
    ["光学中心左右%", c.principalOffsetXPct],
    ["光学中心上下%", c.principalOffsetYPct],
    ["アナモルフィック倍率", c.anamorphicDesqueeze],
    ["赤色収差倍率%", c.redScalePct],
    ["青色収差倍率%", c.blueScalePct],
    ["周辺光量強度%", c.vignetteAmountPct],
    ["周辺光量中間点%", c.vignetteMidpointPct],
    ["周辺光量真円度%", c.vignetteRoundnessPct],
    ["自動安全クロップ", c.autoCrop ? "有効" : "無効"],
    ["最大端歪み率%", fmtMetric(metrics.maxEdgeDistortionPct, 2)],
    ["自動クロップ拡大率", fmtMetric(metrics.autoCropZoom, 3)],
    ["四隅最大色ずれ幅px", fmtMetric(metrics.cornerFringePx, 2)],
    ["周辺光量回復EV", fmtMetric(metrics.cornerEvGain, 2)],
    ["実効アスペクト比", fmtMetric(metrics.effectiveAspectRatio, 2)],
    ["最大逆写像誤差", metrics.maxInverseResidual],
  ];
  const body = rows.map(([k, v]) => `${sanitizeCsvCell(k)},${sanitizeCsvCell(v)}`).join("\r\n");
  return { ok: true, value: `\uFEFF${body}` };
}

export function exportOpticalCalibMarkdown(
  config: LensOpticalCalibConfig,
  canvasWidth = 1920,
  canvasHeight = 1080,
): ValidationResult<string> {
  const validated = validateLensOpticalConfig(config);
  if (!validated.ok) return validated;
  const c = validated.value;
  const labelSafe = sanitizeMarkdownText(c.label);
  if (!labelSafe.ok) return labelSafe;
  const metrics = computeLensOpticalMetrics(c, canvasWidth, canvasHeight);
  const lines = [
    `# 光学レンズ歪み補正プロファイル: ${labelSafe.value}`,
    "",
    "| 項目 | 設定値 |",
    "| --- | --- |",
    `| 放射歪み 1次 | ${fmtMetric(c.k1, 3)} |`,
    `| 放射歪み 2次 | ${fmtMetric(c.k2, 3)} |`,
    `| 放射歪み 3次 | ${fmtMetric(c.k3, 3)} |`,
    `| 接線歪み（垂直／水平） | ${fmtMetric(c.p1, 3)} / ${fmtMetric(c.p2, 3)} |`,
    `| 光学中心オフセット（左右／上下） | ${fmtMetric(c.principalOffsetXPct, 1, "%")} / ${fmtMetric(c.principalOffsetYPct, 1, "%")} |`,
    `| アナモルフィック復元倍率 | ${fmtMetric(c.anamorphicDesqueeze, 2, "x")} |`,
    `| 倍率色収差（赤／青） | ${fmtMetric(c.redScalePct, 2, "%")} / ${fmtMetric(c.blueScalePct, 2, "%")} |`,
    `| 周辺光量補正（強度／中間点／真円度） | ${fmtMetric(c.vignetteAmountPct, 0, "%")} / ${fmtMetric(c.vignetteMidpointPct, 0, "%")} / ${fmtMetric(c.vignetteRoundnessPct, 0, "%")} |`,
    `| 自動安全クロップ | ${c.autoCrop ? "有効" : "無効"} |`,
    "",
    "| 算出指標 | 値 |",
    "| --- | --- |",
    `| 最大端歪み率 | ${fmtMetric(metrics.maxEdgeDistortionPct, 2, "%")} |`,
    `| 自動クロップ拡大率 | ${fmtMetric(metrics.autoCropZoom, 3, "x")} |`,
    `| 四隅最大色ずれ幅 | ${fmtMetric(metrics.cornerFringePx, 2, " px")} |`,
    `| 周辺光量回復量 | ${fmtMetric(metrics.cornerEvGain, 2, " EV")} |`,
    `| 実効アスペクト比 | ${fmtMetric(metrics.effectiveAspectRatio, 2)}:1 |`,
    `| 逆写像最大誤差 | ${Number.isFinite(metrics.maxInverseResidual) ? metrics.maxInverseResidual.toExponential(2) : "—"} |`,
  ];
  return { ok: true, value: lines.join("\n") };
}

export function escapeXml(raw: string): string {
  const clean = stripControlAndLoneSurrogates(raw);
  return clean
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export interface SvgExportPalette {
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly textPrimary: string;
  readonly textMuted: string;
  readonly accent: string;
  readonly crop: string;
  readonly red: string;
  readonly blue: string;
}

export const DARK_OPTICAL_SVG_PALETTE: SvgExportPalette = Object.freeze({
  bg: "#141518",
  surface: "#1e2024",
  border: "#343841",
  textPrimary: "#e6e8ec",
  textMuted: "#939aa9",
  accent: "#4b8df8",
  crop: "#3fb97a",
  red: "#f07171",
  blue: "#6ba5ff",
});

export const LIGHT_OPTICAL_SVG_PALETTE: SvgExportPalette = Object.freeze({
  bg: "#eef1f6",
  surface: "#ffffff",
  border: "#cbd5e1",
  textPrimary: "#0f172a",
  textMuted: "#475569",
  accent: "#1d4ed8",
  crop: "#065f46",
  red: "#b91c1c",
  blue: "#1d4ed8",
});

export function exportOpticalCalibSvg(
  config: LensOpticalCalibConfig,
  palette: SvgExportPalette = DARK_OPTICAL_SVG_PALETTE,
  canvasWidth = 1920,
  canvasHeight = 1080,
): ValidationResult<string> {
  const validated = validateLensOpticalConfig(config);
  if (!validated.ok) return validated;
  const c = validated.value;
  const grid = buildDistortionGridGeometry(c, 320, 180);
  const aspect =
    Number.isFinite(canvasWidth) &&
    canvasWidth > 0 &&
    Number.isFinite(canvasHeight) &&
    canvasHeight > 0
      ? canvasWidth / canvasHeight
      : 16 / 9;
  const curve = buildVignetteCurvePoints(c, aspect, 320, 84);
  const metrics = computeLensOpticalMetrics(c, canvasWidth, canvasHeight);
  const viewW = 360;
  const viewH = 340;
  const curveD = curve.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x + 20},${p.y + 228}`).join(" ");
  const titleEsc = escapeXml(c.label);
  const redShift = clampFiniteNumber(c.redScalePct, -3, 3) * 10;
  const blueShift = clampFiniteNumber(c.blueScalePct, -3, 3) * 10;

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewW} ${viewH}" width="${viewW}" height="${viewH}">`,
    `<rect x="0" y="0" width="${viewW}" height="${viewH}" rx="4" fill="${escapeXml(palette.bg)}" stroke="${escapeXml(palette.border)}" stroke-width="1"/>`,
    `<text x="20" y="24" font-family="sans-serif" font-size="12" font-weight="bold" fill="${escapeXml(palette.textPrimary)}">${titleEsc}</text>`,
    `<text x="20" y="40" font-family="sans-serif" font-size="10" fill="${escapeXml(palette.textMuted)}">端歪み ${escapeXml(fmtMetric(metrics.maxEdgeDistortionPct, 2, "%"))} / 拡大 ${escapeXml(fmtMetric(metrics.autoCropZoom, 3, "x"))} / 色ずれ ${escapeXml(fmtMetric(metrics.cornerFringePx, 2, "px"))} / 光量 ${escapeXml(fmtMetric(metrics.cornerEvGain, 2, "EV"))}</text>`,
    `<g transform="translate(20,46)">`,
    `<rect x="0" y="0" width="${grid.viewW}" height="${grid.viewH}" rx="2" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.border)}" stroke-width="1"/>`,
    ...grid.baseLines.map(
      (d) =>
        `<path d="${escapeXml(d)}" fill="none" stroke="${escapeXml(palette.textMuted)}" stroke-width="0.9" stroke-dasharray="3 3"/>`,
    ),
    ...grid.correctedLines.map(
      (d) =>
        `<path d="${escapeXml(d)}" fill="none" stroke="${escapeXml(palette.accent)}" stroke-width="1.3"/>`,
    ),
    `<rect x="${grid.cropRect.x}" y="${grid.cropRect.y}" width="${grid.cropRect.width}" height="${grid.cropRect.height}" fill="none" stroke="${escapeXml(palette.crop)}" stroke-width="1.4" stroke-dasharray="${c.autoCrop ? "none" : "4 2"}"/>`,
    `</g>`,
    // CA Fringe bar
    `<rect x="20" y="206" width="320" height="16" rx="2" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.border)}" stroke-width="1"/>`,
    `<line x1="180" y1="206" x2="180" y2="222" stroke="${escapeXml(palette.textMuted)}" stroke-width="1"/>`,
    `<circle cx="${(180 + redShift).toFixed(1)}" cy="214" r="4" fill="${escapeXml(palette.red)}"/>`,
    `<circle cx="${(180 + blueShift).toFixed(1)}" cy="214" r="4" fill="${escapeXml(palette.blue)}"/>`,
    // Vignette curve
    `<rect x="20" y="228" width="320" height="84" rx="2" fill="${escapeXml(palette.surface)}" stroke="${escapeXml(palette.border)}" stroke-width="1"/>`,
    `<line x1="36" y1="270" x2="324" y2="270" stroke="${escapeXml(palette.textMuted)}" stroke-width="0.8" stroke-dasharray="3 3"/>`,
    `<path d="${escapeXml(curveD)}" fill="none" stroke="${escapeXml(palette.accent)}" stroke-width="1.6"/>`,
    `<text x="20" y="328" font-family="sans-serif" font-size="10" fill="${escapeXml(palette.textMuted)}">実効縦横比 ${escapeXml(fmtMetric(metrics.effectiveAspectRatio, 2))}:1</text>`,
    `</svg>`,
  ].join("\n");

  return { ok: true, value: svg };
}
